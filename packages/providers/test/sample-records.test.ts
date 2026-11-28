// A sample document can give the records a records collection starts with,
// under `$records`: what validateSample accepts and reports, how providersFor
// answers such a capability (with the reference records provider, from the
// app instance's own collection, filled once), and what a person is told the
// provider is.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { ManualClock } from '@openappdefinition/runtime';
import type { CapabilityProvider, ProviderInstance } from '@openappdefinition/runtime';
import { DEFAULT_PROVIDER_NAMES, RecordStore, SAMPLE_RECORDS, providersFor, scriptedProviders, validateSample } from '../src/index.ts';
import type { RecordChange, RecordPage } from '../src/index.ts';
import { appA, appB, counter, ctx, readJson, refuses, repo, ticks } from './helpers.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** A part with a records capability of its own, which its parent does not map. */
const part = {
  oad: '0.2',
  id: 'com.example.notes',
  version: '1.0.0',
  meta: { name: 'Notes', description: 'Notes kept in a collection.' },
  uses: { catalogs: { core: CORE } },
  capabilities: { log: { contract: 'core:records', description: 'The notes.', config: { collection: 'notes' } } },
};

const desk = {
  oad: '0.2',
  id: 'com.example.desk',
  version: '1.0.0',
  meta: { name: 'Desk', description: 'Reads tickets.' },
  uses: { catalogs: { core: CORE }, definitions: { notes: { id: 'com.example.notes', version: '^1.0.0' } } },
  capabilities: {
    tickets: { contract: 'core:records', description: 'Tickets.', config: { collection: 'tickets' } },
    archive: { contract: 'core:records', description: 'Old tickets.', config: { collection: 'archive' } },
    alerts: { contract: 'core:notify', description: 'Tell people things.' },
  },
  parts: { kid: { definition: 'notes' } },
};

function linkedOf(definition: unknown, extra: unknown[] = [part]): Linked {
  const reg = new MemoryRegistry();
  reg.tryAdd(readJson(join(repo, 'catalogs/core/core.oadcatalog.json')));
  for (const d of extra) reg.tryAdd(d);
  const r = check(definition, reg);
  assert.ok(r.linked !== undefined, JSON.stringify(r.diagnostics.filter((d) => d.severity === 'error')));
  return r.linked;
}

const TICKETS = [
  { id: 'T-1', subject: 'Printer jams', priority: 'high', status: 'open', hours: 2 },
  { id: 'T-2', subject: 'Refund please', priority: 'low', status: 'solved', hours: 5 },
  { id: 'T-3', subject: 'Login loops', priority: 'high', status: 'new', hours: 1 },
  { id: 'T-4', subject: 'Invoice address', priority: 'normal', status: 'open', hours: 3 },
];

function recordsProviderOf(providers: CapabilityProvider[]): CapabilityProvider {
  const p = providers.find((x) => x.contract === 'org.openappdefinition.core:records');
  assert.ok(p !== undefined, 'a records provider');
  return p;
}

async function open(providers: CapabilityProvider[], alias = 'tickets', app = appA, part: string[] = []): Promise<ProviderInstance> {
  const p = recordsProviderOf(providers);
  return p.connect({ collection: alias === 'log' ? 'notes' : alias }, { app, alias, part });
}

const ids = (page: unknown): string[] => (page as RecordPage).items.map((r) => r.id);

// The format

test('validateSample: records under $records for a records capability, and under the dotted key of a part, have no problems', () => {
  const linked = linkedOf(desk);
  assert.deepEqual(validateSample(linked, { tickets: { [SAMPLE_RECORDS]: TICKETS }, 'kid.log': { $records: [{ text: 'no id: one is given' }] }, archive: { $records: [] } }), []);
  assert.equal(SAMPLE_RECORDS, '$records');
});

