/**
 * Who acts at every point (core section 6.4.4), and where triggers are
 * tested: an owner (Alice), two members (Bob and Carol), an agent acting for
 * Bob, and Alice on two devices. Each test shows who `user` is, whose values
 * are read, under whose grant a call is made, and that nothing fires for the
 * others. Rules record what they saw in `state.seen`, which is a `user`
 * value, so each person's list shows only what ran on their behalf.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, FakeProvider, TEST, advance, agentFor, alice, bob, carol, def, loadOk, makeHost, openSession, state, testRegistry, ticks } from './helpers.ts';
import type { App, CallContext, HostConfig } from '../src/index.ts';

const VISUAL = { surface: 'visual' } as const;

/** A rule step that records what it saw: a tag, who `user` is and whose person. */
function saw(tag: string): Record<string, unknown> {
  return { append: 'state.seen', value: `=\`${tag}:\${user.kind}:\${user.id}:\${user.person == null ? '-' : user.person.id}\`` };
}

function whoActs(extra: { rules?: Record<string, unknown>; grants?: Record<string, unknown>; capabilities?: Record<string, unknown>; state?: Record<string, unknown>; flows?: Record<string, unknown>; actions?: Record<string, unknown> } = {}): ReturnType<typeof def> {
  return def({
    roles: { finance: { description: 'Pays.' } },
    capabilities: {
      vault: { contract: 't:vault', description: 'Your vault.' },
      desk: { contract: 't:desk', description: 'The help desk.', config: { team: 'blue' } },
      ...(extra.capabilities ?? {}),
    },
    grants: {
      peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Read what you keep.' },
      stash: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep notes for you.' },
      desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.' },
      ...(extra.grants ?? {}),
    },
    state: {
      board: { type: 'string[]', scope: 'shared', initial: [] },
      mine: { type: 'string[]', initial: [] },
      seen: { type: 'string[]', initial: [] },
      secret: { type: 'string?', source: { call: 'vault.peek', refresh: { on: ['open'] } } },
      ...(extra.state ?? {}),
    },
    actions: {
      post: { description: 'Post.', input: { text: { type: 'string', description: 'T.' } }, steps: [{ append: 'state.board', value: '=input.text' }] },
      note: { description: 'Note.', input: { text: { type: 'string', description: 'T.' } }, steps: [{ append: 'state.mine', value: '=input.text' }] },
      stashIt: { description: 'Stash.', steps: [{ call: 'vault.stash', with: { value: 'x' } }] },
      ...(extra.actions ?? {}),
    },
    rules: extra.rules ?? {},
    ...(extra.flows === undefined ? {} : { flows: extra.flows }),
    surfaces: {
      visual: {
        start: 'home',
        views: { home: { body: { control: 'core:button', props: { label: 'Go' }, on: { press: [{ append: 'state.mine', value: '=`handler:${user.kind}:${user.id}`' }] } } } },
      },
      agent: {},
    },
  });
}

interface World {
  host: ReturnType<typeof makeHost>['host'];
  clock: ReturnType<typeof makeHost>['clock'];
  vault: FakeProvider;
  desk: FakeProvider;
  ticker: FakeProvider;
}

function makeHostWith(providers: FakeProvider[]): ReturnType<typeof makeHost> {
  return makeHost({ providers });
}

function world(config: Partial<HostConfig> = {}): World {
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', {
    peek: (_i, ctx: CallContext) => `secret of ${ctx.person?.id ?? 'nobody'}`,
    stash: () => true,
    choose: () => 'chosen',
  });
  const desk = new FakeProvider('test.desk', 'org.openappdefinition.test:desk', { status: () => 'open' });
  const ticker = new FakeProvider('test.ticker', 'org.openappdefinition.test:ticker', { ping: () => 'pong' });
  const { providers: more, ...rest } = config;
  const { host, clock } = makeHost({ providers: [vault, desk, ticker, ...(more ?? [])], ...rest });
  return { host, clock, vault, desk, ticker };
}

function seen(app: App): string[] {
  return state(app)['seen'] as string[];
}

const APP = 'app:com.example.test';

