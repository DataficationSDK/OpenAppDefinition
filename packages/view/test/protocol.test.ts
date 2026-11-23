import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code, find, flush, loopback, open, state, viewDef, viewName } from './helpers.ts';
import { connectSession, emptySurface, renderText, serveSession } from '../src/index.ts';
import type { ResolvedSurface, ViewSession, ViewTransport } from '../src/index.ts';

const definition = viewDef(
  {
    control: 'core:stack',
    children: [
      { control: 'core:button', id: 'press', props: { label: 'Press' }, on: { press: { set: 'state.n', to: '=state.n + 1' } } },
      { control: 'core:button', id: 'item', each: { in: 'state.items', as: 'it', key: 'it' }, props: { label: '=it' }, on: { press: { set: 'state.picked', to: '=it' } } },
      { control: 'core:textInput', id: 'name', props: { label: 'Name' }, bind: { value: 'state.name' } },
      { control: 'core:button', id: 'go', props: { label: 'Go' }, on: { press: { navigate: 'other' } } },
    ],
  },
  { state: { n: { type: 'integer', initial: 0 }, items: { type: 'string[]', initial: ['first', 'second'] }, picked: { type: 'string?' }, name: { type: 'string?' } } },
  { other: { title: 'Other', body: { control: 'core:text', props: { value: '=`n is ${state.n}`' } } } },
);

async function remote(options: Parameters<typeof open>[1] = {}) {
  const local = await open(definition, options);
  const wire = loopback();
  const server = serveSession(local.session, wire.server);
  const client = connectSession(wire.client);
  await flush();
  return { ...local, server, client, wire };
}

test('a remote session carries the tree, events, inputs, back and mode changes', async () => {
  const { app, session, client } = await remote();
  assert.equal(renderText(client.current()), renderText(session.current()));
  const trees: ResolvedSurface[] = [];
  client.subscribe((t) => trees.push(t));
  assert.equal(code(await client.event(find(client.current(), 'press').key, 'press', {})), 'ok');
  await flush();
  assert.equal(state(app)['n'], 1);
  assert.equal(code(await client.event(find(client.current(), 'second').key, 'press')), 'ok');
  assert.equal(state(app)['picked'], 'second');
  assert.equal(code(await client.input(find(client.current(), 'name').key, 'value', 'Ada')), 'ok');
  assert.equal(state(app)['name'], 'Ada');
  assert.equal(code(await client.input(find(client.current(), 'name').key, 'label', 'x')), 'action.forbidden');
  assert.equal(code(await client.event(find(client.current(), 'go').key, 'press', {})), 'ok');
  await flush();
  assert.equal(viewName(client.current()), 'other');
  assert.equal(code(await client.setMode('dark')), 'ok');
  await flush();
  assert.equal(client.current().design.mode, 'dark');
  assert.equal(code(await client.back()), 'ok');
  await flush();
  assert.equal(viewName(client.current()), 'home');
  assert.ok(trees.length >= 3);
  assert.equal(renderText(client.current()), renderText(session.current()));
  assert.ok(Object.isFrozen(client.current()));
});

/** The same steps on any session: returns what each step answered and the outline after it. */
async function script(s: ViewSession, settle: () => Promise<void>): Promise<string[]> {
  const out: string[] = [];
  const step = async (label: string, run: () => Promise<{ ok: boolean; error?: { code: string } }>) => {
    const r = await run();
    await settle();
    out.push(`${label}: ${code(r)}\n${renderText(s.current())}`);
  };
  await step('press', () => s.event(find(s.current(), 'press').key, 'press', {}));
  await step('press first', () => s.event(find(s.current(), 'first').key, 'press', {}));
  await step('bad payload', () => s.event(find(s.current(), 'press').key, 'press', { extra: true }));
  await step('type', () => s.input(find(s.current(), 'name').key, 'value', 'Grace'));
  await step('wrong type', () => s.input(find(s.current(), 'name').key, 'value', 5));
  await step('unknown key', () => s.event('nope', 'press', {}));
  await step('go', () => s.event(find(s.current(), 'go').key, 'press', {}));
  await step('dark', () => s.setMode('dark'));
  await step('back', () => s.back());
  await step('back again', () => s.back());
  return out;
}

