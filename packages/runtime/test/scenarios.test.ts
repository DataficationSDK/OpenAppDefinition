/**
 * Scenarios: multi-feature definitions from test/fixtures, driven the way a
 * renderer and an agent would drive them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeProvider, advance, agentFor, alice, approveAll, assertNoSensitiveInAudit, bob, here, loadOk, makeHost, readJson, state, ticks } from './helpers.ts';
import type { CodeRunner, Principal } from '../src/index.ts';

/**
 * The real QuickJS runner, reached only through the runtime's structural
 * `CodeRunner` interface. The specifier is not a literal so the runtime's
 * typecheck does not pull in the sandbox's browser typings.
 */
async function realRunner(): Promise<CodeRunner & { dispose(): void }> {
  const specifier = '@openappdefinition/sandbox';
  const mod = (await import(specifier)) as { createCodeRunner(): Promise<CodeRunner & { dispose(): void }> };
  return mod.createCodeRunner();
}

const fixture = (name: string) => readJson(join(here, 'fixtures', `${name}.oad.json`));
const tx = (id: string, amount: number, pending = false) => ({ id, amount, date: '2026-03-01', accountKind: 'savings', pending });

test('savings tracker: sourced and derived state, an edge-triggered rule, a renderer and an agent', async () => {
  let deposits = [tx('t1', 400), tx('t2', 100, true)];
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => deposits });
  const notify = new FakeProvider('com.example.notify', 'org.openappdefinition.core:notify', { send: () => 'n' }, '0.2.0');
  // The optional notification request is asked with the required ones: a rule's call never waits for an answer.
  const { host, clock } = makeHost({ providers: [bank, notify], askOptional: 'load' });
  const app = await loadOk(host, fixture('savings-tracker'));
  assert.deepEqual(bank.connects, [{ accountKind: 'savings' }]);

  // A renderer opens the view, reads bound values and writes a binding.
  await app.open('visual');
  await app.settled();
  assert.equal(app.evaluate('=state.saved'), 400, 'pending deposits do not count');
  assert.equal(app.evaluate('=`${round(state.progress * 100)}%`'), '40%');
  assert.ok((await app.write('/surfaces/visual/views/home/body/children/1/bind/value', 450, { surface: 'visual' })).ok);
  const press = await app.dispatch('/surfaces/visual/views/home/body/children/2/on/press', { surface: 'visual' });
  assert.ok(press.ok);
  assert.equal(state(app)['goal'], 450);
  assert.equal(state(app)['celebrations'], 0);

  // A provider event re-reads the source; reaching the goal fires the rule once.
  const events: unknown[] = [];
  app.onEvent((e) => events.push(e));
  deposits = [tx('t1', 400), tx('t2', 100)];
  bank.emit('transactionPosted', { transaction: tx('t2', 100), accountKind: 'savings' });
  await app.settled();
  assert.equal(state(app)['saved'], 500);
  assert.equal(state(app)['celebrations'], 1);
  assert.deepEqual(events, [{ name: 'goalReached', payload: { saved: 500 } }]);
  assert.equal(notify.count('send'), 1);
  assert.equal(notify.calls[0]!.input['body'], 'You saved 500');

  // The hourly refresh does not re-fire the rule while the goal stays reached.
  await advance(clock, app, 3_600_000);
  assert.equal(bank.count('listTransactions'), 3);
  assert.equal(state(app)['celebrations'], 1);

  // An agent with delegated access uses the tools and resources of the agent surface.
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, { actions: ['addCash'], resources: ['saved', 'remaining'] }).ok);
  const ag = await loadOk(host, fixture('savings-tracker'), agent, app.ref.instance);
  const r = await ag.invoke('addCash', { amount: 25 }, { surface: 'agent' });
  assert.deepEqual(r.ok && r.output, 0);
  assert.deepEqual(ag.read('saved'), { ok: true, value: 525 });
  assert.equal(ag.read('deposits').ok, false, 'sensitive state is not a resource');
  assert.equal(ag.read('goal').ok, false, 'not delegated');
  const tool = await ag.invoke('setGoal', { amount: 1 }, { surface: 'agent' });
  assert.equal(tool.ok ? null : tool.error.code, 'action.forbidden', 'a tool the agent\'s access does not cover is refused like any unknown name');
  assert.ok(!JSON.stringify(host.audit.snapshot()).includes('t1'), 'sensitive source output is never recorded');
  assertNoSensitiveInAudit(host, app);
  // The instance stops, and its providers with it, when its last session ends.
  await app.dispose();
  assert.equal(bank.disposed, 0);
  await ag.dispose();
  assert.equal(bank.disposed, 1);
});

