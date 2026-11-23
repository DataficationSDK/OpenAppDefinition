/**
 * What the gate gives providers and takes back from them: a provider that
 * cannot carry an operation out on this host fails with
 * `capability.unavailable`, and an event that follows from a call comes
 * back with the call's `about`. A scheduler `wake` then runs for exactly
 * the principal the call was made for and reaches only the definition
 * whose steps made the call; a store's `changed` reaches every definition
 * that listens, in every instance, one level below the write.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, FakeProvider, TEST, advance, agentFor, alice, bob, def, loadOk, makeHost, openSession, state, testRegistry } from './helpers.ts';
import { MAX_ABOUT_BYTES } from '../src/index.ts';
import type { CallContext, EventContext } from '../src/index.ts';

const SCHEDULER = 'org.openappdefinition.core:scheduler';

/** A scheduler that keeps one wake per definition (`about.from`) and key, as a provider may. */
function scheduler() {
  const wakes = new Map<string, { key: string; at: string; about: EventContext }>();
  const abouts: EventContext[] = [];
  const keyOf = (ctx: CallContext, key: string) => JSON.stringify([ctx.about.from, key]);
  const p: FakeProvider = new FakeProvider('com.example.scheduler', SCHEDULER, {
    wakeAt: (input, ctx) => {
      abouts.push(structuredClone(ctx.about));
      wakes.set(keyOf(ctx, String(input['key'])), { key: String(input['key']), at: String(input['at']), about: structuredClone(ctx.about) });
      return input['at'];
    },
    cancel: (input, ctx) => {
      return wakes.delete(keyOf(ctx, String(input['key'])));
    },
  }, '0.2.0');
  const fire = (): void => {
    for (const w of [...wakes.values()]) p.emit('wake', { key: w.key, at: w.at }, structuredClone(w.about));
    wakes.clear();
  };
  return { p, wakes, abouts, fire };
}

const plan = (key = '=input.key') => ({ call: 'sched.wakeAt', with: { key, at: '2026-03-02T10:00:00Z' } });

/** A part that schedules wakes and logs the wakes it gets. */
const reminders = {
  oad: '0.2',
  id: 'com.example.reminders',
  version: '1.0.0',
  meta: { name: 'Reminders', description: 'Reminds.' },
  uses: { catalogs: { core: CORE } },
  capabilities: { sched: { contract: 'core:scheduler', description: 'Wakes the app.' } },
  grants: { wake: { capability: 'sched', scopes: ['scheduler.background'], reason: 'Wake later.' } },
  state: { woke: { type: 'string[]', scope: 'shared', initial: [] } },
  actions: {
    plan: { description: 'P.', input: { key: { type: 'string', description: 'K.' } }, steps: [plan()] },
    drop: { description: 'D.', input: { key: { type: 'string', description: 'K.' } }, steps: [{ call: 'sched.cancel', with: { key: '=input.key' } }] },
  },
  rules: { onWake: { description: 'W.', when: { event: 'sched.wake' }, do: [{ append: 'state.woke', value: '=event.key' }] } },
  exports: { actions: ['plan', 'drop'], state: ['woke'] },
};

function parentDef() {
  return def({
    uses: { catalogs: { core: CORE }, definitions: { reminders: { id: 'com.example.reminders', version: '^1.0.0' } } },
    capabilities: { sched: { contract: 'core:scheduler', description: 'Wakes the app.' } },
    grants: { wake: { capability: 'sched', scopes: ['scheduler.background'], reason: 'Wake later.' } },
    parts: { rem: { definition: 'reminders', capabilities: { sched: 'sched' } } },
    state: {
      woke: { type: 'string[]', scope: 'shared', initial: [] },
      who: { type: 'string[]', scope: 'shared', initial: [] },
      partWoke: { type: 'string[]', derive: 'parts.rem.state.woke' },
    },
    actions: {
      plan: { description: 'P.', input: { key: { type: 'string', description: 'K.' } }, steps: [plan()] },
      drop: { description: 'D.', input: { key: { type: 'string', description: 'K.' } }, steps: [{ call: 'sched.cancel', with: { key: '=input.key' } }] },
      partPlan: { description: 'PP.', input: { key: { type: 'string', description: 'K.' } }, steps: [{ run: 'rem.plan', with: { key: '=input.key' } }] },
      partDrop: { description: 'PD.', input: { key: { type: 'string', description: 'K.' } }, steps: [{ run: 'rem.drop', with: { key: '=input.key' } }] },
    },
    rules: { onWake: { description: 'W.', when: { event: 'sched.wake' }, do: [{ append: 'state.woke', value: '=event.key' }, { append: 'state.who', value: '=user.onBehalfOf.id' }] } },
  });
}