test('validateSample: each way $records can be wrong is reported with its path and what to do', () => {
  const linked = linkedOf(desk);
  const problems = (sample: unknown): string[] => validateSample(linked, sample).map((p) => `${p.path}: ${p.message}`);
  // Under a capability of another contract.
  assert.deepEqual(problems({ alerts: { $records: [] } }), [
    'alerts.$records: only a capability of org.openappdefinition.core:records holds records under $records; alerts is a capability of org.openappdefinition.core:notify, so give the outputs of its operations instead',
  ]);
  // Beside outputs by operation.
  assert.deepEqual(problems({ tickets: { $records: TICKETS, list: { items: [] }, count: { count: 0 } } }), [
    'tickets.list: tickets gives its records under $records, and those records answer every operation, list too; remove this output',
    'tickets.count: tickets gives its records under $records, and those records answer every operation, count too; remove this output',
  ]);
  // For one person.
  assert.deepEqual(problems({ $person: { bob: { tickets: { $records: TICKETS } } } }), [
    '$person.bob.tickets.$records: records are not personal: every person of the app reads the same collection, so give them under tickets.$records at the top level of the document',
  ]);
  // Answers for one person beside records for everyone are never used.
  assert.deepEqual(problems({ tickets: { $records: TICKETS }, $person: { bob: { tickets: { get: null } } } }), [
    '$person.bob.tickets.get: tickets gives its records under $records for everyone, so the records answer every operation and answers for one person are never used; remove them',
  ]);
  // Not a list of objects.
  assert.match(problems({ tickets: { $records: { 'T-1': {} } } })[0]!, /^tickets\.\$records: \$records must be a list of records, each an object of its fields/);
  assert.deepEqual(problems({ tickets: { $records: [{ id: 'T-1' }, 'T-2', null] } }), ['tickets.$records.1: each record must be an object of its fields', 'tickets.$records.2: each record must be an object of its fields']);
  // Ids that are not record ids, and an id given twice.
  const badIds = problems({ tickets: { $records: [{ id: 7 }, { id: '' }, { id: 'a\nb' }, { id: 'x'.repeat(257) }, { id: 'T-1' }, { id: 'T-1' }] } });
  assert.deepEqual(
    badIds.map((p) => p.split(':')[0]),
    ['tickets.$records.0.id', 'tickets.$records.1.id', 'tickets.$records.2.id', 'tickets.$records.3.id', 'tickets.$records.5.id'],
  );
  assert.match(badIds[0]!, /a record id must be text of 1 to 256 characters with no line breaks or other control characters; leave it out to have one given$/);
  assert.match(badIds[4]!, /the id "T-1" is the id of record 4 already; each record needs an id of its own$/);
  // More than a store holds: too many records, a record too large.
  assert.deepEqual(problems({ tickets: { $records: Array.from({ length: 10_001 }, () => ({})) } }), ['tickets.$records: a collection holds at most 10000 records, and this list has 10001; give fewer']);
  assert.deepEqual(problems({ tickets: { $records: [{ note: 'x'.repeat(256 * 1024) }] } }), [`tickets.$records.0: a record may take at most 262144 bytes as JSON, and this one takes ${256 * 1024 + 11}`]);
  // A key of a records capability that starts with $ but is not $records.
  assert.deepEqual(problems({ tickets: { $record: [] } }), ['tickets.$record: the contract org.openappdefinition.core:records has no operation $record; the records a collection starts with go under $records']);
});

test('validateSample: fixed outputs for a records capability stay valid', () => {
  const linked = linkedOf(desk);
  assert.deepEqual(validateSample(linked, { tickets: { list: { items: TICKETS, next: null, total: 4 }, count: { count: 4 }, get: TICKETS[0] } }), []);
});

// Answering

