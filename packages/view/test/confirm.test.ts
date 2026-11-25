/** Confirmations carried in the surface: asked at the control during an event, or for work done for the person elsewhere, by an agent of theirs or by them in another session. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alice, code, find, flush, loadOk, loopback, makeHost, open, state, viewDef } from './helpers.ts';
import { MAX_QUESTIONS, connectSession, createSession, renderText, serveSession } from '../src/index.ts';
import type { App, ConfirmPrompt, Host, ManualClock, Principal } from '@openappdefinition/runtime';
import type { LocalSession } from '../src/index.ts';

const shop = viewDef(
  {
    control: 'core:stack',
    children: [
      { control: 'core:button', id: 'sell', props: { label: 'Sell' }, on: { press: { run: 'sell', with: { buyer: 'Ann' } } } },
      { control: 'core:button', id: 'wipe', props: { label: 'Wipe' }, on: { press: { run: 'wipe' } } },
      { control: 'core:button', id: 'count', props: { label: 'Count' }, on: { press: { set: 'state.presses', to: '=state.presses + 1' } } },
    ],
  },
  {
    state: { stock: { type: 'integer', initial: 2 }, presses: { type: 'integer', initial: 0 }, wiped: { type: 'boolean', initial: false } },
    actions: {
      sell: {
        description: 'Sell one item.',
        input: { buyer: { type: 'string', description: 'Who buys.' } },
        confirm: { message: '=`Sell one to ${input.buyer}? ${state.stock} left.`' },
        steps: [{ set: 'state.stock', to: '=state.stock - 1' }],
      },
      wipe: { description: 'Wipe everything.', confirm: true, steps: [{ set: 'state.wiped', to: true }] },
    },
    surfaces: { agent: {} },
  },
);

async function waitForQuestion(session: LocalSession): Promise<void> {
  for (let i = 0; i < 50 && session.current().questions.length === 0; i++) await flush();
}

test('a confirmation asked during an event is carried at the control: the node, the action, its description and the app\'s message', async () => {
  const { app, session } = await open(shop);
  const sell = find(session.current(), 'sell').key;
  const pending = session.event(sell, 'press', {});
  await waitForQuestion(session);
  const t = session.current();
  assert.deepEqual(t.questions, [
    { id: 'q1', kind: 'event', key: sell, action: 'sell', part: [], description: 'Sell one item.', message: { text: 'Sell one to Ann? 2 left.', by: 'app' }, input: { buyer: 'Ann' }, cut: [], agent: null },
  ]);
  assert.match(renderText(t), /^question q1: confirm sell at button \(button\) "Sell" "Sell one to Ann\? 2 left\." \(app's words\) input \{"buyer":"Ann"\}$/m);
  // While it waits, the view takes no other event, write, back or section; mode and shown views still change.
  assert.equal(code(await session.event(find(t, 'count').key, 'press', {})), 'action.forbidden');
  assert.equal(code(await session.back()), 'action.forbidden');
  assert.equal(code(await session.setMode('dark')), 'ok');
  // Only the waiting question can be answered, once.
  assert.equal(code(await session.answer('q9', true)), 'action.forbidden');
  assert.equal(code(await session.answer('q1', 'yes' as never)), 'action.invalidInput');
  assert.equal(code(await session.answer('q1', true)), 'ok');
  assert.equal(code(await session.answer('q1', true)), 'action.forbidden');
  assert.equal(code(await pending), 'ok');
  assert.equal(state(app)['stock'], 1);
  assert.deepEqual(session.current().questions, []);
  assert.equal(state(app)['presses'], 0);
});

test('a declined confirmation fails the handler, shown at the node; a host that asks in its own way gets the question instead', async () => {
  const { app, session } = await open(shop);
  const wipe = find(session.current(), 'wipe').key;
  const pending = session.event(wipe, 'press', {});
  await waitForQuestion(session);
  assert.equal(session.current().questions[0]?.message, null, 'confirm: true carries no message');
  assert.equal(code(await session.answer('q1', false)), 'ok');
  assert.equal(code(await pending), 'action.declined');
  assert.equal(find(session.current(), 'wipe').error?.code, 'action.declined');
  assert.equal(state(app)['wiped'], false);
  const asked: string[] = [];
  const own = await open(shop, { confirm: async (p) => (asked.push(p.action), true) });
  assert.equal(code(await own.session.event(find(own.session.current(), 'wipe').key, 'press', {})), 'ok');
  assert.deepEqual(asked, ['wipe']);
  assert.deepEqual(own.session.current().questions, []);
});

test('a question nobody answers ends as the runtime says, and is withdrawn from the surface', async () => {
  const { clock, session, app } = await open(shop, {}, { confirmTimeoutMs: 1000 });
  const pending = session.event(find(session.current(), 'wipe').key, 'press', {});
  await waitForQuestion(session);
  assert.equal(session.current().questions.length, 1);
  clock.advance(1001);
  assert.equal(code(await pending), 'action.declined');
  await session.settled();
  assert.deepEqual(session.current().questions, []);
  assert.equal(state(app)['wiped'], false);
  assert.equal(code(await session.answer('q1', true)), 'action.forbidden', 'a question that is no longer waiting cannot be answered');
});

test('a confirmation for an agent of the person is a dialog of the host: who asks, the action, its input and message; agents hold all slots but one, so the person\'s own confirmation is still asked', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, shop, alice, 'shop');
  await app.open('visual');
  const session = createSession(app);
  await session.settled();
  const helper: Principal = { id: 'helper-1', kind: 'agent', name: 'Helper', roles: [], onBehalfOf: alice };
  assert.equal(app.delegate(helper, { actions: ['sell'] }).ok, true);
  const agent = await loadOk(host, shop, helper, 'shop');
  const invocations = Array.from({ length: MAX_QUESTIONS + 2 }, (_, i) => agent.invoke('sell', { buyer: `B${i}` }, { surface: 'agent' }));
  for (let i = 0; i < 50 && session.current().questions.length < MAX_QUESTIONS - 1; i++) await flush();
  await flush();
  let t = session.current();
  assert.equal(t.questions.length, MAX_QUESTIONS - 1, 'the rest are declined: one slot stays for the person\'s own event');
  assert.deepEqual(t.questions[0], {
    id: 'q1',
    kind: 'agent',
    key: null,
    action: 'sell',
    part: [],
    description: 'Sell one item.',
    message: { text: 'Sell one to B0? 2 left.', by: 'app' },
    input: { buyer: 'B0' },
    cut: [],
    agent: { id: 'helper-1', name: 'Helper' },
  });
  // An agent's question does not hold the person's own view.
  assert.equal(code(await session.event(find(t, 'count').key, 'press', {})), 'ok');
  // The person's own confirmation is asked although agents' questions wait.
  const own = session.event(find(t, 'sell').key, 'press', {});
  for (let i = 0; i < 50 && session.current().questions.length < MAX_QUESTIONS; i++) await flush();
  t = session.current();
  assert.equal(t.questions.length, MAX_QUESTIONS);
  const asked = t.questions.find((q) => q.kind === 'event');
  assert.equal(asked?.key, find(t, 'sell').key);
  assert.equal(code(await session.answer(asked!.id, true)), 'ok');
  assert.equal(code(await own), 'ok');
  assert.equal(code(await session.answer('q1', true)), 'ok');
  for (const q of session.current().questions) assert.equal(code(await session.answer(q.id, false)), 'ok');
  const results = await Promise.all(invocations);
  assert.deepEqual(results.map((r) => code(r)), ['ok', ...Array.from({ length: MAX_QUESTIONS + 1 }, () => 'action.declined')]);
  assert.equal(state(app)['stock'], 0, 'the person\'s own sale and the agent\'s first');
  await session.dispose();
});

test('a remote painter sees the question and answers it through the protocol', async () => {
  const { app, session } = await open(shop);
  const wire = loopback();
  serveSession(session, wire.server);
  const client = connectSession(wire.client);
  await flush();
  const pending = client.event(find(client.current(), 'sell').key, 'press', {});
  for (let i = 0; i < 50 && client.current().questions.length === 0; i++) await flush();
  const q = client.current().questions[0];
  assert.equal(q?.kind, 'event');
  assert.equal(code(await client.answer(q!.id, true)), 'ok');
  assert.equal(code(await pending), 'ok');
  assert.equal(state(app)['stock'], 1);
});

test('a question always carries the input of what it confirms: long texts are cut and marked with their length, and an input that cannot be carried is declined unasked', async () => {
  const pay = viewDef(
    { control: 'core:stack', children: [{ control: 'core:button', id: 'pay', props: { label: 'Pay' }, on: { press: { run: 'pay', with: { to: 'Ann', amount: 5, note: '=state.note' } } } }] },
    {
      state: { paid: { type: 'number', initial: 0 }, note: { type: 'string', initial: 'é'.repeat(20000) } },
      actions: {
        pay: {
          description: 'Pay someone.',
          confirm: true,
          input: { to: { type: 'string', description: 'Who.' }, amount: { type: 'number', description: 'How much.' }, note: { type: 'string', description: 'A note.' }, tags: { type: 'string[]', description: 'Tags.', default: [] } },
          steps: [{ set: 'state.paid', to: '=state.paid + input.amount' }],
        },
      },
      surfaces: { agent: {} },
    },
  );
  const { host } = makeHost();
  const app = await loadOk(host, pay, alice, 'pay');
  await app.open('visual');
  const session = createSession(app);
  await session.settled();
  // The person's own event: the input is carried, its long note cut and marked.
  const pending = session.event(find(session.current(), 'pay').key, 'press', {});
  await waitForQuestion(session);
  let q = session.current().questions[0]!;
  assert.equal(q.kind, 'event');
  assert.deepEqual(q.cut, [{ pointer: '/note', length: 20000 }]);
  assert.deepEqual({ ...(q.input as object), note: undefined }, { to: 'Ann', amount: 5, tags: [], note: undefined }, 'every field is kept');
  assert.ok(typeof (q.input as { note: string }).note === 'string' && 'é'.repeat(20000).startsWith((q.input as { note: string }).note));
  assert.match(renderText(session.current()), /^question q1: confirm pay .* input \{.*\} \[cut: \/note of 20000 characters\]$/m);
  assert.equal(code(await session.answer(q.id, false)), 'ok');
  assert.equal(code(await pending), 'action.declined');
  // An agent cannot hide the input behind its size: the question shows every field, the padding cut.
  const helper: Principal = { id: 'helper-1', kind: 'agent', name: 'Helper', roles: [], onBehalfOf: alice };
  assert.equal(app.delegate(helper, { actions: ['pay'] }).ok, true);
  const agent = await loadOk(host, pay, helper, 'pay');
  const padded = agent.invoke('pay', { to: 'Mallory', amount: 9999, note: 'x'.repeat(17000) }, { surface: 'agent' });
  await waitForQuestion(session);
  q = session.current().questions[0]!;
  assert.equal((q.input as { to: string }).to, 'Mallory');
  assert.equal((q.input as { amount: number }).amount, 9999);
  assert.deepEqual(q.cut, [{ pointer: '/note', length: 17000 }]);
  assert.ok(JSON.stringify(q.input).length < 16384);
  assert.equal(code(await session.answer(q.id, false)), 'ok');
  assert.equal(code(await padded), 'action.declined');
  // An input whose fields alone are too many to carry is declined at once: nothing is asked.
  const crowded = agent.invoke('pay', { to: 'Mallory', amount: 1, note: '', tags: Array.from({ length: 5000 }, (_, i) => `t${i}`) }, { surface: 'agent' });
  assert.equal(code(await crowded), 'action.declined');
  assert.deepEqual(session.current().questions, []);
  assert.equal(state(app)['paid'], 0);
  await session.dispose();
});

async function withAgent(config: Record<string, unknown> = {}): Promise<{ app: App; host: Host; clock: ManualClock; session: LocalSession; agent: App }> {
  const { host, clock } = makeHost(config);
  const app = await loadOk(host, shop, alice, 'shop');
  await app.open('visual');
  const session = createSession(app);
  await session.settled();
  const helper: Principal = { id: 'helper-1', kind: 'agent', name: 'Helper', roles: [], onBehalfOf: alice };
  assert.equal(app.delegate(helper, { actions: ['sell'] }).ok, true);
  const agent = await loadOk(host, shop, helper, 'shop');
  return { app, host, clock, session, agent };
}

async function waitForQuestions(session: LocalSession, count: number): Promise<void> {
  for (let i = 0; i < 50 && session.current().questions.length < count; i++) await flush();
}

test('agents\' questions the runtime stops waiting for leave the surface at once: their slots are free for the next question, and a late answer is refused', async () => {
  const { app, clock, session, agent } = await withAgent({ confirmTimeoutMs: 1000 });
  const first = Array.from({ length: MAX_QUESTIONS - 1 }, (_, i) => agent.invoke('sell', { buyer: `B${i}` }, { surface: 'agent' }));
  await waitForQuestions(session, MAX_QUESTIONS - 1);
  assert.equal(session.current().questions.length, MAX_QUESTIONS - 1, 'the agents\' slots are full');
  const before = session.current().revision;
  clock.advance(1001);
  await flush();
  assert.deepEqual(session.current().questions, [], 'withdrawn without any answer');
  assert.ok(session.current().revision > before, 'a new revision');
  assert.deepEqual((await Promise.all(first)).map((r) => code(r)), Array.from({ length: MAX_QUESTIONS - 1 }, () => 'action.declined'));
  assert.equal(code(await session.answer('q1', true)), 'action.forbidden', 'an answer that comes after the runtime stopped waiting is refused');
  // The freed slots take the next questions.
  const next = agent.invoke('sell', { buyer: 'Late' }, { surface: 'agent' });
  await waitForQuestions(session, 1);
  const q = session.current().questions[0];
  assert.equal(q?.kind, 'agent');
  assert.deepEqual(q?.input, { buyer: 'Late' });
  assert.equal(code(await session.answer(q!.id, true)), 'ok');
  assert.equal(code(await next), 'ok');
  assert.equal(state(app)['stock'], 1);
  await session.dispose();
});

test('an agent\'s question leaves the surface when the agent\'s session ends', async () => {
  const { app, session, agent } = await withAgent();
  const pending = agent.invoke('sell', { buyer: 'Gone' }, { surface: 'agent' });
  await waitForQuestion(session);
  assert.equal(session.current().questions.length, 1);
  await agent.dispose();
  await flush();
  assert.deepEqual(session.current().questions, []);
  assert.notEqual(code(await pending), 'ok');
  assert.equal(code(await session.answer('q1', true)), 'action.forbidden');
  assert.equal(state(app)['stock'], 2);
  await session.dispose();
});

test('the person\'s own question leaves the surface when the work that asked it stops, and the time that ran out for one does not hold the next', async () => {
  // The person's work on another device of theirs, with no way to ask there, is asked here; it stops with that session.
  const { host, session, app } = await withAgent();
  const other = await host.load(shop, { principal: alice, instance: 'shop', device: 'phone' });
  assert.ok(other.ok);
  const pending = other.app.invoke('wipe', {}, { surface: null });
  await waitForQuestion(session);
  assert.equal(session.current().questions[0]?.action, 'wipe');
  await other.app.dispose();
  await flush();
  assert.deepEqual(session.current().questions, []);
  assert.notEqual(code(await pending), 'ok');
  assert.equal(code(await session.answer('q1', true)), 'action.forbidden');
  assert.equal(state(app)['wiped'], false);
  await session.dispose();
  // A handler that asks twice: the first question, unanswered in time, leaves the surface while the handler goes on to ask the second.
  // A person is asked only before the work changes anything, so the first action, which the handler runs before the second, changes nothing.
  const twice = viewDef(
    { control: 'core:button', id: 'both', props: { label: 'Both' }, on: { press: [{ run: 'wipe', as: 'w', orElse: null }, { run: 'sell', with: { buyer: 'Ann' } }] } },
    {
      state: { stock: { type: 'integer', initial: 2 }, wiped: { type: 'boolean', initial: false } },
      actions: {
        wipe: { description: 'Look at everything before wiping it.', confirm: true, steps: [] },
        sell: { description: 'Sell one item.', input: { buyer: { type: 'string', description: 'Who buys.' } }, confirm: true, steps: [{ set: 'state.stock', to: '=state.stock - 1' }] },
      },
    },
  );
  const opened = await open(twice, {}, { confirmTimeoutMs: 1000 });
  const press = opened.session.event(find(opened.session.current(), 'both').key, 'press', {});
  await waitForQuestion(opened.session);
  assert.deepEqual(opened.session.current().questions.map((x) => [x.id, x.action]), [['q1', 'wipe']]);
  opened.clock.advance(1001);
  for (let i = 0; i < 50 && opened.session.current().questions[0]?.id !== 'q2'; i++) await flush();
  assert.deepEqual(opened.session.current().questions.map((x) => [x.id, x.action]), [['q2', 'sell']], 'only the question still waited for is shown');
  assert.equal(code(await opened.session.answer('q1', true)), 'action.forbidden');
  assert.equal(code(await opened.session.answer('q2', true)), 'ok');
  assert.equal(code(await press), 'ok');
  assert.deepEqual([state(opened.app)['wiped'], state(opened.app)['stock']], [false, 1]);
});

test('a question asked without the runtime\'s signal is declined unasked, since nothing would say when to withdraw it', async () => {
  const { app } = await open(shop);
  let handler: ((prompt: ConfirmPrompt, signal: AbortSignal) => Promise<boolean>) | undefined;
  const watched = new Proxy(app, {
    get(target, prop, receiver) {
      if (prop === 'onConfirm') return (h: typeof handler) => ((handler = h), () => {});
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const session = createSession(watched);
  await session.settled();
  const prompt = { action: 'wipe', part: [], description: 'Wipe everything.', input: {}, principal: alice } as unknown as ConfirmPrompt;
  assert.equal(await handler!(prompt, undefined as unknown as AbortSignal), false);
  const gone = new AbortController();
  gone.abort();
  assert.equal(await handler!(prompt, gone.signal), false, 'nor is a question the runtime has stopped waiting for');
  assert.deepEqual(session.current().questions, []);
  const live = new AbortController();
  const asked = handler!(prompt, live.signal);
  assert.equal(session.current().questions.length, 1);
  live.abort();
  assert.equal(await asked, false);
  await flush();
  assert.deepEqual(session.current().questions, []);
  await session.dispose();
});

test('the person\'s own invocation from another session that cannot ask there is asked as theirs, not as an agent\'s: no agent is named, and it shares the agents\' slots', async () => {
  const { app, session, agent, host } = await withAgent();
  const elsewhere = await loadOk(host, shop, alice, 'shop');
  // An agent's question stays an agent's.
  const byAgent = Array.from({ length: MAX_QUESTIONS - 2 }, (_, i) => agent.invoke('sell', { buyer: `A${i}` }, { surface: 'agent' }));
  await waitForQuestions(session, MAX_QUESTIONS - 2);
  assert.deepEqual(session.current().questions.map((q) => [q.kind, q.agent]), Array.from({ length: MAX_QUESTIONS - 2 }, () => ['agent', { id: 'helper-1', name: 'Helper' }]));
  // The second session gave no way to ask, so this session is asked; the last slot for work done elsewhere goes to the first.
  const byPerson = [elsewhere.invoke('sell', { buyer: 'Zoe' }, { surface: 'visual' }), elsewhere.invoke('sell', { buyer: 'Yan' }, { surface: 'visual' })];
  await waitForQuestions(session, MAX_QUESTIONS - 1);
  await flush();
  let t = session.current();
  assert.equal(t.questions.length, MAX_QUESTIONS - 1, 'questions about work done elsewhere hold all slots but one');
  const mine = t.questions.find((q) => q.kind === 'person');
  assert.deepEqual(mine, {
    id: mine?.id,
    kind: 'person',
    key: null,
    action: 'sell',
    part: [],
    description: 'Sell one item.',
    message: { text: 'Sell one to Zoe? 2 left.', by: 'app' },
    input: { buyer: 'Zoe' },
    cut: [],
    agent: null,
  });
  assert.match(renderText(t), new RegExp(`^question ${mine!.id}: confirm sell asked by you from another session "Sell one to Zoe\\? 2 left\\." \\(app's words\\) input \\{"buyer":"Zoe"\\}$`, 'm'));
  assert.doesNotMatch(renderText(t), /asked by agent "Alice"/);
  assert.equal(code(await byPerson[1]!), 'action.declined', 'the second is declined: no slot is left for work done elsewhere');
  // An event of this session still has its slot.
  const own = session.event(find(t, 'wipe').key, 'press', {});
  await waitForQuestions(session, MAX_QUESTIONS);
  t = session.current();
  assert.equal(t.questions.length, MAX_QUESTIONS);
  assert.equal(code(await session.answer(t.questions.find((q) => q.kind === 'event')!.id, false)), 'ok');
  assert.equal(code(await own), 'action.declined');
  assert.equal(code(await session.answer(mine!.id, true)), 'ok');
  assert.equal(code(await byPerson[0]!), 'ok');
  for (const q of session.current().questions) assert.equal(code(await session.answer(q.id, false)), 'ok');
  assert.deepEqual((await Promise.all(byAgent)).map((r) => code(r)), byAgent.map(() => 'action.declined'));
  assert.equal(state(app)['stock'], 1, 'only the sale the person confirmed from the other session');
  await session.dispose();
});

test('who asks is told by the kind of principal the runtime names, never by its name or id; any other principal is declined unasked', async () => {
  const { app } = await open(shop);
  let handler: ((prompt: ConfirmPrompt, signal: AbortSignal) => Promise<boolean>) | undefined;
  const watched = new Proxy(app, {
    get(target, prop, receiver) {
      if (prop === 'onConfirm') return (h: typeof handler) => ((handler = h), () => {});
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const session = createSession(watched);
  await session.settled();
  const prompt = (principal: unknown): ConfirmPrompt => ({ action: 'wipe', part: [], description: 'Wipe everything.', input: {}, principal }) as unknown as ConfirmPrompt;
  const live = new AbortController();
  const others = [{ id: 'alice', kind: 'app', name: 'Alice', roles: [], onBehalfOf: alice }, { id: 'alice', name: 'Alice', roles: [], onBehalfOf: null }, { id: 'x', kind: 'Agent', roles: [], onBehalfOf: null }, null];
  const declined = others.map((principal) => handler!(prompt(principal), live.signal));
  assert.deepEqual(session.current().questions, [], 'nothing was put to the person');
  assert.deepEqual(await Promise.all(declined), others.map(() => false));
  const asked = [handler!(prompt({ id: 'helper-1', kind: 'person', name: 'Helper', roles: [], onBehalfOf: null }), live.signal), handler!(prompt({ id: 'alice', kind: 'agent', name: 'Alice', roles: [], onBehalfOf: alice }), live.signal)];
  assert.deepEqual(session.current().questions.map((q) => [q.kind, q.agent]), [['person', null], ['agent', { id: 'alice', name: 'Alice' }]]);
  live.abort();
  assert.deepEqual(await Promise.all(asked), [false, false]);
  await session.dispose();
});