test('a provider that cannot carry an operation out here fails with capability.unavailable; any other code it sets is capability.failed', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', {
    get: (input) => {
      throw Object.assign(new Error('nobody can be asked here'), { code: String(input['key']) });
    },
  });
  const { host } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
      state: { got: { type: 'string', initial: '' } },
      actions: { get: { description: 'G.', input: { key: { type: 'string', description: 'K.' } }, steps: [{ call: 'kv.get', with: { key: '=input.key' }, as: 'v', orElse: '=error.code' }, { set: 'state.got', to: '=v' }] } },
    }),
  );
  for (const [code, expected] of [['capability.unavailable', 'capability.unavailable'], ['capability.onceMismatch', 'capability.failed'], ['grant.denied', 'capability.failed'], ['action.failed', 'capability.failed']]) {
    assert.ok((await app.invoke('get', { key: code! }, { surface: null })).ok);
    assert.equal(state(app)['got'], expected, code);
  }
  const recorded = host.audit.query({ kind: 'operation' }).map((r) => r.error?.code);
  assert.deepEqual(recorded, ['capability.unavailable', 'capability.failed', 'capability.failed', 'capability.failed']);
});

test('about: a part and its parent on one mapped capability schedule, replace and cancel a wake under one key, and each gets only its own', async () => {
  const s = scheduler();
  const { host } = makeHost({ providers: [s.p], registry: testRegistry([reminders]) });
  const app = await loadOk(host, parentDef());
  const go = async (action: string, key: string) => assert.ok((await app.invoke(action, { key }, { surface: null })).ok, action);
  await go('plan', 'k');
  await go('partPlan', 'k');
  await go('plan', 'k');
  await go('partPlan', 'only');
  await go('partDrop', 'k');
  assert.equal(s.wakes.size, 2, 'the parent\'s k and the part\'s only');
  // What the runtime gives: whom the work belongs to, which definition made the call, and where the call stands in its
  // cascade (an action's steps: level 0, the work its invocation record names, at the moment of the call).
  const plain = (a: EventContext) => ({ ...a, cascade: { ...a.cascade!, root: typeof a.cascade?.root } });
  const cascade = { level: 0, root: 'string', at: '2026-03-02T09:00:00Z' };
  assert.deepEqual(plain(s.abouts[0]!), { person: { id: 'alice', name: 'Alice' }, from: [], cascade });
  assert.deepEqual(plain(s.abouts[1]!), { person: { id: 'alice', name: 'Alice' }, from: ['rem'], cascade });
  assert.notEqual(s.abouts[0]!.cascade!.root, s.abouts[1]!.cascade!.root, 'each invocation starts its own cascade');
  assert.ok(s.abouts.every((a) => new TextEncoder().encode(JSON.stringify(a)).length <= MAX_ABOUT_BYTES));
  s.fire();
  await app.settled();
  assert.deepEqual(state(app)['woke'], ['k']);
  assert.deepEqual(state(app)['partWoke'], ['only']);
  assert.deepEqual(state(app)['who'], ['alice']);
  // An event that names a definition the app does not have reaches nobody.
  s.p.emit('wake', { key: 'stray', at: '2026-03-02T10:00:00Z' }, { person: { id: 'alice' }, from: ['nothere'] });
  await app.settled();
  assert.deepEqual(state(app)['woke'], ['k']);
  assert.deepEqual(state(app)['partWoke'], ['only']);
});

test('about: a wake scheduled for a person runs for that person with no session; one for a person whose access ended reaches nobody', async () => {
  const s = scheduler();
  const { host } = makeHost({ providers: [s.p], registry: testRegistry([reminders]) });
  const owner = await loadOk(host, parentDef(), alice, 'w');
  const b = await openSession(host, owner, bob);
  assert.ok((await b.invoke('plan', { key: 'bob1' }, { surface: null })).ok);
  await b.dispose();
  s.fire();
  await owner.settled();
  assert.deepEqual(state(owner)['who'], ['bob'], 'on behalf of Bob, with no session of his');
  assert.ok((await (await openSession(host, owner, bob)).invoke('plan', { key: 'bob2' }, { surface: null })).ok);
  host.dismiss(owner.ref, bob);
  s.fire();
  await owner.settled();
  assert.deepEqual(state(owner)['woke'], ['bob1']);
});

