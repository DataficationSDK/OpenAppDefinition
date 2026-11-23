/**
 * What people and agents sharing an instance can see of each other and do
 * to each other: an agent observes only what the agent surface lists; one
 * member cannot fill the instance's sessions or queue, nor shut the owner
 * out; diagnostics stay with the person they arose for; an update never
 * widens a delegation; and a flush cut short by an update saves nothing
 * over what the update did.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, agentFor, alice, bob, carol, def, loadOk, makeHost, openSession, ticks } from './helpers.ts';
import { MemoryStorage } from '../src/index.ts';
import type { App, Principal, StorageKey } from '../src/index.ts';

const VISUAL = { surface: 'visual' } as const;
const nobody = (id: string): Principal => ({ id, kind: 'agent', name: id, roles: [], onBehalfOf: null });
const HOME = { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } };

test('an agent hears only the events the agent surface lists, by name and time, and is told of changes only to what it may read', async () => {
  const { host } = makeHost();
  const d = def({
    state: {
      note: { type: 'string', scope: 'shared', initial: '' },
      pin: { type: 'string', scope: 'shared', initial: '', sensitive: true },
      ledger: { type: 'string', scope: 'shared', initial: '', internal: true },
    },
    actions: {
      setNote: { description: 'N.', input: { text: { type: 'string', description: 't' } }, steps: [{ set: 'state.note', to: '=input.text' }, { emit: 'noted', with: { text: '=input.text' } }] },
      setPin: { description: 'P.', input: { pin: { type: 'string', description: 'p' } }, steps: [{ set: 'state.pin', to: '=input.pin' }, { set: 'state.ledger', to: '=input.pin' }, { emit: 'pinChanged', with: { pin: '=input.pin' } }] },
    },
    surfaces: { agent: { tools: { include: ['setNote'] }, resources: { include: ['note'] }, events: { include: ['noted'] } }, visual: HOME },
  });
  const a = await loadOk(host, d, alice, 'x');
  const ag = await openSession(host, a, agentFor(alice, 'helper'), { via: a });
  const heard: unknown[] = [];
  const changed: string[][] = [];
  ag.onEvent((e) => heard.push(e));
  ag.subscribe((c) => changed.push(c.changed));
  assert.ok((await a.invoke('setPin', { pin: '8472-secret' }, VISUAL)).ok);
  await a.settled();
  assert.deepEqual(heard, [], 'no listed event, no payload');
  assert.deepEqual(changed, [], 'no notice names an entry it may not read');
  assert.ok((await a.invoke('setNote', { text: 'hello' }, VISUAL)).ok);
  await a.settled();
  assert.deepEqual(heard, [{ name: 'noted', payload: null, at: '2026-03-02T09:00:00Z' }]);
  assert.deepEqual(changed, [['state.note']]);
});

test('one member cannot fill the instance\'s sessions through agents acting for nobody, and never shuts out the owner', async () => {
  const { host } = makeHost({ maxSessions: 6, maxSessionsPerPerson: 3 });
  const d = def({ state: { n: { type: 'integer', scope: 'shared', initial: 0 } }, actions: { bump: { description: 'B.', steps: [] } }, surfaces: { agent: {}, visual: HOME } });
  const a = await loadOk(host, d, alice, 'x');
  const b = await openSession(host, a, bob);
  let opened = 1;
  for (let i = 0; i < 4; i++) {
    const bot = nobody(`bob-bot-${i}`);
    assert.ok(b.delegate(bot).ok);
    for (let j = 0; j < 3; j++) if ((await host.load(d, { principal: bot, instance: 'x', device: `d${j}` })).ok) opened++;
  }
  assert.equal(opened, 3, 'Bob and the agents he gave access to share his three sessions');
  host.admit(a.ref, carol);
  assert.ok((await host.load(d, { principal: carol, instance: 'x' })).ok);
  for (let j = 0; j < 2; j++) assert.ok((await host.load(d, { principal: alice, instance: 'x', device: `o${j}` })).ok, 'the owner is held to her own share only');
});

test('a principal for no person the host admitted has a share of its own: it neither uses the owner\'s nor takes her exemption', async () => {
  const { host } = makeHost({ maxSessions: 5, maxSessionsPerPerson: 3 });
  const d = def({ state: { n: { type: 'integer', scope: 'shared', initial: 0 } }, actions: { bump: { description: 'B.', steps: [] } }, surfaces: { agent: {}, visual: HOME } });
  const a = await loadOk(host, d, alice, 'x');
  const bot = nobody('public-bot');
  host.admit(a.ref, bot, {});
  const bots: App[] = [];
  for (let j = 0; j < 4; j++) {
    const r = await host.load(d, { principal: bot, instance: 'x', device: `d${j}` });
    if (r.ok) bots.push(r.app);
  }
  assert.equal(bots.length, 3, 'the bot is held to a share of its own');
  for (let j = 0; j < 2; j++) assert.ok((await host.load(d, { principal: alice, instance: 'x', device: `o${j}` })).ok, 'the owner opens hers beside it');
  // The instance-wide bound holds the bot: Alice's sessions and its three fill the instance.
  host.admit(a.ref, carol);
  const c = await host.load(d, { principal: carol, instance: 'x' });
  assert.equal(c.ok, false);
});

test('every unit a session can cause is bounded: environment changes coalesce, open and close count', async () => {
  let release: () => void = () => {};
  const gate = new Promise<string>((r) => (release = () => r('p')));
  const desk = new FakeProvider('test.desk', 'org.openappdefinition.test:desk', { status: () => gate });
  const { host } = makeHost({ providers: [desk], maxQueuedPerSession: 8 });
  const d = def({
    capabilities: { desk: { contract: 't:desk', description: 'D.', config: { team: 'blue' } } },
    grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'R.' } },
    state: { v: { type: 'string?', scope: 'shared' } },
    actions: { slow: { description: 'S.', steps: [{ call: 'desk.status', as: 'x' }, { set: 'state.v', to: '=x' }] } },
    surfaces: { agent: {}, visual: HOME },
  });
  const a = await loadOk(host, d, alice, 'e');
  const ag = await openSession(host, a, agentFor(alice), { via: a });
  void a.invoke('slow', {}, VISUAL);
  await ticks(5);
  for (let i = 0; i < 10_000; i++) ag.setEnvironment({ online: i % 2 === 0 });
  for (let i = 0; i < 1_000; i++) {
    void a.open('visual');
    void a.close('visual');
  }
  const waiting = (a as unknown as { k: { queue: { pendingCount: number } } }).k.queue.pendingCount;
  assert.ok(waiting <= 2 * 8 + 1, `units waiting: ${waiting}`);
  release();
  await a.settled();
  assert.equal(ag.snapshot().env['online'], false, 'the last change made is the one kept');
});

test('a member\'s share of the queue leaves room for others and the owner', async () => {
  let release: () => void = () => {};
  const gate = new Promise<string>((r) => (release = () => r('p')));
  const desk = new FakeProvider('test.desk', 'org.openappdefinition.test:desk', { status: () => gate });
  const { host } = makeHost({ providers: [desk], maxQueuedPerSession: 64, maxQueuedPerPerson: 10, maxQueued: 12 });
  const d = def({
    capabilities: { desk: { contract: 't:desk', description: 'D.', config: { team: 'blue' } } },
    grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'R.' } },
    state: { n: { type: 'integer', scope: 'shared', initial: 0 } },
    actions: { slow: { description: 'S.', steps: [{ call: 'desk.status' }] }, bump: { description: 'B.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } },
    surfaces: { visual: HOME },
  });
  const a = await loadOk(host, d, alice, 'q');
  const b = await openSession(host, a, bob);
  const c = await openSession(host, a, carol);
  const pending: Promise<unknown>[] = [b.invoke('slow', {})];
  for (let k = 0; k < 20; k++) pending.push(b.invoke('bump', {}));
  await ticks(5);
  const bobs = await b.invoke('bump', {});
  assert.equal(!bobs.ok && bobs.error.code, 'action.failed', 'Bob is held to his share');
  const carols = c.invoke('bump', {});
  const carols2 = c.invoke('bump', {});
  const owner = a.invoke('bump', {});
  await ticks(5);
  const late = await c.invoke('bump', {});
  assert.equal(!late.ok && late.error.code, 'action.failed', 'the instance is full for members');
  release();
  assert.ok(((await carols) as { ok: boolean }).ok);
  void carols2;
  assert.ok(((await owner) as { ok: boolean }).ok, 'the owner is admitted though the instance is full');
  await Promise.all(pending);
});

test('sessions whose access ran out do not count against the bound on sessions', async () => {
  const { host, clock } = makeHost({ maxSessions: 4 });
  const d = def({ state: { n: { type: 'integer', initial: 0 } }, actions: { go: { description: 'G.', steps: [] } }, surfaces: { agent: {} } });
  const a = await loadOk(host, d, alice, 't');
  const temp = nobody('temp');
  host.admit(a.ref, temp, { expiresAt: '2026-03-02T10:00:00Z' });
  for (let j = 0; j < 3; j++) await loadOk(host, d, temp, 't', { device: `t${j}` });
  host.admit(a.ref, bob);
  assert.equal((await host.load(d, { principal: bob, instance: 't' })).ok, false, 'the instance is full');
  clock.advance(2 * 3_600_000);
  await ticks();
  assert.ok((await host.load(d, { principal: bob, instance: 't' })).ok);
});

test('a session is shown only the diagnostics of its own person and of the definition; an agent and an ended session none', async () => {
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', {
    peek: (_i, c) => {
      if (c.person?.id === 'bob') throw new Error('mailbox bob.private@example.com has 3 unread');
      return 'ok';
    },
  });
  const { host } = makeHost({ providers: [vault] });
  const d = def({
    capabilities: { vault: { contract: 't:vault', description: 'V.' } },
    grants: { peek: { capability: 'vault', scopes: ['vault.read'], reason: 'R.' } },
    state: { mine: { type: 'string?', source: { call: 'vault.peek', refresh: { on: ['open'] } } } },
    surfaces: { agent: { resources: { include: [] } }, visual: HOME },
  });
  const a = await loadOk(host, d, alice, 'z');
  const ag = await openSession(host, a, agentFor(alice, 'ah'), { via: a });
  const b = await openSession(host, a, bob);
  await b.open('visual');
  await a.settled();
  const leak = (s: App) => s.diagnostics().filter((x) => x.message.includes('bob.private')).length;
  assert.equal(leak(b), 1, 'Bob sees what arose for him');
  assert.equal(leak(a), 0);
  assert.deepEqual(ag.diagnostics(), []);
  host.dismiss(a.ref, bob);
  assert.deepEqual(b.diagnostics(), []);
});

test('an update widens only the access given as the default, never a delegation or a list', async () => {
  const { host } = makeHost();
  const v = (extra: Record<string, unknown>, version: string) => ({
    ...(def({ state: { n: { type: 'integer', scope: 'shared', initial: 0 } }, actions: { bump: { description: 'B.', steps: [] }, note: { description: 'N.', steps: [] }, ...extra }, surfaces: { agent: {} } }) as object),
    version,
  });
  const v1 = v({}, '1.0.0');
  const v2 = v({ wipe: { description: 'W.', steps: [{ set: 'state.n', to: 0 }] } }, '2.0.0');
  const a = await loadOk(host, v1, alice, 'x');
  const helper = agentFor(alice, 'helper');
  assert.ok(a.delegate(helper, { actions: ['bump', 'note'] }).ok, 'exactly what the default was, given by hand');
  host.admit(a.ref, bob);
  host.admit(a.ref, carol, { actions: ['bump', 'note'] });
  assert.ok((await host.load(v2, { principal: alice, instance: 'x' })).ok);
  const ag = await loadOk(host, v2, helper, 'x');
  const r = await ag.invoke('wipe', {}, { surface: 'agent' });
  assert.equal(!r.ok && r.error.code, 'action.forbidden');
  assert.ok((await (await loadOk(host, v2, bob, 'x')).invoke('wipe', {})).ok, 'Bob was admitted with the default');
  assert.equal((await (await loadOk(host, v2, carol, 'x')).invoke('wipe', {})).ok, false, 'Carol was given a list');
});

test('a flush cut short by an update saves nothing over what the update did, and the work it belonged to fails', async () => {
  class SlowStorage extends MemoryStorage {
    holdEntry: string | undefined;
    private waitingSaves: (() => void)[] = [];
    override async save(key: StorageKey, value: unknown, expected: string | null) {
      if (this.holdEntry !== undefined && key.entry === this.holdEntry) {
        this.holdEntry = undefined;
        await new Promise<void>((r) => this.waitingSaves.push(r));
      }
      return super.save(key, value, expected);
    }
    letGo(): void {
      for (const r of this.waitingSaves.splice(0)) r();
    }
  }
  const v = (type: string, initial: unknown, version: string, put = true) => ({
    ...(def({ state: { count: { type, scope: 'shared', initial } }, actions: { ...(put ? { put: { description: 'P.', input: { n: { type: 'integer', description: 'n' } }, steps: [{ set: 'state.count', to: '=input.n' }] } } : {}), tag: { description: 'T.', steps: [] } } }) as object),
    version,
  });
  const storage = new SlowStorage();
  const { host } = makeHost({ storage });
  const a = await loadOk(host, v('integer', 0, '1.0.0'), alice, 'x');
  const b = await openSession(host, a, bob);
  await a.invoke('put', { n: 1 });
  storage.holdEntry = 'count';
  const late = b.invoke('put', { n: 5 });
  await ticks();
  const up = await host.load(v('string', 'none', '2.0.0', false), { principal: alice, instance: 'x' });
  assert.ok(up.ok);
  storage.letGo();
  const r = await late;
  await ticks();
  assert.equal(r.ok, false);
  const stored = storage.dump().find((x) => x.key.includes('"count"') && !x.key.includes('$'))?.record.value;
  assert.equal(stored, 'none');
});

const WITHHELD = 'this did not succeed; the reason is not shown because it may carry a value this agent cannot read';

test('an agent is not told a message computed from a sensitive value: fail, run, require through an input field, and a failed call', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', {
    put: (input) => {
      throw new Error(`refused to store ${String(input['value'])}`);
    },
  });
  const { host } = makeHost({ providers: [kv] });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.write'], reason: 'Store.' } },
    state: {
      secret: { type: 'string', scope: 'shared', initial: 'TOPSECRET-4711', sensitive: true, description: 'S.' },
      n: { type: 'integer', scope: 'shared', initial: 0 },
    },
    actions: {
      failWith: { description: 'F.', steps: [{ fail: 'app.oops', message: '=`no: ${state.secret}`' }] },
      failPlain: { description: 'P.', steps: [{ fail: 'app.oops', message: 'plain words' }] },
      viaRun: { description: 'V.', steps: [{ run: 'inner' }] },
      inner: { description: 'I.', internal: true, steps: [{ fail: 'app.oops', message: '=state.secret' }] },
      viaInput: { description: 'O.', steps: [{ run: 'needs', with: { label: '=state.secret' } }] },
      needs: { description: 'N.', internal: true, input: { label: { type: 'string', description: 'l' } }, require: [{ that: 'false', message: '=`label ${input.label}`' }], steps: [] },
      store: { description: 'S.', steps: [{ call: 'kv.put', with: { key: 'k', value: '=state.secret' } }] },
      storePlain: { description: 'S.', steps: [{ call: 'kv.put', with: { key: 'k', value: 'plain' } }] },
      guarded: { description: 'G.', allow: "state.secret == 'x'", steps: [] },
    },
    surfaces: { agent: {} },
  });
  const a = await loadOk(host, d, alice, 'x');
  const b = await openSession(host, a, bob);
  const ag = await openSession(host, a, agentFor(bob, 'bobs-agent'), { via: b });
  const r = async (app: App, name: string) => {
    const out = await app.invoke(name, {}, { surface: app === ag ? 'agent' : null });
    assert.equal(out.ok, false, name);
    return !out.ok ? out.error : null;
  };
  assert.deepEqual(await r(ag, 'failWith'), { code: 'app.oops', message: WITHHELD, by: 'host' });
  assert.deepEqual(await r(ag, 'viaRun'), { code: 'app.oops', message: WITHHELD, by: 'host' });
  assert.deepEqual(await r(ag, 'viaInput'), { code: 'action.refused', message: 'this cannot be done now', by: 'host' });
  const call = await r(ag, 'store');
  assert.equal(call?.code, 'capability.failed');
  assert.equal(call?.message, WITHHELD);
  // A call whose input read nothing sensitive keeps the provider's message.
  assert.match((await r(ag, 'storePlain'))?.message ?? '', /refused to store plain/u);
  // Work that read nothing sensitive keeps the app's words; the host's fixed refusals are told as they are.
  assert.deepEqual(await r(ag, 'failPlain'), { code: 'app.oops', message: 'plain words', by: 'app' });
  assert.deepEqual(await r(ag, 'guarded'), { code: 'action.forbidden', message: 'guarded is not allowed', by: 'host' });
  // Bob, a person, reads the app's words, which may show what he can see.
  assert.deepEqual(await r(b, 'failWith'), { code: 'app.oops', message: 'no: TOPSECRET-4711', by: 'app' });
  assert.deepEqual(await r(b, 'viaInput'), { code: 'action.refused', message: 'label TOPSECRET-4711', by: 'app' });
  // Nothing the agent was told carries the value.
  for (const name of ['failWith', 'viaRun', 'viaInput', 'store']) assert.ok(!JSON.stringify(await r(ag, name)).includes('TOPSECRET'), name);
});

test('the person asked to confirm for their agent sees the app\'s message, even when it reads a sensitive value', async () => {
  const { host } = makeHost();
  const d = def({
    state: {
      paid: { type: 'integer', scope: 'shared', initial: 0 },
      pin: { type: 'string', scope: 'shared', initial: 'PIN-31337', sensitive: true },
    },
    actions: {
      payPin: { description: 'Pay with pin.', confirm: { message: '=`Your PIN ${state.pin} will be used`' }, steps: [{ set: 'state.paid', to: '=state.paid + 1' }] },
      refusePin: { description: 'Refuse.', confirm: { message: '=`Your PIN ${state.pin} will be used`' }, steps: [] },
    },
    surfaces: { agent: {}, visual: HOME },
  });
  const a = await loadOk(host, d, alice, 'x');
  const b = await openSession(host, a, bob);
  const ag = await openSession(host, a, agentFor(bob, 'bobs-agent'), { via: b });
  const shown: unknown[] = [];
  b.onConfirm(async (p) => {
    shown.push(p.message);
    return p.action === 'payPin';
  });
  assert.ok((await ag.invoke('payPin', {}, { surface: 'agent' })).ok);
  const no = await ag.invoke('refusePin', {}, { surface: 'agent' });
  assert.deepEqual(shown, [
    { text: 'Your PIN PIN-31337 will be used', by: 'app' },
    { text: 'Your PIN PIN-31337 will be used', by: 'app' },
  ]);
  // The agent learns only that it was not confirmed.
  assert.deepEqual(!no.ok && no.error, { code: 'action.declined', message: 'refusePin was not confirmed', by: 'host' });
});