test('loopback equivalence: the same steps through the protocol give the same answers and the same trees as a local session', async () => {
  const local = await open(definition);
  const viaWire = await remote();
  const a = await script(local.session, () => local.session.settled());
  const b = await script(viaWire.client, async () => {
    await viaWire.session.settled();
    await flush();
  });
  assert.deepEqual(b, a);
  assert.deepEqual(state(viaWire.app), state(local.app));
});

test('the server ignores malformed, oversized, unknown and versionless messages, and never lets a client supply locals, pointers or paths', async () => {
  const local = await open(definition);
  const out: string[] = [];
  let deliver: (t: string) => void = () => {};
  const transport: ViewTransport = { send: (t) => out.push(t), listen: (h) => ((deliver = h), () => {}) };
  serveSession(local.session, transport, { maxMessageLength: 4096 });
  assert.equal(JSON.parse(out[0]!).type, 'tree', 'the current tree is pushed at once');
  const pressKey = find(local.session.current(), 'press').key;
  const firstKey = find(local.session.current(), 'first').key;
  const hostile: unknown[] = [
    'not json',
    '',
    '[]',
    'null',
    JSON.stringify({ type: 'event', id: 1, key: pressKey, name: 'press' }),
    JSON.stringify({ v: 1, type: 'event', id: 1, key: pressKey, name: 'press' }),
    JSON.stringify({ v: 2, type: 'event', key: pressKey, name: 'press' }),
    JSON.stringify({ v: 2, type: 'event', id: -1, key: pressKey, name: 'press' }),
    JSON.stringify({ v: 2, type: 'event', id: 1.5, key: pressKey, name: 'press' }),
    JSON.stringify({ v: 2, type: 'event', id: 1, key: 5, name: 'press' }),
    JSON.stringify({ v: 2, type: 'dispatch', id: 1, pointer: '/surfaces/visual/views/home/body/children/0/on/press' }),
    JSON.stringify({ v: 2, type: 'write', id: 1, path: 'state.n', value: 99 }),
    JSON.stringify({ v: 2, type: 'event', id: 1, key: pressKey, name: 'press', payload: {}, pad: 'x'.repeat(5000) }),
    42,
    { v: 2, type: 'event' },
  ];
  for (const m of hostile) deliver(m as string);
  await flush();
  assert.equal(state(local.app)['n'], 0);
  const answers = out.slice(1).map((t) => JSON.parse(t));
  assert.deepEqual(answers, [{ v: 2, type: 'result', id: 1, result: { ok: false, error: { code: 'action.forbidden', message: 'the request is malformed' } } }], 'only the request with a valid id and a bad key is answered, with a refusal');
  out.length = 1;
  // Fields a client adds are never read: locals, pointer and path have no effect.
  deliver(JSON.stringify({ v: 2, type: 'event', id: 7, key: firstKey, name: 'press', locals: { it: 'forged' }, pointer: '/surfaces/visual/views/home/body/children/0/on/press', path: 'state.n' }));
  await flush();
  assert.equal(state(local.app)['picked'], 'first');
  assert.equal(state(local.app)['n'], 0);
  const answer = out.map((t) => JSON.parse(t)).find((m) => m.type === 'result');
  assert.deepEqual(answer, { v: 2, type: 'result', id: 7, result: { ok: true } });
});

test('the server bounds unanswered requests per client, and a closed server tells the client', async () => {
  const local = await open(definition);
  const wire = loopback();
  const server = serveSession(local.session, wire.server, { maxPending: 4 });
  const client = connectSession(wire.client);
  await flush();
  const key = find(client.current(), 'press').key;
  const results = await Promise.all(Array.from({ length: 50 }, () => client.event(key, 'press', {})));
  assert.equal(results.filter((r) => r.ok).length, 4);
  assert.ok(results.filter((r) => !r.ok).every((r) => code(r) === 'action.forbidden'));
  assert.equal(state(local.app)['n'], 4);
  server.close();
  await flush();
  assert.equal(code(await client.event(key, 'press', {})), 'action.failed');
});

