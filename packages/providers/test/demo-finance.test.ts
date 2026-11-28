// The demonstration bank, for `com.example.finance:accounts`: every operation
// with every input, its bounds, what it refuses, booking a transaction later
// on a manual clock, a person's own data, and keeping its data across a
// restart of the host.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Catalog } from '@openappdefinition/core';
import { ManualClock } from '@openappdefinition/runtime';
import type { EventContext } from '@openappdefinition/runtime';
import { FINANCE_DEMO, FINANCE_LIMITS, MAX_SEED_BYTES, RecordStore, financeDemoProvider } from '../src/index.ts';
import type { DemoOptions } from '../src/index.ts';
import { alice, appA, appB, bob, ctx, readJson, refuses, repo, ticks } from './helpers.ts';

const catalog = readJson(join(repo, 'examples/catalogs/com.example.finance.oadcatalog.json')) as Catalog;

const START = '2026-11-13T12:00:00Z';

function txn(id: string, date: string, amount: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, accountId: 'sav', accountKind: 'savings', date, amount, currency: 'USD', description: `Transaction ${id}`, pending: false, ...more };
}

const SEED = {
  accounts: [
    { id: 'sav', name: 'Holiday saver', kind: 'savings', currency: 'USD', mask: '4821', balance: 500 },
    { id: 'chk', name: 'Everyday', kind: 'checking', currency: 'USD', balance: 1200.5 },
  ],
  transactions: [
    txn('t5', '2026-11-10', 250, { pending: true }),
    txn('t4', '2026-11-06', -40),
    txn('t3', '2026-11-06', 24.05),
    txn('c2', '2026-11-05', -12.5, { accountId: 'chk', accountKind: 'checking' }),
    txn('t2', '2026-11-01', 250),
    txn('c1', '2026-10-30', 900, { accountId: 'chk', accountKind: 'checking' }),
    txn('t1', '2026-10-20', 60),
  ],
  later: [
    { after: 'PT1M', transaction: { id: 't6', accountId: 'sav', accountKind: 'savings', amount: 40, currency: 'USD', description: 'Transfer from checking', pending: false } },
    { after: 'P1D', transaction: { id: 'c3', accountId: 'chk', accountKind: 'checking', amount: -75, currency: 'USD', description: 'Groceries', pending: false } },
  ],
};

function bank(options: Partial<DemoOptions> = {}) {
  const clock = options.clock instanceof ManualClock ? options.clock : new ManualClock(START);
  const store = options.store ?? new RecordStore();
  const provider = financeDemoProvider({ catalog, seed: SEED, clock, store, ...options });
  return { provider, clock, store, conn: provider.connect({}, { app: appA, alias: 'bank' }) };
}

const ids = (list: unknown): string[] => (list as { id: string }[]).map((t) => t.id);

test('demo bank: listAccounts gives the accounts as the contract has them, without their balances', async () => {
  const { conn } = bank();
  assert.deepEqual(await conn.call('listAccounts', {}, ctx(alice)), [
    { id: 'sav', name: 'Holiday saver', kind: 'savings', currency: 'USD', mask: '4821' },
    { id: 'chk', name: 'Everyday', kind: 'checking', currency: 'USD' },
  ]);
});

test('demo bank: listTransactions honours the kind of account, the direction, since, until and limit, newest first', async () => {
  const { conn } = bank();
  const list = (input: Record<string, unknown>) => conn.call('listTransactions', input, ctx(alice)).then(ids);
  // Everything, newest first; of two on one day, the one listed first in the starting data is the newer.
  assert.deepEqual(await list({}), ['t5', 't4', 't3', 'c2', 't2', 'c1', 't1']);
  assert.deepEqual(await list({ accountKind: 'savings' }), ['t5', 't4', 't3', 't2', 't1']);
  assert.deepEqual(await list({ accountKind: 'checking' }), ['c2', 'c1']);
  assert.deepEqual(await list({ accountKind: 'credit' }), []);
  assert.deepEqual(await list({ accountKind: 'any' }), ['t5', 't4', 't3', 'c2', 't2', 'c1', 't1']);
  // The direction is the sign of the amount: in is money arriving, out is money leaving.
  assert.deepEqual(await list({ direction: 'in' }), ['t5', 't3', 't2', 'c1', 't1']);
  assert.deepEqual(await list({ direction: 'out' }), ['t4', 'c2']);
  assert.deepEqual(await list({ direction: 'any', accountKind: 'savings' }), ['t5', 't4', 't3', 't2', 't1']);
  // since and until are booking dates, both included.
  assert.deepEqual(await list({ since: '2026-11-06' }), ['t5', 't4', 't3']);
  assert.deepEqual(await list({ until: '2026-11-01' }), ['t2', 'c1', 't1']);
  assert.deepEqual(await list({ since: '2026-11-01', until: '2026-11-06' }), ['t4', 't3', 'c2', 't2']);
  assert.deepEqual(await list({ since: '2026-11-07', until: '2026-11-06' }), []);
  assert.deepEqual(await list({ limit: 2 }), ['t5', 't4']);
  assert.deepEqual(await list({ accountKind: 'savings', direction: 'in', since: '2026-11-01', limit: 2 }), ['t5', 't3']);
  // A transaction is returned whole, as the starting data gave it.
  assert.deepEqual((await conn.call('listTransactions', { limit: 1 }, ctx(alice)) as unknown[])[0], SEED.transactions[0]);
});

