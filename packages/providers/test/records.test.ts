import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecordStore, recordsProvider } from '../src/index.ts';
import type { RecordChange, RecordPage } from '../src/index.ts';
import { ManualClock } from '@openappdefinition/runtime';
import { aboutOf, aborted, agentFor, alice, appA, appB, bob, carol, connect, counter, ctx, refuses, ticks, withAbout } from './helpers.ts';

const tickets = [
  { id: 'T-1', subject: 'Login fails', priority: 'high', status: 'open', age: 5, tags: ['auth'] },
  { id: 'T-2', subject: 'Export data', priority: 'normal', status: 'open', age: 2 },
  { id: 'T-3', subject: 'Charged twice', priority: 'high', status: 'closed', age: 9 },
  { id: 'T-4', subject: 'Slow login page', priority: 'low', status: 'open', age: null },
  { id: 'T-5', subject: 'Typo', priority: 'normal', status: 'new', age: 2 },
];

/** A store whose `tickets` collection of instance A holds the tickets above. */
function seeded(): RecordStore {
  const store = new RecordStore({ newId: counter('rec') });
  store.seed('tickets', tickets, appA);
  return store;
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
  assert.deepEqual(await ids(i, { filter: [{ field: 'subject', op: 'contains', value: 'login' }] }), ['T-1', 'T-4']);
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
  // contains holds only between two strings and ignores letter case.
  assert.deepEqual(await ids(i, { filter: [{ field: 'subject', op: 'contains', value: 'lOgIN' }] }), ['T-1', 'T-4']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'subject', op: 'contains', value: 'SLOW Login' }] }), ['T-4']);
  // A value longer than the field is never contained in it.
  assert.deepEqual(await ids(i, { filter: [{ field: 'subject', op: 'contains', value: 'TYPOS' }] }), []);
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'contains', value: '2' }] }), []);
  // in compares exactly: 2 is not "2".
  assert.deepEqual(await ids(i, { filter: [{ field: 'age', op: 'in', value: ['2', 9] }] }), ['T-3']);
  await refuses(i.call('list', { filter: [{ field: 'status', op: 'like', value: 'x' }] }, ctx()), /op/);
  await refuses(i.call('list', { filter: [{ field: 'status', op: 'in', value: 'open' }] }, ctx()), /list/);
  await refuses(i.call('list', { filter: [{ field: 'status', op: 'contains', value: 5 }] }, ctx()), /text/);
  await refuses(i.call('list', { filter: [{ field: 'status', op: 'eq' }] }, ctx()), /needs a value/);
  await refuses(i.call('list', { filter: [{ field: '', op: 'eq', value: 1 }] }, ctx()), /empty/);
  await refuses(i.call('list', { filter: [{ field: 'a', op: 'eq', value: 1, extra: 1 }] }, ctx()), /unknown field/);
  await refuses(i.call('list', { filter: 'status=open' }, ctx()), /list/);
});

test('records: contains maps letters outside ASCII to lower case and does not fold accents', async () => {
  const store = new RecordStore({ newId: counter('rec') });
  store.seed('notes', [
    { id: 'N-1', title: 'ÜBERWEISUNG offen' },
    { id: 'N-2', title: 'Überweisung erhalten' },
    { id: 'N-3', title: 'Uberweisung ohne Umlaut' },
    { id: 'N-4', title: 'ΣΟΦΙΑ' },
  ], appA);
  const i = await connect(recordsProvider({ store }), { collection: 'notes' });
  assert.deepEqual(await ids(i, { filter: [{ field: 'title', op: 'contains', value: 'überweisung' }] }), ['N-1', 'N-2']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'title', op: 'contains', value: 'ÜBERWEISUNG E' }] }), ['N-2']);
  assert.deepEqual(await ids(i, { filter: [{ field: 'title', op: 'contains', value: 'σοφ' }] }), ['N-4']);
  // eq still compares exactly.
  assert.deepEqual(await ids(i, { filter: [{ field: 'title', op: 'eq', value: 'überweisung erhalten' }] }), []);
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
  // One order across kinds: missing and null, false, true, numbers, strings, lists, objects.
  const store = new RecordStore({ newId: counter('k') });
  store.seed('mixed', [{ id: 'obj', v: { a: 1 } }, { id: 'str', v: 'b' }, { id: 'list', v: [1] }, { id: 'num', v: 3 }, { id: 'true', v: true }, { id: 'false', v: false }, { id: 'null', v: null }, { id: 'missing' }], appA);
  const m = await connect(recordsProvider({ store }), { collection: 'mixed' });
  assert.deepEqual(await ids(m, { sort: [{ field: 'v', direction: 'asc' }] }), ['null', 'missing', 'false', 'true', 'num', 'str', 'list', 'obj']);
  // Strings order by code point: U+FB01 comes before U+1F600, though its UTF-16 code unit is larger than the surrogate's.
  store.seed('text', [{ id: 'emoji', v: '\u{1F600}' }, { id: 'ligature', v: '\uFB01' }, { id: 'a', v: 'a' }], appA);
  const t = await connect(recordsProvider({ store }), { collection: 'text' });
  assert.deepEqual(await ids(t, { sort: [{ field: 'v', direction: 'asc' }] }), ['a', 'ligature', 'emoji']);
  assert.deepEqual(await ids(t, { filter: [{ field: 'v', op: 'lt', value: '\u{1F600}' }] }), ['ligature', 'a']);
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
  assert.equal(p3.next, null, 'the last page says there is none with null');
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