test('about: a wake scheduled for an agent acting for no person comes back to that agent, and to nobody once its access ended', async () => {
  const s = scheduler();
  const { host } = makeHost({ providers: [s.p], registry: testRegistry([reminders]) });
  const owner = await loadOk(host, def({ ...parentDef(), surfaces: { agent: { tools: { include: ['plan'] } } } } as never), alice, 'w');
  const bot = { id: 'bot', kind: 'agent' as const, name: 'Bot', roles: [], onBehalfOf: null };
  host.admit(owner.ref, bot);
  const agent = await loadOk(host, owner.definition, bot, 'w');
  assert.ok((await agent.invoke('plan', { key: 'b' }, { surface: 'agent' })).ok);
  const { cascade: _cascade, ...whom } = s.abouts.at(-1)!;
  assert.deepEqual(whom, { standIn: { id: 'bot', kind: 'agent', name: 'Bot' }, from: [] });
  s.fire();
  await owner.settled();
  assert.deepEqual(state(owner)['who'], ['bot'], 'for the agent, not for everyone present');
  assert.ok((await agent.invoke('plan', { key: 'c' }, { surface: 'agent' })).ok);
  host.dismiss(owner.ref, bot);
  s.fire();
  await owner.settled();
  assert.deepEqual(state(owner)['woke'], ['b']);
  void advance;
  void agentFor;
});

/** A store that says it changed after each write, handing the write's `about` back, to every listener on every connection. */
const KV = 'org.openappdefinition.test:lookup';
function sharedStore(bound = 200): FakeProvider {
  const kv: FakeProvider = new FakeProvider('com.example.kv', KV, {
    put: (input, ctx) => {
      if (kv.calls.length > bound) throw new Error('the loop did not settle');
      kv.emit('changed', { key: input['key'] }, structuredClone(ctx.about));
      return true;
    },
  });
  return kv;
}