test('providersFor: a capability given $records answers every operation truly, from its collection', async () => {
  const linked = linkedOf(desk);
  const set = providersFor(linked, { clock: new ManualClock(), newId: counter('r'), sample: { tickets: { $records: TICKETS } } });
  const tickets = await open(set.providers);
  const high = [{ field: 'priority', op: 'eq', value: 'high' }];
  // list: a filter, an order, a limit and a cursor.
  assert.deepEqual(ids(await tickets.call('list', {}, ctx())), ['T-1', 'T-2', 'T-3', 'T-4'], 'in the order of the sample');
  assert.deepEqual(ids(await tickets.call('list', { filter: high }, ctx())), ['T-1', 'T-3']);
  assert.deepEqual(ids(await tickets.call('list', { sort: [{ field: 'hours', direction: 'desc' }] }, ctx())), ['T-2', 'T-4', 'T-1', 'T-3']);
  const first = (await tickets.call('list', { sort: [{ field: 'subject', direction: 'asc' }], limit: 3 }, ctx())) as RecordPage;
  assert.deepEqual([ids(first), first.total], [['T-4', 'T-3', 'T-1'], 4]);
  assert.equal(typeof first.next, 'string');
  const second = (await tickets.call('list', { sort: [{ field: 'subject', direction: 'asc' }], limit: 3, cursor: first.next }, ctx())) as RecordPage;
  assert.deepEqual([ids(second), second.next], [['T-2'], null]);
  // count, aggregate and get.
  assert.deepEqual(await tickets.call('count', { filter: [{ field: 'status', op: 'in', value: ['new', 'open'] }] }, ctx()), { count: 3 });
  const totals = (await tickets.call('aggregate', { groupBy: ['priority'], measures: { n: { op: 'count' }, hours: { op: 'sum', field: 'hours' } } }, ctx())) as { groups: { key: unknown; values: unknown }[] };
  assert.deepEqual(
    totals.groups.map((g) => [g.key, g.values]),
    [
      [{ priority: 'high' }, { n: 2, hours: 3 }],
      [{ priority: 'low' }, { n: 1, hours: 5 }],
      [{ priority: 'normal' }, { n: 1, hours: 3 }],
    ],
  );
  assert.deepEqual(await tickets.call('get', { id: 'T-4' }, ctx()), TICKETS[3]);
  assert.equal(await tickets.call('get', { id: 'T-9' }, ctx()), null);
  // Writes are kept and listed like any other record, and raise changed.
  const heard: RecordChange[] = [];
  tickets.subscribe!('changed', (c) => heard.push(c as RecordChange));
  const made = (await tickets.call('create', { fields: { subject: 'New one', priority: 'high', status: 'new', hours: 0 } }, ctx())) as { id: string };
  assert.deepEqual(ids(await tickets.call('list', { filter: high }, ctx())), ['T-1', 'T-3', made.id]);
  await tickets.call('update', { id: 'T-1', fields: { priority: 'low' } }, ctx());
  assert.equal(await tickets.call('delete', { id: 'T-2' }, ctx()), true);
  assert.deepEqual(ids(await tickets.call('list', { filter: high }, ctx())), ['T-3', made.id]);
  assert.deepEqual(await tickets.call('count', {}, ctx()), { count: 4 });
  await ticks(2);
  assert.deepEqual(heard.map((c) => [c.change, c.id]), [['created', made.id], ['updated', 'T-1'], ['deleted', 'T-2']]);
  // Nothing went to the scripted providers, and the sample is unchanged.
  assert.deepEqual(set.scripted.calls(), []);
  assert.equal(TICKETS[0]!.priority, 'high');
  // The collection is the instance's own, named by its config.
  assert.deepEqual(set.records.names(), [{ owner: appA, name: 'tickets' }]);
});

test('providersFor: each app instance starts from the sample\'s records in a collection of its own', async () => {
  const set = providersFor(linkedOf(desk), { clock: new ManualClock(), newId: counter('r'), sample: { tickets: { $records: TICKETS } } });
  const a = await open(set.providers, 'tickets', appA);
  const b = await open(set.providers, 'tickets', appB);
  await a.call('delete', { id: 'T-1' }, ctx());
  await b.call('create', { fields: { subject: 'Only in B' } }, ctx());
  assert.deepEqual(ids(await a.call('list', {}, ctx())), ['T-2', 'T-3', 'T-4']);
  assert.deepEqual(ids(await b.call('list', {}, ctx())), ['T-1', 'T-2', 'T-3', 'T-4', 'r-1']);
  // A second connection of the same instance reads what the first left; it is not filled again.
  const again = await open(set.providers, 'tickets', appA);
  assert.deepEqual(ids(await again.call('list', {}, ctx())), ['T-2', 'T-3', 'T-4']);
});

test('providersFor: a collection is filled only when the store does not hold it, so a restored store is never filled twice', async () => {
  const linked = linkedOf(desk);
  const sample = { tickets: { $records: TICKETS } };
  const first = providersFor(linked, { clock: new ManualClock(), newId: counter('r'), sample });
  const tickets = await open(first.providers);
  for (const t of TICKETS) await tickets.call('delete', { id: t.id }, ctx());
  const emptied = first.records.snapshot();
  await tickets.call('create', { fields: { subject: 'Kept' } }, ctx());
  const kept = first.records.snapshot();

  // A person deleted every record: the restored store keeps the empty collection, and the sample does not fill it again.
  const store = new RecordStore({ newId: counter('s') });
  store.restore(emptied);
  const second = providersFor(linked, { clock: new ManualClock(), records: store, sample });
  assert.deepEqual(ids(await (await open(second.providers)).call('list', {}, ctx())), []);
  // A restored collection with records keeps exactly those.
  const other = new RecordStore({ newId: counter('s') });
  other.restore(kept);
  const third = providersFor(linked, { clock: new ManualClock(), records: other, sample });
  assert.deepEqual(ids(await (await open(third.providers)).call('list', {}, ctx())), ['r-1']);
  // A store that does not hold the collection is filled.
  const fresh = providersFor(linked, { clock: new ManualClock(), records: new RecordStore(), sample });
  assert.deepEqual(ids(await (await open(fresh.providers)).call('list', {}, ctx())), ['T-1', 'T-2', 'T-3', 'T-4']);
});

