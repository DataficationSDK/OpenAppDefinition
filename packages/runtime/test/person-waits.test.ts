/**
 * Work never holds the instance while it waits on a person (core section
 * 8.2). Alice and Bob share one instance. Alice's work asks her to pick a
 * value (an interactive operation whose provider answers when the test says
 * so); meanwhile others act, an agent acts, timers fall due and rules react.
 * Work that waited continues where it stopped, in a unit of its own, with
 * what it bound before the wait and the state and time of continuing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, agentFor, alice, bob, def, loadOk, makeHost, openSession, state, testRegistry, ticks } from './helpers.ts';
import { MemoryStorage } from '../src/index.ts';
import type { MemoryRegistry } from '@openappdefinition/core';
import type { App, Approver, ConfirmPrompt } from '../src/index.ts';

const NONE = { surface: null } as const;
const VISUAL = { surface: 'visual' } as const;
const LOOKUP = 'org.openappdefinition.test:lookup';
const PRESS = '/surfaces/visual/views/home/body/on/press';

function shared(): ReturnType<typeof def> {
  return def({
    capabilities: { kv: { contract: 't:lookup', description: 'Values.' } },
    grants: { r: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' }, w: { capability: 'kv', scopes: ['lookup.write'], reason: 'Write.' } },
    state: {
      presses: { type: 'integer', scope: 'shared', initial: 0 },
      seen: { type: 'integer', scope: 'shared', initial: 0 },
      ticks: { type: 'integer', scope: 'shared', initial: 0 },
      picked: { type: 'string[]', scope: 'shared', initial: [] },
      lastPick: { type: 'string', scope: 'shared', initial: '' },
      open: { type: 'boolean', scope: 'shared', initial: true },
      trace: { type: 'any', scope: 'shared', initial: null },
      n: { type: 'integer', scope: 'shared', initial: 0 },
      got: { type: 'string', scope: 'shared', initial: '' },
    },
    actions: {
      // The person's step first, then the writes that use it; what must still hold afterwards is in `require`.
      pickOne: {
        description: 'Pick one.',
        require: [{ that: 'state.open', message: 'Closed.' }],
        steps: [
          { let: 'before', to: '=state.presses' },
          { let: 'askedAt', to: '=env.now' },
          { call: 'kv.pick', as: 'v' },
          { append: 'state.picked', value: '=v' },
          { set: 'state.trace', to: { before: '=before', after: '=state.presses', askedAt: '=askedAt', now: '=env.now' } },
          { return: '=v' },
        ],
      },
      press: { description: 'Press.', steps: [{ set: 'state.presses', to: '=state.presses + 1' }] },
      close: { description: 'Close.', steps: [{ set: 'state.open', to: false }] },
      bump: { description: 'Bump.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
      reset: { description: 'Reset.', steps: [{ set: 'state.n', to: 0 }] },
      writeThenGet: { description: 'Write, then read.', steps: [{ set: 'state.n', to: 7 }, { call: 'kv.get', with: { key: 'k' }, as: 'g' }, { set: 'state.got', to: '=string(g)' }] },
    },
    rules: {
      tick: { description: 'Tick.', when: { every: 'PT1M', foreground: true }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] },
      react: { description: 'React.', when: { changes: 'state.presses' }, do: [{ set: 'state.seen', to: '=event.current' }] },
      remember: { description: 'Remember.', when: { changes: 'state.picked' }, do: [{ set: 'state.lastPick', to: "=string(last(state.picked))" }] },
      onN: { description: 'On n.', when: { changes: 'state.n' }, do: [{ call: 'kv.get', with: { key: 'r' }, as: 'g', orElse: '=error.code' }, { set: 'state.got', to: '=string(g)' }] },
    },
    surfaces: {
      agent: {},
      visual: {
        start: 'home',
        views: {
          home: {
            state: { busy: { type: 'boolean', initial: false } },
            body: { control: 'core:button', props: { label: 'Pick' }, on: { press: [{ set: 'view.busy', to: true }, { run: 'pickOne' }] } },
          },
        },
      },
    },
  });
}

interface Asked {
  person: string | undefined;
  answer: (v: string) => void;
}

async function setUp(config: Parameters<typeof makeHost>[0] = {}) {
  const asked: Asked[] = [];
  const registry = testRegistry();
  const kv = new FakeProvider('com.example.kv', LOOKUP, {
    pick: (_input, ctx) => new Promise<string>((answer) => asked.push({ person: ctx.person?.id, answer })),
    get: () => 'value',
  });
  const { host, clock } = makeHost({ providers: [kv], registry, ...config });
  const a = await loadOk(host, shared(), alice, 'team');
  await a.open('visual');
  const b = await openSession(host, a, bob);
  await b.open('visual');
  const answer = (person: string, v: string): void => {
    const i = asked.findIndex((x) => x.person === person);
    assert.ok(i >= 0, `${person} is being asked`);
    asked.splice(i, 1)[0]!.answer(v);
  };
  return { host, clock, kv, a, b, asked, answer, registry };
}

/** What a piece of work ended with after the pending callbacks ran, or `waiting`. */
async function soon<T>(work: Promise<T>): Promise<T | 'waiting'> {
  return Promise.race([work, ticks().then(() => 'waiting' as const)]);
}