test('purchase approvals: roles, two principals sharing state, timed escalation and notifications', async () => {
  const sent: Record<string, unknown>[] = [];
  const notify = new FakeProvider('com.example.notify', 'org.openappdefinition.core:notify', { sendTo: (i) => (sent.push(i), 'n') }, '0.2.0');
  const wake = new FakeProvider('com.example.scheduler', 'org.openappdefinition.core:scheduler', {}, '0.2.0');
  const { host, clock } = makeHost({ providers: [notify, wake] });
  const ann: Principal = { id: 'ann', kind: 'person', name: 'Ann', roles: [], onBehalfOf: null };
  const max: Principal = { id: 'max', kind: 'person', name: 'Max', roles: [], onBehalfOf: null };
  const def = fixture('purchase-approvals');
  // Ann owns the instance and holds every role; Max is a member whom host policy gives the manager role.
  const a = await loadOk(host, def, ann, 'acme');
  host.admit(a.ref, max, { roles: ['manager'] });
  const m = await loadOk(host, def, max, 'acme');
  await a.open('visual');
  await m.open('agent');
  assert.equal(a.snapshot().env['surface'], null);

  const small = await a.invoke('request', { title: 'Mouse', amount: 20 }, { surface: null });
  const big = await a.invoke('request', { title: 'Laptop', amount: 1800 }, { surface: null });
  const later = await a.invoke('request', { title: 'Desk', amount: 700 }, { surface: null });
  assert.ok(small.ok && big.ok && later.ok, JSON.stringify([small, big, later, a.diagnostics()]));
  await m.settled();
  const status = (app: typeof a) => (state(app)['requests'] as { title: string; status: string }[]).map((r) => `${r.title}:${r.status}`);
  assert.deepEqual(status(m), ['Mouse:approved', 'Laptop:managerReview', 'Desk:managerReview']);
  assert.equal(state(m)['waiting'], 2);
  assert.deepEqual(sent.map((s) => s['title']), ['Approved: Mouse']);

  // Ann cannot approve; Max can, but rejecting needs his confirmation, which nobody can give here.
  const self = await a.invoke('approve', { id: String(big.ok && big.output) }, { surface: null });
  assert.equal(self.ok ? null : self.error.code, 'flow.forbidden');
  assert.ok((await m.invoke('approve', { id: String(big.ok && big.output) }, { surface: 'agent' })).ok);
  const noConfirm = await m.invoke('reject', { id: String(later.ok && later.output), reason: 'no' }, { surface: 'agent' });
  assert.equal(noConfirm.ok ? null : noConfirm.error.code, 'action.declined');
  await a.settled();
  assert.deepEqual(status(a), ['Mouse:approved', 'Laptop:approved', 'Desk:managerReview']);
  assert.equal((state(a)['requests'] as Record<string, unknown>[])[1]!['decidedBy'], 'max');

  // Everyone closes the app; the background grant lets the escalation happen, exactly once.
  await a.close('visual');
  await m.close('agent');
  await advance(clock, a, 2 * 86_400_000 + 1);
  await m.settled();
  await ticks();
  await a.settled();
  await m.settled();
  assert.deepEqual(status(a), ['Mouse:approved', 'Laptop:approved', 'Desk:escalated']);
  assert.deepEqual(status(m), status(a));
  assert.deepEqual(sent.map((s) => s['title']), ['Approved: Mouse', 'Approved: Laptop', 'Overdue: Desk']);
  assert.equal(sent[2]!['to'], 'director');

  // Revoking the background grant stops unattended work.
  const bg = host.grants.list({ kind: 'capability', capability: 'wake' })[0]!;
  host.grants.revoke(bg.id, ann);
  const d2 = await a.invoke('request', { title: 'Chair', amount: 900 }, { surface: null });
  assert.ok(d2.ok);
  await advance(clock, a, 3 * 86_400_000);
  await m.settled();
  assert.equal(status(a).at(-1), 'Chair:managerReview');
  assertNoSensitiveInAudit(host, a);
  assertNoSensitiveInAudit(host, m);
});

