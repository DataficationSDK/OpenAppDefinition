import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code, find, flush, loopback, open, state, viewDef } from './helpers.ts';
import { connectSession, renderText, serveSession } from '../src/index.ts';
import type { ResolvedView, ViewSession, ViewTransport } from '../src/index.ts';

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
  const trees: ResolvedView[] = [];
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
  assert.equal(client.current().view, 'other');
  assert.equal(code(await client.setMode('dark')), 'ok');
  await flush();
  assert.equal(client.current().design.mode, 'dark');
  assert.equal(code(await client.back()), 'ok');
  await flush();
  assert.equal(client.current().view, 'home');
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
    JSON.stringify({ v: 2, type: 'event', id: 1, key: pressKey, name: 'press' }),
    JSON.stringify({ v: 1, type: 'event', key: pressKey, name: 'press' }),
    JSON.stringify({ v: 1, type: 'event', id: -1, key: pressKey, name: 'press' }),
    JSON.stringify({ v: 1, type: 'event', id: 1.5, key: pressKey, name: 'press' }),
    JSON.stringify({ v: 1, type: 'event', id: 1, key: 5, name: 'press' }),
    JSON.stringify({ v: 1, type: 'dispatch', id: 1, pointer: '/surfaces/visual/views/home/body/children/0/on/press' }),
    JSON.stringify({ v: 1, type: 'write', id: 1, path: 'state.n', value: 99 }),
    JSON.stringify({ v: 1, type: 'event', id: 1, key: pressKey, name: 'press', payload: {}, pad: 'x'.repeat(5000) }),
    42,
    { v: 1, type: 'event' },
  ];
  for (const m of hostile) deliver(m as string);
  await flush();
  assert.equal(state(local.app)['n'], 0);
  const answers = out.slice(1).map((t) => JSON.parse(t));
  assert.deepEqual(answers, [{ v: 1, type: 'result', id: 1, result: { ok: false, error: { code: 'action.forbidden', message: 'the request is malformed' } } }], 'only the request with a valid id and a bad key is answered, with a refusal');
  out.length = 1;
  // Fields a client adds are never read: locals, pointer and path have no effect.
  deliver(JSON.stringify({ v: 1, type: 'event', id: 7, key: firstKey, name: 'press', locals: { it: 'forged' }, pointer: '/surfaces/visual/views/home/body/children/0/on/press', path: 'state.n' }));
  await flush();
  assert.equal(state(local.app)['picked'], 'first');
  assert.equal(state(local.app)['n'], 0);
  const answer = out.map((t) => JSON.parse(t)).find((m) => m.type === 'result');
  assert.deepEqual(answer, { v: 1, type: 'result', id: 7, result: { ok: true } });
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
  for (const m of ['nonsense', '{}', JSON.stringify({ v: 1, type: 'tree', tree: { revision: 'x' } }), JSON.stringify({ v: 1, type: 'result', id: 99, result: {} })]) deliver(m);
  assert.equal(client.current().revision, 0);
  const tree = (revision: number) => JSON.stringify({ v: 1, type: 'tree', tree: { revision, view: 'v', title: null, canGoBack: false, root: null, design: { id: '', version: '', mode: null, tokens: {} }, diagnostics: [] } });
  deliver(tree(3));
  deliver(tree(2));
  assert.equal(client.current().revision, 3);
  await client.dispose();
  assert.equal(code(await client.back()), 'action.failed');
});
