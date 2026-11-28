// The demonstration expense system, for `com.example.expenses:claims`: the
// policy, filing claims (each its own, kept, listed with the earlier ones),
// `since`, review on a manual clock with the contract's event, its bounds,
// what it refuses, a person's own data, and keeping across a restart.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Catalog } from '@openappdefinition/core';
import { ManualClock } from '@openappdefinition/runtime';
import type { EventContext } from '@openappdefinition/runtime';
import { EXPENSES_DEMO, EXPENSES_LIMITS, RecordStore, expensesDemoProvider } from '../src/index.ts';
import type { DemoOptions } from '../src/index.ts';
import { agentFor, alice, appA, bob, ctx, readJson, refuses, repo, ticks } from './helpers.ts';

const catalog = readJson(join(repo, 'examples/catalogs/com.example.expenses.oadcatalog.json')) as Catalog;

const START = '2026-11-13T12:00:00Z';

const POLICY = { version: '2026.10', currency: 'USD', submitBy: 5, limits: [{ category: 'meals', perItem: 60 }] };

function claim(id: string, status: string, submittedAt: string, total: number, references: string[], more: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, status, submittedAt, total, currency: 'USD', references, ...more };
}

const SEED = {
  policy: POLICY,
  claims: [
    claim('CLM-20431', 'paid', '2026-10-03T16:12:40Z', 412.8, ['R-1', 'R-2']),
    claim('CLM-20577', 'submitted', '2026-11-04T09:30:11Z', 186.45, ['R-3']),
    claim('CLM-20498', 'rejected', '2026-10-20T13:02:55Z', 129, ['R-4'], { note: 'Not reimbursable.' }),
  ],
  review: [
    { after: 'PT1M', status: 'approved' },
    { after: 'PT2M', status: 'paid' },
  ],
};

function line(reference: string, amount: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return { reference, merchant: `Merchant ${reference}`, date: '2026-11-12', amount, currency: 'USD', category: 'meals', ...more };
}

function expenses(options: Partial<DemoOptions> = {}) {
  const clock = options.clock instanceof ManualClock ? options.clock : new ManualClock(START);
  const store = options.store ?? new RecordStore();
  const provider = expensesDemoProvider({ catalog, seed: SEED, clock, store, ...options });
  return { provider, clock, store, conn: provider.connect({}, { app: appA, alias: 'claims' }) };
}

const file = (conn: { call(op: string, input: unknown, ctx: unknown): Promise<unknown> }, lines: unknown[], c = ctx(alice)) =>
  conn.call('submitClaim', { purpose: 'Customer visit', policyVersion: '2026.10', lines }, c) as Promise<Record<string, unknown>>;
const ids = (list: unknown): string[] => (list as { id: string }[]).map((c) => c.id);

test('demo expenses: getPolicy gives the policy as given', async () => {
  const { conn } = expenses();
  assert.deepEqual(await conn.call('getPolicy', {}, ctx(alice)), POLICY);
});

test('demo expenses: two claims filed with different lines are each a claim of their own, kept and listed with the earlier ones, newest first', async () => {
  const { conn, clock } = expenses();
  assert.deepEqual(ids(await conn.call('listClaims', {}, ctx(alice))), ['CLM-20577', 'CLM-20498', 'CLM-20431']);
  const first = await file(conn, [line('taxi', 23.4, { category: 'groundTransport' }), line('dinner', 41.25)]);
  assert.deepEqual(first, { id: 'CLM-20578', status: 'submitted', submittedAt: START, total: 64.65, currency: 'USD', references: ['taxi', 'dinner'] });
  clock.advance(30_000);
  const second = await file(conn, [line('hotel', 189.99, { category: 'lodging' })]);
  assert.deepEqual(second, { id: 'CLM-20579', status: 'submitted', submittedAt: '2026-11-13T12:00:30Z', total: 189.99, currency: 'USD', references: ['hotel'] });
  const listed = (await conn.call('listClaims', {}, ctx(alice))) as Record<string, unknown>[];
  assert.deepEqual(ids(listed), ['CLM-20579', 'CLM-20578', 'CLM-20577', 'CLM-20498', 'CLM-20431']);
  assert.deepEqual(listed[1], first, 'as filed');
  // since is a date: claims filed on or after it.
  assert.deepEqual(ids(await conn.call('listClaims', { since: '2026-11-04' }, ctx(alice))), ['CLM-20579', 'CLM-20578', 'CLM-20577']);
  assert.deepEqual(ids(await conn.call('listClaims', { since: '2026-11-05' }, ctx(alice))), ['CLM-20579', 'CLM-20578']);
  assert.deepEqual(ids(await conn.call('listClaims', { since: '2026-11-14' }, ctx(alice))), []);
  assert.deepEqual(ids(await conn.call('listClaims', { since: '2026-10-01' }, ctx(alice))).length, 5);
});