test('an action invoked from a surface, and a handler\'s own steps, act as the invoking principal', async () => {
  const w = world();
  const d = whoActs({ actions: { whoami: { description: 'Who.', output: 'any', steps: [{ return: '=user' }] } } });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  const ag = await openSession(w.host, a, agentFor(bob, 'helper'), { via: b });
  const asAlice = await a.invoke('whoami', {}, VISUAL);
  assert.equal(asAlice.ok && (asAlice.output as Record<string, unknown>)['id'], 'alice');
  const asAgent = await ag.invoke('whoami', {});
  assert.ok(asAgent.ok);
  const u = asAgent.output as Record<string, unknown>;
  assert.equal(u['kind'], 'agent');
  assert.equal(u['id'], 'helper');
  assert.deepEqual(u['person'], { id: 'bob', name: 'Bob' });
  assert.deepEqual(u['roles'], []);
  // A handler's steps run as the person using the surface, at their place.
  const handler = '/surfaces/visual/views/home/body/on/press';
  const r = await b.dispatch(handler, VISUAL);
  assert.ok(r.ok, !r.ok ? r.error.message : '');
  assert.deepEqual(state(b)['mine'], ['handler:person:bob']);
  assert.deepEqual(state(a)['mine'], []);
  // A call an action makes is made as the invoking principal, under that person's personal grant.
  await b.invoke('stashIt', {});
  const call = w.vault.calls.find((c) => c.op === 'stash')!;
  assert.equal(call.principal.id, 'bob');
  assert.deepEqual(call.person, { id: 'bob', name: 'Bob' });
  await ag.invoke('stashIt', {});
  const viaAgent = w.vault.calls.filter((c) => c.op === 'stash')[1]!;
  assert.equal(viaAgent.principal.id, 'helper');
  assert.deepEqual(viaAgent.person, { id: 'bob', name: 'Bob' });
});

test('a rule fired by a write acts as the app on behalf of the writer\'s person, once, with their values; nothing fires for anyone else', async () => {
  const w = world();
  const d = whoActs({
    rules: {
      posted: { description: 'P.', when: { event: 'action:post' }, do: [saw('posted'), { call: 'vault.stash', with: { value: '=`${size(state.mine)}`' } }] },
      crowded: { description: 'C.', when: { becomes: 'size(state.board) >= 2' }, do: [saw('crowded')] },
    },
  });
  const a = await loadOk(w.host, d, alice, 'w', { device: 'phone' });
  const a2 = await loadOk(w.host, d, alice, 'w', { device: 'laptop' });
  const b = await openSession(w.host, a, bob);
  const c = await openSession(w.host, a, carol);
  for (const s of [a, a2, b, c]) await s.open('visual');
  await a.invoke('note', { text: 'one' }, VISUAL);
  await a.invoke('post', { text: 'first' }, VISUAL);
  for (const s of [a, a2, b, c]) await s.settled();
  assert.deepEqual(seen(a), [`posted:app:com.example.test:alice`]);
  assert.deepEqual(seen(a2), seen(a));
  assert.deepEqual(seen(b), []);
  assert.deepEqual(seen(c), []);
  // The rule's call is the app's on behalf of Alice: under her personal grant, with her values.
  const call = w.vault.calls.filter((x) => x.op === 'stash').at(-1)!;
  assert.equal(call.principal.kind, 'app');
  assert.equal(call.principal.id, 'com.example.test');
  assert.equal(call.principal.onBehalfOf?.id, 'alice');
  assert.deepEqual(call.person, { id: 'alice', name: 'Alice' });
  assert.equal(call.input['value'], '1');
  // Bob's write makes `crowded` true for everyone, but it fires only for Bob.
  await b.invoke('post', { text: 'second' }, VISUAL);
  for (const s of [a, b, c]) await s.settled();
  assert.deepEqual([...seen(b)].sort(), ['crowded:app:com.example.test:bob', 'posted:app:com.example.test:bob']);
  assert.deepEqual(seen(a), ['posted:app:com.example.test:alice']);
  assert.deepEqual(seen(c), []);
  assert.equal(w.vault.calls.filter((x) => x.op === 'stash').at(-1)!.person?.id, 'bob');
});

test('a rule fired by an agent\'s write acts on behalf of the agent\'s person', async () => {
  const w = world();
  const d = whoActs({ rules: { posted: { description: 'P.', when: { event: 'action:post' }, do: [saw('posted')] } } });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  const ag = await openSession(w.host, a, agentFor(bob, 'helper'), { via: b });
  await ag.invoke('post', { text: 'by agent' });
  await ag.settled();
  assert.deepEqual(seen(b), ['posted:app:com.example.test:bob']);
  assert.deepEqual(seen(a), []);
});

