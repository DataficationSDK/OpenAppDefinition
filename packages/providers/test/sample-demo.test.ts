// What a sample document says with `$demo` and `$asOf`: what validateSample
// accepts and reports, how providersFor routes a capability given starting
// data to its contract's demonstration provider, and how a sample's dates are
// moved to today (fixed answers each time they are given, kept data once).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { ManualClock } from '@openappdefinition/runtime';
import type { CapabilityProvider } from '@openappdefinition/runtime';
import { DEMO_PROVIDER_NAME, RecordStore, SAMPLE_AS_OF, SAMPLE_DEMO, daysToMove, providersFor, validateSample } from '../src/index.ts';
import { readSampleBeside } from '../src/node.ts';
import { EXAMPLES, alice, appA, bob, ctx, exampleRegistry, readJson, refuses, repo } from './helpers.ts';

function example(name: string): { linked: Linked; sample: Record<string, unknown> } {
  const path = join(repo, `examples/${name}/${name}.oad.json`);
  const linked = check(readJson(path), exampleRegistry()).linked;
  assert.ok(linked !== undefined, `${name} does not link`);
  return { linked, sample: readSampleBeside(path) as Record<string, unknown> };
}

const of = (providers: CapabilityProvider[], contract: string): CapabilityProvider => {
  const p = providers.find((x) => x.contract === contract);
  assert.ok(p !== undefined, `no provider of ${contract}`);
  return p;
};

const SEED = {
  accounts: [{ id: 'acct-sav-01', name: 'Holiday saver', kind: 'savings', currency: 'USD', balance: 10 }],
  transactions: [{ id: 't1', accountId: 'acct-sav-01', accountKind: 'savings', date: '2026-11-10', amount: 250, currency: 'USD', description: 'Paid on 2026-11-10', pending: false }],
};

test('validateSample: the samples of every example have no problems, and the three that need it give $demo and the day of their dates', () => {
  for (const name of EXAMPLES) {
    const { linked, sample } = example(name);
    assert.deepEqual(validateSample(linked, sample), [], name);
  }
  for (const name of ['expense-agent', 'trip-savings', 'trip-planner']) {
    const { sample } = example(name);
    const alias = name === 'expense-agent' ? 'claims' : 'bank';
    assert.deepEqual(Object.keys(sample[alias] as object), [SAMPLE_DEMO], name);
    assert.equal(sample[SAMPLE_AS_OF], '2026-11-13', name);
  }
});

test('validateSample: $demo holds starting data as the demonstration provider describes it, and nothing beside it', () => {
  const { linked } = example('trip-savings');
  const problems = (sample: unknown) => validateSample(linked, sample).map((p) => `${p.path}: ${p.message}`);
  assert.deepEqual(problems({ bank: { $demo: SEED } }), []);
  assert.deepEqual(problems({ bank: { $demo: { ...SEED, accounts: [{ ...SEED.accounts[0], balance: 'some' }] } } }), ['bank.$demo.accounts.0.balance: each account gives its current balance, a number in its currency']);
  assert.deepEqual(problems({ bank: { $demo: { accounts: SEED.accounts, transactions: [{ ...SEED.transactions[0], accountId: 'elsewhere' }] } } }), ['bank.$demo.transactions.0.accountId: elsewhere is not one of the accounts']);
  assert.deepEqual(problems({ bank: { $demo: [] } }), [`bank.$demo: the starting data must be an object such as { "accounts": [ { "id": "acct-1", "name": "Savings", "kind": "savings", "currency": "USD", "balance": 0 } ] }`]);
  assert.deepEqual(problems({ bank: { $demo: SEED, listTransactions: [] } }), ['bank.listTransactions: bank gives its starting data under $demo, and the demonstration provider answers every operation, listTransactions too; remove this output']);
  // A person's own starting data is checked the same way; answers for one person beside everyone's starting data are never used.
  assert.deepEqual(problems({ bank: { $demo: SEED }, $person: { bob: { bank: { $demo: SEED } } } }), []);
  assert.deepEqual(problems({ $person: { bob: { bank: { $demo: { accounts: 'none' } } } } }), ['$person.bob.bank.$demo.accounts: accounts must be a list of 1 to 20 accounts, each with its balance']);
  assert.deepEqual(problems({ bank: { $demo: SEED }, $person: { bob: { bank: { listTransactions: [] } } } }), [
    '$person.bob.bank.listTransactions: bank gives its starting data under $demo, so the demonstration provider answers every operation and these answers are never used; give this person their own starting data under $demo instead',
  ]);
  assert.match(problems({ bank: { $start: SEED } })[0]!, /has no operation \$start; the starting data of its demonstration provider goes under \$demo/);
});

