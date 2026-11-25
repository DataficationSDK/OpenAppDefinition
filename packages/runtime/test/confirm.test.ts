/**
 * Confirmation of actions marked `confirm` (core.md section 8): asked of the
 * person of the calling principal, before the work is queued when the action
 * is invoked directly and its guards hold, so a pending answer holds up
 * nothing else; asked where it is reached, with a time limit, otherwise. A
 * declined or unanswered confirmation is `action.declined`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, agentFor, alice, assertNoSensitiveInAudit, def, loadOk, makeHost, state, ticks } from './helpers.ts';
import type { AuditRecord } from '@openappdefinition/grants';
import type { ConfirmPrompt } from '../src/index.ts';

const ctx = { surface: null } as const;

const payBody = {
  state: {
    paid: { type: 'integer', initial: 0 },
    fees: { type: 'integer', initial: 0 },
    n: { type: 'integer', initial: 0 },
    ticks: { type: 'integer', initial: 0 },
    open: { type: 'boolean', initial: true },
    pin: { type: 'string', initial: 'PIN-90817', sensitive: true },
  },
  actions: {
    pay: { description: 'Pay.', confirm: true, input: { amount: { type: 'integer', description: 'a' } }, allow: 'state.open', steps: [{ set: 'state.paid', to: '=state.paid + input.amount' }] },
    fee: { description: 'Fee.', confirm: true, internal: true, input: { of: { type: 'integer', description: 'o' } }, steps: [{ set: 'state.fees', to: '=state.fees + input.of' }] },
    payWithFee: {
      description: 'Pay with a fee.',
      confirm: true,
      input: { amount: { type: 'integer', description: 'a' } },
      steps: [{ run: 'pay', with: { amount: '=input.amount' } }, { run: 'fee', with: { of: 1 } }, { run: 'fee', with: { of: 2 } }],
    },
    viaRun: { description: 'Runs pay.', confirm: true, input: { amount: { type: 'integer', description: 'a' } }, steps: [{ run: 'pay', with: { amount: '=input.amount' } }] },
    revealPin: { description: 'Runs tag with a sensitive label.', confirm: { message: '=`The label will be ${state.pin}.`' }, steps: [{ run: 'tag', with: { label: '=state.pin' } }] },
    tag: { description: 'Tag.', confirm: true, input: { label: { type: 'string', description: 'l' } }, steps: [{ fail: 'action.failed', message: '=input.label' }] },
    inc: { description: 'Inc.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
    close: { description: 'Close.', steps: [{ set: 'state.open', to: false }] },
    reopen: { description: 'Reopen.', steps: [{ set: 'state.open', to: true }] },
  },
  rules: { tick: { description: 'T.', when: { every: 'PT1S' }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
};

const payDef = def(payBody);
const nestedDef = payDef;

/** A confirm callback whose answers the test gives. */
function pendingConfirm(): { confirm: (p: ConfirmPrompt) => Promise<boolean>; prompts: ConfirmPrompt[]; answer: (yes: boolean) => void } {
  const prompts: ConfirmPrompt[] = [];
  const waiting: ((v: boolean) => void)[] = [];
  return {
    prompts,
    confirm: (p) => {
      prompts.push(p);
      return new Promise<boolean>((r) => waiting.push(r));
    },
    answer: (yes) => waiting.shift()?.(yes),
  };
}

test('a pending confirmation of an invoked action does not delay another invocation or a timer', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, payDef);
  await app.open('visual');
  const c = pendingConfirm();
  const paying = app.invoke('pay', { amount: 5 }, { ...ctx, confirm: c.confirm });
  await ticks();
  assert.equal(c.prompts.length, 1, 'asked at once');
  assert.ok((await app.invoke('inc', {}, ctx)).ok, 'another invocation runs meanwhile');
  assert.equal(state(app)['n'], 1);
  await advance(clock, app, 3000);
  assert.equal(state(app)['ticks'], 3, 'timers keep running');
  await app.settled();
  assert.equal(state(app)['paid'], 0, 'nothing ran yet');
  c.answer(true);
  const r = await paying;
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(state(app)['paid'], 5);
  assert.equal(c.prompts.length, 1, 'an approval is not asked again when the action runs');
});

test('the prompt names the action, its input and who is asking, and is put to the agent\'s person', async () => {
  const { host } = makeHost();
  const withAgents = def({ ...payBody, surfaces: { agent: {} } });
  const app = await loadOk(host, withAgents, alice, 'pay');
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, { actions: ['pay'], resources: [] }).ok);
  const ag = await loadOk(host, withAgents, agent, 'pay');
  const prompts: ConfirmPrompt[] = [];
  app.onConfirm(async (p) => (prompts.push(p), true));
  const r = await ag.invoke('pay', { amount: 3 }, { surface: 'agent' });
  assert.ok(r.ok);
  assert.deepEqual(prompts, [{ action: 'pay', part: [], description: 'Pay.', input: { amount: 3 }, principal: agent }]);
  assert.ok(Object.isFrozen(prompts[0]), 'the host cannot change what the runtime holds');
});