test('a flow transition caused by send acts as the sender: user in allow is the sender', async () => {
  const w = world();
  const d = whoActs({
    state: { tasks: { type: { type: 'array', items: { type: 'object', additionalProperties: true } }, scope: 'shared', initial: [] } },
    actions: {
      add: { description: 'Add.', input: { id: { type: 'string', description: 'Id.' } }, steps: [{ append: 'state.tasks', value: { id: '=input.id', owner: '=user.person.id', by: '' } }] },
      finish: { description: 'Finish.', input: { id: { type: 'string', description: 'Id.' } }, steps: [{ send: 'done', to: 'task', key: '=input.id' }] },
    },
    flows: {
      task: {
        description: 'A task.',
        over: { collection: 'state.tasks', key: 'id', field: 'status' },
        initial: 'open',
        states: {
          open: { on: { done: { to: 'closed', allow: 'user.person.id == item.owner', do: [{ patch: 'item', with: { by: '=user.id' } }, saw('done')] } } },
          closed: { final: true },
        },
      },
    },
  });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  const ag = await openSession(w.host, a, agentFor(bob, 'helper'), { via: b });
  await b.invoke('add', { id: 't1' });
  const byAlice = await a.invoke('finish', { id: 't1' });
  assert.equal(!byAlice.ok && byAlice.error.code, 'flow.forbidden');
  const byAgent = await ag.invoke('finish', { id: 't1' });
  assert.ok(byAgent.ok, !byAgent.ok ? byAgent.error.message : '');
  await ag.settled();
  const task = (state(a)['tasks'] as Record<string, unknown>[])[0]!;
  assert.equal(task['status'], 'closed');
  assert.equal(task['by'], 'helper');
  // The transition's steps ran as the agent, at Bob's place.
  assert.deepEqual(seen(b), ['done:agent:helper:bob']);
  assert.deepEqual(seen(a), []);
});

test('a source read acts as the app on behalf of the person whose value it reads; a rule it fires runs once, for them', async () => {
  const w = world();
  const d = whoActs({ rules: { got: { description: 'G.', when: { becomes: 'state.secret != null' }, do: [saw('got')] } } });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  const c = await openSession(w.host, a, carol);
  await a.open('visual');
  await a.settled();
  assert.equal(state(a)['secret'], 'secret of alice');
  assert.equal(state(b)['secret'], null);
  assert.deepEqual(seen(a), ['got:app:com.example.test:alice']);
  assert.deepEqual(seen(b), []);
  const read = w.vault.calls.find((x) => x.op === 'peek')!;
  assert.equal(read.principal.kind, 'app');
  assert.equal(read.principal.onBehalfOf?.id, 'alice');
  await b.open('visual');
  await b.settled();
  assert.equal(state(b)['secret'], 'secret of bob');
  assert.equal(state(a)['secret'], 'secret of alice');
  assert.deepEqual(seen(b), ['got:app:com.example.test:bob']);
  assert.deepEqual(seen(a), ['got:app:com.example.test:alice']);
  assert.deepEqual(seen(c), []);
});

test('a change of a session\'s environment fires rules in that session only, on behalf of its person, and only while it is active', async () => {
  const w = world();
  const d = whoActs({ rules: { offline: { description: 'O.', when: { becomes: '!env.online' }, do: [saw('offline')] } } });
  const phone = await loadOk(w.host, d, alice, 'w', { device: 'phone' });
  const laptop = await loadOk(w.host, d, alice, 'w', { device: 'laptop' });
  const b = await openSession(w.host, phone, bob);
  await phone.open('visual');
  await b.open('visual');
  phone.setEnvironment({ online: false });
  await phone.settled();
  assert.deepEqual(seen(phone), ['offline:app:com.example.test:alice']);
  assert.equal(phone.snapshot().env['online'], false);
  assert.equal(laptop.snapshot().env['online'], true);
  assert.deepEqual(seen(b), []);
  // The laptop session is not active: its change fires nothing.
  laptop.setEnvironment({ online: false });
  await laptop.settled();
  assert.deepEqual(seen(laptop), ['offline:app:com.example.test:alice']);
  // The host going offline reaches every session; it fires where the session is active and had not been offline.
  w.host.setEnvironment({ online: false });
  await b.settled();
  assert.deepEqual(seen(b), ['offline:app:com.example.test:bob']);
  assert.deepEqual(seen(phone), ['offline:app:com.example.test:alice']);
});

