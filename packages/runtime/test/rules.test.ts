import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, alice, def, loadOk, makeHost, state } from './helpers.ts';

const ctx = { surface: null } as const;

test('becomes is edge-triggered on committed state, and initial fires once at load', async () => {
  const { host } = makeHost();
  const d = def({
    state: { n: { type: 'number', initial: 5 }, fired: { type: 'string[]', initial: [] } },
    actions: { set: { description: 'S.', input: { v: { type: 'number', description: 'v' } }, steps: [{ set: 'state.n', to: '=input.v' }, { set: 'state.n', to: '=input.v' }] } },
    rules: {
      high: { description: 'H.', when: { becomes: 'state.n >= 10' }, do: [{ append: 'state.fired', value: 'high' }] },
      low: { description: 'L.', when: { becomes: 'state.n < 10', initial: true }, do: [{ append: 'state.fired', value: 'low' }] },
      plain: { description: 'P.', when: { becomes: 'state.n == 5' }, do: [{ append: 'state.fired', value: 'five' }] },
    },
  });
  const app = await loadOk(host, d);
  assert.deepEqual(state(app)['fired'], ['low']);
  await app.invoke('set', { v: 12 }, ctx);
  await app.invoke('set', { v: 15 }, ctx);
  await app.invoke('set', { v: 3 }, ctx);
  await app.invoke('set', { v: 11 }, ctx);
  await app.settled();
  assert.deepEqual(state(app)['fired'], ['low', 'high', 'low', 'high']);
});

test('changes supplies previous and current; a failing if counts as false with a diagnostic', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { form: { type: { type: 'object', additionalProperties: true }, initial: { a: 1 } }, log: { type: 'any[]', initial: [] } },
      actions: { setA: { description: 'S.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.form.a', to: '=input.v' }, { set: 'state.form.b', to: 1 }] } },
      rules: {
        onA: { description: 'A.', when: { changes: 'state.form.a' }, do: [{ append: 'state.log', value: '=event' }] },
        broken: { description: 'B.', when: { changes: 'state.form.a' }, if: 'event.current.missing > 0', do: [{ append: 'state.log', value: 'never' }] },
      },
    }),
  );
  await app.invoke('setA', { v: 2 }, ctx);
  await app.invoke('setA', { v: 2 }, ctx);
  assert.deepEqual(state(app)['log'], [{ previous: 1, current: 2 }]);
  assert.ok(app.diagnostics().some((d) => d.pointer === '/rules/broken/if'));
});

test('event triggers: emit, action:name and flow:name', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { log: { type: 'any[]', initial: [] } },
      flows: { door: { description: 'Door.', initial: 'shut', states: { shut: { on: { open: { to: 'open' } } }, open: { on: { close: { to: 'shut' } } } } } },
      actions: {
        ping: { description: 'P.', input: { n: { type: 'number', description: 'n' } }, steps: [{ emit: 'pinged', with: '=input.n' }, { return: '=input.n + 1' }] },
        openDoor: { description: 'O.', steps: [{ send: 'open', to: 'door' }] },
      },
      rules: {
        onPing: { description: 'P.', when: { event: 'pinged' }, do: [{ append: 'state.log', value: '=["emit", event]' }] },
        onDone: { description: 'D.', when: { event: 'action:ping' }, do: [{ append: 'state.log', value: '=["done", event.output]' }] },
        onFlow: { description: 'F.', when: { event: 'flow:door' }, do: [{ append: 'state.log', value: '=["flow", event.from, event.to, event.event]' }] },
      },
    }),
  );
  await app.invoke('ping', { n: 1 }, ctx);
  await app.invoke('openDoor', {}, ctx);
  assert.deepEqual(state(app)['log'], [['emit', 1], ['done', 2], ['flow', 'shut', 'open', 'open']]);
});

