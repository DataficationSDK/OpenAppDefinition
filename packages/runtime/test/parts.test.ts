import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, approver, loadOk, makeHost, readJson, here, state } from './helpers.ts';
import type { ApprovalRequest } from '../src/index.ts';
import { join } from 'node:path';

const ctx = { surface: null } as const;
const trip = readJson(join(here, 'fixtures/trip-planner.oad.json'));
const tx = (id: string) => ({ id, amount: 1, date: '2026-03-01' });

async function setup() {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [tx('a'), tx('b')] });
  const seen: ApprovalRequest[][] = [];
  const { host, clock } = makeHost({ providers: [bank], approver: approver({}, seen) });
  const app = await loadOk(host, trip);
  return { bank, seen, host, clock, app };
}

test('a part loads as a child app with isolated state, mapped capabilities and attenuated grants', async () => {
  const { bank, seen, host, app } = await setup();
  assert.equal(bank.connects.length, 1, 'the part uses the parent\'s bound provider');
  const reqs = seen[0]!;
  const partReq = reqs.find((r) => r.part.join('.') === 'budget')!;
  assert.deepEqual(partReq.rate, { count: 2, per: 'P1D' });
  assert.equal(partReq.where, "input.accountKind == 'savings'");
  const g = host.grants.list({ kind: 'capability', part: ['budget'] });
  assert.equal(g.length, 1);
  assert.equal(g[0]!.request, 'readSavings');
  assert.ok(app.report.items.some((i) => i.kind === 'part' && i.name === 'budget' && i.status === 'satisfied'));
  // Attenuated by the parent and granted as shown: satisfied (core section 14).
  assert.ok(app.report.items.some((i) => i.kind === 'grant' && i.name === 'budget.readSavings' && i.status === 'satisfied'));
  assert.equal(state(app)['left'], 300);
  assert.deepEqual(app.snapshot().parts, { budget: { state: { logged: 0, remaining: 300 } } });
  assert.equal(state(app.parts['budget']!)['secret'], 'private');
  assert.equal(state(app.parts['budget']!)['goal'], 300, 'the input follows the parent');
});

test('inputs follow the parent reactively and the part can no longer write them', async () => {
  const { app } = await setup();
  await app.invoke('price', { cost: 500 }, ctx);
  assert.equal(state(app.parts['budget']!)['goal'], 500);
  assert.equal(state(app)['left'], 500);
  const r = await app.parts['budget']!.invoke('setGoal', { amount: 1 }, ctx);
  assert.equal(r.ok ? null : r.error.code, 'state.readonly');
  const hidden = await app.parts['budget']!.invoke('secretThing', {}, ctx);
  assert.equal(hidden.ok ? null : hidden.error.code, 'action.forbidden');
});

test('exported actions run in the parent\'s transaction; exported events trigger parent rules', async () => {
  const { app } = await setup();
  const events: unknown[] = [];
  app.onEvent((e) => events.push(e));
  const r = await app.invoke('deposit', { amount: 100 }, ctx);
  assert.deepEqual(r.ok && r.output, 200);
  assert.equal(state(app)['left'], 200);
  await app.invoke('deposit', { amount: 200 }, ctx);
  assert.deepEqual(state(app)['news'], ['funded with 300']);
  assert.deepEqual(events, [
    { name: 'action:deposit', payload: { input: { amount: 100 }, output: 200 } },
    { name: 'action:deposit', payload: { input: { amount: 200 }, output: 0 } },
    { name: 'budget.goalReached', payload: { logged: 300 } },
  ]);
});

test('a part exercises only what its attenuated grant allows', async () => {
  const { app, bank } = await setup();
  assert.ok((await app.invoke('check', {}, ctx)).ok);
  assert.ok((await app.invoke('check', {}, ctx)).ok);
  const third = await app.invoke('check', {}, ctx);
  assert.equal(third.ok ? null : third.error.code, 'grant.rateLimited');
  assert.equal(bank.count('listTransactions'), 2);
  assert.equal((app.snapshot().parts['budget'] as { state: Record<string, unknown> }).state['logged'], 0);
  assert.equal(state(app.parts['budget']!)['lastBank'], 2);
});

test('a part whose grant the parent declines with false loads without it', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const d = structuredClone(trip) as { parts: { budget: { grants: unknown } } };
  d.parts.budget.grants = { readSavings: false };
  const app = await loadOk(host, d);
  const r = await app.invoke('check', {}, ctx);
  assert.equal(r.ok ? null : r.error.code, 'grant.denied');
  // Listed as declined by the including definition, not as missing.
  assert.ok(app.report.items.some((i) => i.name === 'budget.readSavings' && i.status === 'degraded' && i.note === 'declined by the including app'));
  assert.ok(app.parts['budget']!.currentReport().items.some((i) => i.name === 'budget.readSavings' && i.status === 'degraded'), 'the part handle reports it as it stands now too');
});