test('trip planner with a budget part: attenuated grant, driven input, exported action and event', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [tx('a', 1)] });
  const { host } = makeHost({ providers: [bank], approver: approveAll });
  const app = await loadOk(host, fixture('trip-planner'));
  const ctx = { surface: null } as const;
  await app.invoke('price', { cost: 120 }, ctx);
  await app.invoke('deposit', { amount: 100 }, ctx);
  assert.equal(state(app)['left'], 20);
  await app.invoke('deposit', { amount: 20 }, ctx);
  assert.deepEqual(state(app)['news'], ['funded with 120']);
  for (let i = 0; i < 2; i++) assert.ok((await app.invoke('check', {}, ctx)).ok);
  const limited = await app.invoke('check', {}, ctx);
  assert.equal(limited.ok ? null : limited.error.code, 'grant.rateLimited');
  const issued = host.grants.list({ kind: 'capability', part: ['budget'] })[0]!;
  assert.deepEqual(issued.rate, { count: 2, per: 'P1D' });
  assert.deepEqual(issued.where, ["input.accountKind == 'savings'"]);
  assertNoSensitiveInAudit(host, app);
});

test('word blitz: a timer-driven game loop with a sandboxed code module', async () => {
  const runner = await realRunner();
  try {
    const { host, clock } = makeHost({ codeRunner: runner });
    const app = await loadOk(host, fixture('word-blitz'));
    const ctx = { surface: 'visual' } as const;
    assert.equal(app.report.items.find((i) => i.kind === 'code')?.status, 'satisfied');
    await app.open('visual');
    assert.ok((await app.dispatch('/surfaces/visual/views/game/body/children/2/on/press', ctx)).ok);
    await advance(clock, app, 1000);
    assert.equal(state(app)['ticks'], 10);
    const quiz = await app.invoke('play', { word: 'quiz' }, ctx);
    assert.deepEqual(quiz.ok && quiz.output, 22);
    const again = await app.invoke('play', { word: 'QUIZ' }, ctx);
    assert.equal(again.ok ? null : again.error.code, 'action.forbidden');
    const long = await app.invoke('play', { word: 'jackal' }, ctx);
    assert.deepEqual(long.ok && long.output, 34);
    const over: unknown[] = [];
    app.onEvent((e) => over.push(e));
    await advance(clock, app, 5000);
    assert.equal(state(app)['running'], false);
    assert.equal(state(app)['timeLeft'], 0);
    assert.equal(state(app)['best'], 56);
    assert.deepEqual(over, [{ name: 'gameOver', payload: { score: 56 } }]);
    const late = await app.invoke('play', { word: 'zebra' }, ctx);
    assert.equal(late.ok ? null : late.error.code, 'action.forbidden');
    const ticksBefore = state(app)['ticks'];
    await app.close('visual');
    await advance(clock, app, 10_000);
    assert.equal(state(app)['ticks'], ticksBefore, 'the loop stops when no surface is open');
    assert.equal(host.audit.query({ kind: 'code' }).length, 2);
    assertNoSensitiveInAudit(host, app);
  } finally {
    runner.dispose();
  }
});