test('a rule past 16 levels does not run, and the work that started the cascade keeps its result and its writes', async () => {
  const { host } = makeHost();
  const rules: Record<string, unknown> = {};
  const app = await loadOk(
    host,
    def({
      state: { n: { type: 'number', initial: 0 }, limit: { type: 'number', initial: 100 } },
      actions: { start: { description: 'S.', input: { limit: { type: 'number', description: 'l' } }, steps: [{ set: 'state.limit', to: '=input.limit' }, { set: 'state.n', to: 1 }] } },
      rules: { ...rules, chain: { description: 'C.', when: { changes: 'state.n' }, if: 'state.n < state.limit', do: [{ set: 'state.n', to: '=state.n + 1' }] } },
    }),
  );
  const ok = await app.invoke('start', { limit: 10 }, ctx);
  assert.ok(ok.ok);
  assert.equal(state(app)['n'], 10);
  const r = await app.invoke('start', { limit: 100 }, ctx);
  assert.ok(r.ok, 'the action already committed: it does not fail');
  assert.equal(state(app)['n'], 17, 'the action set 1, sixteen levels of rules added one each, the seventeenth did not run');
  assert.equal(state(app)['limit'], 100, 'the action keeps its writes');
  const records = host.audit.query({ app: app.ref }).filter((x) => x.error?.code === 'rule.cascade');
  assert.equal(records.length, 1, 'recorded once for the cascade');
  assert.deepEqual((records[0] as { data: unknown }).data, { rule: 'chain', part: [], depth: 17, phase: 'skipped' });
  const exactly = await app.invoke('start', { limit: 17 }, ctx);
  assert.ok(exactly.ok, 'sixteen levels of rules are allowed');
  assert.equal(state(app)['n'], 17);
  assert.equal(host.audit.query({ app: app.ref }).filter((x) => x.error?.code === 'rule.cascade').length, 1, 'nothing past the limit, nothing recorded');
});

test('every timers run only while a surface is open or a background grant is held', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { ticks: { type: 'number', initial: 0 } },
      rules: { tick: { description: 'T.', when: { every: 'PT1S' }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
    }),
  );
  await advance(clock, app, 5000);
  assert.equal(state(app)['ticks'], 0);
  await app.open('visual');
  await advance(clock, app, 3000);
  assert.equal(state(app)['ticks'], 3);
  await app.close('visual');
  await advance(clock, app, 3000);
  assert.equal(state(app)['ticks'], 3);

  const ticker = new FakeProvider('com.example.ticker', 'org.openappdefinition.test:ticker', { ping: () => 'pong' });
  const { host: h2, clock: c2 } = makeHost({ providers: [ticker] });
  const bg = await loadOk(
    h2,
    def({
      capabilities: { bg: { contract: 't:ticker', description: 'Background.' } },
      grants: { run: { capability: 'bg', scopes: ['ticker.run'], reason: 'Run unattended.', duration: 'PT10S' } },
      state: { ticks: { type: 'number', initial: 0 } },
      rules: { tick: { description: 'T.', when: { every: 'PT1S' }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
    }),
  );
  await advance(c2, bg, 5000);
  assert.equal(state(bg)['ticks'], 5);
  await advance(c2, bg, 20_000);
  assert.ok((state(bg)['ticks'] as number) <= 10, 'timers stop when the background grant expires');
});

test('lifecycle rules: install once per instance, open and close', async () => {
  const { host } = makeHost();
  const d = def({
    state: { log: { type: 'string[]', initial: [], scope: 'shared' } },
    rules: {
      i: { description: 'I.', when: { lifecycle: 'install' }, do: [{ append: 'state.log', value: 'install' }] },
      o: { description: 'O.', when: { lifecycle: 'open' }, do: [{ append: 'state.log', value: 'open' }] },
      c: { description: 'C.', when: { lifecycle: 'close' }, do: [{ append: 'state.log', value: 'close' }] },
    },
  });
  const app = await loadOk(host, d, alice, 'life');
  await app.open('visual');
  await app.open('agent');
  await app.close('visual');
  await app.close('agent');
  await app.settled();
  await app.dispose();
  const again = await loadOk(host, d, alice, 'life');
  assert.deepEqual(state(again)['log'], ['install', 'open', 'close']);
});