test('a client refuses to send a request larger than a server would take', async () => {
  const { client, app } = await remote();
  const r = await client.input(find(client.current(), 'name').key, 'value', 'x'.repeat(70000));
  assert.equal(code(r), 'action.invalidInput');
  assert.equal(state(app)['name'], null);
});

test('a client never throws on a bad server and drops trees older than the one it has', async () => {
  let deliver: (t: string) => void = () => {};
  const client = connectSession({ send: () => {}, listen: (h) => ((deliver = h), () => {}) });
  for (const m of ['nonsense', '{}', JSON.stringify({ v: 2, type: 'tree', tree: { revision: 'x' } }), JSON.stringify({ v: 2, type: 'result', id: 99, result: {} })]) deliver(m);
  assert.equal(client.current().revision, 0);
  const tree = (revision: number) => JSON.stringify({ v: 2, type: 'tree', tree: { ...emptySurface(), revision } });
  deliver(JSON.stringify({ v: 2, type: 'tree', tree: { ...emptySurface(), revision: 5, views: [{ root: 'not a node' }] } }));
  deliver(JSON.stringify({ v: 1, type: 'tree', tree: { ...emptySurface(), revision: 6 } }));
  assert.equal(client.current().revision, 0, 'a malformed surface and one of another version are dropped');
  deliver(tree(3));
  deliver(tree(2));
  assert.equal(client.current().revision, 3);
  await client.dispose();
  assert.equal(code(await client.back()), 'action.failed');
});

test('the new requests are checked like the others: malformed ones are refused, and the session decides the rest', async () => {
  const local = await open(definition);
  const out: string[] = [];
  let deliver: (t: string) => void = () => {};
  serveSession(local.session, { send: (t) => out.push(t), listen: (h) => ((deliver = h), () => {}) });
  out.length = 0;
  const requests: unknown[] = [
    { v: 2, type: 'section', id: 1 },
    { v: 2, type: 'section', id: 2, view: 7 },
    { v: 2, type: 'section', id: 3, view: 'x'.repeat(500) },
    { v: 2, type: 'answer', id: 4, question: 'q1' },
    { v: 2, type: 'answer', id: 5, question: 'q1', yes: 'yes' },
    { v: 2, type: 'answer', id: 6, question: { id: 'q1' }, yes: true },
    { v: 2, type: 'shown', id: 7, count: '2' },
    { v: 2, type: 'shown', id: 8, count: 1.5 },
    { v: 2, type: 'section', id: 9, view: 'other' },
    { v: 2, type: 'answer', id: 10, question: 'q1', yes: true },
    { v: 2, type: 'shown', id: 11, count: 4 },
    { v: 2, type: 'shown', id: 12, count: 2 },
  ];
  for (const r of requests) deliver(JSON.stringify(r));
  await flush();
  const results = new Map(out.map((t) => JSON.parse(t)).filter((m) => m.type === 'result').map((m) => [m.id, m.result]));
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) assert.deepEqual(results.get(id), { ok: false, error: { code: 'action.forbidden', message: 'the request is malformed' } }, `request ${id}`);
  assert.equal(code(results.get(9)), 'action.forbidden', 'the app declares no sections');
  assert.equal(code(results.get(10)), 'action.forbidden', 'no question is waiting');
  assert.equal(code(results.get(11)), 'action.invalidInput', 'at most three views are shown');
  assert.equal(code(results.get(12)), 'ok');
  assert.equal(local.session.current().shown, 2);
  assert.equal(viewName(local.session.current()), 'home');
});