test('weather board: an optional capability that is missing', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, fixture('weather-board'));
  assert.equal(app.report.ok, true);
  assert.equal(app.report.items.find((i) => i.kind === 'capability')?.status, 'missing');
  assert.equal(app.report.items.find((i) => i.kind === 'grant' && i.name === 'whereAmI')?.status, 'missing');
  assert.equal(state(app)['label'], 'Location unavailable');
  await app.open('visual');
  await app.settled();
  const src = app.snapshot().sources['here'] as { status: string; error: { code: string } };
  assert.equal(src.status, 'error');
  assert.equal(src.error.code, 'capability.unavailable');
  await app.invoke('locate', {}, { surface: null });
  assert.equal(state(app)['lastProblem'], 'capability.unavailable');
  assert.ok((await app.invoke('note', { text: 'sunny' }, { surface: null })).ok);
  assertNoSensitiveInAudit(host, app);
});

test('expense records: an operation denied, then rate limited, then revoked mid-session', async () => {
  let n = 0;
  const sheet = new FakeProvider('com.example.sheets', 'org.openappdefinition.core:records', {
    create: (i) => ({ id: `r${++n}`, ...(i['fields'] as object) }),
    list: () => ({ items: [{ id: 'r1' }] }),
  }, '0.2.0');
  const { host, clock } = makeHost({ providers: [sheet] });
  const app = await loadOk(host, fixture('expense-records'), alice, 'expenses');
  const agent = agentFor(alice);
  const access = host.grants.list({ kind: 'access', holder: 'alice' })[0]!;
  assert.ok(app.delegate(agent, { actions: ['file', 'count'], resources: ['filed'], duration: 'P1D' }).ok);
  const ag = await loadOk(host, fixture('expense-records'), agent, 'expenses');
  const ctx = { surface: 'agent' } as const;
  const codeOf = (r: Awaited<ReturnType<typeof app.invoke>>) => (r.ok ? 'ok' : r.error.code);
  assert.equal(codeOf(await ag.invoke('file', { title: 'Hotel', amount: 1200 }, ctx)), 'grant.denied');
  for (const t of ['Taxi', 'Lunch', 'Train']) assert.equal(codeOf(await ag.invoke('file', { title: t, amount: 30 }, ctx)), 'ok');
  assert.equal(codeOf(await ag.invoke('file', { title: 'Coffee', amount: 4 }, ctx)), 'grant.rateLimited');
  await advance(clock, app, 3_600_000);
  assert.equal(codeOf(await ag.invoke('file', { title: 'Coffee', amount: 4 }, ctx)), 'ok');
  assert.equal(codeOf(await ag.invoke('count', {}, ctx)), 'ok');
  const write = host.grants.list({ kind: 'capability', app: app.ref }).find((g) => g.request === 'fileSmall')!;
  host.grants.revoke(write.id, alice);
  assert.equal(codeOf(await ag.invoke('file', { title: 'Snack', amount: 2 }, ctx)), 'grant.denied');
  assert.equal(codeOf(await ag.invoke('count', {}, ctx)), 'ok', 'other grants are unaffected');
  assert.deepEqual(state(app)['filed'], ['r1', 'r2', 'r3', 'r4']);
  host.grants.revoke(access.id, alice);
  assert.equal(codeOf(await ag.invoke('count', {}, ctx)), 'grant.denied', 'revoking the person\'s access revokes the agent\'s, and its session ends');
  assert.deepEqual(state(app), {}, 'the owner revoked her own access: her session ended too');
  assert.equal(sheet.count('create'), 4);
  const kinds = host.audit.query({ app: app.ref }).map((r) => r.kind);
  for (const k of ['action', 'operation', 'grant.issue', 'grant.delegate', 'grant.deny', 'grant.revoke', 'state', 'lifecycle']) assert.ok(kinds.includes(k as never), k);
  assertNoSensitiveInAudit(host, app);
  void bob;
});
