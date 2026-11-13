import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecordStore, recordsProvider } from '../src/index.ts';
import type { RecordChange, RecordPage } from '../src/index.ts';
import { aborted, alice, appA, appB, connect, counter, ctx, refuses, ticks } from './helpers.ts';

const tickets = [
  { id: 'T-1', subject: 'Login fails', priority: 'high', status: 'open', age: 5, tags: ['auth'] },
  { id: 'T-2', subject: 'Export data', priority: 'normal', status: 'open', age: 2 },
  { id: 'T-3', subject: 'Charged twice', priority: 'high', status: 'closed', age: 9 },
  { id: 'T-4', subject: 'Slow login page', priority: 'low', status: 'open', age: null },
  { id: 'T-5', subject: 'Typo', priority: 'normal', status: 'new', age: 2 },
];

function seeded(): RecordStore {
  return new RecordStore({ newId: counter('rec'), seed: { tickets } });
}

async function ids(i: { call: (op: string, input: unknown, c: ReturnType<typeof ctx>) => Promise<unknown> }, input: unknown): Promise<string[]> {
  return ((await i.call('list', input, ctx())) as RecordPage).items.map((r) => r.id);
}

test('records: filter conditions', async () => {
  const i = await connect(recordsProvider({ store: seeded() }), { collection: 'tickets' });
  assert.deepEqual(await ids(i, {}), ['T-1', 'T-2', 'T-3', 'T-4', 'T-5']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'status', op: 'eq', value: 'open' }] }), ['T-1', 'T-2', 'T-4']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'status', op: 'ne', value: 'open' }] }), ['T-3', 'T-5']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'gt', value: 2 }] }), ['T-1', 'T-3']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'gte', value: 2 }] }), ['T-1', 'T-2', 'T-3', 'T-5']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'lt', value: 5 }] }), ['T-2', 'T-5']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'lte', value: 5 }] }), ['T-1', 'T-2', 'T-5']);
  // Ordering comparisons hold only between values of the same kind: "2" is not less than 5.
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'lt', value: '5' }] }), []);
  assert.deepEqual(await ids(i, { filter: [{ field: 'subject', op: 'contains', value: 'login' }] }), ['T-4']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'priority', op: 'in', value: ['high', 'low'] }] }), ['T-1', 'T-3', 'T-4']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'eq', value: null }] }), ['T-4']);
  // A missing field reads as null.
  assert.deepEqual(await ids(i, { filter: [{ field: 'tags', op: 'eq', value: null }] }), ['T-2', 'T-3', 'T-4', 'T-5']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'tags', op: 'eq', value: ['auth'] }] }), ['T-1']);
  assert.deepEqual(
    await ids(i, {
      filter: [
        { field: 'status', op: 'eq', value: 'open' },
        { field: 'priority', op: 'eq', value: 'high' },
      ],
    }),
    ['T-1'],
  );
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'eq', value: '2' }] }), []);
  await refuses(i.call('list', { filter: [{ field: 'status', op: 'like', value: 'x' }] }, ctx()), /op/);
  await refuses(i.call('list', { filter: [{ field: 'status', op: 'in', value: 'open' }] }, ctx()), /list/);
  await refuses(i.call('list', { filter: [{ field: 'status', op: 'contains', value: 5 }] }, ctx()), /text/);
  await refuses(i.call('list', { filter: [{ field: 'status', op: 'eq' }] }, ctx()), /needs a value/);
  await refuses(i.call('list', { filter: [{ field: '', op: 'eq', value: 1 }] }, ctx()), /empty/);
  await refuses(i.call('list', { filter: [{ field: 'a', op: 'eq', value: 1, extra: 1 }] }, ctx()), /unknown field/);
  await refuses(i.call('list', { filter: 'status=open' }, ctx()), /list/);
});

test('records: sort keys, natural order and ties', async () => {
  const i = await connect(recordsProvider({ store: seeded() }), { collection: 'tickets' });
  assert.deepEqual(await ids(i, { sort: [{ field: 'age', direction: 'asc' }] }), ['T-4', 'T-2', 'T-5', 'T-1', 'T-3']);
  assert.deepEqual(await ids(i, { sort: [{ field: 'age', direction: 'desc' }] }), ['T-3', 'T-1', 'T-2', 'T-5', 'T-4']);
  assert.deepEqual(
    await ids(i, {
      sort: [
        { field: 'priority', direction: 'asc' },
        { field: 'age', direction: 'desc' },
      ],
    }),
    ['T-3', 'T-1', 'T-4', 'T-2', 'T-5'],
  );
  await refuses(i.call('list', { sort: [{ field: 'age', direction: 'up' }] }, ctx()), /direction/);
  await refuses(i.call('list', { sort: [{ field: 'age' }] }, ctx()), /direction/);
});