type Rec = { id: string; kind: string; principal?: { id: string }; data?: Record<string, unknown> };

function records(host: Awaited<ReturnType<typeof setUp>>['host'], app: App): Rec[] {
  return host.audit.query({ app: app.ref }) as unknown as Rec[];
}

test('while one person\'s interactive call waits, another person\'s action, an agent\'s action and a one-minute timer go on, in the order the audit log shows', async () => {
  const { host, clock, kv, a, b, answer } = await setUp();
  const ag = await openSession(host, a, agentFor(bob), { via: b });
  const pick = a.invoke('pickOne', {}, VISUAL);
  await ticks();
  assert.equal(kv.count('pick'), 1, 'Alice is being asked');
  const bobs = await soon(b.invoke('press', {}, VISUAL));
  assert.ok(bobs !== 'waiting' && bobs.ok, 'Bob\'s press ends while Alice is asked');
  assert.equal(state(b)['seen'], 1, 'the rule that reacts to it ran');
  const agents = await soon(ag.invoke('press', {}));
  assert.ok(agents !== 'waiting' && agents.ok, 'the agent\'s action ends while Alice is asked');
  clock.advance(60_000);
  await ticks();
  assert.equal(state(b)['ticks'], 2, 'the minute timer fired on time, once in each person\'s session');
  assert.deepEqual(state(b)['picked'], [], 'nothing of Alice\'s work is seen before she answers');
  answer('alice', 'photo-1');
  const r = await pick;
  assert.ok(r.ok && r.output === 'photo-1', JSON.stringify(r));
  assert.deepEqual(state(b)['picked'], ['photo-1']);
  assert.equal(state(b)['lastPick'], 'photo-1', 'the rules the continued work triggered ran before its caller was told');
  const log = records(host, a);
  const at = (find: (x: Rec) => boolean, what: string): number => {
    const i = log.findIndex(find);
    assert.ok(i >= 0, what);
    return i;
  };
  const action = (who: string, name: string, phase: string) => (x: Rec) => x.kind === 'action' && x.principal?.id === who && x.data?.['action'] === name && x.data?.['phase'] === phase;
  const order = [
    at(action('alice', 'pickOne', 'invoke'), 'Alice\'s invocation'),
    at(action('bob', 'press', 'result'), 'Bob\'s press'),
    at(action(agentFor(bob).id, 'press', 'result'), 'the agent\'s press'),
    at((x) => x.kind === 'timer' && x.data?.['rule'] === 'tick', 'the timer'),
    at((x) => x.kind === 'operation' && x.data?.['operation'] === 'pick', 'Alice\'s step'),
    at(action('alice', 'pickOne', 'result'), 'Alice\'s result'),
  ];
  assert.deepEqual([...order].sort((x, y) => x - y), order, `in the order it happened: ${JSON.stringify(order)}`);
});

test('the work continues with the names it bound before the wait, the state of the moment it continues, and env.now of that moment', async () => {
  const { clock, a, b, answer } = await setUp();
  const t0 = clock.now();
  const pick = a.invoke('pickOne', {}, VISUAL);
  await ticks();
  assert.ok((await soon(b.invoke('press', {}, VISUAL))) !== 'waiting');
  clock.advance(5_000);
  answer('alice', 'p');
  const r = await pick;
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(state(a)['trace'], { before: 0, after: 1, askedAt: t0, now: clock.now() }, 'bound before: 0; read after: 1; now: the time of continuing');
  assert.notEqual(clock.now(), t0);
});