test('demo bank: getBalance answers for the account asked, and an account that is not there is refused', async () => {
  const { conn } = bank();
  assert.equal(await conn.call('getBalance', { accountId: 'sav' }, ctx(alice)), 500);
  assert.equal(await conn.call('getBalance', { accountId: 'chk' }, ctx(alice)), 1200.5);
  await refuses(conn.call('getBalance', { accountId: 'nope' }, ctx(alice)), /no account "nope"; listAccounts gives the ids/);
});

test('demo bank: an input the contract does not allow is refused before anything is read', async () => {
  const { conn } = bank();
  await refuses(conn.call('listTransactions', { accountKind: 'pension' }, ctx(alice)), /accountKind/);
  await refuses(conn.call('listTransactions', { direction: 'sideways' }, ctx(alice)), /direction/);
  await refuses(conn.call('listTransactions', { since: 'last week' }, ctx(alice)), /since/);
  await refuses(conn.call('listTransactions', { until: 20261101 }, ctx(alice)), /until/);
  await refuses(conn.call('listTransactions', { limit: 0 }, ctx(alice)), /limit/);
  await refuses(conn.call('listTransactions', { limit: 1001 }, ctx(alice)), /limit/);
  await refuses(conn.call('listTransactions', { limit: 2.5 }, ctx(alice)), /limit/);
  await refuses(conn.call('listTransactions', { payee: 'x' }, ctx(alice)), /takes no input "payee"/);
  await refuses(conn.call('listTransactions', 'all', ctx(alice)), /must be an object/);
  await refuses(conn.call('getBalance', {}, ctx(alice)), /getBalance needs accountId/);
  await refuses(conn.call('getBalance', { accountId: 7 }, ctx(alice)), /accountId/);
  await refuses(conn.call('moveMoney', {}, ctx(alice)), /has no operation "moveMoney"/);
});

test('demo bank: a transaction to book later is booked after its delay on the clock, on that day, with the event the contract has', async () => {
  const { conn, clock } = bank();
  const heard: { payload: unknown; about?: EventContext }[] = [];
  conn.subscribe!('transactionPosted', (payload, about) => heard.push({ payload, ...(about === undefined ? {} : { about }) }));
  const savings = (input: Record<string, unknown> = {}) => conn.call('listTransactions', { accountKind: 'savings', ...input }, ctx(alice)).then(ids);
  assert.deepEqual(await savings({ since: '2026-11-13' }), [], 'nothing booked from today yet');
  clock.advance(59_000);
  await ticks();
  assert.equal(heard.length, 0, 'not before its delay');
  clock.advance(1_000);
  await ticks();
  const booked = { id: 't6', accountId: 'sav', accountKind: 'savings', amount: 40, currency: 'USD', description: 'Transfer from checking', pending: false, date: '2026-11-13' };
  assert.deepEqual(heard, [{ payload: { transaction: booked, accountKind: 'savings', direction: 'in' } }]);
  assert.deepEqual(await savings({ since: '2026-11-13' }), ['t6']);
  assert.deepEqual(await savings(), ['t6', 't5', 't4', 't3', 't2', 't1'], 'the newest first');
  assert.equal(await conn.call('getBalance', { accountId: 'sav' }, ctx(alice)), 540, 'the balance holds it');
  // Money leaving is posted as out, a day later.
  clock.advance(86_400_000);
  await ticks();
  assert.equal(heard.length, 2);
  assert.deepEqual(heard[1]!.payload, {
    transaction: { id: 'c3', accountId: 'chk', accountKind: 'checking', amount: -75, currency: 'USD', description: 'Groceries', pending: false, date: '2026-11-14' },
    accountKind: 'checking',
    direction: 'out',
  });
  assert.equal(await conn.call('getBalance', { accountId: 'chk' }, ctx(alice)), 1125.5);
  // Nothing more is waiting, and a listener that unsubscribed hears nothing.
  clock.advance(30 * 86_400_000);
  await ticks();
  assert.equal(heard.length, 2);
});