test('records: paging with opaque cursors, stable while records change', async () => {
  const store = new RecordStore({ newId: counter('rec') });
  const i = await connect(recordsProvider({ store }), { collection: 'c' });
  for (let n = 0; n < 7; n++) await i.call('create', { fields: { n, group: n % 2 } }, ctx());
  const sort = [{ field: 'n', direction: 'desc' }];
  const p1 = (await i.call('list', { sort, limit: 3 }, ctx())) as RecordPage;
  assert.deepEqual(p1.items.map((r) => r['n']), [6, 5, 4]);
  assert.equal(p1.total, 7);
  assert.equal(typeof p1.next, 'string');
  // Changes between pages: a new record ahead of the cursor, a deletion behind it.
  await i.call('create', { fields: { n: 100 } }, ctx());
  await i.call('delete', { id: p1.items[0]!.id }, ctx());
  const p2 = (await i.call('list', { sort, limit: 3, cursor: p1.next }, ctx())) as RecordPage;
  assert.deepEqual(p2.items.map((r) => r['n']), [3, 2, 1]);
  const p3 = (await i.call('list', { sort, limit: 3, cursor: p2.next }, ctx())) as RecordPage;
  assert.deepEqual(p3.items.map((r) => r['n']), [0]);
  assert.equal(p3.next, undefined);
  // Paging in natural order with ties on a sort field.
  const g1 = (await i.call('list', { sort: [{ field: 'group', direction: 'asc' }], limit: 2 }, ctx())) as RecordPage;
  const g2 = (await i.call('list', { sort: [{ field: 'group', direction: 'asc' }], limit: 10, cursor: g1.next }, ctx())) as RecordPage;
  const all = [...g1.items, ...g2.items].map((r) => r.id);
  assert.equal(new Set(all).size, all.length);
  assert.equal(all.length, 7);
  // A cursor works only with the listing that produced it.
  await refuses(i.call('list', { sort: [{ field: 'n', direction: 'asc' }], cursor: p1.next }, ctx()), /different listing/);
  await refuses(i.call('list', { sort, cursor: 'not-a-cursor!' }, ctx()), /cursor/);
  await refuses(i.call('list', { sort, cursor: 'eyJ2IjoxfQ' }, ctx()), /cursor/);
  const other = await connect(recordsProvider({ store }), { collection: 'other' });
  await refuses(other.call('list', { sort, limit: 3, cursor: p1.next }, ctx()), /different listing/);
  assert.deepEqual(((await i.call('list', { sort, limit: 3, cursor: null }, ctx())) as RecordPage).items.length, 3);
  await refuses(i.call('list', { limit: 0 }, ctx()), /limit/);
  await refuses(i.call('list', { limit: 501 }, ctx()), /limit/);
  await refuses(i.call('list', { limit: 1.5 }, ctx()), /limit/);
});

test('records: get, create, update and delete', async () => {
  const store = new RecordStore({ newId: counter('rec') });
  const i = await connect(recordsProvider({ store }), { collection: 'c' });
  const made = (await i.call('create', { fields: { title: 'A', done: false } }, ctx())) as Record<string, unknown>;
  assert.deepEqual(made, { id: 'rec-1', title: 'A', done: false });
  assert.deepEqual(await i.call('get', { id: 'rec-1' }, ctx()), made);
  assert.equal(await i.call('get', { id: 'rec-404' }, ctx()), null);
  assert.deepEqual(await i.call('update', { id: 'rec-1', fields: { done: true, note: null } }, ctx()), { id: 'rec-1', title: 'A', done: true, note: null });
  assert.deepEqual(await i.call('update', { id: 'rec-1', fields: { id: 'rec-1', title: 'B' } }, ctx()), { id: 'rec-1', title: 'B', done: true, note: null });
  await refuses(i.call('update', { id: 'rec-1', fields: { id: 'rec-2' } }, ctx()), /cannot be changed/);
  await refuses(i.call('update', { id: 'rec-404', fields: { a: 1 } }, ctx()), /no record/);
  await refuses(i.call('create', { fields: { id: 'mine' } }, ctx()), /assigned by the provider/);
  await refuses(i.call('create', { fields: [1] }, ctx()), /fields must be an object/);
  await refuses(i.call('create', {}, ctx()), /fields must be an object/);
  assert.equal(await i.call('delete', { id: 'rec-1' }, ctx()), true);
  assert.equal(await i.call('delete', { id: 'rec-1' }, ctx()), false);
  // Results are copies: changing one changes nothing stored.
  const r = (await i.call('create', { fields: { list: [1] } }, ctx())) as { list: number[] };
  r.list.push(2);
  assert.deepEqual(((await i.call('get', { id: 'rec-2' }, ctx())) as { list: number[] }).list, [1]);
  // Keys that are special in JavaScript stay plain data.
  const proto = JSON.parse('{"__proto__": {"polluted": true}, "constructor": 1}') as Record<string, unknown>;
  await i.call('create', { fields: proto }, ctx());
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  await refuses(i.call('create', { fields: { a: 1 } }, ctx(alice, aborted())), /cancelled/);
  await refuses(i.call('truncate', {}, ctx()), /no operation/);
  const limited = await connect(recordsProvider({ store: new RecordStore({ newId: counter(), maxRecords: 1, maxRecordBytes: 50 }) }), { collection: 'c' });
  await limited.call('create', { fields: { a: 1 } }, ctx());
  await refuses(limited.call('create', { fields: { a: 2 } }, ctx()), /most records/);
  await refuses(limited.call('update', { id: 'id-1', fields: { a: 'x'.repeat(60) } }, ctx()), /larger than 50/);
});

