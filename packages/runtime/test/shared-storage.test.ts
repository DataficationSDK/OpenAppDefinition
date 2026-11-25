/**
 * Storage shared with another host (core section 7.2): a change that
 * arrives from storage drives the parts that follow it, makes derived
 * values follow, tells the sessions whose view changed and fires no rule; a
 * write made offline that conflicts under `reject` is discarded and
 * recorded; and the records of effects that happen once hold across hosts
 * (a call one host makes is found by the other before it calls, and no
 * host's count of the table lets a person's share be exceeded).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, bob, def, loadOk, makeHost, state, testRegistry, ticks } from './helpers.ts';
import { ManualClock, MemoryStorage } from '../src/index.ts';
import type { App, StateStorage } from '../src/index.ts';
import { EffectRecords } from '../src/once.ts';

const NONE = { surface: null } as const;

/** Two hosts running one instance on one storage, grant store and audit log. */
function twoHosts(extra: unknown[] = [], storage = new MemoryStorage()) {
  const one = makeHost({ storage, registry: testRegistry(extra) });
  const two = makeHost({ storage, registry: testRegistry(extra), grants: one.host.grants, audit: one.host.audit, clock: one.clock as never });
  return { a: one.host, b: two.host, storage, clock: one.clock };
}

async function settle(...apps: App[]): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await ticks();
    for (const x of apps) await x.settled();
  }
}

const child = def(
  {
    state: {
      goal: { type: 'number', scope: 'session', initial: 0 },
      half: { type: 'number', derive: 'state.goal / 2' },
      seen: { type: 'integer', initial: 0 },
    },
    rules: { onGoal: { description: 'G.', when: { changes: 'state.goal' }, do: [{ set: 'state.seen', to: '=state.seen + 1' }] } },
    exports: { inputs: { goal: 'state.goal' }, state: ['goal', 'half', 'seen'] },
  },
  'com.example.goalpart',
);

const parent = def({
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { g: { id: 'com.example.goalpart', version: '^1.0.0' } } },
  parts: { plan: { definition: 'g', with: { goal: '=state.cost' } } },
  state: {
    cost: { type: 'number', scope: 'shared', initial: 0 },
    double: { type: 'number', derive: 'state.cost * 2' },
    seen: { type: 'integer', initial: 0 },
  },
  rules: { onCost: { description: 'C.', when: { changes: 'state.cost' }, do: [{ set: 'state.seen', to: '=state.seen + 1' }] } },
  actions: { setCost: { description: 'S.', input: { v: { type: 'number', description: 'v' } }, steps: [{ set: 'state.cost', to: '=input.v' }] } },
});

test('a change another host saves drives the parts that follow it, makes derived values follow, tells the sessions whose view changed, and fires no rule', async () => {
  const { a, b } = twoHosts([child]);
  const alices = await loadOk(a, parent, alice, 'plan');
  a.admit(alices.ref, bob);
  const bobs = await loadOk(b, parent, bob, 'plan');
  const told: string[][] = [];
  alices.subscribe((c) => told.push(c.changed));
  const rulesBefore = a.audit.query({ kind: 'rule' }).length;
  assert.ok((await bobs.invoke('setCost', { v: 100 }, NONE)).ok);
  await settle(alices, bobs);
  // Bob's own work fired the rules at his place, on his host.
  assert.equal(state(bobs)['seen'], 1);
  assert.equal(bobs.parts['plan']!.snapshot().state['seen'], 1);
  const fired = a.audit.query({ kind: 'rule' }).length - rulesBefore;
  // On Alice's host the value arrived from storage: the part's input follows it, derived values follow, she is told.
  assert.equal(state(alices)['cost'], 100);
  assert.equal(state(alices)['double'], 200);
  assert.equal(alices.parts['plan']!.snapshot().state['goal'], 100);
  assert.equal(alices.parts['plan']!.snapshot().state['half'], 50);
  assert.ok(told.some((c) => c.includes('state.cost') && c.includes('state.double')), JSON.stringify(told));
  // And nothing fired for it there.
  assert.equal(state(alices)['seen'], 0);
  assert.equal(alices.parts['plan']!.snapshot().state['seen'], 0);
  await settle(alices, bobs);
  assert.equal(a.audit.query({ kind: 'rule' }).length - rulesBefore, fired, 'no rule record was added on the host the change arrived at');
});

