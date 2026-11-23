/**
 * Confirmation of actions marked `confirm` (core.md section 8): asked before
 * the work is queued when the action is invoked directly, so a pending
 * answer holds up nothing else; asked where it is reached, with a time
 * limit, when the action runs inside other work.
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
    viaRun: { description: 'Runs pay.', input: { amount: { type: 'integer', description: 'a' } }, steps: [{ run: 'pay', with: { amount: '=input.amount' } }] },
    revealPin: { description: 'Runs pay with a sensitive amount.', steps: [{ run: 'tag', with: { label: '=state.pin' } }] },
    tag: { description: 'Tag.', confirm: true, input: { label: { type: 'string', description: 'l' } }, steps: [{ fail: 'action.failed', message: '=input.label' }] },
    inc: { description: 'Inc.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
    close: { description: 'Close.', steps: [{ set: 'state.open', to: false }] },
    reopen: { description: 'Reopen.', steps: [{ set: 'state.open', to: true }] },
  },
  rules: { tick: { description: 'T.', when: { every: 'PT1S' }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
};

/** Without the actions that run a confirmed action from an unconfirmed one, which a 0.2 definition may not do. */
const payDef = def({ ...payBody, actions: Object.fromEntries(Object.entries(payBody.actions).filter(([n]) => n !== 'viaRun' && n !== 'revealPin')) });

/** With them: such a definition fails its checks (`action.confirmBypassed`) until these tests move to confirmation as 0.2 defines it. */
const nestedDef = def(payBody);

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

test('the prompt names the action, its input and who is asking', async () => {
  const { host } = makeHost();
  const withAgents = def({ ...payDef, surfaces: { agent: {} } } as never);
  const app = await loadOk(host, withAgents, alice, 'pay');
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, { actions: ['pay'], resources: [] }).ok);
  const ag = await loadOk(host, withAgents, agent, 'pay');
  const prompts: ConfirmPrompt[] = [];
  const r = await ag.invoke('pay', { amount: 3 }, { surface: 'agent', confirm: async (p) => (prompts.push(p), true) });
  assert.ok(r.ok);
  assert.deepEqual(prompts, [{ action: 'pay', description: 'Pay.', input: { amount: 3 }, principal: agent }]);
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
  assert.deepEqual(!refused.ok && refused.error, { code: 'action.forbidden', message: 'pay was not confirmed' });
  const missing = await app.invoke('pay', { amount: 5 }, ctx);
  assert.equal(!missing.ok && missing.error.code, 'action.forbidden');
  const c = pendingConfirm();
  const late = app.invoke('pay', { amount: 5 }, { ...ctx, confirm: c.confirm });
  await ticks();
  clock.advance(5000);
  const lateResult = await late;
  assert.equal(!lateResult.ok && lateResult.error.code, 'action.forbidden');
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
  assert.equal(!denied.ok && denied.error.code, 'grant.denied');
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

test('an action reached through run is asked about where it is reached, each one once', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, nestedDef);
  const prompts: ConfirmPrompt[] = [];
  const r = await app.invoke('payWithFee', { amount: 7 }, { ...ctx, confirm: async (p) => (prompts.push(p), true) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(prompts.map((p) => [p.action, p.input]), [['payWithFee', { amount: 7 }], ['pay', { amount: 7 }], ['fee', { of: 1 }]]);
  assert.deepEqual([state(app)['paid'], state(app)['fees']], [7, 3]);
  const viaRun: ConfirmPrompt[] = [];
  assert.ok((await app.invoke('viaRun', { amount: 1 }, { ...ctx, confirm: async (p) => (viaRun.push(p), true) })).ok);
  assert.deepEqual(viaRun.map((p) => p.action), ['pay']);
  assert.equal(state(app)['paid'], 8);
  void host;
});

test('a confirmation asked inside other work times out as a refusal', async () => {
  const { host, clock } = makeHost({ confirmTimeoutMs: 2000 });
  const app = await loadOk(host, nestedDef);
  const c = pendingConfirm();
  const running = app.invoke('viaRun', { amount: 9 }, { ...ctx, confirm: c.confirm });
  await ticks();
  assert.deepEqual(c.prompts.map((p) => p.action), ['pay']);
  clock.advance(2000);
  const r = await running;
  assert.deepEqual(!r.ok && r.error, { code: 'action.forbidden', message: 'pay was not confirmed' });
  c.answer(true);
  await app.settled();
  assert.equal(state(app)['paid'], 0);
  // The same nested question answered in time lets the work finish.
  const d = pendingConfirm();
  const again = app.invoke('viaRun', { amount: 9 }, { ...ctx, confirm: d.confirm });
  await ticks();
  d.answer(true);
  assert.ok((await again).ok);
  assert.equal(state(app)['paid'], 9);
});

test('a nested confirmation that reads sensitive state leaves no sensitive value in the audit log', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, nestedDef);
  const prompts: ConfirmPrompt[] = [];
  const r = await app.invoke('revealPin', {}, { ...ctx, confirm: async (p) => (prompts.push(p), true) });
  assert.deepEqual(!r.ok && r.error, { code: 'action.failed', message: 'PIN-90817' }, 'the caller still gets the real message');
  assert.deepEqual(prompts[0]!.input, { label: 'PIN-90817' }, 'the host callback is shown what it confirms');
  const refused = await app.invoke('revealPin', {}, { ...ctx, confirm: async () => false });
  assert.equal(!refused.ok && refused.error.code, 'action.forbidden');
  assertNoSensitiveInAudit(host, app);
});