test('an every rule fires once per interval in each active session, for its person; an agent\'s session and an inactive one fire nothing', async () => {
  const w = world();
  const d = whoActs({ rules: { tick: { description: 'T.', when: { every: 'PT1M', foreground: true }, do: [saw('tick')] } } });
  const phone = await loadOk(w.host, d, alice, 'w', { device: 'phone' });
  const laptop = await loadOk(w.host, d, alice, 'w', { device: 'laptop' });
  const b = await openSession(w.host, phone, bob);
  const c = await openSession(w.host, phone, carol);
  const ag = await openSession(w.host, phone, agentFor(bob, 'helper'), { via: b });
  await phone.open('visual');
  await laptop.open('voice');
  await b.open('visual');
  await ag.open('agent');
  await advance(w.clock, phone, 60_000);
  await ticks();
  await phone.settled();
  // Alice has two active sessions: the rule fires in each.
  assert.deepEqual(seen(phone), ['tick:app:com.example.test:alice', 'tick:app:com.example.test:alice']);
  assert.deepEqual(seen(b), ['tick:app:com.example.test:bob']);
  assert.deepEqual(seen(c), []);
  await b.close('visual');
  await advance(w.clock, phone, 60_000);
  await phone.settled();
  assert.equal(seen(phone).length, 4);
  assert.deepEqual(seen(b), ['tick:app:com.example.test:bob']);
});

test('with no active session and a background grant, an every rule and a change of the host\'s environment fire once, on behalf of the owner', async () => {
  const w = world();
  const d = whoActs({
    capabilities: { ticker: { contract: 't:ticker', description: 'Keeps running.' } },
    grants: { bg: { capability: 'ticker', scopes: ['ticker.run'], reason: 'Run in the background.' } },
    rules: {
      tick: { description: 'T.', when: { every: 'PT1M' }, do: [saw('tick')] },
      offline: { description: 'O.', when: { becomes: '!env.online' }, do: [saw('offline')] },
    },
  });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  await advance(w.clock, a, 60_000);
  await a.settled();
  assert.deepEqual(seen(a), ['tick:app:com.example.test:alice']);
  assert.deepEqual(seen(b), []);
  w.host.setEnvironment({ online: false });
  await a.settled();
  assert.deepEqual(seen(a), ['tick:app:com.example.test:alice', 'offline:app:com.example.test:alice']);
  assert.deepEqual(seen(b), []);
  // Once a person is active, the instance's own timer stands down and the session's runs.
  await b.open('visual');
  await advance(w.clock, a, 60_000);
  await a.settled();
  assert.deepEqual(seen(b), ['tick:app:com.example.test:bob']);
  assert.equal(seen(a).length, 2);
});

test('lifecycle rules act on behalf of the session\'s person', async () => {
  const w = world();
  const d = whoActs({
    rules: {
      opened: { description: 'O.', when: { lifecycle: 'open' }, do: [saw('open')] },
      closed: { description: 'C.', when: { lifecycle: 'close' }, do: [saw('close')] },
      installed: { description: 'I.', when: { lifecycle: 'install' }, do: [saw('install')] },
    },
  });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  await b.open('visual');
  await b.close('visual');
  await b.settled();
  assert.deepEqual(seen(b), ['open:app:com.example.test:bob', 'close:app:com.example.test:bob']);
  assert.deepEqual(seen(a), ['install:app:com.example.test:alice']);
});

test('a flow after transition: a singleton acts for the owner while the app is active; a flow over a person\'s collection acts for that person while they are active', async () => {
  const w = world();
  const d = whoActs({
    state: { todo: { type: { type: 'array', items: { type: 'object', additionalProperties: true } }, initial: [] } },
    actions: {
      begin: { description: 'B.', steps: [{ send: 'start', to: 'timer' }] },
      add: { description: 'A.', input: { id: { type: 'string', description: 'Id.' } }, steps: [{ append: 'state.todo', value: { id: '=input.id' } }] },
    },
    flows: {
      timer: { description: 'T.', initial: 'idle', states: { idle: { on: { start: { to: 'running' } } }, running: { after: { PT1H: { to: 'idle', do: [saw('rang')] } } } } },
      item: { description: 'I.', over: { collection: 'state.todo', key: 'id', field: 'status' }, initial: 'waiting', states: { waiting: { after: { PT2H: { to: 'late', do: [saw('late')] } } }, late: { final: true } } },
    },
  });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  const c = await openSession(w.host, a, carol);
  await b.invoke('begin', {});
  await b.invoke('add', { id: 'b1' });
  await c.invoke('add', { id: 'c1' });
  await b.open('visual');
  await advance(w.clock, a, 3_600_000);
  await a.settled();
  // Bob started the singleton, but its timer acts on behalf of the owner.
  assert.deepEqual(seen(a), ['rang:app:com.example.test:alice']);
  assert.deepEqual(seen(b), []);
  await advance(w.clock, a, 3_600_000);
  await a.settled();
  // Bob is active: his element's timer acts for him. Carol is not: hers waits.
  assert.deepEqual(seen(b), ['late:app:com.example.test:bob']);
  assert.equal((state(b)['todo'] as Record<string, unknown>[])[0]!['status'], 'late');
  assert.equal((state(c)['todo'] as Record<string, unknown>[])[0]!['status'], 'waiting');
  assert.deepEqual(seen(c), []);
  await c.open('visual');
  await advance(w.clock, a, 1000);
  await a.settled();
  assert.deepEqual(seen(c), ['late:app:com.example.test:carol']);
});