test('a hello gets the surface only when the client has not been sent the current revision, with one resend per revision', async () => {
  const { session, wire } = await remote();
  const trees = (): number => wire.sent.toClient.filter((t) => (JSON.parse(t) as { type: string }).type === 'tree').length;
  const hello = JSON.stringify({ v: 2, type: 'hello' });
  // The server sent the surface when it started, and the client's hello on connecting had it sent once more.
  const before = trees();
  assert.equal(before, 2);
  // A flood of hellos for the same revision sends nothing more.
  for (let i = 0; i < 100; i++) wire.client.send(hello);
  await flush();
  assert.equal(trees(), before);
  // A new revision is pushed, and a hello after it may have it resent once.
  assert.equal(code(await session.setMode('dark')), 'ok');
  await flush();
  const after = trees();
  assert.equal(after, before + 1);
  for (let i = 0; i < 10; i++) wire.client.send(hello);
  await flush();
  assert.equal(trees(), after + 1);
});

test('answers, shown views and modes have their own allowance: requests queued behind a waiting question never block its answer', async () => {
  const asking = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:button', id: 'wipe', props: { label: 'Wipe' }, on: { press: { run: 'wipe' } } },
        { control: 'core:button', id: 'count', props: { label: 'Count' }, on: { press: { set: 'state.n', to: '=state.n + 1' } } },
      ],
    },
    { state: { n: { type: 'integer', initial: 0 }, wiped: { type: 'boolean', initial: false } }, actions: { wipe: { description: 'Wipe.', confirm: true, steps: [{ set: 'state.wiped', to: true }] } } },
  );
  const local = await open(asking);
  const wire = loopback();
  serveSession(local.session, wire.server, { maxPending: 4 });
  const client = connectSession(wire.client);
  await flush();
  const wiping = client.event(find(client.current(), 'wipe').key, 'press', {});
  for (let i = 0; i < 50 && client.current().questions.length === 0; i++) await flush();
  const q = client.current().questions[0];
  assert.ok(q !== undefined);
  // The painter keeps sending until every ordinary slot is taken.
  const queued = Array.from({ length: 10 }, () => client.event(find(client.current(), 'count').key, 'press', {}));
  await flush();
  assert.equal(code(await client.setMode('dark')), 'ok');
  assert.equal(code(await client.setShown(2)), 'ok');
  assert.equal(code(await client.answer(q!.id, true)), 'ok', 'the answer is not refused for want of a slot');
  assert.equal(code(await wiping), 'ok');
  assert.equal(state(local.app)['wiped'], true);
  const results = await Promise.all(queued);
  assert.ok(results.every((r) => code(r) === 'action.forbidden'), 'requests sent while the question waited were refused or queued past the bound');
});

test('a client takes questions of every kind a surface carries and drops a surface with a question of any other kind', async () => {
  let deliver: (t: string) => void = () => {};
  const client = connectSession({ send: () => {}, listen: (h) => ((deliver = h), () => {}) });
  const question = (kind: unknown) => ({ id: 'q1', kind, key: null, action: 'sell', part: [], description: 'Sell one item.', message: null, input: {}, cut: [], agent: null });
  const tree = (revision: number, questions: unknown[]) => JSON.stringify({ v: 2, type: 'tree', tree: { ...emptySurface(), revision, questions } });
  deliver(tree(1, [question('person')]));
  assert.equal(client.current().revision, 1);
  assert.equal(client.current().questions[0]?.kind, 'person');
  assert.match(renderText(client.current()), /^question q1: confirm sell asked by you from another session input \{\}$/m);
  for (const [i, bad] of [['robot'], [undefined], ['Person'], ['agent ']].entries()) deliver(tree(2 + i, [question(bad[0])]));
  deliver(tree(9, ['not a question']));
  assert.equal(client.current().revision, 1, 'a surface with a question of an unknown kind is dropped');
  deliver(tree(10, [question('event'), { ...question('agent'), id: 'q2', agent: { id: 'helper-1', name: 'Helper' } }]));
  assert.deepEqual(client.current().questions.map((q) => q.kind), ['event', 'agent']);
  await client.dispose();
});