test('a require that stopped holding while the person chose ends the work: nothing is written, the answer is dropped, and no onError handles it', async () => {
  const { a, b, answer, kv } = await setUp();
  const pick = a.invoke('pickOne', {}, VISUAL);
  await ticks();
  assert.ok((await soon(b.invoke('close', {}, VISUAL))) !== 'waiting', 'Bob closes while Alice is asked');
  answer('alice', 'p');
  const r = await pick;
  assert.deepEqual(!r.ok && r.error, { code: 'action.refused', message: 'Closed.', by: 'app' });
  assert.deepEqual(state(a)['picked'], []);
  assert.equal(state(a)['trace'], null);
  assert.equal(kv.count('pick'), 1);
});

test('two people suspended at once each continue with their own answer', async () => {
  const { a, b, answer, kv } = await setUp();
  const alices = a.invoke('pickOne', {}, VISUAL);
  await ticks();
  const bobs = b.invoke('pickOne', {}, VISUAL);
  await ticks();
  assert.equal(kv.count('pick'), 2, 'both are asked at once');
  answer('bob', 'from-bob');
  assert.deepEqual(await soon(bobs), { ok: true, output: 'from-bob', record: (await bobs).record, input: {} });
  answer('alice', 'from-alice');
  const ra = await alices;
  assert.ok(ra.ok && ra.output === 'from-alice');
  assert.deepEqual(state(a)['picked'], ['from-bob', 'from-alice'], 'in the order they answered');
});

test('work suspended when its person\'s session ends writes nothing, and holds nobody', async () => {
  for (const when of ['while asked', 'as the answer arrives'] as const) {
    const { a, b, answer, kv } = await setUp();
    const pick = a.invoke('pickOne', {}, VISUAL);
    await ticks();
    if (when === 'as the answer arrives') answer('alice', 'late');
    const ended = a.dispose();
    const r = await pick;
    await ended;
    assert.equal(r.ok, false, when);
    assert.equal(!r.ok && r.error.code, 'action.failed', when);
    assert.deepEqual(state(b)['picked'], [], `${when}: nothing written`);
    if (when === 'while asked') assert.equal(kv.calls[0]!.signal.aborted, true, 'the provider is told the step is no longer wanted');
    assert.ok((await soon(b.invoke('press', {}, VISUAL))) !== 'waiting', `${when}: Bob is not held`);
  }
});

test('a visual handler suspends too: its view state and the person\'s answer are kept, and others go on meanwhile', async () => {
  const { a, b, answer } = await setUp();
  const press = a.dispatch(PRESS, VISUAL);
  await ticks();
  assert.ok((await soon(b.invoke('press', {}, VISUAL))) !== 'waiting');
  answer('alice', 'h');
  const r = await press;
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.ok && r.viewState?.['busy'], true, 'the view state written before the wait');
  assert.deepEqual(state(a)['picked'], ['h']);
});

test('a confirmation asked inside a handler\'s work holds nobody, and the work continues with the answer', async () => {
  const { a, b, host } = await setUp();
  void host;
  const d = shared() as unknown as { actions: Record<string, { confirm?: unknown }>; surfaces: { visual: { views: { home: { body: { on: { press: unknown } } } } } } };
  d.actions['reset']!.confirm = true;
  d.surfaces.visual.views.home.body.on.press = [{ run: 'reset' }, { run: 'bump' }];
  const c = await loadOk(host, d, alice, 'confirming');
  await c.open('visual');
  const other = await openSession(host, c, bob);
  assert.ok((await other.invoke('bump', {}, VISUAL)).ok);
  let yes!: (v: boolean) => void;
  const prompts: ConfirmPrompt[] = [];
  const press = c.dispatch(PRESS, { ...VISUAL, confirm: (p) => (prompts.push(p), new Promise<boolean>((r) => (yes = r))) });
  await ticks();
  assert.equal(prompts.length, 1);
  assert.ok((await soon(other.invoke('bump', {}, VISUAL))) !== 'waiting', 'Bob is not held by the question');
  assert.equal(state(c)['n'], 2);
  yes(true);
  assert.ok((await press).ok);
  assert.equal(state(c)['n'], 1, 'reset, then bumped');
  void a;
  void b;
});