test('a write made offline that conflicts under reject is discarded, and the host records that', async () => {
  const shared = def({
    state: { board: { type: 'string[]', scope: 'shared', initial: [], conflict: 'reject' } },
    actions: { add: { description: 'A.', input: { v: { type: 'string', description: 'v' } }, steps: [{ append: 'state.board', value: '=input.v' }] } },
  });
  const storage = new MemoryStorage({ holdNotifications: true });
  const { a, b } = twoHosts([], storage);
  const online = await loadOk(a, shared, alice, 'off');
  a.admit(online.ref, bob);
  const offline = await loadOk(b, shared, bob, 'off', { env: { online: false } });
  assert.ok((await online.invoke('add', { v: 'first' }, NONE)).ok);
  const r = await offline.invoke('add', { v: 'late' }, NONE);
  assert.equal(r.ok ? null : r.error.code, 'state.conflict');
  const discarded = a.audit.query({ kind: 'state' }).filter((x) => (x.data as { discarded?: boolean }).discarded === true);
  assert.equal(discarded.length, 1);
  assert.equal((discarded[0]!.data as { offline?: boolean }).offline, true);
  assert.equal(discarded[0]!.error?.code, 'state.conflict');
  storage.deliver();
  await settle(online, offline);
  assert.deepEqual(state(offline)['board'], ['first'], 'the offline write is discarded');
});

const ID = { part: [], alias: 'kv', operation: 'put', key: 'k', person: null };

function hostsOfRecords(maxRecords = 10) {
  const storage = new MemoryStorage();
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const make = () => new EffectRecords({ app: { id: 'a', instance: 'i' }, storage, clock, maxRecords, maxBytes: 1_000_000, claimMs: 60_000 });
  return { one: make(), two: make(), clock, storage };
}

test('a call one host makes under once is found by the other before it calls: it waits for the outcome, or goes on when the call failed or the host that made it stopped', async () => {
  const { one, two, clock } = hostsOfRecords();
  // One host's call is in progress: the other waits, and then repeats it.
  const first = await one.begin(ID, 'd1', 'alice');
  assert.equal(first.lookup.kind, 'none');
  let second: Awaited<ReturnType<EffectRecords['begin']>> | undefined;
  const waiting = two.begin(ID, 'd1', 'alice').then((c) => (second = c));
  await ticks();
  assert.equal(second, undefined, 'the other host waits for the call in progress');
  await first.record('out', false);
  first.release();
  await waiting;
  assert.deepEqual(second!.lookup, { kind: 'repeat', output: 'out', tainted: false });
  second!.release();

  // A call that failed gives the identity up at once.
  const other = { ...ID, key: 'k2' };
  const failing = await one.begin(other, 'd1', 'alice');
  let next: Awaited<ReturnType<EffectRecords['begin']>> | undefined;
  const behind = two.begin(other, 'd1', 'alice').then((c) => (next = c));
  await ticks();
  assert.equal(next, undefined);
  failing.release();
  await behind;
  assert.equal(next!.lookup.kind, 'none', 'nothing was recorded: the other host may call');
  next!.release();
  await ticks();

  // A host that stopped (its instance stopped, or the host died) holds the identity only until its claim runs out.
  const lost = { ...ID, key: 'k3' };
  const gone = new AbortController();
  await one.begin(lost, 'd1', 'alice', gone.signal);
  let late: Awaited<ReturnType<EffectRecords['begin']>> | undefined;
  const after = two.begin(lost, 'd1', 'alice').then((c) => (late = c));
  await ticks();
  gone.abort();
  clock.advance(59_000);
  await ticks();
  assert.equal(late, undefined);
  clock.advance(2_000);
  await after;
  assert.equal(late!.lookup.kind, 'none');
  late!.release();
});

test('a call in progress under once saves its claim again on a heartbeat: the other host waits as long as it runs, and goes on within the claim\'s time once its host stopped', async () => {
  const { one, two, clock } = hostsOfRecords();
  const host = new AbortController();
  // A call that takes ten minutes, as a person choosing where to save.
  const first = await one.begin(ID, 'd1', 'alice', host.signal);
  let second: Awaited<ReturnType<EffectRecords['begin']>> | undefined;
  const waiting = two.begin(ID, 'd1', 'alice').then((c) => (second = c));
  for (let s = 0; s < 600; s += 10) {
    clock.advance(10_000);
    await ticks(5);
  }
  assert.equal(second, undefined, 'ten minutes, ten times the claim\'s time: the other host still waits');
  // The host stops: nothing saves the claim again, and within the claim's time the other host goes on.
  host.abort();
  clock.advance(60_000);
  await waiting;
  assert.equal(second!.lookup.kind, 'none');
  second!.release();
  first.release();
  assert.equal(clock.pending, 0, 'no timer of either is left running');
});