test('the audit cause chain leads from a rule-triggered capability call back to the invocation', async () => {
  const notify = new FakeProvider('com.example.notify', 'org.openappdefinition.core:notify', { send: () => 'n1' }, '0.2.0');
  const { host } = makeHost({ providers: [notify] });
  const app = await loadOk(
    host,
    def({
      capabilities: { notify: { contract: 'core:notify', description: 'Tell you.' } },
      grants: { tell: { capability: 'notify', scopes: ['notify.self'], reason: 'Tell you.' } },
      state: { saved: { type: 'number', initial: 0 } },
      actions: { save: { description: 'S.', input: { v: { type: 'number', description: 'v' } }, steps: [{ set: 'state.saved', to: '=state.saved + input.v' }] } },
      rules: { goal: { description: 'G.', when: { becomes: 'state.saved >= 100' }, do: [{ call: 'notify.send', with: { title: 'Goal reached' } }] } },
    }),
  );
  const r = await app.invoke('save', { v: 150 }, ctx);
  assert.ok(r.ok);
  const op = host.audit.query({ kind: 'operation' })[0]!;
  const chain = host.audit.why(op.id).map((e) => [e.kind, ((e as { data?: Record<string, unknown> }).data ?? {})['phase'] ?? ((e as { data?: Record<string, unknown> }).data ?? {})['rule'] ?? null]);
  assert.deepEqual(chain, [['action', 'invoke'], ['state', null], ['rule', 'fire'], ['operation', null]]);
  assert.equal(host.audit.why(r.record)[0]!.id, host.audit.why(op.id)[0]!.id, 'the result record and the call share the invocation as root');
  assert.equal(notify.calls[0]!.principal.kind, 'app', 'rules act as the app on behalf of the user');
  assert.equal(notify.calls[0]!.principal.onBehalfOf?.id, 'alice');
});

test('the cascade limit counts only rules whose if held, and rule.cascade is recorded against the work that started it', async () => {
  const { host } = makeHost();
  const rules: Record<string, unknown> = {
    chain: { description: 'C.', when: { changes: 'state.n' }, if: 'state.n < state.limit', do: [{ set: 'state.n', to: '=state.n + 1' }] },
  };
  // Twenty rules that react to every change but never pass their if: they do not count as levels.
  for (let i = 0; i < 20; i++) rules[`idle${i}`] = { description: 'I.', when: { changes: 'state.n' }, if: 'state.n < 0', do: [{ set: 'state.other', to: 1 }] };
  const app = await loadOk(
    host,
    def({
      state: { n: { type: 'number', initial: 0 }, limit: { type: 'number', initial: 0 }, other: { type: 'number', initial: 0 } },
      actions: { start: { description: 'S.', input: { limit: { type: 'number', description: 'l' } }, steps: [{ set: 'state.limit', to: '=input.limit' }, { set: 'state.n', to: 1 }] } },
      rules,
    }),
  );
  const ok = await app.invoke('start', { limit: 17 }, { surface: null });
  assert.ok(ok.ok, 'sixteen levels whose if held, whatever else reacted');
  const r = await app.invoke('start', { limit: 100 }, { surface: null });
  assert.ok(r.ok);
  assert.equal(state(app)['n'], 17);
  const rec = host.audit.query({ app: app.ref }).find((x) => x.error?.code === 'rule.cascade')!;
  assert.ok(rec !== undefined);
  assert.equal(host.audit.why(rec.id)[0]!.id, host.audit.why(r.record)[0]!.id, 'the record leads back to the invocation');
});

/**
 * A capability event that follows from a call made in a cascade is a level
 * of that cascade (core section 9), so an app whose rule writes to a
 * capability it also listens to settles while the clock stands still.
 */