test('an event of a personal capability runs once, for the person it concerns, and only with an active session of theirs or a background grant', async () => {
  const w = world();
  const d = whoActs({ rules: { changed: { description: 'C.', when: { event: 'vault.changed' }, do: [saw('vault')] } } });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  const c = await openSession(w.host, a, carol);
  await a.open('visual');
  await b.open('visual');
  await c.open('visual');
  w.vault.emit('changed', { note: 'x' }, { person: { id: 'bob' } });
  await a.settled();
  assert.deepEqual(seen(b), ['vault:app:com.example.test:bob']);
  assert.deepEqual(seen(a), []);
  assert.deepEqual(seen(c), []);
  // Without a person, a personal capability's event reaches nobody.
  w.vault.emit('changed', { note: 'y' });
  await a.settled();
  assert.equal(seen(a).length + seen(b).length + seen(c).length, 1);
  // A person with no active session, and no background grant: not delivered.
  await c.close('visual');
  w.vault.emit('changed', { note: 'z' }, { person: { id: 'carol' } });
  await a.settled();
  assert.deepEqual(seen(c), []);
  // A person who holds no access is reached by nothing.
  w.vault.emit('changed', { note: 'z' }, { person: { id: 'mallory' } });
  await a.settled();
  assert.equal(seen(a).length + seen(b).length + seen(c).length, 1);
});

test('an event its contract says belongs to a person runs once for them; any other runs once in each active session, whomever about names', async () => {
  const sched = new FakeProvider('test.scheduler', 'org.openappdefinition.core:scheduler', { wakeAt: (input) => String(input['at']), cancel: () => true }, '0.2.0');
  const w = world({ providers: [sched] });
  const d = whoActs({
    capabilities: { sched: { contract: 'core:scheduler', description: 'Wakes the app.' } },
    grants: { wake: { capability: 'sched', scopes: ['scheduler.background'], reason: 'Wake later.' } },
    rules: { rang: { description: 'R.', when: { event: 'desk.rang' }, do: [saw('rang')] }, woke: { description: 'W.', when: { event: 'sched.wake' }, do: [saw('woke')] } },
  });
  const phone = await loadOk(w.host, d, alice, 'w', { device: 'phone' });
  const laptop = await loadOk(w.host, d, alice, 'w', { device: 'laptop' });
  const b = await openSession(w.host, phone, bob);
  const c = await openSession(w.host, phone, carol);
  await phone.open('visual');
  await laptop.open('visual');
  await b.open('visual');
  // A scheduler wake belongs to the person it was scheduled for (contracts.md section 9): Bob's, once.
  sched.emit('wake', { key: 'k', at: '2026-03-02T10:00:00Z' }, { person: { id: 'bob' }, from: [] });
  await phone.settled();
  assert.deepEqual(seen(b), ['woke:app:com.example.test:bob']);
  assert.deepEqual(seen(phone), []);
  // The desk's contract does not say its event belongs to a person: an about that names Bob says where a call came
  // from, so the event runs in each active session all the same.
  w.desk.emit('rang', {}, { person: { id: 'bob' }, from: [] });
  await phone.settled();
  assert.equal(seen(phone).length, 2, 'Alice\'s two active sessions each');
  assert.equal(seen(b).length, 2, 'Bob\'s once');
  w.desk.emit('rang', {});
  await phone.settled();
  assert.equal(seen(phone).length, 4);
  assert.equal(seen(b).length, 3);
  assert.deepEqual(seen(c), [], 'Carol has no active session');
});