test('a request asked at a call made after the work changed something holds the instance no longer than a call\'s limit; the question stays open, and its answer serves the next try', async () => {
  const CALL = 30_000;
  const asked: string[] = [];
  let decide!: () => void;
  const approver: Approver = {
    decide(requests, ctx) {
      if (ctx.moment !== 'call') return Promise.resolve(Object.fromEntries(requests.map((r) => [r.key, {}])));
      asked.push(...requests.map((r) => r.key));
      return new Promise((resolve) => (decide = () => resolve(Object.fromEntries(requests.map((r) => [r.key, {}])))));
    },
  };
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { stash: () => true, peek: () => 'p' });
  const { host, clock } = makeHost({ providers: [vault], approver, callTimeoutMs: CALL, askTimeoutMs: 120_000 });
  const d = def({
    capabilities: { vault: { contract: 't:vault', description: 'Your vault.' } },
    grants: { peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Read.' }, keep: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep notes.', required: false } },
    state: { n: { type: 'integer', initial: 0, scope: 'shared' }, other: { type: 'integer', initial: 0, scope: 'shared' } },
    actions: {
      writeThenStash: { description: 'W.', steps: [{ set: 'state.n', to: '=state.n + 1' }, { call: 'vault.stash', with: { value: 'x' } }] },
      bump: { description: 'B.', steps: [{ set: 'state.other', to: '=state.other + 1' }] },
    },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'x' } } } } } },
  });
  const a = await loadOk(host, d, alice, 'ask');
  await a.open('visual');
  const b = await openSession(host, a, bob);
  await b.open('visual');
  const t0 = clock.time;
  let ended = -1;
  let otherEnded = -1;
  const call = a.invoke('writeThenStash', {}, VISUAL).then((r) => ((ended = clock.time - t0), r));
  await ticks();
  assert.deepEqual(asked, ['keep'], 'Alice is asked');
  const other = b.invoke('bump', {}, VISUAL).then((r) => ((otherEnded = clock.time - t0), r));
  // Long enough for the question's own limit to pass too, so that a call held to it ends as well.
  for (let ms = 0; ms < 200_000 && ended < 0; ms += 10_000) {
    clock.advance(10_000);
    await ticks();
  }
  const r = await call;
  assert.equal(!r.ok && r.error.code, 'grant.denied', 'unanswered within a call\'s limit, the call fails as not allowed');
  assert.equal(ended, CALL, 'after the limit of a call, not of the question');
  assert.ok((await other).ok);
  assert.equal(otherEnded, CALL, 'the work behind it waited no longer');
  assert.equal(state(a)['n'], 0, 'nothing of the failed work is written');
  // The question is still open: Alice answers it later, and the next try needs no question.
  decide();
  await a.settled();
  const next = a.invoke('writeThenStash', {}, VISUAL);
  let tried = false;
  void next.then(() => (tried = true));
  for (let ms = 0; ms < 60_000 && !tried; ms += 10_000) {
    await ticks();
    if (!tried) clock.advance(10_000);
  }
  const again = await next;
  assert.ok(again.ok, JSON.stringify(again));
  assert.deepEqual(asked, ['keep'], 'asked once');
  assert.equal(vault.count('stash'), 1);
});

/** Makes `kv.get` an operation that waits on a person, after the definition was checked: as a runtime that did not validate it would meet it. */
function getBecomesInteractive(registry: MemoryRegistry): void {
  const cat = registry.catalog('org.openappdefinition.test', '^1.0.0') as unknown as { contracts: { lookup: { interface: { operations: { get: { interactive?: boolean } } } } } };
  cat.contracts.lookup.interface.operations.get.interactive = true;
}

test('work that reaches a wait on a person after it changed something, or in a rule, fails that step at once and holds nobody', async () => {
  const { a, b, kv, registry } = await setUp();
  getBecomesInteractive(registry);
  // In an action, after a write: capability.unavailable, at once.
  const r = await soon(a.invoke('writeThenGet', {}, VISUAL));
  assert.ok(r !== 'waiting', 'it does not wait');
  assert.equal(!r.ok && r.error.code, 'capability.unavailable');
  assert.equal(state(a)['n'], 0, 'nothing written');
  assert.equal(kv.count('get'), 0, 'the person is never asked');
  // In a rule: the same, and the rule goes on with the failure.
  const bumped = await soon(b.invoke('bump', {}, VISUAL));
  assert.ok(bumped !== 'waiting' && bumped.ok);
  assert.equal(state(a)['got'], 'capability.unavailable');
  assert.equal(kv.count('get'), 0);
});