test('providersFor: a dotted key fills the collection of that part only, and a host collection is filled once for everyone', async () => {
  const linked = linkedOf(desk);
  const set = providersFor(linked, { clock: new ManualClock(), sample: { 'kid.log': { $records: [{ id: 'n-1', text: 'From the part' }] } } });
  const log = await open(set.providers, 'log', appA, ['kid']);
  assert.deepEqual(ids(await log.call('list', {}, ctx())), ['n-1']);
  const tickets = await open(set.providers, 'tickets', appA);
  assert.deepEqual(ids(await tickets.call('list', {}, ctx())), [], 'a capability the sample does not name starts empty');

  const shared = providersFor(linked, { clock: new ManualClock(), newId: counter('h'), sample: { tickets: { $records: TICKETS } }, recordOptions: { hostCollection: (c) => c === 'tickets' } });
  const a = await open(shared.providers, 'tickets', appA);
  await a.call('delete', { id: 'T-1' }, ctx());
  const b = await open(shared.providers, 'tickets', appB);
  assert.deepEqual(ids(await b.call('list', {}, ctx())), ['T-2', 'T-3', 'T-4'], 'the host\'s collection, filled when the first instance connected');
  assert.deepEqual(shared.records.names(), [{ owner: null, name: 'tickets' }]);
});

test('providersFor: records the store refuses fail the connection and leave nothing behind', async () => {
  const linked = linkedOf(desk);
  const records = new RecordStore({ maxRecords: 3 });
  const set = providersFor(linked, { clock: new ManualClock(), records, sample: { tickets: { $records: TICKETS } } });
  await refuses(open(set.providers), /^the records tickets starts with could not fill its collection: the collection holds the most records allowed \(3\)$/);
  assert.deepEqual(records.names(), [], 'no collection was made, so a later connection tries again');
  await refuses(open(set.providers), /could not fill its collection/);
});

test('RecordStore.seed: every record is checked before any is added', () => {
  const store = new RecordStore({ maxRecords: 3 });
  store.seed('kept', [{ id: 'a' }]);
  assert.throws(() => store.seed('kept', [{ id: 'b' }, { id: 'c' }, { id: 'd' }]), /the most records allowed \(3\)/);
  assert.throws(() => store.seed('kept', [{ id: 'e' }, { id: 'a' }]), /seeded twice/);
  assert.throws(() => store.seed('fresh', [{ id: 'x' }, 'not a record' as never]), /must be an object/);
  assert.deepEqual(store.list('kept').items.map((r) => r.id), ['a']);
  assert.equal(store.has('fresh'), false, 'a refused seed makes no collection');
  store.seed('kept', [{ id: 'b' }, { id: 'c' }]);
  assert.deepEqual(store.list('kept').items.map((r) => r.id), ['a', 'b', 'c']);
  assert.ok(store.has('kept') && !store.has('kept', appA));
});

// What a person is told

test('providersFor: a records capability filled from the sample is named as sample data, alone or beside one the host keeps', () => {
  const linked = linkedOf(desk);
  const every = providersFor(linked, { sample: { tickets: { $records: TICKETS }, archive: { $records: [] }, 'kid.log': { $records: [] } } });
  assert.equal(recordsProviderOf(every.providers).name, DEFAULT_PROVIDER_NAMES.sample);
  const some = providersFor(linked, { sample: { tickets: { $records: TICKETS } } });
  assert.equal(recordsProviderOf(some.providers).name, 'Sample data or records kept by this host');
  const none = providersFor(linked, {});
  assert.equal(recordsProviderOf(none.providers).name, DEFAULT_PROVIDER_NAMES.records);
});

test('scripted providers on their own do not answer from $records, and say why', async () => {
  const scripted = scriptedProviders(linkedOf(desk), { tickets: { $records: TICKETS } });
  assert.equal(scripted.covers('tickets'), true);
  assert.deepEqual(scripted.records('tickets'), TICKETS);
  assert.equal(scripted.records('archive'), undefined);
  const p = scripted.providerFor('org.openappdefinition.core:records')!;
  const conn = await p.connect({ collection: 'tickets' }, { app: appA, alias: 'tickets' });
  await refuses(conn.call('list', {}, ctx()), /^tickets gives the records its collection starts with, which only a records provider answers from$/);
});