test('becomes, source.with and a part\'s with are evaluated as the app on behalf of the person of the place', async () => {
  const w = world();
  const d = whoActs({
    state: { tag: { type: 'string?', source: { call: 'desk.status', with: {}, refresh: { on: ['open'] } } } },
    rules: { mineGrew: { description: 'M.', when: { becomes: "size(state.mine) > 0 && user.kind == 'app' && user.person.id == 'bob'" }, do: [saw('grew')] } },
  });
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  await a.invoke('note', { text: 'a' });
  await b.invoke('note', { text: 'b' });
  await b.settled();
  assert.deepEqual(seen(a), []);
  assert.deepEqual(seen(b), ['grew:app:com.example.test:bob']);
  await b.open('visual');
  await b.settled();
  const read = w.desk.calls.find((x) => x.op === 'status')!;
  assert.equal(read.principal.kind, 'app');
  assert.equal(read.person?.id, 'bob');
});

test('work whose session ended does not run, and nothing is done for a principal that is not known', async () => {
  const w = world();
  const d = whoActs();
  const a = await loadOk(w.host, d, alice, 'w');
  const b = await openSession(w.host, a, bob);
  await b.dispose();
  const r = await b.invoke('note', { text: 'late' });
  assert.equal(r.ok, false);
  assert.equal(b.read('mine').ok, false);
  const bad = await w.host.load(d, { principal: { id: '', kind: 'person', roles: [], onBehalfOf: null }, instance: 'w' });
  assert.equal(bad.ok, false);
  const cyclic = await w.host.load(d, { principal: { id: 'p', kind: 'person', roles: [], onBehalfOf: alice }, instance: 'w' });
  assert.equal(cyclic.ok, false);
});

test('with no active session and a background grant, an every rule marked foreground does not fire; with an active session both fire', async () => {
  const w = world();
  const d = whoActs({
    capabilities: { ticker: { contract: 't:ticker', description: 'Keeps running.' } },
    grants: { bg: { capability: 'ticker', scopes: ['ticker.run'], reason: 'Run in the background.' } },
    rules: {
      fg: { description: 'F.', when: { every: 'PT1M', foreground: true }, do: [saw('fg')] },
      bg: { description: 'B.', when: { every: 'PT1M' }, do: [saw('bg')] },
    },
  });
  const a = await loadOk(w.host, d, alice, 'w');
  await advance(w.clock, a, 60_000);
  await a.settled();
  assert.deepEqual(seen(a), ['bg:app:com.example.test:alice']);
  await a.open('visual');
  await advance(w.clock, a, 60_000);
  await a.settled();
  assert.deepEqual([...seen(a)].slice(1).sort(), ['bg:app:com.example.test:alice', 'fg:app:com.example.test:alice']);
});

test('another person\'s value, read because someone else\'s change altered its input, is read at their place with no session of theirs', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { get: (i, c) => `${String(i['key'])} for ${c.person?.id}` });
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { peek: () => 'p', stash: () => true });
  const desk = new FakeProvider('test.desk', 'org.openappdefinition.test:desk', { status: () => 'open' });
  const { host } = makeHostWith([vault, desk, kv]);
  const d = whoActs({
    capabilities: { kv: { contract: 't:lookup', description: 'Look up.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Look up.' } },
    state: {
      jot: { type: 'string[]', scope: 'session', initial: [] },
      topic: { type: 'string', scope: 'shared', initial: '' },
      info: { type: 'any', source: { call: 'kv.get', with: { key: '=state.topic' }, refresh: { on: ['change'] } } },
    },
    actions: { setTopic: { description: 'T.', input: { t: { type: 'string', description: 'T.' } }, steps: [{ set: 'state.topic', to: '=input.t' }] } },
    rules: { got: { description: 'G.', when: { becomes: "state.info != null && state.topic != ''" }, do: [saw('got'), { append: 'state.jot', value: 'jotted' }] } },
  });
  const a = await loadOk(host, d, alice, 'w');
  const b = await openSession(host, a, bob);
  await b.open('visual');
  await a.invoke('setTopic', { t: 'x' });
  await a.settled();
  assert.ok(kv.calls.some((c) => c.person?.id === 'bob' && c.input['key'] === 'x'));
  assert.deepEqual(seen(b), ['got:app:com.example.test:bob']);
  // The rule ran for Bob with no session of his: his session's values were not touched.
  assert.deepEqual(state(b)['jot'], []);
  assert.equal(state(b)['info'], 'x for bob');
});