const KV = 'org.openappdefinition.test:lookup';
const kvCaps = { kv: { contract: 't:lookup', description: 'Store.' } };
const kvGrants = { kv: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Read and write.' } };

/** A store that says it changed after each write: with the call's `about` as a provider hands it back, or with none. */
function changingStore(handBack: boolean, bound = 200): FakeProvider {
  const kv: FakeProvider = new FakeProvider('com.example.kv', KV, {
    get: () => `v${kv.count('get')}`,
    put: (input, ctx) => {
      if (kv.calls.length > bound) throw new Error('the loop did not settle');
      kv.emit('changed', { key: input['key'] }, handBack ? structuredClone(ctx.about) : undefined);
      return true;
    },
  });
  return kv;
}

function cascadeRecords(host: import('../src/index.ts').Host): import('../src/index.ts').AuditRecord[] {
  return host.audit.query({}).filter((r) => r.error?.code === 'rule.cascade');
}

for (const handBack of [true, false]) {
  const how = handBack ? 'hands the call\'s about back' : 'gives no about while the call is in flight';
  test(`a rule that writes to a capability whose events fire it settles at the limit, when the provider ${how}`, async () => {
    const kv = changingStore(handBack);
    const { host, clock } = makeHost({ providers: [kv] });
    const start = clock.now();
    const d = def({ capabilities: kvCaps, grants: kvGrants, rules: { back: { description: 'Write back.', when: { event: 'kv.changed' }, do: [{ call: 'kv.put', with: { key: 'k', value: 'x' } }] } }, actions: { go: { description: 'Go.', steps: [{ call: 'kv.put', with: { key: 'k', value: 'x' } }] } } });
    const app = await loadOk(host, d, alice, 'w');
    await app.open('visual');
    const r = await app.invoke('go', {}, ctx);
    assert.ok(r.ok);
    await app.settled();
    // The action's call is level 0; its event's rule level 1, and so on: the rule runs 16 times.
    assert.equal(kv.count('put'), 17);
    const recs = cascadeRecords(host);
    assert.equal(recs.length, 1);
    assert.deepEqual(recs[0]!.data, { rule: 'back', part: [], depth: 17, phase: 'skipped' });
    const invoked = host.audit.query({ kind: 'action' }).find((x) => (x.data as { action?: string; phase?: string }).action === 'go' && (x.data as { phase?: string }).phase === 'invoke');
    assert.equal(recs[0]!.cause, invoked?.id, 'recorded against the work that started the cascade');
    assert.equal(clock.now(), start);
  });

  test(`an entry read again on an event its own write causes settles at the limit, when the provider ${how}`, async () => {
    const kv = changingStore(handBack);
    const { host, clock } = makeHost({ providers: [kv] });
    const start = clock.now();
    const d = def({
      capabilities: kvCaps,
      grants: kvGrants,
      state: { a: { type: 'string?', source: { call: 'kv.get', with: { key: 'k' }, refresh: { on: ['open', 'kv.changed'] } } } },
      rules: { back: { description: 'Write back.', when: { changes: 'state.a' }, do: [{ call: 'kv.put', with: { key: 'k', value: '=state.a' } }] } },
    });
    const app = await loadOk(host, d, alice, 'w');
    await app.open('visual');
    await app.settled();
    assert.ok(kv.count('get') + kv.count('put') <= 40, `${kv.count('get')} reads and ${kv.count('put')} writes`);
    assert.equal(cascadeRecords(host).length, 1);
    assert.equal(clock.now(), start);
  });
}

test('two instances that write to one shared store and each listen to it settle at the limit, counted across both', async () => {
  const kv = changingStore(true);
  const { host, clock } = makeHost({ providers: [kv] });
  const start = clock.now();
  // Each writes its own key when the other's key changed: a ping-pong across the instances.
  const side = (mine: string, theirs: string) =>
    def({
      capabilities: kvCaps,
      grants: kvGrants,
      rules: { answer: { description: 'Answer.', when: { event: 'kv.changed' }, if: `event.key == '${theirs}'`, do: [{ call: 'kv.put', with: { key: mine, value: 'x' } }] } },
      actions: { go: { description: 'Go.', steps: [{ call: 'kv.put', with: { key: mine, value: 'x' } }] } },
    });
  const a = await loadOk(host, side('a', 'b'), alice, 'one');
  const b = await loadOk(host, side('b', 'a'), alice, 'two');
  await a.open('visual');
  await b.open('visual');
  assert.ok((await a.invoke('go', {}, ctx)).ok);
  await a.settled();
  await b.settled();
  await a.settled();
  assert.equal(kv.count('put'), 17);
  const recs = cascadeRecords(host);
  assert.equal(recs.length, 1);
  // The work that started the cascade is the other instance's: the record goes against the event's own record there.
  const event = host.audit.query({}).find((x) => x.id === recs[0]!.cause);
  assert.equal(event?.kind, 'event');
  assert.equal(clock.now(), start);
});

/** A scheduler that keeps wakes with the call's `about` and delivers those that are due. */
function wakes() {
  const kept = new Map<string, { at: string; about: unknown }>();
  const p: FakeProvider = new FakeProvider('com.example.scheduler', 'org.openappdefinition.core:scheduler', {
    wakeAt: (input, c) => {
      kept.set(String(input['key']), { at: String(input['at']), about: structuredClone(c.about) });
      return input['at'];
    },
    cancel: (input) => kept.delete(String(input['key'])),
  }, '0.2.0');
  const fire = (now: string): number => {
    let n = 0;
    for (const [key, w] of [...kept]) {
      if (Date.parse(w.at) > Date.parse(now)) continue;
      kept.delete(key);
      n++;
      p.emit('wake', { key, at: w.at }, structuredClone(w.about) as never);
    }
    return n;
  };
  return { p, fire };
}

function waking(at: string) {
  return def({
    capabilities: { sched: { contract: 'core:scheduler', description: 'Wakes the app.' } },
    grants: { wake: { capability: 'sched', scopes: ['scheduler.background'], reason: 'Wake later.' } },
    state: { woke: { type: 'integer', initial: 0 } },
    actions: { start: { description: 'S.', steps: [{ call: 'sched.wakeAt', with: { key: 'k', at } }] } },
    rules: { again: { description: 'Again.', when: { event: 'sched.wake' }, do: [{ set: 'state.woke', to: '=state.woke + 1' }, { call: 'sched.wakeAt', with: { key: 'k', at } }] } },
  });
}

test('a wake that schedules itself a minute ahead goes on as the clock moves: time caused it, so each starts new work', async () => {
  const s = wakes();
  const { host, clock } = makeHost({ providers: [s.p] });
  const app = await loadOk(host, waking("=addDuration(env.now, 'PT1M')"), alice, 'w');
  await app.open('visual');
  assert.ok((await app.invoke('start', {}, ctx)).ok);
  for (let i = 0; i < 30; i++) {
    clock.advance(60_000);
    s.fire(clock.now());
    await app.settled();
  }
  assert.equal(state(app)['woke'], 30);
  assert.equal(cascadeRecords(host).length, 0);
});

test('a wake that schedules itself as already due is a level of the cascade that scheduled it, and stops at the limit', async () => {
  const s = wakes();
  const { host, clock } = makeHost({ providers: [s.p] });
  const start = clock.now();
  const app = await loadOk(host, waking('=env.now'), alice, 'w');
  await app.open('visual');
  assert.ok((await app.invoke('start', {}, ctx)).ok);
  let fired = 0;
  for (let i = 0; i < 40; i++) {
    fired += s.fire(clock.now());
    await app.settled();
  }
  assert.equal(state(app)['woke'], 16);
  assert.equal(fired, 17);
  assert.equal(cascadeRecords(host).length, 1);
  assert.equal(clock.now(), start);
});

test('a capability event from outside, with no call in flight, starts new work and fires its rules', async () => {
  const kv = new FakeProvider('com.example.kv', KV, { get: () => 'v', put: () => true });
  const { host } = makeHost({ providers: [kv] });
  const d = def({ capabilities: kvCaps, grants: kvGrants, state: { heard: { type: 'integer', initial: 0 } }, rules: { hear: { description: 'H.', when: { event: 'kv.changed' }, do: [{ set: 'state.heard', to: '=state.heard + 1' }] } } });
  const app = await loadOk(host, d, alice, 'w');
  await app.open('visual');
  for (let i = 0; i < 40; i++) {
    kv.emit('changed', { key: 'k' });
    await app.settled();
  }
  assert.equal(state(app)['heard'], 40);
  const fires = host.audit.query({ kind: 'rule' }).filter((r) => (r.data as { phase?: string }).phase === 'fire');
  assert.ok(fires.every((r) => (r.data as { depth?: number }).depth === 1));
  // Even with an about that names the person but carries no cascade.
  kv.emit('changed', { key: 'k' }, { person: { id: 'alice' }, from: [] });
  await app.settled();
  assert.equal(state(app)['heard'], 41);
});