test('demo expenses: a filed claim moves through review after the delays given, raising claimUpdated each time, on the clock', async () => {
  const { conn, clock } = expenses();
  const heard: { payload: unknown; about?: EventContext }[] = [];
  conn.subscribe!('claimUpdated', (payload, about) => heard.push({ payload, ...(about === undefined ? {} : { about }) }));
  const filed = await file(conn, [line('dinner', 41.25)], ctx(agentFor(alice)));
  clock.advance(59_999);
  await ticks();
  assert.equal(heard.length, 0);
  clock.advance(1);
  await ticks();
  assert.deepEqual(heard, [{ payload: { claim: { ...filed, status: 'approved' } }, about: { person: { id: 'alice' } } }], 'for the person it was filed for');
  clock.advance(60_000);
  await ticks();
  assert.deepEqual(heard.map((h) => (h.payload as { claim: { status: string } }).claim.status), ['approved', 'paid']);
  assert.deepEqual(((await conn.call('listClaims', {}, ctx(alice))) as Record<string, unknown>[])[0], { ...filed, status: 'paid' });
  // Paid is settled: nothing more happens to it, and the claims filed before move only as they were given.
  clock.advance(30 * 86_400_000);
  await ticks();
  assert.equal(heard.length, 2);
  assert.equal(((await conn.call('listClaims', {}, ctx(alice))) as { status: string }[]).find((c) => (c as unknown as { id: string }).id === 'CLM-20577')!.status, 'submitted');
});

test('demo expenses: a review that rejects gives the claim the note given', async () => {
  const { conn, clock } = expenses({ seed: { policy: POLICY, review: [{ after: 'PT1H', status: 'rejected', note: 'Personal equipment.' }] } });
  const filed = await file(conn, [line('headphones', 45, { category: 'supplies' })]);
  assert.equal(filed['id'], 'claim-1', 'with no claims before, ids start from one');
  clock.advance(3_600_000);
  assert.deepEqual(((await conn.call('listClaims', {}, ctx(alice))) as Record<string, unknown>[])[0], { ...filed, status: 'rejected', note: 'Personal equipment.' });
  // Without review, a filed claim stays submitted.
  const still = expenses({ seed: { policy: POLICY } });
  await file(still.conn, [line('x', 1)]);
  still.clock.advance(400 * 86_400_000);
  assert.deepEqual(((await still.conn.call('listClaims', {}, ctx(alice))) as { status: string }[]).map((c) => c.status), ['submitted']);
});

test('demo expenses: filing is refused for input the contract does not allow and beyond its bounds, each with what to do', async () => {
  const { conn } = expenses();
  await refuses(conn.call('submitClaim', { purpose: 'x', policyVersion: '2026.10' }, ctx(alice)), /submitClaim needs lines/);
  await refuses(conn.call('submitClaim', { purpose: 'x', policyVersion: '2026.10', lines: [] }, ctx(alice)), /a claim needs at least one line/);
  await refuses(file(conn, [{ reference: 'r', amount: 3 }]), /lines/);
  await refuses(file(conn, [line('r', -3)]), /lines/);
  await refuses(file(conn, [line('r', 3, { category: 'gifts' })]), /lines/);
  await refuses(file(conn, [line('r', 3, { tip: 1 })]), /lines/);
  await refuses(conn.call('submitClaim', { purpose: 7, policyVersion: '2026.10', lines: [line('r', 1)] }, ctx(alice)), /purpose/);
  await refuses(conn.call('submitClaim', { purpose: 'x', policyVersion: '2026.10', lines: [line('r', 1)], urgent: true }, ctx(alice)), /takes no input "urgent"/);
  await refuses(file(conn, [line('r', 3, { currency: 'EUR' })]), /every line of a claim is in the policy currency, USD; r is in EUR/);
  await refuses(file(conn, Array.from({ length: EXPENSES_LIMITS.lines + 1 }, (_, i) => line(`r${i}`, 1))), /at most 100 lines; file the rest as another claim/);
  await refuses(file(conn, [line('r', 1, { justification: 'x'.repeat(EXPENSES_LIMITS.claimBytes) })]), /at most 65536 bytes as JSON, and this one takes \d+; file fewer lines or shorter text/);
  await refuses(conn.call('listClaims', { since: 'yesterday' }, ctx(alice)), /since/);
  assert.deepEqual(ids(await conn.call('listClaims', {}, ctx(alice))), ['CLM-20577', 'CLM-20498', 'CLM-20431'], 'nothing refused was kept');
  // At most so many claims are filed.
  const full = expenses({ seed: { policy: POLICY } });
  for (let i = 0; i < EXPENSES_LIMITS.filedClaims; i++) await file(full.conn, [line(`r${i}`, 1)]);
  await refuses(file(full.conn, [line('one more', 1)]), /keeps at most 200 filed claims, and holds that many; start the app again from its sample to file more/);
});