test('an agent\'s handle shows only what read allows it, and evaluates nothing', async () => {
  const w = world();
  const d = whoActs();
  const a = await loadOk(w.host, d, alice, 'w');
  await a.invoke('note', { text: 'private' });
  const helper = agentFor(alice, 'helper');
  assert.ok(a.delegate(helper, { resources: ['board'] }).ok);
  const ag = await loadOk(w.host, d, helper, 'w');
  assert.deepEqual(Object.keys(ag.snapshot().state), ['board']);
  assert.equal(ag.evaluate('=state.mine'), null);
  assert.equal(ag.tryEvaluate('=state.mine').ok, false);
  assert.equal(ag.test('true'), false);
  assert.deepEqual(ag.read('board'), { ok: true, value: [] });
});

const padPart = () =>
  def(
    {
      state: {
        notes: { type: 'integer', scope: 'shared', initial: 0 },
        draft: { type: 'string', scope: 'user', initial: '' },
      },
      actions: {
        note: { description: 'N.', steps: [{ set: 'state.notes', to: '=state.notes + 1' }] },
        tidy: { description: 'T.', steps: [{ set: 'state.notes', to: '=state.notes + 10' }] },
        hidden: { description: 'H.', internal: true, steps: [{ set: 'state.notes', to: '=state.notes + 100' }] },
      },
      exports: { state: ['notes'], actions: ['note'], views: ['card'] },
      surfaces: {
        visual: {
          start: 'card',
          views: {
            card: {
              body: {
                control: 'core:stack',
                children: [
                  { control: 'core:textInput', props: { label: 'Draft' }, bind: { value: 'state.draft' } },
                  { control: 'core:button', props: { label: 'Note' }, on: { press: { run: 'note' } } },
                  { control: 'core:button', props: { label: 'Tidy' }, on: { press: { run: 'tidy' } } },
                  { control: 'core:button', props: { label: 'Hidden' }, on: { press: { run: 'hidden' } } },
                ],
              },
            },
          },
        },
      },
    },
    'com.example.pad',
  );

const padHost = () =>
  def({
    uses: { catalogs: { core: CORE, t: TEST }, definitions: { pad: { id: 'com.example.pad', version: '^1.0.0' } } },
    parts: { pad: { definition: 'pad' } },
    state: { n: { type: 'integer', scope: 'shared', initial: 0 } },
    actions: {
      price: { description: 'P.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
      bump: { description: 'B.', internal: true, steps: [{ set: 'state.n', to: '=state.n + 10' }] },
    },
    surfaces: {
      agent: {},
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'core:stack',
              children: [
                { part: 'pad', view: 'card' },
                { control: 'core:button', props: { label: 'Note' }, on: { press: { run: 'pad.note' } } },
                { control: 'core:button', props: { label: 'Bump' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'Price' }, on: { press: { run: 'price' } } },
              ],
            },
          },
        },
      },
    },
  });

const ROOT_PRESS = (i: number) => `/surfaces/visual/views/home/body/children/${i}/on/press`;
const PAD_PRESS = (i: number) => `/surfaces/visual/views/card/body/children/${i}/on/press`;
const PAD_DRAFT = '/surfaces/visual/views/card/body/children/0/bind/value';
const REFUSED = { code: 'action.forbidden', message: 'this action is not available', by: 'host' };