test('records: count and aggregate', async () => {
  const i = await connect(recordsProvider({ store: seeded() }), { collection: 'tickets' });
  assert.deepEqual(await i.call('count', {}, ctx()), { count: 5 });
  assert.deepEqual(await i.call('count', { filter: [{ field: 'status', op: 'eq', value: 'open' }] }, ctx()), { count: 3 });
  const byPriority = await i.call(
    'aggregate',
    {
      groupBy: ['priority'],
      measures: { n: { op: 'count' }, total: { op: 'sum', field: 'age' }, mean: { op: 'avg', field: 'age' }, least: { op: 'min', field: 'age' }, most: { op: 'max', field: 'subject' } },
    },
    ctx(),
  );
  assert.deepEqual(byPriority, {
    groups: [
      { key: { priority: 'high' }, values: { n: 2, total: 14, mean: 7, least: 5, most: 'Login fails' } },
      { key: { priority: 'low' }, values: { n: 1, total: 0, mean: null, least: null, most: 'Slow login page' } },
      { key: { priority: 'normal' }, values: { n: 2, total: 4, mean: 2, least: 2, most: 'Typo' } },
    ],
    truncated: false,
  });
  // Without groupBy every record is one group; a missing field groups as null and comes first.
  assert.deepEqual(await i.call('aggregate', { measures: { n: { op: 'count', field: 'ignored' } } }, ctx()), { groups: [{ key: {}, values: { n: 5 } }], truncated: false });
  assert.deepEqual(
    await i.call('aggregate', { groupBy: ['tags'], measures: { n: { op: 'count' } }, limit: 1 }, ctx()),
    { groups: [{ key: { tags: null }, values: { n: 4 } }], truncated: true },
  );
  assert.deepEqual(
    await i.call('aggregate', { filter: [{ field: 'status', op: 'eq', value: 'none' }], measures: { n: { op: 'count' } } }, ctx()),
    { groups: [], truncated: false },
  );
  await refuses(i.call('aggregate', { measures: {} }, ctx()), /at least one/);
  await refuses(i.call('aggregate', { measures: { s: { op: 'sum' } } }, ctx()), /needs a field/);
  await refuses(i.call('aggregate', { measures: { s: { op: 'median', field: 'age' } } }, ctx()), /op/);
  await refuses(i.call('aggregate', { measures: { n: { op: 'count' } }, limit: 1001 }, ctx()), /limit/);
  await refuses(i.call('aggregate', { groupBy: ['a', 'a'], measures: { n: { op: 'count' } } }, ctx()), /more than once/);
  await refuses(i.call('aggregate', {}, ctx()), /measures/);
  await refuses(i.call('count', { filter: 'x' }, ctx()), /list/);
});

test('records: collections belong to the instance and are shared by its people; instances share nothing', async () => {
  const store = new RecordStore({ newId: counter('rec') });
  const p = recordsProvider({ store });
  const a = await connect(p, { collection: 'tasks' }, appA);
  const b = await connect(p, { collection: 'tasks' }, appB);
  await a.call('create', { fields: { title: 'by alice' } }, ctx(alice));
  await a.call('create', { fields: { title: 'by bob' } }, ctx(bob));
  await a.call('create', { fields: { title: 'by an agent for carol' } }, ctx(agentFor(carol)));
  // Every person of the instance reads the same records.
  for (const who of [alice, bob, carol]) assert.equal(((await a.call('list', {}, ctx(who))) as RecordPage).items.length, 3);
  // Another instance naming the same collection has its own.
  assert.deepEqual(((await b.call('list', {}, ctx())) as RecordPage).items, []);
  // A collection the host says is its own is shared by every instance that names it.
  const shared = recordsProvider({ store, hostCollection: (name) => name === 'directory' });
  const ha = await connect(shared, { collection: 'directory' }, appA);
  const hb = await connect(shared, { collection: 'directory' }, appB);
  await ha.call('create', { fields: { x: 1 } }, ctx());
  assert.equal(((await hb.call('list', {}, ctx())) as RecordPage).items.length, 1);
  assert.deepEqual(
    store.names().map((n) => [n.owner?.instance ?? null, n.name]),
    [
      ['a-1', 'tasks'],
      [null, 'directory'],
    ],
  );
});