const kvCaps = { kv: { contract: 't:lookup', description: 'Store.' } };
const kvGrants = { kv: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Read and write.' } };
const put = (key: string) => ({ call: 'kv.put', with: { key, value: 'x' } });

/**
 * A part that writes to a store: it counts the changes to `x`, answers a
 * change to `b` by writing `a`, and answers a change to `p` by writing `p`.
 */
const book = {
  oad: '0.2',
  id: 'com.example.book',
  version: '1.0.0',
  meta: { name: 'Book', description: 'Keeps entries.' },
  uses: { catalogs: { t: TEST } },
  capabilities: kvCaps,
  grants: kvGrants,
  state: { heard: { type: 'integer', scope: 'shared', initial: 0 } },
  actions: { put: { description: 'P.', input: { key: { type: 'string', description: 'K.' } }, steps: [{ call: 'kv.put', with: { key: '=input.key', value: 'x' } }] } },
  rules: {
    hear: { description: 'H.', when: { event: 'kv.changed' }, if: "event.key == 'x'", do: [{ set: 'state.heard', to: '=state.heard + 1' }] },
    answer: { description: 'A.', when: { event: 'kv.changed' }, if: "event.key == 'b'", do: [put('a')] },
    loop: { description: 'L.', when: { event: 'kv.changed' }, if: "event.key == 'p'", do: [put('p')] },
  },
  exports: { actions: ['put'], state: ['heard'] },
};

/** An app that includes the part on its own connection to the store, and counts the changes to `x` itself. */
function ledgerDef() {
  return def({
    uses: { catalogs: { core: CORE, t: TEST }, definitions: { book: { id: 'com.example.book', version: '^1.0.0' } } },
    capabilities: kvCaps,
    grants: kvGrants,
    parts: { ledger: { definition: 'book', capabilities: { kv: 'kv' } } },
    state: { heard: { type: 'integer', scope: 'shared', initial: 0 }, partHeard: { type: 'integer', derive: 'parts.ledger.state.heard' } },
    actions: { partPut: { description: 'PP.', input: { key: { type: 'string', description: 'K.' } }, steps: [{ run: 'ledger.put', with: { key: '=input.key' } }] } },
    rules: { hear: { description: 'H.', when: { event: 'kv.changed' }, if: "event.key == 'x'", do: [{ set: 'state.heard', to: '=state.heard + 1' }] } },
  });
}

function cascadeRecords(host: import('../src/index.ts').Host): import('../src/index.ts').AuditRecord[] {
  return host.audit.query({}).filter((r) => r.error?.code === 'rule.cascade');
}

test('about: a write by a part on a connection it shares with its parent fires the changed rules of both, each one level below the write', async () => {
  const kv = sharedStore();
  const { host } = makeHost({ providers: [kv], registry: testRegistry([book]) });
  const app = await loadOk(host, ledgerDef());
  await app.open('visual');
  assert.ok((await app.invoke('partPut', { key: 'x' }, { surface: null })).ok);
  await app.settled();
  assert.deepEqual(kv.listeners.get('changed')?.size, 2, 'the app and the part each listen');
  assert.equal(state(app)['heard'], 1, 'the parent hears the part\'s write');
  assert.equal(state(app)['partHeard'], 1, 'the part hears its own write');
  const fires = host.audit.query({ kind: 'rule' }).filter((r) => (r.data as { rule?: string; phase?: string }).rule === 'hear' && (r.data as { phase?: string }).phase === 'fire');
  assert.deepEqual(fires.map((r) => (r.data as { part: string[] }).part).sort(), [[], ['ledger']]);
  assert.ok(fires.every((r) => (r.data as { depth?: number }).depth === 1), 'the write was made at level 0');
});

test('about: an event whose about names a definition the receiving instance does not have is delivered there and counts its level', async () => {
  const kv = sharedStore();
  const { host, clock } = makeHost({ providers: [kv], registry: testRegistry([book]) });
  const start = clock.now();
  // The part in one instance answers `b` with `a`; the other instance, which has no part, answers `a` with `b`.
  const one = await loadOk(host, ledgerDef(), alice, 'one');
  const two = await loadOk(host, def({ capabilities: kvCaps, grants: kvGrants, rules: { answer: { description: 'A.', when: { event: 'kv.changed' }, if: "event.key == 'a'", do: [put('b')] } } }), alice, 'two');
  await one.open('visual');
  await two.open('visual');
  assert.ok((await one.invoke('partPut', { key: 'a' }, { surface: null })).ok);
  for (let i = 0; i < 3; i++) {
    await one.settled();
    await two.settled();
  }
  // The part's writes carry `from: ['ledger']`; the other instance hears them all the same, and the ping-pong
  // across both stops at the limit: the action's write and 16 rule levels.
  assert.equal(kv.count('put'), 17);
  assert.ok(kv.calls.filter((c, i) => i % 2 === 1).every((c) => c.input['key'] === 'b'), 'every other write is the other instance\'s');
  assert.equal(cascadeRecords(host).length, 1);
  assert.equal(clock.now(), start);
  // A level carried in `about` is the level the event is delivered at, whatever definition `from` names.
  kv.emit('changed', { key: 'x' }, { person: { id: 'alice' }, from: ['elsewhere'], cascade: { level: 5, root: 'gone', at: start } });
  await two.settled();
  await one.settled();
  const late = host.audit.query({ kind: 'rule' }).filter((r) => (r.data as { rule?: string; phase?: string }).rule === 'hear' && (r.data as { phase?: string }).phase === 'fire');
  assert.equal(late.length, 2, 'the app and its part in the first instance');
  assert.ok(late.every((r) => (r.data as { depth?: number }).depth === 6));
});

test('about: a part that writes to the store it listens to, on a connection its parent shares, stops at the limit with one rule.cascade record', async () => {
  const kv = sharedStore();
  const { host, clock } = makeHost({ providers: [kv], registry: testRegistry([book]) });
  const start = clock.now();
  const app = await loadOk(host, ledgerDef());
  await app.open('visual');
  assert.ok((await app.invoke('partPut', { key: 'p' }, { surface: null })).ok);
  await app.settled();
  assert.equal(kv.count('put'), 17);
  const recs = cascadeRecords(host);
  assert.equal(recs.length, 1);
  assert.deepEqual(recs[0]!.data, { rule: 'loop', part: ['ledger'], depth: 17, phase: 'skipped' });
  assert.equal(clock.now(), start);
});