test('demo expenses: a filing retried with the same once key is filed once', async () => {
  const { conn } = expenses();
  const c = { ...ctx(alice), once: 'k-1' };
  const a = await file(conn, [line('dinner', 41.25)], c);
  const b = await file(conn, [line('dinner', 41.25)], c);
  assert.deepEqual(b, a);
  assert.equal(ids(await conn.call('listClaims', {}, ctx(alice))).length, 4);
});

test('demo expenses: claims filed survive a restart of the host, and review that fell due meanwhile has happened', async () => {
  const first = expenses();
  const filed = await file(first.conn, [line('dinner', 41.25)]);
  const kept = JSON.parse(JSON.stringify(first.store.snapshot()));
  first.conn.dispose!();
  const store = new RecordStore();
  store.restore(kept);
  const second = expenses({ clock: new ManualClock('2026-11-13T13:00:00Z'), store, seed: { policy: { ...POLICY, version: 'other' } } });
  const listed = (await second.conn.call('listClaims', {}, ctx(alice))) as Record<string, unknown>[];
  assert.deepEqual(listed[0], { ...filed, status: 'paid' });
  assert.equal(listed.length, 4, 'not filled again');
  assert.equal(((await second.conn.call('getPolicy', {}, ctx(alice))) as { version: string }).version, '2026.10');
  assert.equal((await file(second.conn, [line('lunch', 12)]))['id'], 'CLM-20579', 'ids go on from the kept ones');
});

test("demo expenses: a person given their own starting data files into their own claims; everyone else shares everyone's", async () => {
  const { conn } = expenses({ people: { bob: { policy: { ...POLICY, version: 'bob-1' }, claims: [claim('B-7', 'paid', '2026-11-01T10:00:00Z', 5, ['b'])] } } });
  assert.equal(((await conn.call('getPolicy', {}, ctx(bob))) as { version: string }).version, 'bob-1');
  const bobs = await file(conn, [line('coffee', 4.5)], ctx(bob));
  assert.equal(bobs['id'], 'B-8');
  assert.deepEqual(ids(await conn.call('listClaims', {}, ctx(bob))), ['B-8', 'B-7']);
  assert.deepEqual(ids(await conn.call('listClaims', {}, ctx(alice))), ['CLM-20577', 'CLM-20498', 'CLM-20431']);
});

test('demo expenses: the dates of claims filed before move to today by whole weeks when first kept', async () => {
  const { conn } = expenses({ clock: new ManualClock('2027-11-20T09:00:00Z'), asOf: '2026-11-13' });
  const listed = (await conn.call('listClaims', { since: '2027-05-24' }, ctx(alice))) as { id: string; submittedAt: string }[];
  // 53 whole weeks: the claim of 4 November 2026 was filed on 10 November 2027, the same weekday.
  assert.deepEqual(listed.map((c) => [c.id, c.submittedAt]), [['CLM-20577', '2027-11-10T09:30:11Z'], ['CLM-20498', '2027-10-26T13:02:55Z'], ['CLM-20431', '2027-10-09T16:12:40Z']]);
});