test('records: a once key makes a write once and answers a repeat as the first', async () => {
  const store = new RecordStore({ newId: counter('rec') });
  const i = await connect(recordsProvider({ store, clock: new ManualClock() }), { collection: 'c' }, appA);
  const first = await i.call('create', { fields: { title: 'Report' } }, ctx(alice, undefined, 'report:1'));
  assert.deepEqual(await i.call('create', { fields: { title: 'Report' } }, ctx(bob, undefined, 'report:1')), first);
  assert.equal(((await i.call('list', {}, ctx())) as RecordPage).items.length, 1);
  await refuses(i.call('create', { fields: { title: 'Other' } }, ctx(alice, undefined, 'report:1')), /different input/);
  assert.equal(await i.call('delete', { id: 'rec-1' }, ctx(alice, undefined, 'del')), true);
  assert.equal(await i.call('delete', { id: 'rec-1' }, ctx(alice, undefined, 'del')), true, 'the repeat is answered as the first');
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

test('records: changed reaches every subscriber of the collection after the write, with the write call\'s about', async () => {
  const store = new RecordStore({ newId: counter('rec') });
  const p = recordsProvider({ store });
  const writer = await connect(p, { collection: 'c' }, appA, 'tasks');
  const reader = await connect(p, { collection: 'c' }, appA, 'board');
  const elsewhere = await connect(p, { collection: 'd' }, appA);
  const otherInstance = await connect(p, { collection: 'c' }, appB);
  const heard: string[] = [];
  otherInstance.subscribe!('changed', () => heard.push('other instance'));
  const abouts: unknown[] = [];
  writer.subscribe!('changed', (_c, about) => abouts.push(about));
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
  assert.deepEqual(abouts, [aboutOf(alice), aboutOf(alice), aboutOf(alice)], 'each change comes with the about of the write that made it');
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

test('records: the listener of another connection, also in another instance, receives the writer\'s about whole and unchanged', async () => {
  const store = new RecordStore({ newId: counter('rec') });
  const p = recordsProvider({ store, hostCollection: (c) => c === 'shared' });
  const writer = await connect(p, { collection: 'shared' }, appA, 'tasks');
  const sameInstance = await connect(p, { collection: 'shared' }, appA, 'board');
  const otherInstance = await connect(p, { collection: 'shared' }, appB);
  const heard: [string, unknown][] = [];
  for (const [who, conn] of [['writer', writer], ['same instance', sameInstance], ['other instance', otherInstance]] as const) {
    conn.subscribe!('changed', (_c, about) => heard.push([who, about]));
  }
  const about = { person: { id: 'alice', name: 'Alice' }, from: ['ledger'], cascade: { level: 3, root: 'rec-root', at: '2026-03-02T09:00:00Z' }, extra: { kept: [1, 'two', null] } };
  await writer.call('create', { fields: { a: 1 } }, withAbout(ctx(), about));
  await ticks(1);
  assert.deepEqual(heard, [['writer', about], ['same instance', about], ['other instance', about]]);
  // Each listener has a copy of its own: one that changes what it got changes nothing for the others.
  (heard[0]![1] as { from: string[] }).from.push('changed');
  assert.deepEqual(heard[1]![1], about);
  assert.notEqual(heard[1]![1], heard[2]![1]);
  // A change no call made comes with no about, and so does one whose call gave none in a form that can be handed back.
  heard.length = 0;
  store.create('shared', { a: 2 });
  await writer.call('create', { fields: { a: 3 } }, withAbout(ctx(), 'not an object'));
  await ticks(1);
  assert.deepEqual(heard.map(([, a]) => a), [undefined, undefined, undefined, undefined, undefined, undefined]);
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
  for (const bad of [
    null,
    {},
    { format: 'oad-records', version: 1, collections: {} },
    { format: 'oad-records', version: 2, collections: {} },
    { format: 'oad-records', version: 2, collections: [{ owner: null, name: 'c', next: 0, records: [{ id: 'a' }, { id: 'a' }] }] },
    { format: 'oad-records', version: 2, collections: [{ owner: null, name: 'c', next: 0, records: [{ name: 'no id' }] }] },
    { format: 'oad-records', version: 2, collections: [{ owner: { id: 1 }, name: 'c', next: 0, records: [] }] },
    { format: 'oad-records', version: 2, collections: [{ owner: null, name: 'c', next: 0, records: [] }, { owner: null, name: 'c', next: 0, records: [] }] },
  ]) {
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

test('records: data is bounded in bytes per collection and per instance, and a page in bytes', async () => {
  const store = new RecordStore({ newId: counter('rec'), maxCollectionBytes: 3000, maxInstanceBytes: 5000, maxPageBytes: 2500 });
  const p = recordsProvider({ store });
  const a = await connect(p, { collection: 'a' }, appA, 'a');
  const b = await connect(p, { collection: 'b' }, appA, 'b');
  const other = await connect(p, { collection: 'a' }, appB, 'a');
  const text = 'x'.repeat(900);
  for (let n = 0; n < 3; n++) await a.call('create', { fields: { text } }, ctx());
  await refuses(a.call('create', { fields: { text } }, ctx()), /most data allowed \(3000 bytes\)/);
  // A growing update is refused the same way; a shrinking one frees room.
  const first = ((await a.call('list', { limit: 1 }, ctx())) as RecordPage).items[0]!;
  await refuses(a.call('update', { id: first.id, fields: { text: `${text}${text}` } }, ctx()), /most data allowed/);
  await a.call('update', { id: first.id, fields: { text: 'short' } }, ctx());
  await a.call('create', { fields: { text: 'x'.repeat(800) } }, ctx());
  // The instance's collections together have a budget of their own; another instance has its own.
  for (let n = 0; n < 2; n++) await b.call('create', { fields: { text } }, ctx());
  await refuses(b.call('create', { fields: { text } }, ctx()), /this app's collections hold the most data allowed \(5000 bytes\)/);
  assert.ok(store.bytesOf(appA) <= 5000);
  await other.call('create', { fields: { text } }, ctx());
  await b.call('delete', { id: ((await b.call('list', { limit: 1 }, ctx())) as RecordPage).items[0]!.id }, ctx());
  await b.call('create', { fields: { text } }, ctx());
  // A page stops before passing its byte budget, with a cursor for the rest.
  const page = (await a.call('list', { limit: 10 }, ctx())) as RecordPage;
  assert.ok(page.items.length < 4 && page.next !== null);
  const rest = (await a.call('list', { limit: 10, cursor: page.next }, ctx())) as RecordPage;
  assert.equal(page.items.length + rest.items.length, 4);
});

test('records: a listing, count or aggregate does bounded work, counted as it goes, over the largest collection the store allows', async () => {
  // The largest collection: as many bytes as the store allows, in records whose fields are large objects.
  const store = new RecordStore({ newId: counter('rec') });
  const big: Record<string, number> = {};
  for (let k = 0; k < 1500; k++) big[`k${k}`] = k;
  const one = JSON.stringify({ id: 'rec-0000', o: big }).length;
  const n = Math.floor(store.maxCollectionBytes / one);
  store.seed('c', Array.from({ length: n }, (_, i) => ({ o: { ...big, k0: n - i } })), appA);
  assert.throws(() => store.seed('c', [{ o: big }], appA), /most data allowed/);
  const i = await connect(recordsProvider({ store }), { collection: 'c' }, appA);
  const values = Array.from({ length: 1000 }, () => ({}));
  await i.call('list', { filter: [{ field: 'o', op: 'in', value: values }] }, ctx());
  const inWork = store.lastWork;
  await i.call('list', { sort: [{ field: 'o', direction: 'asc' }], limit: 1 }, ctx());
  const sortWork = store.lastWork;
  await i.call('aggregate', { groupBy: ['o'], measures: { n: { op: 'count' }, m: { op: 'max', field: 'o' } }, limit: 1 }, ctx());
  const groupWork = store.lastWork;
  await i.call('count', { filter: [{ field: 'o', op: 'eq', value: big }] }, ctx());
  const eqWork = store.lastWork;
  for (const w of [inWork, sortWork, groupWork, eqWork]) assert.ok(w > 0 && w <= store.maxWork, `work ${w} within ${store.maxWork}`);
  // Each value's text is computed once: the work grows with the data, not with the data times the filter's values.
  assert.ok(inWork < 3 * store.maxCollectionBytes, `an in of 1000 objects costs ${inWork}`);
  assert.ok(sortWork < 4 * store.maxCollectionBytes, `a sort by an object field costs ${sortWork}`);
  // A store given a smaller budget refuses the same work as soon as it passes the budget, without finishing it.
  const tight = new RecordStore({ newId: counter('t'), maxWork: 100_000 });
  tight.seed('c', Array.from({ length: 50 }, () => ({ o: big })), appA);
  const t = await connect(recordsProvider({ store: tight }), { collection: 'c' }, appA);
  await refuses(t.call('list', { sort: [{ field: 'o', direction: 'asc' }] }, ctx()), /needs more work than the records provider allows/);
  assert.ok(tight.lastWork > 100_000 && tight.lastWork < 200_000, `stopped at ${tight.lastWork}`);
});