test('a confirmation a handler reaches after a change of its work is declined at once, and the person is not asked', async () => {
  const { host } = await setUp();
  const d = shared() as unknown as { surfaces: { visual: { views: { home: { body: { on: { press: unknown } } } } } } };
  d.surfaces.visual.views.home.body.on.press = [{ run: 'bump' }, { run: 'reset' }];
  const c = await loadOk(host, d, alice, 'late-confirm');
  await c.open('visual');
  assert.ok((await c.invoke('bump', {}, VISUAL)).ok);
  // `reset` asks for confirmation once the definition was checked.
  (c.definition as unknown as { actions: Record<string, { confirm?: unknown }> }).actions['reset']!.confirm = true;
  const prompts: ConfirmPrompt[] = [];
  const r = await soon(c.dispatch(PRESS, { ...VISUAL, confirm: async (p) => (prompts.push(p), true) }));
  assert.ok(r !== 'waiting');
  assert.equal(!r.ok && r.error.code, 'action.declined');
  assert.deepEqual(prompts, [], 'nobody was asked');
  assert.equal(state(c)['n'], 1, 'the bump of the failed handler is not written');
});

test('a schedule that fell due several times while other work ran fires once, and its record says how many times it fell due', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const kv = new FakeProvider('com.example.kv', LOOKUP, { get: async () => (await held, 'v') });
  const { host, clock } = makeHost({ providers: [kv], callTimeoutMs: 600_000 });
  const d = shared() as unknown as { actions: Record<string, unknown> };
  d.actions['slow'] = { description: 'Slow.', steps: [{ call: 'kv.get', with: { key: 'k' }, as: 'g' }, { set: 'state.got', to: '=string(g)' }] };
  const a = await loadOk(host, d, alice, 'timers');
  await a.open('visual');
  const slow = a.invoke('slow', {}, VISUAL);
  await ticks();
  for (let m = 0; m < 3; m++) {
    clock.advance(60_000);
    await ticks();
  }
  assert.equal(state(a)['ticks'], 0, 'nothing fired while the slow call held the instance');
  release();
  assert.ok((await slow).ok);
  await a.settled();
  assert.equal(state(a)['ticks'], 1, 'it fired once for the three moments');
  const timers = (host.audit.query({ kind: 'timer' }) as unknown as Rec[]).filter((t) => t.data?.['rule'] === 'tick');
  assert.deepEqual(timers.map((t) => t.data?.['due'] ?? 1), [3]);
  // With nothing else running, it fires every minute again.
  for (let m = 0; m < 2; m++) {
    clock.advance(60_000);
    await a.settled();
  }
  assert.equal(state(a)['ticks'], 3);
});

test('under once, a call that waits on its person keeps its claim on a heartbeat: another host with the same key waits as long as it runs, and goes on once the first host is gone', async () => {
  let finish!: () => void;
  const slow = new Promise<void>((r) => (finish = r));
  const ref = { id: 'f1', name: 'r.txt', mediaType: 'text/plain', size: 1 };
  const filesA = new FakeProvider('test.files', 'org.openappdefinition.core:files', { save: async () => (await slow, ref) }, '0.2.0');
  const filesB = new FakeProvider('test.files', 'org.openappdefinition.core:files', { save: () => ref }, '0.2.0');
  const d = def({
    capabilities: { files: { contract: 'core:files', description: 'Files.' } },
    grants: { save: { capability: 'files', scopes: ['files.save'], reason: 'Save the report where you choose.' } },
    actions: { file: { description: 'F.', steps: [{ call: 'files.save', with: { name: 'r.txt', content: 'x' }, once: 'report:1', as: 'f' }, { return: '=f != null' }] } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });
  const storage = new MemoryStorage();
  const one = makeHost({ storage, providers: [filesA] });
  const two = makeHost({ storage, providers: [filesB], grants: one.host.grants, audit: one.host.audit, clock: one.clock as never });
  const a = await loadOk(one.host, d, alice, 'once');
  await a.open('visual');
  const onA = a.invoke('file', {}, VISUAL);
  await ticks();
  assert.equal(filesA.count('save'), 1, 'Alice is asked where to save');
  // Alice, on another device served by the second host, does the same while she still chooses on the first.
  const b = await loadOk(two.host, d, alice, 'once', { device: 'phone' });
  await b.open('visual');
  const onB = b.invoke('file', {}, VISUAL);
  for (let s = 0; s < 300; s += 10) {
    one.clock.advance(10_000);
    await ticks(5);
  }
  assert.equal(filesB.count('save'), 0, 'five minutes in, five times the claim\'s time: the second host still waits');
  // The first host goes away while Alice still chooses: nothing saves its claim again, and within the claim's time the second goes on.
  await a.dispose();
  for (let s = 0; s < 70 && filesB.count('save') === 0; s += 10) {
    one.clock.advance(10_000);
    await ticks(5);
  }
  assert.equal(filesB.count('save'), 1);
  const rb = await onB;
  assert.ok(rb.ok, JSON.stringify(rb));
  finish();
  await onA;
});