test('demo expenses: the bounds and shape of its starting data', () => {
  const problems = (seed: unknown) => EXPENSES_DEMO.seedProblems(seed, catalog).map((p) => `${p.at}: ${p.message}`);
  assert.deepEqual(problems(SEED), []);
  assert.match(problems({})[0]!, /needs policy/);
  assert.match(problems({ policy: { version: '1' } })[0]!, /^policy: /);
  assert.match(problems({ policy: POLICY, extra: 1 })[0]!, /holds only policy, claims, review; remove extra/);
  assert.match(problems({ policy: POLICY, claims: [claim('A', 'lost', '2026-01-01T00:00:00Z', 1, [])] })[0]!, /^claims\.0\.status:/);
  assert.match(problems({ policy: POLICY, claims: [claim('A', 'paid', '2026-01-01T00:00:00Z', 1, []), claim('A', 'paid', '2026-01-01T00:00:00Z', 1, [])] })[0]!, /^claims\.1\.id: the id "A" is the id of claims\.0 already/);
  assert.match(problems({ policy: POLICY, claims: [claim('A', 'paid', '2026-01-01T00:00:00Z', 1, [], { currency: 'EUR' })] })[0]!, /^claims\.0\.currency: a claim's total is in the policy currency, USD/);
  assert.match(problems({ policy: POLICY, claims: Array.from({ length: EXPENSES_LIMITS.seedClaims + 1 }, (_, i) => claim(`C${i}`, 'paid', '2026-01-01T00:00:00Z', 1, [])) })[0]!, /at most 500 claims, and this one has 501/);
  const review = (steps: unknown) => problems({ policy: POLICY, review: steps });
  assert.match(review('soon')[0]!, /review must be a list of steps/);
  assert.match(review([{ after: 'PT1M', status: 'lost' }])[0]!, /^review\.0\.status: a step of review moves a claim to approved, rejected or paid/);
  assert.match(review([{ after: 'PT2M', status: 'approved' }, { after: 'PT1M', status: 'paid' }])[0]!, /^review\.1\.after: each step of review comes later/);
  assert.match(review([{ after: 'PT1M', status: 'paid' }, { after: 'PT2M', status: 'rejected' }])[0]!, /^review\.1\.status: a claim rejected or paid is settled/);
  assert.match(review([{ after: 'P2Y', status: 'paid' }])[0]!, /^review\.0\.after: a delay is at most a year/);
  assert.match(review([{ after: 'PT1M', status: 'paid', when: 1 }])[0]!, /^review\.0\.when: a step of review holds only after, status and note/);
  assert.match(review([1, 2, 3, 4])[0]!, /at most 3 steps/);
});

/** A record store that runs `during` once, in the middle of the next read of a record by this id, and can refuse the next writes of claims. */
class TestStore extends RecordStore {
  during: { id: string; run: () => void } | undefined;
  refuseClaims = 0;
  override get(collection: string, id: string, owner: Parameters<RecordStore['get']>[2] = null): ReturnType<RecordStore['get']> {
    const found = super.get(collection, id, owner);
    const d = this.during;
    if (d !== undefined && d.id === id) {
      this.during = undefined;
      d.run();
    }
    return found;
  }
  override update(collection: string, id: string, fields: unknown, owner: Parameters<RecordStore['update']>[3] = null, about?: Parameters<RecordStore['update']>[4]): ReturnType<RecordStore['update']> {
    if (this.refuseClaims > 0 && id.startsWith('claim:')) {
      this.refuseClaims--;
      throw new Error('the store is full');
    }
    return super.update(collection, id, fields, owner, about);
  }
}

test('demo expenses: a change that falls due while a call on the same data is in flight is made after that call, and neither loses the other', async () => {
  const store = new TestStore();
  const { conn, clock } = expenses({ store });
  const heard: string[] = [];
  conn.subscribe!('claimUpdated', (p) => {
    const c = (p as { claim: { id: string; status: string } }).claim;
    heard.push(`${c.id} ${c.status}`);
  });
  await file(conn, [line('first', 10)]);
  // While the second filing reads the policy, a minute passes: the first claim's review falls due in the middle of the filing.
  store.during = { id: 'policy', run: () => clock.advance(60_000) };
  const second = await file(conn, [line('second', 20)]);
  await ticks();
  // The second claim was filed as the call began, so its first step fell due at the same minute.
  assert.equal(second['id'], 'CLM-20579');
  assert.deepEqual(heard, ['CLM-20578 approved', 'CLM-20579 approved'], 'made once the filing was done');
  clock.advance(60_000);
  await ticks();
  clock.advance(60 * 60_000);
  await ticks();
  assert.deepEqual(heard, ['CLM-20578 approved', 'CLM-20579 approved', 'CLM-20578 paid', 'CLM-20579 paid'], 'each step once: the filing kept the review it set, and the change made meanwhile was not set going again');
  const statuses = ((await conn.call('listClaims', {}, ctx(alice))) as { id: string; status: string }[]).slice(0, 2).map((c) => `${c.id} ${c.status}`);
  assert.deepEqual(statuses, ['CLM-20579 paid', 'CLM-20578 paid']);
});

test('demo expenses: a change the store refuses waits, is tried again a minute later, and is then made', async () => {
  const store = new TestStore();
  const { conn, clock } = expenses({ store, seed: { policy: POLICY, review: [{ after: 'PT1M', status: 'approved' }, { after: 'PT1H', status: 'paid' }] } });
  const heard: string[] = [];
  conn.subscribe!('claimUpdated', (p) => heard.push((p as { claim: { status: string } }).claim.status));
  const filed = await file(conn, [line('dinner', 41.25)]);
  store.refuseClaims = 1;
  clock.advance(60_000);
  await ticks();
  assert.deepEqual(heard, [], 'refused, nothing changed');
  clock.advance(59_999);
  await ticks();
  assert.deepEqual(heard, [], 'not tried again before a minute has passed');
  clock.advance(1);
  await ticks();
  assert.deepEqual(heard, ['approved'], 'tried again a minute later, and made');
  assert.deepEqual(((await conn.call('listClaims', {}, ctx(alice))) as Record<string, unknown>[])[0], { ...filed, status: 'approved' });
});