test('a member uses what the app\'s views run: a part\'s exported action by access, an action access cannot name by access to the instance', async () => {
  const { host } = makeHost({ registry: testRegistry([padPart()]) });
  const a = await loadOk(host, padHost(), alice, 'pad');
  const b = await openSession(host, a, bob);
  const c = await openSession(host, a, carol, { admit: { actions: ['price'] } });
  const outcome = async (r: Promise<{ ok: boolean; error?: unknown }>) => {
    const x = await r;
    return x.ok ? 'ok' : x.error;
  };
  for (const [who, app] of [['alice', a], ['bob', b]] as const) {
    assert.equal(await outcome(app.dispatch(ROOT_PRESS(1), VISUAL)), 'ok', `${who}: root handler runs pad.note`);
    assert.equal(await outcome(app.dispatch(ROOT_PRESS(2), VISUAL)), 'ok', `${who}: root handler runs the internal bump`);
    assert.equal(await outcome(app.dispatch(ROOT_PRESS(3), VISUAL)), 'ok', `${who}: root handler runs price`);
    const pad = app.parts['pad']!;
    assert.equal(await outcome(pad.dispatch(PAD_PRESS(1), VISUAL)), 'ok', `${who}: part view runs its exported note`);
    assert.equal(await outcome(pad.dispatch(PAD_PRESS(2), VISUAL)), 'ok', `${who}: part view runs tidy, which it does not export`);
    assert.equal(await outcome(pad.dispatch(PAD_PRESS(3), VISUAL)), 'ok', `${who}: part view runs its internal hidden`);
    assert.equal(await outcome(pad.write(PAD_DRAFT, `${who}'s`, VISUAL)), 'ok', `${who}: part view binding`);
    assert.equal(await outcome(pad.invoke('note', {}, VISUAL)), 'ok', `${who}: invoke the exported note on the part's handle`);
  }
  assert.equal(state(a)['n'], 22);
  assert.equal(state(a.parts['pad']!)['notes'], 2 * (1 + 1 + 10 + 100 + 1));
  assert.equal(state(b.parts['pad']!)['draft'], "bob's");
  // Carol holds a list: a named action outside it is refused from a handler as from invoke, alike.
  assert.deepEqual(await outcome(c.dispatch(ROOT_PRESS(1), VISUAL)), REFUSED);
  assert.deepEqual(await outcome(c.parts['pad']!.dispatch(PAD_PRESS(1), VISUAL)), REFUSED);
  assert.deepEqual(await outcome(c.parts['pad']!.invoke('note', {}, VISUAL)), REFUSED);
  assert.deepEqual(await outcome(c.parts['pad']!.invoke('tidy', {}, VISUAL)), REFUSED, 'an action access cannot name is never invoked from outside');
  assert.deepEqual(await outcome(c.invoke('bump', {}, VISUAL)), REFUSED);
  // What access cannot name, and what her list covers, she uses.
  assert.equal(await outcome(c.dispatch(ROOT_PRESS(2), VISUAL)), 'ok');
  assert.equal(await outcome(c.dispatch(ROOT_PRESS(3), VISUAL)), 'ok');
  assert.equal(await outcome(c.parts['pad']!.dispatch(PAD_PRESS(2), VISUAL)), 'ok');
  assert.equal(await outcome(c.parts['pad']!.dispatch(PAD_PRESS(3), VISUAL)), 'ok');
  assert.equal(await outcome(c.parts['pad']!.write(PAD_DRAFT, 'carol', VISUAL)), 'ok');
  // An agent never runs a handler or writes a binding.
  const ag = await openSession(host, a, agentFor(bob, 'bobs-agent'), { via: b });
  assert.equal((await ag.dispatch(ROOT_PRESS(2), VISUAL)).ok, false);
  assert.equal((await ag.parts['pad']!.write(PAD_DRAFT, 'x', VISUAL)).ok, false);
  // A member admitted with the default access holds the parts' exported actions as `part.action`.
  const access = host.grants.list({ kind: 'access', app: a.ref, holder: 'bob', valid: true });
  assert.deepEqual([...(access[0]!.actions as string[])].sort(), ['pad.note', 'price']);
});

test('a refusal of check 1 records the name as given and nothing else, whatever the reason', async () => {
  const { host } = makeHost({ registry: testRegistry([padPart()]) });
  const a = await loadOk(host, padHost(), alice, 'pad');
  const c = await openSession(host, a, carol, { admit: { actions: ['price'] } });
  const seen: unknown[] = [];
  for (const [app, name] of [
    [c, 'nope'],
    [c, 'bump'],
    [c, 'pad.note'],
    [a, 'nope'],
    [a, 'bump'],
  ] as const) {
    const mark = host.audit.query({}).length;
    const r = await app.invoke(name, { secret: 'INPUT-9' }, VISUAL);
    assert.deepEqual(!r.ok && r.error, REFUSED, name);
    const records = host.audit.query({}).slice(mark);
    assert.equal(records.length, 1, `${name}: one record`);
    assert.ok(!JSON.stringify(records).includes('INPUT-9'), `${name}: no input recorded`);
    seen.push({ kind: records[0]!.kind, data: records[0]!.data, error: records[0]!.error, outcome: records[0]!.outcome });
  }
  assert.deepEqual(seen[0], { kind: 'action', data: { action: 'nope', part: [] }, error: { code: 'action.forbidden', message: 'this action is not available' }, outcome: 'error' });
  assert.deepEqual(seen[1], { ...(seen[0] as object), data: { action: 'bump', part: [] } });
  assert.deepEqual(seen[2], { ...(seen[0] as object), data: { action: 'pad.note', part: [] } });
  assert.deepEqual(seen[3], seen[0]);
  assert.deepEqual(seen[4], seen[1]);
});