test('a refusal, a missing callback or no answer in time queues nothing and changes nothing', async () => {
  const { host, clock } = makeHost({ confirmTimeoutMs: 5000 });
  const app = await loadOk(host, payDef);
  const changes: unknown[] = [];
  app.subscribe((c) => changes.push(c));
  const events: unknown[] = [];
  app.onEvent((e) => events.push(e));
  const states = () => host.audit.query({ kind: 'state' }).length;
  const before = states();
  const refused = await app.invoke('pay', { amount: 5 }, { ...ctx, confirm: async () => false });
  assert.deepEqual(!refused.ok && refused.error, { code: 'action.declined', message: 'pay was not confirmed', by: 'host' });
  const missing = await app.invoke('pay', { amount: 5 }, ctx);
  assert.equal(!missing.ok && missing.error.code, 'action.declined');
  const c = pendingConfirm();
  const late = app.invoke('pay', { amount: 5 }, { ...ctx, confirm: c.confirm });
  await ticks();
  clock.advance(5000);
  const lateResult = await late;
  assert.equal(!lateResult.ok && lateResult.error.code, 'action.declined');
  c.answer(true);
  await ticks();
  await app.settled();
  assert.equal(state(app)['paid'], 0);
  assert.equal(states(), before, 'no transaction was recorded');
  assert.deepEqual(changes, []);
  assert.deepEqual(events, []);
  // The refusal is the invocation's result, caused by its invocation record.
  const rec = host.audit.get(refused.record) as AuditRecord;
  assert.equal(rec.outcome, 'error');
  assert.equal(((host.audit.get(rec.cause!) as AuditRecord).data as Record<string, unknown>)['phase'], 'invoke');
});

test('access and input are checked before anyone is asked', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, payDef, alice, 'pay');
  const prompts: unknown[] = [];
  const confirm = async (p: unknown) => (prompts.push(p), true);
  assert.equal((await app.invoke('pay', { amount: 'x' }, { ...ctx, confirm })).ok, false);
  const bob = { id: 'bob', kind: 'person' as const, roles: [], onBehalfOf: null };
  host.admit(app.ref, bob, { actions: ['inc'] });
  const b = await loadOk(host, payDef, bob, 'pay');
  const denied = await b.invoke('pay', { amount: 1 }, { surface: null, confirm });
  assert.deepEqual(!denied.ok && denied.error, { code: 'action.forbidden', message: 'this action is not available', by: 'host' });
  assert.deepEqual(prompts, []);
  void host;
});

test('allow is decided when the action runs; nobody is asked about a call that cannot run', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, payDef);
  await app.invoke('close', {}, ctx);
  const prompts: unknown[] = [];
  const confirm = async (p: unknown) => (prompts.push(p), true);
  const r = await app.invoke('pay', { amount: 1 }, { ...ctx, confirm });
  assert.equal(!r.ok && r.error.code, 'action.forbidden');
  assert.deepEqual(prompts, [], 'not asked while allow does not hold');
  // Work queued earlier can still make allow hold; the question is then asked when the action runs.
  const reopening = app.invoke('reopen', {}, ctx);
  const paying = app.invoke('pay', { amount: 2 }, { ...ctx, confirm });
  await reopening;
  const p = await paying;
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(prompts.length, 1);
  assert.equal(state(app)['paid'], 2);
  // An approval given before the work was queued does not survive a guard that stopped holding.
  const c = pendingConfirm();
  const paying2 = app.invoke('pay', { amount: 4 }, { ...ctx, confirm: c.confirm });
  await ticks();
  await app.invoke('close', {}, ctx);
  c.answer(true);
  const p2 = await paying2;
  assert.equal(!p2.ok && p2.error.code, 'action.forbidden');
  assert.match(!p2.ok ? p2.error.message : '', /not allowed/);
  assert.equal(state(app)['paid'], 2);
  void host;
});

test('a confirmed action that runs other confirmed actions is asked about once', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, nestedDef);
  const prompts: ConfirmPrompt[] = [];
  const r = await app.invoke('payWithFee', { amount: 7 }, { ...ctx, confirm: async (p) => (prompts.push(p), true) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(prompts.map((p) => [p.action, p.input]), [['payWithFee', { amount: 7 }]]);
  assert.deepEqual([state(app)['paid'], state(app)['fees']], [7, 3]);
  const viaRun: ConfirmPrompt[] = [];
  assert.ok((await app.invoke('viaRun', { amount: 1 }, { ...ctx, confirm: async (p) => (viaRun.push(p), true) })).ok);
  assert.deepEqual(viaRun.map((p) => p.action), ['viaRun']);
  assert.equal(state(app)['paid'], 8);
  void host;
});