test('a call under once that ends stops its heartbeat, and so does one whose host stopped', async () => {
  const { one, clock } = hostsOfRecords();
  const done = await one.begin(ID, 'd1', 'alice', new AbortController().signal);
  assert.equal(clock.pending, 1, 'the heartbeat');
  await done.record('out', false);
  done.release();
  assert.equal(clock.pending, 0, 'stopped when the call ended');
  const stopped = new AbortController();
  await one.begin({ ...ID, key: 'k2' }, 'd1', 'alice', stopped.signal);
  assert.equal(clock.pending, 1);
  stopped.abort();
  assert.equal(clock.pending, 0, 'stopped with its host');
});

test('neither host\'s count of the table lets a person\'s share be exceeded, also when both take its last place at once', async () => {
  const { one, two } = hostsOfRecords(2);
  const made = async (records: EffectRecords, key: string): Promise<boolean> => {
    const call = await records.begin({ ...ID, key }, 'd', 'alice');
    try {
      if (!(await call.room())) return false;
      await call.record('ok', false);
      return true;
    } finally {
      call.release();
    }
  };
  assert.equal(await made(two, 'r1'), true);
  assert.equal(await made(one, 'r2'), true);
  // The second host counted one record of its own before; the table now holds two.
  assert.equal(await made(two, 'r3'), false);
  assert.equal(await made(one, 'r3'), false);
  // Another person's share is their own.
  const bobs = await two.begin({ ...ID, key: 'b1' }, 'd', 'bob');
  assert.equal(await bobs.room(), true);
  bobs.release();

  // Two hosts reserve the last place of a share at once: exactly one keeps it.
  const pair = hostsOfRecords(1);
  const x = await pair.one.begin({ ...ID, key: 'x' }, 'd', 'carol');
  const y = await pair.two.begin({ ...ID, key: 'y' }, 'd', 'carol');
  const rooms = await Promise.all([x.room(), y.room()]);
  assert.deepEqual(rooms.filter(Boolean).length, 1, JSON.stringify(rooms));
  x.release();
  y.release();
});

test('two hosts running one instance call the provider once for one once key', async () => {
  let finish!: () => void;
  const gate = new Promise<void>((r) => (finish = r));
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', {
    put: async () => {
      await gate;
      return true;
    },
  });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.write'], reason: 'Store.' } },
    state: { out: { type: 'any', initial: null } },
    actions: { file: { description: 'F.', input: { id: { type: 'string', description: 'i' } }, steps: [{ call: 'kv.put', with: { key: '=input.id', value: 'v' }, once: '=`report:${input.id}`', as: 'r' }, { set: 'state.out', to: '=r' }] } },
  });
  const storage = new MemoryStorage();
  const one = makeHost({ storage, providers: [kv] });
  const two = makeHost({ storage, providers: [kv], grants: one.host.grants, audit: one.host.audit, clock: one.clock as never });
  const alices = await loadOk(one.host, d, alice, 'pay');
  one.host.admit(alices.ref, bob);
  const bobs = await loadOk(two.host, d, bob, 'pay');
  const first = alices.invoke('file', { id: 'r1' }, NONE);
  await ticks();
  const second = bobs.invoke('file', { id: 'r1' }, NONE);
  await ticks();
  assert.equal(kv.count('put'), 1, 'the second host found the call in progress before calling');
  finish();
  const [r1, r2] = await Promise.all([first, second]);
  assert.ok(r1.ok && r2.ok);
  assert.equal(kv.count('put'), 1);
  assert.equal(state(bobs)['out'], true);
  assert.ok(one.host.audit.query({ kind: 'operation' }).some((x) => (x.data as { repeated?: boolean }).repeated === true));
});

/** An app whose one action files a report under `once`, with a grant asked when it is first used. */
const asked = def({
  capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
  grants: { kv: { capability: 'kv', scopes: ['lookup.write'], reason: 'Store.', required: false } },
  actions: { file: { description: 'File a report.', input: { id: { type: 'string', description: 'i' } }, steps: [{ call: 'kv.put', with: { key: '=input.id', value: 'v' }, once: '=`report:${input.id}`' }] } },
  surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
});
const VISUAL = { surface: 'visual' } as const;

/** Storage as one host reaches it: while `cut.on`, its saves of a claim on an effect fail, as when it lost its connection to storage. */
function reaching(storage: MemoryStorage, cut: { on: boolean }): MemoryStorage {
  const claim = (v: unknown): boolean => typeof v === 'object' && v !== null && 'claim' in v;
  const reached: StateStorage = {
    load: (k) => storage.load(k),
    save: (k, v, expected) => (cut.on && k.entry.startsWith('$once.') && claim(v) ? Promise.reject(new Error('storage cannot be reached')) : storage.save(k, v, expected)),
    delete: (k) => storage.delete(k),
    subscribe: (k, l) => storage.subscribe(k, l),
  };
  return reached as unknown as MemoryStorage;
}