test('records: changed reaches every subscriber of the collection after the write', async () => {
  const store = new RecordStore({ newId: counter('rec') });
  const p = recordsProvider({ store });
  const writer = await connect(p, { collection: 'c' }, appA);
  const reader = await connect(p, { collection: 'c' }, appB);
  const elsewhere = await connect(p, { collection: 'd' }, appB);
  const heard: string[] = [];
  const seen: RecordChange[] = [];
  writer.subscribe!('changed', (c) => heard.push(`writer ${(c as RecordChange).change}`));
  reader.subscribe!('changed', (c) => {
    seen.push(c as RecordChange);
    heard.push(`reader ${(c as RecordChange).change}`);
  });
  elsewhere.subscribe!('changed', () => heard.push('elsewhere'));
  const made = (await writer.call('create', { fields: { a: 1 } }, ctx())) as { id: string };
  await ticks(1);
  await writer.call('update', { id: made.id, fields: { a: 2 } }, ctx());
  await writer.call('delete', { id: made.id }, ctx());
  await refuses(writer.call('update', { id: made.id, fields: { a: 3 } }, ctx()), /no record/);
  await writer.call('delete', { id: made.id }, ctx());
  await ticks(1);
  assert.deepEqual(heard, ['writer created', 'reader created', 'writer updated', 'reader updated', 'writer deleted', 'reader deleted']);
  assert.deepEqual(seen, [
    { id: 'rec-1', change: 'created', record: { id: 'rec-1', a: 1 } },
    { id: 'rec-1', change: 'updated', record: { id: 'rec-1', a: 2 } },
    { id: 'rec-1', change: 'deleted' },
  ]);
  // A disposed connection hears nothing more.
  reader.dispose?.();
  await writer.call('create', { fields: { a: 1 } }, ctx());
  await ticks(1);
  assert.equal(heard.filter((h) => h.startsWith('reader')).length, 3);
  assert.equal(writer.subscribe!('other', () => {})(), undefined);
});

test('records: snapshot and restore as plain JSON, seeding, and collection limits', async () => {
  const store = seeded();
  const i = await connect(recordsProvider({ store }), { collection: 'tickets' });
  await i.call('create', { fields: { subject: 'New' } }, ctx());
  const snap = store.snapshot();
  const json = JSON.parse(JSON.stringify(snap)) as unknown;
  assert.deepEqual(json, snap);
  const copy = new RecordStore({ newId: counter('other') });
  copy.restore(json);
  assert.deepEqual(copy.snapshot(), snap);
  const j = await connect(recordsProvider({ store: copy }), { collection: 'tickets' });
  assert.deepEqual(await ids(j, {}), ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'rec-1']);
  // Paging continues the same way after a restore.
  const page = (await i.call('list', { limit: 2 }, ctx())) as RecordPage;
  assert.deepEqual(((await j.call('list', { limit: 2, cursor: page.next }, ctx())) as RecordPage).items.map((r) => r.id), ['T-3', 'T-4']);
  // An invalid snapshot leaves the store as it was.
  for (const bad of [null, {}, { format: 'oad-records', version: 2, collections: {} }, { format: 'oad-records', version: 1, collections: { c: { next: 0, records: [{ id: 'a' }, { id: 'a' }] } } }, { format: 'oad-records', version: 1, collections: { c: { next: 0, records: [{ name: 'no id' }] } } }]) {
    assert.throws(() => copy.restore(bad), TypeError);
  }
  assert.deepEqual(copy.snapshot(), snap);
  assert.throws(() => new RecordStore({ seed: { c: [{ id: 'a' }, { id: 'a' }] } }), TypeError);
  const blocked = recordsProvider({ store, allowCollection: (name, app) => name === 'tickets' && app.id === appA.id });
  await refuses(async () => connect(blocked, { collection: 'payroll' }, appA), /may not use/);
  await refuses(async () => connect(blocked, { collection: 'tickets' }, appB), /may not use/);
  await refuses(async () => connect(recordsProvider({ store }), {}), /collection/);
  await refuses(async () => connect(recordsProvider({ store }), { collection: 'x', table: 'y' }), /does not take/);
});