test('validateSample: $demo on a contract with no demonstration provider says what it is for and what to give instead', () => {
  const { linked } = example('trip-savings');
  assert.deepEqual(validateSample(linked, { notify: { $demo: {} } }), [
    {
      path: 'notify.$demo',
      message: '$demo exists only for the contracts the examples define (com.example.finance:accounts and com.example.expenses:claims), which have demonstration providers; notify is a capability of org.openappdefinition.core:notify, so give the outputs of its operations instead',
    },
  ]);
});

test('validateSample: $asOf is a date at the top level of the document', () => {
  const { linked } = example('trip-savings');
  const problems = (sample: unknown) => validateSample(linked, sample).map((p) => `${p.path}: ${p.message}`);
  assert.deepEqual(problems({ $asOf: '2026-11-13', bank: { $demo: SEED } }), []);
  for (const bad of ['13 November 2026', '2026-02-30', '2026-11-13T00:00:00Z', 20261113, null]) {
    assert.deepEqual(problems({ $asOf: bad }), [`$asOf: $asOf must be the day the sample's dates were written for, as a date such as "2026-11-13"`], String(bad));
  }
  assert.deepEqual(problems({ $person: { bob: { $asOf: '2026-11-13' } } }), ["$person.bob.$asOf: the day a sample's dates were written for is the whole document's: give $asOf at its top level"]);
  assert.deepEqual(problems({ $since: '2026-11-13' }), ['$since: a sample document has no section $since; answers for one person go under $person']);
});

test('providersFor: an alias given $demo is answered by the demonstration provider, kept in the record store, and the provider says what it is', async () => {
  const { linked } = example('trip-savings');
  const clock = new ManualClock('2026-11-13T12:00:00Z');
  const records = new RecordStore();
  const set = providersFor(linked, { clock, records, sample: { bank: { $demo: SEED } } });
  const bank = of(set.providers, 'com.example.finance:accounts');
  assert.equal(bank.name, DEMO_PROVIDER_NAME);
  assert.deepEqual(set.demo.map((d) => d.id), [bank.id]);
  const conn = await bank.connect({}, { app: appA, alias: 'bank' });
  assert.equal(await conn.call('getBalance', { accountId: 'acct-sav-01' }, ctx(alice)), 10);
  assert.ok(records.names().some((n) => n.name.startsWith('demo:com.example.finance:accounts:bank')), 'kept with the instance');
  assert.deepEqual(set.scripted.calls(), [], 'the scripted providers are not asked');
  // A person with their own starting data has their own bank.
  const own = providersFor(linked, { clock, sample: { bank: { $demo: SEED }, $person: { bob: { bank: { $demo: { accounts: [{ ...SEED.accounts[0], balance: 99 }] } } } } } });
  const c2 = await of(own.providers, 'com.example.finance:accounts').connect({}, { app: appA, alias: 'bank' });
  assert.equal(await c2.call('getBalance', { accountId: 'acct-sav-01' }, ctx(bob)), 99);
  assert.equal(await c2.call('getBalance', { accountId: 'acct-sav-01' }, ctx(alice)), 10);
  // Fixed answers for the contract are still answered by the scripted provider.
  const fixed = providersFor(linked, { clock, sample: { bank: { listTransactions: [] } } });
  assert.deepEqual(fixed.demo, []);
  assert.match(of(fixed.providers, 'com.example.finance:accounts').id, /\.scripted\./);
});

test('providersFor: in a part, a dotted key gives that part its own starting data', async () => {
  const { linked } = example('trip-planner');
  const set = providersFor(linked, { clock: new ManualClock('2026-11-13T12:00:00Z'), sample: { bank: { $demo: SEED }, 'savings.bank': { $demo: { accounts: [{ ...SEED.accounts[0], balance: 7 }] } } } });
  const bank = of(set.providers, 'com.example.finance:accounts');
  const root = await bank.connect({}, { app: appA, alias: 'bank', part: [] });
  const part = await bank.connect({}, { app: appA, alias: 'bank', part: ['savings'] });
  assert.equal(await root.call('getBalance', { accountId: 'acct-sav-01' }, ctx(alice)), 10);
  assert.equal(await part.call('getBalance', { accountId: 'acct-sav-01' }, ctx(alice)), 7);
});

test('scripted: an alias given $demo is not answered by the scripted provider on its own', async () => {
  const { linked } = example('trip-savings');
  const set = providersFor(linked, { sample: { bank: { $demo: SEED } } });
  const scripted = set.scripted.providerFor('com.example.finance:accounts');
  assert.ok(scripted !== undefined);
  const conn = await scripted.connect({}, { app: appA, alias: 'bank' });
  await refuses(conn.call('listAccounts', {}, ctx(alice)), /bank gives starting data under \$demo, which only a demonstration provider answers from/);
});

