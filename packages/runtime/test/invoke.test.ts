/**
 * Invoking an action (core.md section 8): the checks in their order, for
 * every way an action is reached, `require` and its messages, and
 * confirmation as asked of the person of the calling principal.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentFor, alice, bob, def, loadOk, makeHost, openSession, state, ticks } from './helpers.ts';
import type { ConfirmPrompt, ConfirmRequest, Principal } from '../src/index.ts';

const NONE = { surface: null } as const;
const VISUAL = { surface: 'visual' } as const;

const shop = () =>
  def({
    roles: { clerk: { description: 'Sells.' } },
    state: {
      stock: { type: 'integer', scope: 'shared', initial: 2 },
      open: { type: 'boolean', scope: 'shared', initial: true },
      sold: { type: 'string[]', scope: 'shared', initial: [] },
      code: { type: 'string', scope: 'shared', initial: 'C-55107', sensitive: true },
      steps: { type: 'string[]', scope: 'shared', initial: [] },
    },
    actions: {
      sell: {
        description: 'Sell one.',
        input: { buyer: { type: 'string', description: 'b' }, qty: { type: 'integer', description: 'q', default: 1 } },
        allow: "'clerk' in user.roles",
        require: [
          { that: 'state.open', message: 'The shop is closed.' },
          { that: 'state.stock >= input.qty', message: '=`Only ${state.stock} left.`' },
          { that: 'input.buyer != ""', message: "=`${int('none')}`" },
          { that: 'input.buyer != "x"', message: '=`Code ${state.code}`' },
        ],
        confirm: { message: '=`Sell ${input.qty} to ${input.buyer}?`' },
        output: 'integer',
        steps: [{ set: 'state.stock', to: '=state.stock - input.qty' }, { append: 'state.sold', value: '=input.buyer' }, { return: '=state.stock' }],
      },
      close: { description: 'Close.', steps: [{ set: 'state.open', to: false }] },
      reopen: { description: 'Reopen.', steps: [{ set: 'state.open', to: true }] },
      broken: { description: 'B.', allow: "int('x') > 0", steps: [] },
      guarded: { description: 'G.', require: [{ that: "int('y') > 0", message: 'Never.' }], steps: [] },
    },
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });

test('the checks run in order: access, input, allow, require, confirmation, steps', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, shop(), alice, 'shop');
  const asked: ConfirmPrompt[] = [];
  const yes = async (p: ConfirmPrompt) => (asked.push(p), true);
  const err = async (action: string, input: unknown) => {
    const r = await a.invoke(action, input, { ...NONE, confirm: yes });
    return r.ok ? 'ok' : r.error.code;
  };
  // Input before allow: an invalid input is invalid whoever asks.
  assert.equal(await err('sell', { buyer: 3 }), 'action.invalidInput');
  // A failing `allow` or `that` counts as not true; the refusal never carries the guard's text.
  const broken = await a.invoke('broken', {}, NONE);
  assert.deepEqual(!broken.ok && broken.error, { code: 'action.forbidden', message: 'broken is not allowed', by: 'host' });
  const guarded = await a.invoke('guarded', {}, NONE);
  assert.deepEqual(!guarded.ok && guarded.error, { code: 'action.refused', message: 'Never.', by: 'app' });
  // Each require entry in order; the first that fails names the refusal; nobody is asked.
  assert.equal(await err('sell', { buyer: 'ann', qty: 5 }), 'action.refused');
  assert.equal(asked.length, 0);
  const r = await a.invoke('sell', { buyer: 'ann', qty: 5 }, { ...NONE, confirm: yes });
  assert.equal(!r.ok && r.error.message, 'Only 2 left.');
  // A message that cannot be evaluated is replaced by the host's own words.
  const empty = await a.invoke('sell', { buyer: '' }, { ...NONE, confirm: yes });
  assert.deepEqual(!empty.ok && empty.error, { code: 'action.refused', message: 'this cannot be done now', by: 'host' });
  // Then confirmation, with the app's message marked as its own words; then the steps.
  const ok = await a.invoke('sell', { buyer: 'ann' }, { ...NONE, confirm: yes });
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.equal(ok.ok && ok.output, 1);
  assert.deepEqual(ok.ok && ok.input, { buyer: 'ann', qty: 1 }, 'the result carries the input after defaults');
  assert.deepEqual(asked.map((p) => p.message), [{ text: 'Sell 1 to ann?', by: 'app' }]);
  // Once closed, `require` refuses before anyone is asked.
  await a.invoke('close', {}, NONE);
  const closed = await a.invoke('sell', { buyer: 'bo' }, { ...NONE, confirm: yes });
  assert.deepEqual(!closed.ok && closed.error, { code: 'action.refused', message: 'The shop is closed.', by: 'app' });
  assert.equal(asked.length, 1);
});

test('a refusal is the same for a name that does not exist, an internal action and one the caller may not run', async () => {
  const { host } = makeHost();
  const d = def({
    state: { n: { type: 'integer', scope: 'shared', initial: 0 } },
    actions: { inc: { description: 'I.', steps: [] }, hidden: { description: 'H.', internal: true, steps: [] } },
    surfaces: { voice: { intents: { add: { action: 'inc', examples: ['add one'] } } } },
  });
  const a = await loadOk(host, d, alice, 'same');
  const b = await openSession(host, a, bob, { admit: { actions: [] } });
  const results = [await b.invoke('inc', {}, NONE), await b.invoke('nope', {}, NONE), await a.invoke('hidden', {}, NONE), await a.invoke('nope', {}, NONE), await a.invoke('hidden', {}, { surface: 'voice' })];
  for (const r of results) assert.deepEqual(!r.ok && r.error, { code: 'action.forbidden', message: 'this action is not available', by: 'host' });
  assert.ok((await a.invoke('inc', {}, { surface: 'voice' })).ok, 'an action an intent names is reached by voice');
});

test('a require message computed from a sensitive value is not told to an agent', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, shop(), alice, 'shop');
  const ag = await openSession(host, a, agentFor(alice), { via: a, admit: { actions: ['sell'], resources: [], roles: ['clerk'] } });
  const toAgent = await ag.invoke('sell', { buyer: 'x' }, { surface: 'agent' });
  assert.deepEqual(!toAgent.ok && toAgent.error, { code: 'action.refused', message: 'this cannot be done now', by: 'host' });
  const toPerson = await a.invoke('sell', { buyer: 'x' }, NONE);
  assert.deepEqual(!toPerson.ok && toPerson.error, { code: 'action.refused', message: 'Code C-55107', by: 'app' });
});

test('an agent\'s invocation is confirmed by its person through the host, never by the agent; one person\'s confirmation is never put to another', async () => {
  const requests: ConfirmRequest[] = [];
  let answer = true;
  const { host } = makeHost({ confirm: async (r) => (requests.push(r), answer) });
  const a = await loadOk(host, shop(), alice, 'shop');
  const b = await openSession(host, a, bob, { admit: { roles: ['clerk'] } });
  const bobs = await openSession(host, a, agentFor(bob, 'bobs-agent'), { via: b, admit: { actions: ['sell'], resources: [], roles: ['clerk'] } });
  // Alice's surface registered a handler; it is never asked about Bob's agent's work.
  const alicePrompts: ConfirmPrompt[] = [];
  a.onConfirm(async (p) => (alicePrompts.push(p), true));
  const r = await bobs.invoke('sell', { buyer: 'cy' }, { surface: 'agent', confirm: async () => true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(alicePrompts, []);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0]!.person, { id: 'bob', name: 'Bob' });
  assert.equal(requests[0]!.prompt.principal.id, 'bobs-agent');
  assert.deepEqual(requests[0]!.prompt.message, { text: 'Sell 1 to cy?', by: 'app' });
  answer = false;
  const no = await bobs.invoke('sell', { buyer: 'cy' }, { surface: 'agent' });
  assert.deepEqual(!no.ok && no.error, { code: 'action.declined', message: 'sell was not confirmed', by: 'host' });
  // Bob's own session with a handler is asked first, before the host.
  const bobPrompts: ConfirmPrompt[] = [];
  await b.open('visual');
  b.onConfirm(async (p) => (bobPrompts.push(p), true));
  assert.ok((await bobs.invoke('sell', { buyer: 'dee' }, { surface: 'agent' })).ok);
  assert.equal(bobPrompts.length, 1);
  assert.equal(requests.length, 2);
});

test('a principal acting for no person has nobody to confirm for it', async () => {
  const { host } = makeHost({ confirm: async () => true });
  const a = await loadOk(host, shop(), alice, 'shop');
  const bot: Principal = { id: 'bot', kind: 'agent', name: 'Bot', roles: [], onBehalfOf: null };
  host.admit(a.ref, bot, { actions: ['sell'], resources: [], roles: ['clerk'] });
  const s = await loadOk(host, shop(), bot, 'shop');
  const r = await s.invoke('sell', { buyer: 'ann' }, { surface: 'agent' });
  assert.equal(!r.ok && r.error.code, 'action.declined');
  assert.deepEqual(state(a)['sold'], []);
});

test('when the answer arrives, access, input, allow and require are checked again', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, shop(), alice, 'shop');
  const b = await openSession(host, a, bob, { admit: { roles: ['clerk'] } });
  let answer: (v: boolean) => void = () => {};
  const asked = new Promise<void>((started) => {
    void b.invoke('sell', { buyer: 'ann', qty: 2 }, { ...VISUAL, confirm: () => (started(), new Promise((r) => (answer = r))) }).then((r) => results.push(r.ok ? 'ok' : r.error.code));
  });
  const results: string[] = [];
  await asked;
  // Meanwhile the stock runs out: the confirmed invocation now fails its `require`.
  assert.ok((await a.invoke('sell', { buyer: 'zed' }, { ...NONE, confirm: async () => true })).ok);
  answer(true);
  await a.settled();
  await ticks();
  assert.deepEqual(results, ['action.refused']);
  assert.equal(state(a)['stock'], 1);
  // And a caller whose access ended while asked is refused as one without access.
  const second = new Promise<string>((done) => {
    void b.invoke('sell', { buyer: 'ann' }, { ...VISUAL, confirm: async () => (host.admit(a.ref, bob, { actions: ['close'] }), true) }).then((r) => done(r.ok ? 'ok' : r.error.code));
  });
  assert.equal(await second, 'action.forbidden');
  assert.equal(state(a)['stock'], 1);
});

test('a visual handler that runs a confirmed action asks the person at the control, before the handler changes anything', async () => {
  const { host } = makeHost();
  const d = def({
    state: { n: { type: 'integer', initial: 0 } },
    actions: { reset: { description: 'Reset.', confirm: { message: 'Start again?' }, steps: [{ set: 'state.n', to: 0 }] }, inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:button', props: { label: 'Reset' }, on: { press: [{ run: 'reset' }, { run: 'inc' }] } } } } } },
  });
  const a = await loadOk(host, d, alice, 'h');
  await a.invoke('inc', {}, NONE);
  await a.invoke('inc', {}, NONE);
  const press = '/surfaces/visual/views/home/body/on/press';
  const prompts: ConfirmPrompt[] = [];
  const no = await a.dispatch(press, { ...VISUAL, confirm: async (p) => (prompts.push(p), false) });
  assert.equal(!no.ok && no.error.code, 'action.declined');
  assert.equal(state(a)['n'], 2, 'the handler changed nothing');
  const yes = await a.dispatch(press, { ...VISUAL, confirm: async (p) => (prompts.push(p), true) });
  assert.ok(yes.ok);
  assert.equal(state(a)['n'], 1, 'reset, then the step after it');
  assert.deepEqual(prompts.map((p) => p.message?.text), ['Start again?', 'Start again?']);
});
