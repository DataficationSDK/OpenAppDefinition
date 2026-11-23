/**
 * Instances, owners, members, sessions and where values are kept (core
 * section 6.4 and section 7): three people (an owner, Alice, and two
 * members, Bob and Carol), an agent acting for Bob, and Alice on two
 * devices.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, agentFor, alice, approveAll, bob, carol, def, loadOk, makeHost, openSession, state } from './helpers.ts';
import type { App, Principal } from '../src/index.ts';

const VISUAL = { surface: 'visual' } as const;

function places(): ReturnType<typeof def> {
  return def({
    roles: { finance: { description: 'Pays the bills.' } },
    state: {
      board: { type: 'string[]', scope: 'shared', initial: [] },
      mine: { type: 'string[]', initial: [] },
      here: { type: 'string[]', scope: 'device', initial: [] },
      now: { type: 'string[]', scope: 'session', initial: [] },
      started: { type: 'datetime', scope: 'shared', initial: '=env.now' },
      greeting: { type: 'datetime', initial: '=env.now' },
      who: { type: 'string', derive: 'user.id' },
      whose: { type: 'string', derive: "user.person == null ? 'nobody' : user.person.id" },
    },
    actions: {
      post: { description: 'Post to the board.', input: { text: { type: 'string', description: 'Text.' } }, steps: [{ append: 'state.board', value: '=input.text' }] },
      note: { description: 'Note for myself.', input: { text: { type: 'string', description: 'Text.' } }, steps: [{ append: 'state.mine', value: '=input.text' }] },
      mark: { description: 'Mark this device.', input: { text: { type: 'string', description: 'Text.' } }, steps: [{ append: 'state.here', value: '=input.text' }] },
      jot: { description: 'Jot for this session.', input: { text: { type: 'string', description: 'Text.' } }, steps: [{ append: 'state.now', value: '=input.text' }] },
      whoami: { description: 'Who acts.', output: 'any', steps: [{ return: '=user' }] },
      secret: { description: 'Only for the app itself.', internal: true, steps: [] },
    },
    surfaces: { agent: {} },
  });
}

test('the first load installs the instance for the loading person, who owns it and holds every action and role', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, places(), alice, 'team');
  assert.deepEqual(host.grants.owner(a.ref), { id: 'alice', kind: 'person' });
  assert.equal(a.session.owner, true);
  const r = await a.invoke('whoami', {});
  assert.ok(r.ok);
  const user = r.output as Record<string, unknown>;
  assert.deepEqual(user['roles'], ['finance']);
  assert.deepEqual(user['person'], { id: 'alice', name: 'Alice' });
  assert.equal(user['kind'], 'person');
  // Roles a caller presents are never taken: a later session of the owner still gets them from the store only.
  const b = await host.load(places(), { principal: { ...bob, roles: ['finance'] }, instance: 'team' });
  assert.equal(b.ok, false);
  assert.equal(!b.ok && b.error.code, 'instance.forbidden');
});

test('a principal with no person installs nothing unless host policy names the owner, who admits it as a member', async () => {
  const { host } = makeHost();
  const lone: Principal = { id: 'robot', kind: 'agent', name: 'Robot', roles: [], onBehalfOf: null };
  const refused = await host.load(places(), { principal: lone, instance: 'x' });
  assert.equal(!refused.ok && refused.error.code, 'instance.forbidden');
  assert.deepEqual(!refused.ok && refused.report.items, []);
  assert.equal(host.grants.owner({ id: 'com.example.test', instance: 'x' }), undefined);
  const named = await host.load(places(), { principal: lone, instance: 'x', owner: { id: 'alice', kind: 'person', name: 'Alice' } });
  assert.ok(named.ok, !named.ok ? named.error.message : '');
  assert.deepEqual(host.grants.owner(named.app.ref), { id: 'alice', kind: 'person' });
  assert.equal(named.app.session.owner, false);
  const r = await named.app.invoke('whoami', {});
  assert.ok(r.ok);
  // The agent stands in a person's place: its values are its own, and it holds no role.
  assert.deepEqual((r.output as Record<string, unknown>)['roles'], []);
  assert.equal(named.app.snapshot().state['whose'], 'nobody');
});

test('a person who holds no access cannot load the instance and is shown nothing; a member holds every action that is not internal and no role', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, places(), alice, 'team');
  await a.invoke('post', { text: 'private plan' });
  const refused = await host.load(places(), { principal: bob, instance: 'team' });
  assert.equal(!refused.ok && refused.error.code, 'instance.forbidden');
  assert.deepEqual(!refused.ok && refused.report.items, []);
  assert.deepEqual(!refused.ok && refused.diagnostics, []);
  assert.doesNotMatch(JSON.stringify(refused), /private plan/);
  const access = host.admit(a.ref, bob);
  assert.deepEqual([...(access.actions as string[])].sort(), ['jot', 'mark', 'note', 'post', 'whoami']);
  assert.deepEqual(access.roles, []);
  const b = await loadOk(host, places(), bob, 'team');
  assert.equal(b.session.owner, false);
  const who = await b.invoke('whoami', {});
  assert.deepEqual(who.ok && (who.output as Record<string, unknown>)['roles'], []);
  assert.deepEqual(state(b)['board'], ['private plan']);
  // Host policy can give roles and take access away.
  host.admit(a.ref, bob, { roles: ['finance'] });
  const again = await b.invoke('whoami', {});
  assert.deepEqual(again.ok && (again.output as Record<string, unknown>)['roles'], ['finance']);
  host.dismiss(a.ref, bob);
  const gone = await b.invoke('post', { text: 'x' }, VISUAL);
  assert.equal(gone.ok, false);
  assert.equal((await host.load(places(), { principal: bob, instance: 'team' })).ok, false);
});

test('values are kept for the instance, per person, per person and device, and per session', async () => {
  const { host } = makeHost();
  const phone = await loadOk(host, places(), alice, 'team', { device: 'phone' });
  const laptop = await loadOk(host, places(), alice, 'team', { device: 'laptop' });
  const b = await openSession(host, phone, bob, { device: 'phone' });
  const c = await openSession(host, phone, carol, { device: 'tablet' });
  await phone.invoke('post', { text: 'shared by alice' });
  await phone.invoke('note', { text: 'alice note' });
  await phone.invoke('mark', { text: 'alice phone' });
  await phone.invoke('jot', { text: 'alice phone session' });
  await b.invoke('note', { text: 'bob note' });
  await b.invoke('mark', { text: 'bob phone' });
  for (const x of [phone, laptop, b, c]) await x.settled();
  assert.deepEqual(state(phone)['board'], ['shared by alice']);
  assert.deepEqual(state(b)['board'], ['shared by alice']);
  assert.deepEqual(state(c)['board'], ['shared by alice']);
  // `user`: one value per person, on every device.
  assert.deepEqual(state(phone)['mine'], ['alice note']);
  assert.deepEqual(state(laptop)['mine'], ['alice note']);
  assert.deepEqual(state(b)['mine'], ['bob note']);
  assert.deepEqual(state(c)['mine'], []);
  // `device`: one value per person on one device; Bob on the same phone does not see Alice's.
  assert.deepEqual(state(phone)['here'], ['alice phone']);
  assert.deepEqual(state(laptop)['here'], []);
  assert.deepEqual(state(b)['here'], ['bob phone']);
  // `session`: one value per session.
  assert.deepEqual(state(phone)['now'], ['alice phone session']);
  assert.deepEqual(state(laptop)['now'], []);
  // Derived values are computed for the principal reading them.
  assert.equal(state(phone)['who'], 'alice');
  assert.equal(state(b)['who'], 'bob');
  // Reading a resource reads the reader's own values.
  assert.deepEqual(b.read('mine'), { ok: true, value: ['bob note'] });
  assert.deepEqual(phone.read('mine'), { ok: true, value: ['alice note'] });
  for (const x of [phone, laptop, b, c]) await x.dispose();
});

test('an agent acting for a person reads and writes that person\'s values, as itself', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, places(), alice, 'team');
  const b = await openSession(host, a, bob);
  await b.invoke('note', { text: 'bob note' });
  const agent = agentFor(bob, 'bob-helper');
  const ag = await openSession(host, a, agent, { via: b, device: 'cloud' });
  assert.deepEqual(state(ag)['mine'], ['bob note']);
  assert.equal(state(ag)['who'], 'bob-helper');
  assert.equal(state(ag)['whose'], 'bob');
  const r = await ag.invoke('note', { text: 'by agent' });
  assert.ok(r.ok, !r.ok ? r.error.message : '');
  await b.settled();
  assert.deepEqual(state(b)['mine'], ['bob note', 'by agent']);
  assert.deepEqual(state(a)['mine'], []);
  // An agent claiming a person who gave it nothing cannot load.
  const liar = await host.load(places(), { principal: agentFor(carol, 'liar'), instance: 'team' });
  assert.equal(!liar.ok && liar.error.code, 'instance.forbidden');
  // An agent's surfaces open (that it never makes the app active is shown below).
  await ag.open('agent');
  await ag.open('visual');
  assert.equal(ag.session.person?.id, 'bob');
});

test('an agent\'s open session does not make the app active', async () => {
  const { host, clock } = makeHost();
  const d = def({
    state: { ticks: { type: 'integer', scope: 'shared', initial: 0 } },
    actions: { go: { description: 'G.', steps: [] } },
    rules: { tick: { description: 'T.', when: { every: 'PT1M', foreground: true }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });
  const a = await loadOk(host, d, alice, 'active');
  const helper = agentFor(alice, 'active-helper');
  const ag = await openSession(host, a, helper, { via: a });
  await ag.open('agent');
  await ag.open('visual');
  await advance(clock, a, 5 * 60_000);
  assert.equal(state(a)['ticks'], 0, 'nothing timed ran while only the agent was connected');
  await a.open('visual');
  await advance(clock, a, 5 * 60_000);
  assert.equal(state(a)['ticks'], 5, 'a person\'s open surface makes it active');
});

test('initial is evaluated once, when the instance is created, and stored', async () => {
  const { host, clock } = makeHost();
  const a = await loadOk(host, places(), alice, 'team');
  const created = state(a)['started'];
  clock.advance(86_400_000);
  const b = await openSession(host, a, bob);
  // Bob's first `user` value starts from the instance's result, not from now.
  assert.equal(state(b)['greeting'], created);
  assert.equal(state(b)['started'], created);
  await a.dispose();
  await b.dispose();
  clock.advance(86_400_000);
  const again = await loadOk(host, places(), alice, 'team');
  assert.equal(state(again)['started'], created);
});

test('sessions and people per instance are bounded', async () => {
  const { host } = makeHost({ maxSessions: 2, maxPeople: 2 });
  const a = await loadOk(host, places(), alice, 'team');
  const b = await openSession(host, a, bob);
  host.admit(a.ref, carol);
  const third = await host.load(places(), { principal: carol, instance: 'team' });
  assert.equal(third.ok, false);
  assert.match(!third.ok ? third.error.message : '', /sessions/);
  await b.dispose();
  // Two people already have values kept; a third is refused.
  const c = await host.load(places(), { principal: carol, instance: 'team' });
  assert.equal(c.ok, false);
  assert.match(!c.ok ? c.error.message : '', /2 people/);
});

test('the instance stops with its last session and comes back from storage', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, places(), alice, 'team');
  await a.invoke('post', { text: 'kept' });
  await a.invoke('note', { text: 'mine' });
  await a.dispose();
  const r = await a.invoke('post', { text: 'late' });
  assert.equal(r.ok, false);
  const again = await loadOk(host, places(), alice, 'team');
  assert.deepEqual(state(again)['board'], ['kept']);
  assert.deepEqual(state(again)['mine'], ['mine']);
  assert.deepEqual(state(again)['now'], []);
});

// Updates (core section 6.4.1)

function versioned(version: string, extra: Record<string, unknown> = {}): ReturnType<typeof def> {
  const base = places() as unknown as Record<string, unknown>;
  return { ...base, version, ...extra } as unknown as ReturnType<typeof def>;
}

test('only the owner updates; anyone else presenting another definition is refused and the instance keeps it', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, versioned('1.0.0'), alice, 'team');
  const b = await openSession(host, a, bob);
  await b.invoke('post', { text: 'v1' });
  const v2 = versioned('2.0.0', { meta: { name: 'Test two', description: 'Changed.' } });
  const refused = await host.load(v2, { principal: bob, instance: 'team' });
  assert.equal(!refused.ok && refused.error.code, 'instance.forbidden');
  // The running instance is untouched: Bob's session still works on version 1.
  const still = await b.invoke('post', { text: 'still' });
  assert.ok(still.ok);
  assert.equal(b.definition.version, '1.0.0');
  // The owner's update ends the sessions on the old definition and is recorded.
  const updated = await loadOk(host, v2, alice, 'team');
  assert.equal(updated.definition.version, '2.0.0');
  assert.equal((await b.invoke('post', { text: 'old session' })).ok, false);
  const rec = host.audit.query({ app: updated.ref, kind: 'update' }).find((r) => (r.data as Record<string, unknown>)['check'] === 'definition');
  assert.ok(rec !== undefined);
  assert.equal((rec!.data as Record<string, unknown>)['fromVersion'], '1.0.0');
  assert.equal((rec!.data as Record<string, unknown>)['toVersion'], '2.0.0');
  assert.equal(rec!.principal?.id, 'alice');
  // A member is told at their next use that the definition changed.
  const back = await host.load(v2, { principal: bob, instance: 'team' });
  assert.ok(back.ok);
  assert.deepEqual(back.ok && back.changed, { fromVersion: '1.0.0', toVersion: '2.0.0' });
  assert.deepEqual(state(back.ok ? back.app : updated)['board'], ['v1', 'still']);
});

test('an update gives added entries their initial value at the update, replaces values that no longer conform, keeps them, and resets flows in states no longer declared', async () => {
  const { host, clock } = makeHost();
  const v1 = def({
    state: {
      count: { type: 'string', scope: 'shared', initial: 'one' },
      mine: { type: 'string', initial: 'x' },
      gone: { type: 'number', scope: 'shared', initial: 7 },
    },
    flows: { door: { description: 'Door.', initial: 'shut', states: { shut: { on: { open: { to: 'ajar' } } }, ajar: { final: true } } } },
    actions: {
      setMine: { description: 'Set.', input: { v: { type: 'string', description: 'v' } }, steps: [{ set: 'state.mine', to: '=input.v' }] },
      open: { description: 'Open.', steps: [{ send: 'open', to: 'door' }, { set: 'state.count', to: 'two' }, { set: 'state.gone', to: 8 }] },
    },
  });
  const a = await loadOk(host, v1, alice, 'up');
  const b = await openSession(host, a, bob);
  await b.invoke('setMine', { v: 'bob value' });
  await a.invoke('open', {});
  assert.equal((a.snapshot().flows['door'] as { state: string }).state, 'ajar');
  await a.dispose();
  await b.dispose();
  clock.advance(60_000);
  const v2 = def({
    version: '2.0.0',
    state: {
      count: { type: 'number', scope: 'shared', initial: 0 },
      mine: { type: 'number', initial: 1 },
      added: { type: 'datetime', scope: 'shared', initial: '=env.now' },
    },
    flows: { door: { description: 'Door.', initial: 'shut', states: { shut: { on: { open: { to: 'open' } } }, open: { final: true } } } },
    actions: { noop: { description: 'Nothing.', steps: [] } },
  } as Record<string, unknown>);
  const r = await host.load(v2, { principal: alice, instance: 'up' });
  assert.ok(r.ok, !r.ok ? r.error.message : '');
  const app = r.app;
  assert.equal(state(app)['count'], 0);
  assert.equal(state(app)['added'], clock.now());
  assert.equal((app.snapshot().flows['door'] as { state: string }).state, 'shut');
  const items = r.report.items;
  assert.ok(items.some((i) => i.kind === 'state' && i.name === 'state.count'));
  assert.ok(items.some((i) => i.kind === 'state' && i.name === 'state.gone'));
  assert.ok(items.some((i) => i.kind === 'flow' && i.name === 'flows.door'));
  const bobBack = await host.load(v2, { principal: bob, instance: 'up' });
  assert.ok(bobBack.ok);
  assert.equal(bobBack.ok && state(bobBack.app)['mine'], 1);
  // The replaced values are kept for the people they belong to.
  const dump = JSON.stringify(host.storage instanceof Object ? (host.storage as unknown as { dump(): unknown }).dump() : []);
  assert.match(dump, /\$replaced/);
  assert.match(dump, /bob value/);
  // The report says whose values were kept only to that person and the owner.
  const aboutBob = (list: readonly { kind: string; note?: string }[]) => list.some((i) => i.kind === 'state' && /Bob/.test(i.note ?? ''));
  assert.ok(aboutBob(items), 'the owner is told');
  assert.ok(bobBack.ok && aboutBob(bobBack.report.items) && aboutBob(bobBack.app.currentReport().items), 'Bob is told');
  host.admit(app.ref, carol);
  const carols = await host.load(v2, { principal: carol, instance: 'up' });
  assert.ok(carols.ok);
  assert.ok(carols.ok && !aboutBob(carols.report.items) && !aboutBob(carols.app.currentReport().items), 'another member is not');
});

test('a capability\'s config is evaluated once, with the owner\'s environment, and kept across rebuilds until an update', async () => {
  const desk = new FakeProvider('test.desk', 'org.openappdefinition.test:desk', { status: () => 'open' });
  const { host } = makeHost({ providers: [desk] });
  const d = (version = '1.0.0'): ReturnType<typeof def> =>
    ({ ...(def({ capabilities: { desk: { contract: 't:desk', description: 'Desk.', config: { team: '=env.timezone' } } }, grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Desk.' } } }) as object), version }) as ReturnType<typeof def>;
  const a = await loadOk(host, d(), alice, 'c', { env: { timezone: 'Europe/Berlin' } });
  host.admit(a.ref, bob);
  await a.dispose();
  // Bob reopens the stopped instance with another environment: the kept config is used, the owner's grant still holds.
  const b = await loadOk(host, d(), bob, 'c', { env: { timezone: 'America/New_York' } });
  assert.deepEqual(desk.connects, [{ team: 'Europe/Berlin' }, { team: 'Europe/Berlin' }]);
  assert.deepEqual(b.evaluate('=grants.desk'), { held: true, declined: false });
  await b.dispose();
  // An update evaluates it again, with the owner's environment.
  await loadOk(host, d('2.0.0'), alice, 'c', { env: { timezone: 'Asia/Tokyo' } });
  assert.deepEqual(desk.connects.at(-1), { team: 'Asia/Tokyo' });
});

test('ids with any characters never share a place, and timers over their collections run', async () => {
  const { host, clock } = makeHost();
  const d = def({
    state: { tasks: { type: { type: 'array', items: { type: 'object', additionalProperties: true } }, initial: [] } },
    actions: { add: { description: 'A.', steps: [{ append: 'state.tasks', value: { id: 't1' } }] } },
    flows: { task: { description: 'T.', over: { collection: 'state.tasks', key: 'id', field: 'st' }, initial: 'open', states: { open: { after: { PT1H: { to: 'late' } } }, late: { final: true } } } },
  });
  const a = await loadOk(host, d, alice, 'pipes');
  const odd = { id: 'auth0|bob', kind: 'person' as const, name: 'Bob', roles: [], onBehalfOf: null };
  const twin = { id: 'auth0', kind: 'person' as const, name: 'Twin', roles: [], onBehalfOf: null };
  const b = await openSession(host, a, odd, { device: 'x|y' });
  const t = await openSession(host, a, twin, { device: 'x' });
  await b.invoke('add', {});
  await b.open('visual');
  await t.open('visual');
  clock.advance(2 * 3_600_000);
  await a.settled();
  assert.deepEqual(state(b)['tasks'], [{ id: 't1', st: 'late' }]);
  assert.deepEqual(state(t)['tasks'], []);
});

test('a member admitted with the default access holds the new default after an update adds an action; an explicit list stays as given', async () => {
  const { host } = makeHost();
  const v1 = def({ actions: { a0: { description: 'Z.', steps: [] }, a1: { description: 'A.', steps: [] } } });
  const v2 = { ...(def({ actions: { a0: { description: 'Z.', steps: [] }, a1: { description: 'A.', steps: [] }, a2: { description: 'B.', steps: [] } } }) as object), version: '2.0.0' };
  const a = await loadOk(host, v1, alice, 'u');
  host.admit(a.ref, bob);
  host.admit(a.ref, carol, { actions: ['a1'] });
  await a.dispose();
  await loadOk(host, v2, alice, 'u');
  const b = await loadOk(host, v2, bob, 'u');
  assert.ok((await b.invoke('a2', {})).ok);
  const c = await loadOk(host, v2, carol, 'u');
  assert.equal((await c.invoke('a2', {})).ok, false);
});

test('a refused change of a member\'s access leaves what they had, and a change keeps the delegations the new access covers', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, places(), alice, 'adm');
  host.admit(a.ref, bob);
  const b = await loadOk(host, places(), bob, 'adm');
  const helper = agentFor(bob, 'helper');
  assert.ok(b.delegate(helper, { actions: ['post', 'note'] }).ok);
  assert.throws(() => host.admit(a.ref, bob, { expiresAt: '2000-01-01T00:00:00Z' }));
  assert.ok((await b.invoke('post', { text: 'still' })).ok);
  const ag = await loadOk(host, places(), helper, 'adm');
  assert.ok((await ag.invoke('note', { text: 'agent' })).ok);
  // Bob's access narrows: his session goes on, and his agent keeps what the new access still covers.
  host.admit(a.ref, bob, { actions: ['note', 'whoami'] });
  assert.equal((await b.invoke('post', { text: 'x' })).ok, false);
  assert.ok((await b.invoke('note', { text: 'ok' })).ok);
  const ag2 = await loadOk(host, places(), helper, 'adm');
  assert.ok((await ag2.invoke('note', { text: 'agent again' })).ok);
  assert.equal((await ag2.invoke('post', { text: 'x' })).ok, false);
});

test('a refused load tells nothing of the instance: one message for everyone without access', async () => {
  const { host } = makeHost();
  await loadOk(host, versioned('1.0.0'), alice, 'm');
  const same = await host.load(versioned('1.0.0'), { principal: bob, instance: 'm' });
  const other = await host.load(versioned('9.0.0'), { principal: bob, instance: 'm' });
  assert.deepEqual(!same.ok && same.error, !other.ok && other.error);
});

test('an agent\'s session has a device of its own unless the host names one', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, places(), alice, 'dev');
  await a.invoke('mark', { text: 'alice device' });
  const helper = agentFor(alice, 'helper');
  assert.ok(a.delegate(helper).ok);
  const ag = await loadOk(host, places(), helper, 'dev');
  assert.notEqual(ag.session.device, a.session.device);
  assert.deepEqual(ag.read('here'), { ok: true, value: [] });
});