test('demo bank: what it keeps survives a restart of the host, and what fell due meanwhile is booked when it connects again', async () => {
  const first = bank();
  assert.equal(await first.conn.call('getBalance', { accountId: 'sav' }, ctx(alice)), 500);
  const kept = JSON.parse(JSON.stringify(first.store.snapshot()));
  first.conn.dispose!();
  // A day later, a new host from the kept records, with starting data that is no longer the same.
  const clock = new ManualClock('2026-11-14T13:00:00Z');
  const store = new RecordStore();
  store.restore(kept);
  const second = bank({ clock, store, seed: { ...SEED, transactions: [] } });
  assert.deepEqual(ids(await second.conn.call('listTransactions', { accountKind: 'savings', limit: 3 }, ctx(alice))), ['t6', 't5', 't4'], 'kept, not filled again, and t6 booked while the host was stopped');
  assert.equal(await second.conn.call('getBalance', { accountId: 'chk' }, ctx(alice)), 1125.5);
  // Another instance starts from the starting data of its own.
  const other = second.provider.connect({}, { app: appB, alias: 'bank' });
  assert.deepEqual(ids(await other.call('listTransactions', {}, ctx(alice))), []);
});

test('demo bank: a person given their own starting data has their own bank; everyone else shares the one for everyone', async () => {
  const own = { accounts: [{ id: 'b-sav', name: 'Bob saves', kind: 'savings', currency: 'USD', balance: 10 }], later: [{ after: 'PT5M', transaction: { id: 'b1', accountId: 'b-sav', accountKind: 'savings', amount: 5, currency: 'USD', description: 'Coins', pending: false } }] };
  const { conn, clock } = bank({ people: { bob: own } });
  const heard: (EventContext | undefined)[] = [];
  conn.subscribe!('transactionPosted', (_p, about) => heard.push(about));
  assert.deepEqual(ids(await conn.call('listAccounts', {}, ctx(bob))), ['b-sav']);
  assert.deepEqual(ids(await conn.call('listAccounts', {}, ctx(alice))), ['sav', 'chk']);
  assert.deepEqual(ids(await conn.call('listTransactions', {}, ctx(bob))), []);
  await refuses(conn.call('getBalance', { accountId: 'sav' }, ctx(bob)), /no account "sav"/);
  clock.advance(5 * 60_000);
  await ticks();
  assert.deepEqual(ids(await conn.call('listTransactions', {}, ctx(bob))), ['b1']);
  assert.equal(await conn.call('getBalance', { accountId: 'b-sav' }, ctx(bob)), 15);
  assert.equal(ids(await conn.call('listTransactions', {}, ctx(alice))).includes('b1'), false, "Bob's deposit is his alone");
  assert.deepEqual(heard, [undefined, { person: { id: 'bob' } }], "everyone's deposit concerns nobody in particular; Bob's concerns Bob");
  // With no starting data for everyone, a person without their own has none.
  const onlyBob = financeDemoProvider({ catalog, people: { bob: own }, clock: new ManualClock(START) }).connect({}, { app: appA, alias: 'bank' });
  await refuses(onlyBob.call('listAccounts', {}, ctx(alice)), /no starting data for bank for alice; give it under \$demo/);
});

test('demo bank: the dates of its starting data move to today by whole weeks when it is first kept, and only then', async () => {
  const clock = new ManualClock('2027-11-20T09:00:00Z');
  const { conn } = bank({ clock, asOf: '2026-11-13' });
  // 372 days later: 53 whole weeks, 371 days, so each date keeps its weekday.
  const list = (await conn.call('listTransactions', { accountKind: 'savings', limit: 2 }, ctx(alice))) as { id: string; date: string }[];
  assert.deepEqual(list.map((t) => [t.id, t.date]), [['t5', '2027-11-16'], ['t4', '2027-11-12']]);
  clock.advance(7 * 86_400_000);
  const again = (await conn.call('listTransactions', { accountKind: 'savings', limit: 1 }, ctx(alice))) as { id: string; date: string }[];
  assert.deepEqual([again[0]!.id, again[0]!.date], ['t6', '2027-11-20'], 'a transaction booked later is booked on its own day');
  const older = (await conn.call('listTransactions', { accountKind: 'savings', until: '2027-11-19', limit: 1 }, ctx(alice))) as { id: string; date: string }[];
  assert.deepEqual([older[0]!.id, older[0]!.date], ['t5', '2027-11-16'], 'kept data is not moved again a week later');
  // A clock before the day the data was written for moves nothing.
  const early = bank({ clock: new ManualClock('2026-11-01T09:00:00Z'), asOf: '2026-11-13' });
  assert.equal(((await early.conn.call('listTransactions', { limit: 1 }, ctx(alice))) as { date: string }[])[0]!.date, '2026-11-10');
});

