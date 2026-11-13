/** An agent never confirms for itself; every policy refuses on a missing, failed or late answer. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ConfirmationPolicy, ConfirmationRequest } from '../src/index.ts';
import { SECRET_PIN, agentFor, alice, connect, delegate, errorOf, loadOk, makeHost, outputOf, savings, ticks } from './helpers.ts';
import type { ConnectOptions } from './helpers.ts';

async function setup(confirmation?: ConfirmationPolicy, connectOptions: ConnectOptions = {}) {
  const { host, clock } = makeHost();
  const app = await loadOk(host, savings());
  const asAlice = { principal: alice, surface: null } as const;
  assert.ok((await app.invoke('setPin', { value: SECRET_PIN }, asAlice)).ok);
  assert.ok((await app.invoke('deposit', { amount: 40 }, asAlice)).ok);
  const agent = agentFor(alice);
  delegate(host, app, agent, { actions: '*', resources: '*' });
  const s = await connect({ host, app, principal: agent, ...(confirmation === undefined ? {} : { confirmation }) }, connectOptions);
  const saved = (): unknown => {
    const r = app.read('saved', { principal: alice });
    return r.ok ? r.value : undefined;
  };
  return { host, clock, app, s, saved };
}

test('by default an action that needs confirmation is refused with action.forbidden', async () => {
  const { s, saved } = await setup();
  const e = errorOf(await s.call('reset'));
  assert.equal(e.code, 'action.forbidden');
  assert.match(e.message, /needs confirmation from a person/);
  assert.equal(saved(), 40);
  // So is an action that needs confirmation run by another one.
  assert.equal(errorOf(await s.call('share')).code, 'action.forbidden');
  await s.close();
});

test('refuse as an explicit policy behaves the same, even when the client could be asked', async () => {
  const { s, saved } = await setup({ mode: 'refuse' }, { elicit: () => ({ action: 'accept', content: { confirm: true } }) });
  assert.equal(errorOf(await s.call('reset')).code, 'action.forbidden');
  assert.equal(s.elicitations.length, 0);
  assert.equal(saved(), 40);
  await s.close();
});

test('a host callback that approves lets the action run, and sees what the agent asked', async () => {
  const seen: ConfirmationRequest[] = [];
  const { s, saved } = await setup({ mode: 'ask', ask: async (r) => (seen.push(r), true) });
  const tool = (await s.client.listTools()).tools.find((t) => t.name === 'reset')!;
  assert.match(tool.description ?? '', /a call that is not confirmed fails/);
  assert.equal(outputOf(await s.call('reset')), null);
  assert.equal(saved(), 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.tool, 'reset');
  assert.equal(seen[0]!.action, 'reset');
  assert.equal(seen[0]!.agent.id, 'agent-1');
  assert.equal(seen[0]!.agent.onBehalfOf?.id, 'alice');
  assert.deepEqual(seen[0]!.arguments, {});
  await s.close();
});

test('a host callback that declines, throws or answers something other than true refuses', async () => {
  for (const ask of [async () => false, async () => { throw new Error('no'); }, async () => 'yes' as unknown as boolean, async () => 1 as unknown as boolean]) {
    const { s, saved } = await setup({ mode: 'ask', ask });
    const e = errorOf(await s.call('reset'));
    assert.equal(e.code, 'action.forbidden');
    assert.match(e.message, /was not confirmed/);
    assert.equal(saved(), 40);
    await s.close();
  }
});

test('a host callback that does not answer in time refuses', async () => {
  let signal: AbortSignal | undefined;
  const { s, clock, saved } = await setup({ mode: 'ask', timeoutMs: 5000, ask: (_r, ctx) => ((signal = ctx.signal), new Promise<boolean>(() => {})) });
  const pending = s.call('reset');
  await ticks();
  clock.advance(5000);
  const e = errorOf(await pending);
  assert.equal(e.code, 'action.forbidden');
  assert.equal(signal?.aborted, true, 'the callback is told to stop asking');
  assert.equal(saved(), 40);
  await s.close();
});

test('a callback that answers after the timeout does not run the action', async () => {
  let answer: (v: boolean) => void = () => {};
  const { s, clock, saved } = await setup({ mode: 'ask', timeoutMs: 1000, ask: () => new Promise<boolean>((r) => (answer = r)) });
  const pending = s.call('reset');
  await ticks();
  clock.advance(1000);
  assert.equal(errorOf(await pending).code, 'action.forbidden');
  answer(true);
  await ticks();
  assert.equal(saved(), 40);
  await s.close();
});

test('the host callback sees a nested action\'s input; the agent never does', async () => {
  const seen: ConfirmationRequest[] = [];
  const { s } = await setup({ mode: 'ask', ask: async (r) => (seen.push(r), false) });
  assert.equal(errorOf(await s.call('share')).code, 'action.forbidden');
  assert.equal(seen[0]!.tool, 'share');
  assert.equal(seen[0]!.action, 'reveal');
  assert.deepEqual(seen[0]!.input, { value: SECRET_PIN });
  assert.ok(!s.sent.some((m) => m.includes('7319')));
  await s.close();
});

test('elicit asks the person at the client and runs the action on an explicit yes', async () => {
  const { s, saved } = await setup('elicit', { elicit: () => ({ action: 'accept', content: { confirm: true } }) });
  const tool = (await s.client.listTools()).tools.find((t) => t.name === 'reset')!;
  assert.match(tool.description ?? '', /a call that is not confirmed fails/);
  assert.equal(outputOf(await s.call('reset')), null);
  assert.equal(saved(), 0);
  assert.equal(s.elicitations.length, 1);
  const e = s.elicitations[0]!;
  assert.equal(e.mode, 'form');
  assert.match((e as { message: string }).message, /asks to run reset in Savings/);
  assert.deepEqual((e as { requestedSchema: { required: string[] } }).requestedSchema.required, ['confirm']);
  await s.close();
});

test('elicit refuses on decline, cancel, a false answer or a malformed one', async () => {
  const answers = [
    { action: 'decline' as const },
    { action: 'cancel' as const },
    { action: 'accept' as const, content: { confirm: false } },
    { action: 'accept' as const, content: {} },
    { action: 'accept' as const, content: { confirm: 'true' } },
  ];
  for (const answer of answers) {
    const { s, saved } = await setup('elicit', { elicit: () => answer as never });
    assert.equal(errorOf(await s.call('reset')).code, 'action.forbidden', JSON.stringify(answer));
    assert.equal(saved(), 40);
    await s.close();
  }
  const { s, saved } = await setup('elicit', {
    elicit: () => {
      throw new Error('the client failed');
    },
  });
  assert.equal(errorOf(await s.call('reset')).code, 'action.forbidden');
  assert.equal(saved(), 40);
  await s.close();
});

test('elicit refuses without asking when the client did not declare elicitation', async () => {
  const { s, saved } = await setup('elicit');
  const tool = (await s.client.listTools()).tools.find((t) => t.name === 'reset')!;
  assert.match(tool.description ?? '', /cannot ask for that/);
  const e = errorOf(await s.call('reset'));
  assert.equal(e.code, 'action.forbidden');
  assert.match(e.message, /needs confirmation from a person/);
  assert.equal(saved(), 40);
  await s.close();
});

test('elicit refuses when the person does not answer in time', async () => {
  const { s, clock, saved } = await setup({ mode: 'elicit', timeoutMs: 3000 }, { elicit: () => new Promise(() => {}) });
  const pending = s.call('reset');
  await ticks();
  assert.equal(s.elicitations.length, 1);
  clock.advance(3000);
  assert.equal(errorOf(await pending).code, 'action.forbidden');
  assert.equal(saved(), 40);
  await s.close();
});

test('the elicitation shows the agent\'s own arguments, never input computed from state', async () => {
  const { s } = await setup('elicit', { elicit: () => ({ action: 'decline' }) });
  assert.equal(errorOf(await s.call('share')).code, 'action.forbidden');
  assert.equal(s.elicitations.length, 1);
  const message = (s.elicitations[0] as { message: string }).message;
  assert.match(message, /asks to run reveal/);
  assert.match(message, /called the tool share with: \{\}/);
  assert.ok(!message.includes('7319'));
  assert.ok(!s.sent.some((m) => m.includes('7319')));
  await s.close();
});

test('cancelling the tool call refuses the pending confirmation', async () => {
  const { s, saved } = await setup({ mode: 'ask', ask: () => new Promise<boolean>(() => {}) });
  const controller = new AbortController();
  const pending = s.client.callTool({ name: 'reset', arguments: {} }, undefined, { signal: controller.signal }).catch((e: unknown) => e);
  await ticks();
  controller.abort();
  await pending;
  await ticks();
  assert.equal(saved(), 40);
  // The connection is still usable and the queue was released.
  assert.equal(outputOf(await s.call('total')), 40);
  await s.close();
});