test('$asOf: the days to move are the whole weeks from the day the dates were written for to today, and none before it', () => {
  assert.equal(daysToMove('2026-11-13', '2026-11-13T23:59:00Z'), 0);
  assert.equal(daysToMove('2026-11-13', '2026-11-19T12:00:00Z'), 0);
  assert.equal(daysToMove('2026-11-13', '2026-11-20T00:00:00Z'), 7);
  assert.equal(daysToMove('2026-11-13', '2027-11-20T09:00:00Z'), 371);
  assert.equal(daysToMove('2026-11-13', '2026-11-01T09:00:00Z'), 0);
  assert.equal(daysToMove(undefined, '2027-11-20T09:00:00Z'), 0);
  assert.equal(daysToMove('soon', '2027-11-20T09:00:00Z'), 0);
});

test('$asOf: a fixed answer is moved by its declared type each time it is given; free text and fields not declared dates stay as written', async () => {
  const { linked } = example('trip-savings');
  const clock = new ManualClock('2027-11-20T09:00:00Z');
  const txn = { id: 't1', accountId: 'a', accountKind: 'savings', date: '2026-11-10', amount: 1, currency: 'USD', description: 'Paid on 2026-11-10', category: '2026-11-10', pending: false };
  const set = providersFor(linked, { clock, sample: { $asOf: '2026-11-13', bank: { listTransactions: [txn] } } });
  const conn = await of(set.providers, 'com.example.finance:accounts').connect({}, { app: appA, alias: 'bank' });
  const read = async () => ((await conn.call('listTransactions', {}, ctx(alice))) as (typeof txn)[])[0]!;
  assert.deepEqual(await read(), { ...txn, date: '2027-11-16' });
  clock.advance(7 * 86_400_000);
  assert.equal((await read()).date, '2027-11-23', 'moved again a week later');
  // Without $asOf nothing moves.
  const plain = providersFor(linked, { clock, sample: { bank: { listTransactions: [txn] } } });
  const c2 = await of(plain.providers, 'com.example.finance:accounts').connect({}, { app: appA, alias: 'bank' });
  assert.equal(((await c2.call('listTransactions', {}, ctx(alice))) as (typeof txn)[])[0]!.date, '2026-11-10');
});

test('$asOf: the records of $records are moved once, when the collection is filled, by the record type the definition reads them as', async () => {
  const { linked, sample } = example('support-dashboard');
  const clock = new ManualClock('2027-11-20T09:00:00Z');
  const records = new RecordStore();
  const given = (sample['helpdesk'] as { $records: Record<string, unknown>[] }).$records;
  const subject: Record<string, unknown> = { ...given[0]!, subject: 'Order stuck since 2026-10-22' };
  const set = providersFor(linked, { clock, records, sample: { ...sample, helpdesk: { $records: [subject, ...given.slice(1)] } } });
  const conn = await of(set.providers, 'org.openappdefinition.core:records').connect({ collection: 'support-tickets' }, { app: appA, alias: 'helpdesk' });
  const first = async () => ((await conn.call('get', { id: subject['id'] }, ctx(alice))) as Record<string, unknown>);
  assert.deepEqual(await first(), { ...subject, createdAt: '2027-10-28T09:40:00Z', updatedAt: '2027-11-16T16:05:00Z' }, 'Ticket declares both date-times; the subject is free text');
  clock.advance(30 * 86_400_000);
  assert.equal((await first())['createdAt'], '2027-10-28T09:40:00Z', 'kept records are not moved again');
});

test('providersFor: no app may name the collections the demonstration providers keep their data in; any other name works as before', async () => {
  const { linked } = example('support-dashboard');
  const set = providersFor(linked, { clock: new ManualClock('2026-11-13T12:00:00Z'), sample: {}, recordOptions: { allowCollection: (name) => name !== 'not-allowed' } });
  const records = of(set.providers, 'org.openappdefinition.core:records');
  assert.throws(
    () => records.connect({ collection: 'demo:com.example.finance:accounts:bank' }, { app: appA, alias: 'helpdesk' }),
    /collection names that start with "demo:" are kept for the data of the demonstration providers; choose another name/,
  );
  // With a sample, through the provider that serves the sample's records too.
  const sampled = providersFor(linked, { sample: { helpdesk: { $records: [] } } });
  assert.throws(() => of(sampled.providers, 'org.openappdefinition.core:records').connect({ collection: 'demo:x' }, { app: appA, alias: 'helpdesk' }), /kept for the data of the demonstration providers/);
  const plain = await records.connect({ collection: 'tickets' }, { app: appA, alias: 'helpdesk' });
  assert.deepEqual(await plain.call('count', {}, ctx(alice)), { count: 0 });
  // The host's own rule is still asked for every other name.
  assert.throws(() => records.connect({ collection: 'not-allowed' }, { app: appA, alias: 'helpdesk' }), /may not use that collection/);
});