test('demo bank: the bounds of its starting data, each refused with what to do, and the connection fails on data it refuses', () => {
  const problems = (seed: unknown) => FINANCE_DEMO.seedProblems(seed, catalog).map((p) => `${p.at}: ${p.message}`);
  assert.deepEqual(problems(SEED), []);
  assert.match(problems([])[0]!, /must be an object such as/);
  assert.match(problems({})[0]!, /needs accounts/);
  assert.match(problems({ accounts: [], other: 1 }).join('\n'), /holds only accounts, transactions, later; remove other/);
  const account = (i: number) => ({ id: `a${i}`, name: `A ${i}`, kind: 'savings', currency: 'USD', balance: 0 });
  assert.match(problems({ accounts: Array.from({ length: FINANCE_LIMITS.accounts + 1 }, (_, i) => account(i)) })[0]!, /at most 20 accounts, and this one has 21; give fewer/);
  assert.match(problems({ accounts: [{ ...account(1), balance: 'lots' }] })[0]!, /^accounts\.0\.balance: each account gives its current balance/);
  assert.match(problems({ accounts: [{ ...account(1), kind: 'jar' }] })[0]!, /^accounts\.0\.kind:/);
  assert.match(problems({ accounts: [account(1), account(1)] })[0]!, /^accounts\.1\.id: the id "a1" is the id of accounts\.0 already/);
  const many = Array.from({ length: FINANCE_LIMITS.transactions + 1 }, (_, i) => txn(`x${i}`, '2026-01-01', 1));
  assert.match(problems({ accounts: SEED.accounts, transactions: many })[0]!, /at most 2000 transactions, and this one has 2001/);
  assert.match(problems({ accounts: SEED.accounts, transactions: [txn('x', '2026-01-01', 1, { accountId: 'gone' })] })[0]!, /^transactions\.0\.accountId: gone is not one of the accounts/);
  assert.match(problems({ accounts: SEED.accounts, transactions: [txn('x', '2026-01-01', 1, { accountKind: 'checking' })] })[0]!, /^transactions\.0\.accountKind: the account sav is a savings account/);
  assert.match(problems({ accounts: SEED.accounts, transactions: [txn('x', 'soon', 1)] })[0]!, /^transactions\.0\.date:/);
  const later = (after: unknown, more: Record<string, unknown> = {}) => ({ after, transaction: { id: 'l', accountId: 'sav', accountKind: 'savings', amount: 1, currency: 'USD', description: 'L', pending: false, ...more } });
  assert.match(problems({ accounts: SEED.accounts, later: [later('soon')] })[0]!, /^later\.0\.after: a delay is an ISO 8601 duration/);
  assert.match(problems({ accounts: SEED.accounts, later: [later('P2Y')] })[0]!, /^later\.0\.after: a delay is at most a year/);
  assert.match(problems({ accounts: SEED.accounts, later: [later('PT1M', { date: '2026-01-01' })] })[0]!, /^later\.0\.transaction\.date: .*remove date/);
  assert.match(problems({ accounts: SEED.accounts, later: Array.from({ length: FINANCE_LIMITS.later + 1 }, () => later('PT1M')) })[0]!, /at most 100 transactions/);
  assert.match(problems({ accounts: SEED.accounts, transactions: [txn('l', '2026-01-01', 1)], later: [later('PT1M')] })[0]!, /^later\.0\.id: the id "l" is the id of transactions\.0 already/);
  const big = { accounts: SEED.accounts, transactions: Array.from({ length: 1500 }, (_, i) => txn(`x${i}`, '2026-01-01', 1, { description: 'x'.repeat(300) })) };
  assert.match(problems(big)[0]!, new RegExp(`at most ${MAX_SEED_BYTES} bytes as JSON`));
  const refused = financeDemoProvider({ catalog, seed: { accounts: [] }, clock: new ManualClock(START) });
  assert.throws(() => refused.connect({}, { app: appA, alias: 'bank' }), /the starting data of bank cannot be used: accounts: accounts must be a list of 1 to 20 accounts/);
});

test('demo bank: it is made only for the catalog of its contract', () => {
  assert.throws(() => financeDemoProvider({ catalog: readJson(join(repo, 'examples/catalogs/com.example.expenses.oadcatalog.json')) as Catalog, seed: SEED }), /not the one of com\.example\.finance:accounts/);
});

test('demo bank: a transaction booked later is dated the day it is booked where the person is, in the time zone given', async () => {
  // 12:01 UTC on 13 November is already 14 November in Auckland, and still 13 November in Los Angeles.
  for (const [timeZone, day] of [['Pacific/Auckland', '2026-11-14'], ['America/Los_Angeles', '2026-11-13'], ['UTC', '2026-11-13']] as const) {
    const { conn, clock } = bank({ timeZone });
    clock.advance(60_000);
    const booked = (await conn.call('listTransactions', { limit: 1 }, ctx(alice))) as { id: string; date: string }[];
    assert.deepEqual([booked[0]!.id, booked[0]!.date], ['t6', day], timeZone);
  }
});