test('a confirmation asked when the action runs holds nothing, and no answer in time is a decline', async () => {
  const { host, clock } = makeHost({ confirmTimeoutMs: 2000 });
  const app = await loadOk(host, nestedDef);
  assert.ok((await app.invoke('close', {}, ctx)).ok);
  // `allow` does not hold yet, so the question waits until the action runs, after `reopen`.
  const reopening = app.invoke('reopen', {}, ctx);
  const c = pendingConfirm();
  const running = app.invoke('pay', { amount: 9 }, { ...ctx, confirm: c.confirm });
  await reopening;
  await ticks();
  assert.deepEqual(c.prompts.map((p) => p.action), ['pay']);
  // Work queued after the question does not wait for it.
  const behind = app.invoke('inc', {}, ctx);
  await ticks();
  assert.equal(state(app)['n'], 1);
  clock.advance(2000);
  const r = await running;
  assert.deepEqual(!r.ok && r.error, { code: 'action.declined', message: 'pay was not confirmed', by: 'host' });
  assert.ok((await behind).ok);
  c.answer(true);
  await app.settled();
  assert.equal(state(app)['paid'], 0);
  void host;
});

test('a confirmation asked when the action runs and answered yes in time lets the work finish, while other work went on meanwhile', async () => {
  const { host } = makeHost({ confirmTimeoutMs: 2000 });
  const app = await loadOk(host, nestedDef);
  assert.ok((await app.invoke('close', {}, ctx)).ok);
  const reopening = app.invoke('reopen', {}, ctx);
  const c = pendingConfirm();
  const running = app.invoke('pay', { amount: 9 }, { ...ctx, confirm: c.confirm });
  await reopening;
  await ticks();
  assert.deepEqual(c.prompts.map((p) => p.action), ['pay'], 'asked inside the unit, once the action runs');
  const behind = app.invoke('inc', {}, ctx);
  await ticks();
  assert.equal(state(app)['n'], 1, 'the other work does not wait for the answer');
  assert.equal(state(app)['paid'], 0, 'nothing of the work that asks is seen before the answer');
  c.answer(true);
  const r = await running;
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok((await behind).ok);
  assert.equal(state(app)['paid'], 9);
  assert.equal(state(app)['n'], 1);
  void host;
});

test('a confirmation that reads sensitive state shows the message to the person and leaves no sensitive value in the audit log', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, nestedDef);
  const prompts: ConfirmPrompt[] = [];
  const r = await app.invoke('revealPin', {}, { ...ctx, confirm: async (p) => (prompts.push(p), true) });
  assert.deepEqual(!r.ok && r.error, { code: 'action.failed', message: 'PIN-90817', by: 'app' }, 'the caller still gets the real message');
  assert.deepEqual(prompts.map((p) => [p.action, p.message]), [['revealPin', { text: 'The label will be PIN-90817.', by: 'app' }]], 'asked once, with the app\'s words');
  const refused = await app.invoke('revealPin', {}, { ...ctx, confirm: async () => false });
  assert.equal(!refused.ok && refused.error.code, 'action.declined');
  assertNoSensitiveInAudit(host, app);
});

test('a confirm callback and an onConfirm handler are told by a signal when the runtime stops waiting for their answer', async () => {
  const { host, clock } = makeHost({ confirmTimeoutMs: 2000 });
  const d = def({
    state: { paid: { type: 'integer', scope: 'shared', initial: 0 } },
    actions: { pay: { description: 'Pay.', confirm: true, steps: [{ set: 'state.paid', to: '=state.paid + 1' }] } },
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });
  const app = await loadOk(host, d, alice, 'signals');
  const signals: AbortSignal[] = [];
  const answers: ((yes: boolean) => void)[] = [];
  const never = (_p: ConfirmPrompt, signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<boolean>((resolve) => answers.push(resolve));
  };
  // 1. The time allowed runs out: the person's own callback is told, and a late yes is not used.
  const first = app.invoke('pay', {}, { surface: 'visual', confirm: never });
  await ticks();
  assert.equal(signals[0]!.aborted, false);
  clock.advance(2000);
  assert.equal((await first).ok, false);
  assert.equal(signals[0]!.aborted, true);
  answers[0]!(true);
  await app.settled();
  assert.equal(state(app)['paid'], 0);
  // 2. The session asked ends while the agent's invocation waits on its handler.
  const asked = await loadOk(host, d, alice, 'signals', { device: 'tablet' });
  asked.onConfirm(never);
  assert.ok(app.delegate(agentFor(alice)).ok);
  const ag = await loadOk(host, d, agentFor(alice), 'signals');
  const second = ag.invoke('pay', {});
  await ticks();
  assert.equal(signals.length, 2);
  await asked.dispose();
  assert.equal(signals[1]!.aborted, true, 'the asked session ended');
  assert.equal((await second).ok, false);
  // 3. The session that asked ends while its handler waits.
  app.onConfirm(never);
  const third = ag.invoke('pay', {});
  await ticks();
  assert.equal(signals.length, 3);
  await ag.dispose();
  assert.equal(signals[2]!.aborted, true, 'the asking session ended');
  assert.equal((await third).ok, false);
  // 4. A yes in time: the signal fires once the answer is no longer wanted, after it was used.
  const ok = await app.invoke('pay', {}, { surface: 'visual', confirm: async (_p, signal) => (signals.push(signal), true) });
  assert.ok(ok.ok);
  assert.equal(signals[3]!.aborted, true);
  assert.equal(state(app)['paid'], 1);
});