/** Two hosts on one storage; the first one's person answers only when told to, with `answer`; with `cut`, the first host's claims can be cut off from storage. */
function askingHosts(answer: 'approve' | 'decline', put: () => unknown = () => true, cut?: { on: boolean }) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const slow = { decide: async (rs: { key: string }[]) => (await held, Object.fromEntries(rs.map((r) => [r.key, answer === 'approve' ? {} : false]))) };
  const quick = { decide: async (rs: { key: string }[]) => Object.fromEntries(rs.map((r) => [r.key, {}])) };
  const kvA = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put });
  const kvB = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => true });
  const storage = new MemoryStorage();
  const one = makeHost({ storage: cut === undefined ? storage : reaching(storage, cut), providers: [kvA], approver: slow, askTimeoutMs: 600_000 });
  const two = makeHost({ storage, providers: [kvB], approver: quick, grants: one.host.grants, audit: one.host.audit, clock: one.clock as never });
  return { one, two, kvA, kvB, storage, release };
}

async function turns(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) await ticks();
}

test('under once, the claim is saved again just before the provider is called: a call asked of a person for nearly as long as the claim lasts still holds the other host off', async () => {
  let finish!: () => void;
  const slow = new Promise<void>((r) => (finish = r));
  const { one, two, kvA, kvB, release } = askingHosts('approve', async () => (await slow, true));
  const a = await loadOk(one.host, asked, alice, 'held');
  await a.open('visual');
  const onA = a.invoke('file', { id: 'h' }, VISUAL);
  await turns();
  // The claim taken when the call began lasts twice the call's time limit (60 s); the person answers at 59 s.
  one.clock.advance(59_000);
  release();
  await turns();
  assert.equal(kvA.count('put'), 1);
  // Past the first claim's end, the other host makes the same call: it waits for the call in progress.
  one.clock.advance(6_000);
  const b = await loadOk(two.host, asked, alice, 'held');
  await b.open('visual');
  const onB = b.invoke('file', { id: 'h' }, VISUAL);
  await turns();
  assert.equal(kvB.count('put'), 0);
  finish();
  const [ra, rb] = await Promise.all([onA, onB]);
  assert.ok(ra.ok && rb.ok);
  assert.equal(kvA.count('put') + kvB.count('put'), 1, 'the effect is carried out once');
});

test('under once, a call whose claim ran out while its person was asked, and was taken by another host, never calls its provider: it looks at the record again and repeats it', async () => {
  const cut = { on: false };
  const { one, two, kvA, kvB, release } = askingHosts('approve', undefined, cut);
  const a = await loadOk(one.host, asked, alice, 'lost');
  await a.open('visual');
  const onA = a.invoke('file', { id: 'h' }, VISUAL);
  await turns();
  // The first host cannot reach storage to save its claim again while its person is asked, and the claim runs out.
  cut.on = true;
  one.clock.advance(61_000);
  await turns();
  cut.on = false;
  // The claim ran out: the other host claims the identity, calls its provider and records the effect.
  const b = await loadOk(two.host, asked, alice, 'lost');
  await b.open('visual');
  const rb = await b.invoke('file', { id: 'h' }, VISUAL);
  assert.ok(rb.ok);
  assert.equal(kvB.count('put'), 1);
  release();
  const ra = await onA;
  assert.ok(ra.ok, JSON.stringify(ra));
  assert.equal(kvA.count('put'), 0, 'the first host never calls on a claim it no longer holds');
  assert.ok(one.host.audit.query({ kind: 'operation' }).some((x) => (x.data as { repeated?: boolean }).repeated === true));
});

test('under once, a call its person declines gives its claim up at once: the other host goes on without waiting for the claim to run out', async () => {
  const { one, two, kvA, kvB, release } = askingHosts('decline');
  const a = await loadOk(one.host, asked, alice, 'no');
  await a.open('visual');
  const onA = a.invoke('file', { id: 'h' }, VISUAL);
  await turns();
  release();
  const ra = await onA;
  assert.equal(ra.ok, false);
  await turns();
  assert.equal(kvA.count('put'), 0);
  // The person changes their mind; the clock has not moved: the other host's call goes on at once.
  assert.ok(a.allow('kv').ok);
  const b = await loadOk(two.host, asked, alice, 'no');
  await b.open('visual');
  const onB = b.invoke('file', { id: 'h' }, VISUAL);
  const first = await Promise.race([onB, turns(32).then(() => 'still waiting' as const)]);
  assert.notEqual(first, 'still waiting');
  assert.ok(typeof first === 'object' && first.ok);
  assert.equal(kvB.count('put'), 1);
});
