/**
 * Timed work and the environment: who keeps timers running, how a schedule
 * behaves after the clock jumps, the minute refresh of `env`, and a host
 * changing the environment of running apps.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, agentFor, alice, def, loadOk, makeHost, state } from './helpers.ts';
import { Host, MemoryStorage, SeededRandom } from '../src/index.ts';
import type { App, Clock } from '../src/index.ts';
import { testRegistry, approveAll } from './helpers.ts';

const BANK = 'org.openappdefinition.test:bank';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function fires(host: Host, app: App, rule: string): number {
  return host.audit.query({ app: app.ref, kind: 'rule' }).filter((r) => {
    const d = r.data as Record<string, unknown>;
    return d['rule'] === rule && d['phase'] === 'fire';
  }).length;
}

function bank(handler: (input: Record<string, unknown>) => unknown = () => []): FakeProvider {
  return new FakeProvider('com.example.bank', BANK, { listTransactions: handler });
}

function bankDef(body: Record<string, unknown>) {
  return def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
    ...body,
  });
}

test('the minute refresh of env writes no audit record and re-reads a source whose with reads env when that value changes', async () => {
  const b = bank();
  const { host, clock } = makeHost({ providers: [b] }, '2026-03-02T23:50:00Z');
  const app = await loadOk(
    host,
    bankDef({
      state: {
        txs: { type: 't:Transaction[]', source: { call: 'bank.listTransactions', with: { since: '=env.today' } } },
        age: { type: 'integer', derive: 'daysBetween(\'2026-03-01\', env.today)' },
        stamp: { type: 'string', derive: 'env.now' },
      },
      rules: { newDay: { description: 'N.', when: { becomes: "env.today == '2026-03-03'" }, do: [] } },
    }),
  );
  await app.open('visual');
  await app.settled();
  assert.deepEqual(b.calls.map((c) => c.input['since']), ['2026-03-02']);
  const records = () => host.audit.query({ app: app.ref }).length;
  const before = records();
  await advance(clock, app, 5 * MINUTE);
  assert.equal(records(), before, 'routine refreshes leave nothing in the audit log');
  assert.equal(b.calls.length, 1, 'the with value did not change, so nothing is read');
  assert.equal(state(app)['stamp'], '2026-03-02T23:55:00Z', 'derived values that read env.now follow it');
  assert.equal(host.audit.query({ app: app.ref, kind: 'lifecycle' }).filter((r) => (r.data as Record<string, unknown>)['event'] === 'env').length, 0);

  await advance(clock, app, 5 * MINUTE);
  assert.deepEqual(b.calls.map((c) => c.input['since']), ['2026-03-02', '2026-03-03'], 'a new day reads the source again');
  assert.equal(state(app)['age'], 2);
  assert.equal(fires(host, app, 'newDay'), 1);
  // What the change set off names a record of it, so it can be traced.
  const read = host.audit.query({ app: app.ref, kind: 'operation' }).at(-1)!;
  const chain = host.audit.why(read.id).map((r) => `${r.kind}:${String(((r as { data?: Record<string, unknown> }).data ?? {})['event'] ?? '')}`);
  assert.equal(chain[0], 'lifecycle:env');
});

test('a timed source refresh that fell due several times while the clock jumped reads once, and names its timer', async () => {
  const b = bank();
  const { host, clock } = makeHost({ providers: [b] });
  const app = await loadOk(host, bankDef({ state: { txs: { type: 't:Transaction[]', source: { call: 'bank.listTransactions', refresh: { every: 'PT1H' } } } } }));
  await app.open('visual');
  await app.settled();
  assert.equal(b.count('listTransactions'), 1);
  await advance(clock, app, 5 * HOUR + MINUTE);
  assert.equal(b.count('listTransactions'), 2, 'one read for the whole jump, not one per missed hour');
  const timed = host.audit.query({ app: app.ref, kind: 'operation' }).at(-1)!;
  const cause = host.audit.query({ app: app.ref }).find((r) => r.id === timed.cause);
  // A timed source refresh firing is a `timer` record (core section 15).
  assert.equal(cause?.kind, 'timer');
  assert.deepEqual(cause?.data, { source: 'txs', part: [], every: 'PT1H' });
  await advance(clock, app, HOUR);
  assert.equal(b.count('listTransactions'), 3, 'and an hour later, the next');
});

/** A clock whose time can jump: timers that fell due during a jump fire once, afterwards, as a real clock does after a sleep. */
class JumpClock implements Clock {
  ms = Date.parse('2026-03-02T09:00:00Z');
  private next = 1;
  private readonly timers = new Map<number, { due: number; fn: () => void }>();
  now(): string {
    return new Date(this.ms).toISOString().replace('.000Z', 'Z');
  }
  setTimer(fn: () => void, delayMs: number): unknown {
    const id = this.next++;
    this.timers.set(id, { due: this.ms + Math.max(0, delayMs), fn });
    return id;
  }
  clearTimer(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  jump(by: number): void {
    this.ms += by;
    const due = [...this.timers].filter(([, t]) => t.due <= this.ms).sort((a, b) => a[1].due - b[1].due || a[0] - b[0]);
    for (const [id, t] of due) {
      if (!this.timers.has(id)) continue;
      this.timers.delete(id);
      t.fn();
    }
  }
}

test('an every rule fires once after a jump of the clock, not once per missed interval', async () => {
  const clock = new JumpClock();
  const host = new Host({ registry: testRegistry(), approver: approveAll, random: new SeededRandom(3), clock, storage: new MemoryStorage() });
  const app = await loadOk(host, def({ state: { n: { type: 'integer', initial: 0 } }, rules: { tick: { description: 'T.', when: { every: 'PT1M' }, do: [{ set: 'state.n', to: '=state.n + 1' }] } } }));
  await app.open('visual');
  clock.jump(MINUTE);
  await app.settled();
  assert.equal(state(app)['n'], 1);
  clock.jump(3 * HOUR);
  await app.settled();
  assert.equal(state(app)['n'], 2, 'once for three hours');
  clock.jump(MINUTE);
  await app.settled();
  assert.equal(state(app)['n'], 3, 'then on schedule again');
});

const timedDef = () =>
  bankDef({
    state: {
      n: { type: 'integer', initial: 0 },
      txs: { type: 't:Transaction[]', source: { call: 'bank.listTransactions', refresh: { every: 'PT1M', on: ['open'] } } },
    },
    actions: {
      bump: { description: 'B.', steps: [{ set: 'state.n', to: '=state.n + 100' }, { if: "flows.wait.state == 'idle'", then: [{ send: 'go', to: 'wait' }] }] },
    },
    rules: { tick: { description: 'T.', when: { every: 'PT1M' }, do: [{ set: 'state.n', to: '=state.n + 1' }] } },
    flows: { wait: { description: 'W.', initial: 'idle', states: { idle: { on: { go: { to: 'waiting' } } }, waiting: { after: { PT2M: { to: 'done' } } }, done: { final: true } } } },
    surfaces: { agent: { tools: { include: ['bump'] } } },
  });

test('an open agent surface alone runs no timed work, while the agent can still call the app', async () => {
  const b = bank();
  const { host, clock } = makeHost({ providers: [b] });
  const app = await loadOk(host, timedDef(), alice, 'timed');
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, { actions: ['bump'], resources: [] }).ok);
  const ag = await loadOk(host, timedDef(), agent, 'timed');
  await ag.open('agent');
  await app.settled();
  const reads = b.count('listTransactions');
  const r = await ag.invoke('bump', {}, { surface: 'agent' });
  assert.ok(r.ok, JSON.stringify(r));
  await advance(clock, app, 10 * MINUTE);
  assert.equal(state(app)['n'], 100, 'no every rule ran');
  assert.equal(b.count('listTransactions'), reads, 'no timed read ran');
  assert.equal(app.snapshot().flows['wait'] && (app.snapshot().flows['wait'] as { state: string }).state, 'waiting', 'no after timer fired');

  await app.open('visual');
  await advance(clock, app, MINUTE);
  assert.equal(state(app)['n'], 101, 'a person at the page runs it');
  assert.equal((app.snapshot().flows['wait'] as { state: string }).state, 'done', 'the past-due after timer fires once the app is active');
  assert.ok(b.count('listTransactions') > reads);

  await app.close('visual');
  const n = state(app)['n'];
  await advance(clock, app, 10 * MINUTE);
  assert.equal(state(app)['n'], n, 'closing the page stops it, though the agent is still connected');
  assert.ok((await ag.invoke('bump', {}, { surface: 'agent' })).ok);
});

test('a host can take its apps offline: env.online changes for every loaded app, and sets work off only where a person is present', async () => {
  const { host } = makeHost();
  const d = def({
    state: { offline: { type: 'integer', initial: 0 }, label: { type: 'string', derive: "env.online ? 'online' : 'offline'" } },
    rules: { wentOffline: { description: 'W.', when: { becomes: '!env.online' }, do: [{ set: 'state.offline', to: '=state.offline + 1' }] } },
  });
  const nobody = await loadOk(host, d, alice, 'a');
  const page = await loadOk(host, d, alice, 'b');
  await page.open('visual');
  const heard: string[][] = [];
  page.subscribe((c) => heard.push(c.changed));
  host.setEnvironment({ online: false });
  await nobody.settled();
  await page.settled();
  for (const app of [nobody, page]) {
    assert.equal(app.snapshot().env['online'], false);
    assert.equal(state(app)['label'], 'offline', 'derived values follow it everywhere');
  }
  assert.equal(state(page)['offline'], 1, 'with a person at the page, the becomes over env.online fired');
  assert.equal(state(nobody)['offline'], 0, 'with nobody there and no background grant, nothing fired');
  assert.ok(heard.some((c) => c.includes('env.online')), 'open views hear the change');
  const later = await loadOk(host, d, alice, 'c');
  assert.equal(later.snapshot().env['online'], false, 'an app loaded later starts offline');
  host.setEnvironment({ online: true });
  await nobody.settled();
  assert.equal(state(nobody)['label'], 'online');
  assert.equal(state(nobody)['offline'], 0);
});

/**
 * A definition with a `becomes` over `env.now`, one over `env.online`, a
 * source whose `with` reads `env.today`, a derived value an agent reads, and
 * optionally a background capability.
 */
function envDef(background: boolean) {
  return def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' }, ...(background ? { bg: { contract: 't:ticker', description: 'Background.' } } : {}) },
    grants: {
      read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' },
      ...(background ? { run: { capability: 'bg', scopes: ['ticker.run'], reason: 'Run unattended.' } } : {}),
    },
    state: {
      deadline: { type: 'datetime', initial: '2026-03-02T23:57:00Z' },
      late: { type: 'integer', initial: 0 },
      back: { type: 'integer', initial: 0 },
      stamp: { type: 'string', derive: 'env.now' },
      txs: { type: 't:Transaction[]', source: { call: 'bank.listTransactions', with: { since: '=env.today' } } },
    },
    rules: {
      pastDeadline: { description: 'P.', when: { becomes: 'env.now > state.deadline' }, do: [{ set: 'state.late', to: '=state.late + 1' }] },
      backOnline: { description: 'B.', when: { becomes: 'env.online' }, do: [{ set: 'state.back', to: '=state.back + 1' }] },
    },
    surfaces: { agent: { tools: { include: [] }, resources: { include: ['stamp'] } } },
  });
}

async function envSetup(background: boolean) {
  const b = bank();
  const ticker = new FakeProvider('com.example.ticker', 'org.openappdefinition.test:ticker', { ping: () => 'pong' });
  const t = makeHost({ providers: [b, ticker] }, '2026-03-02T23:55:00Z');
  const app = await loadOk(t.host, envDef(background), alice, 'env');
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, { actions: [], resources: ['stamp'] }).ok);
  const ag = await loadOk(t.host, envDef(background), agent, 'env');
  return { ...t, app, agent, ag, b };
}

const since = (b: FakeProvider): unknown[] => b.calls.map((c) => c.input['since']);

test('with only an agent connected, a change of env fires no rule and reads no source, and opening a page later fires no late edge', async () => {
  const { host, clock, app, ag, b } = await envSetup(false);
  // Alice's session opens without a page; her agent connects.
  await app.open('agent');
  await ag.open('agent');
  await app.settled();
  assert.deepEqual(since(b), ['2026-03-02'], 'the open read');
  const records = host.audit.query({ app: app.ref }).length;
  await advance(clock, app, 10 * MINUTE);
  assert.equal(state(app)['late'], 0, 'the deadline passed with nobody there: no rule');
  assert.deepEqual(since(b), ['2026-03-02'], 'midnight passed: no read');
  assert.equal(host.audit.query({ app: app.ref }).length, records, 'and nothing recorded');
  const read = ag.read('stamp');
  assert.deepEqual(read, { ok: true, value: '2026-03-03T00:05:00Z' }, 'what the agent reads is current');

  await app.open('visual');
  await advance(clock, app, MINUTE);
  assert.equal(state(app)['late'], 0, 'opening a page does not fire the edge that passed before');
  assert.equal(fires(host, app, 'pastDeadline'), 0);
});

test('with nobody connected, the app becoming active fires no edge that passed while it was not', async () => {
  const { host, clock, app } = await envSetup(false);
  clock.advance(10 * MINUTE);
  host.setEnvironment({ online: false });
  host.setEnvironment({ online: true });
  await app.settled();
  assert.equal(state(app)['back'], 0, 'back online with nobody there: no rule');
  await app.open('visual');
  await advance(clock, app, MINUTE);
  assert.deepEqual([state(app)['late'], state(app)['back']], [0, 0]);
});

test('with a page open, a change of env fires its rules and reads its sources', async () => {
  const { host, clock, app, b } = await envSetup(false);
  await app.open('visual');
  await app.settled();
  await advance(clock, app, 10 * MINUTE);
  assert.equal(state(app)['late'], 1);
  assert.deepEqual(since(b), ['2026-03-02', '2026-03-03']);
  host.setEnvironment({ online: false });
  host.setEnvironment({ online: true });
  await app.settled();
  assert.equal(state(app)['back'], 1);
});

test('with no surface but a background grant, a change of env fires its rules', async () => {
  const { host, clock, app } = await envSetup(true);
  await advance(clock, app, 10 * MINUTE);
  assert.equal(state(app)['late'], 1);
  host.setEnvironment({ online: false });
  host.setEnvironment({ online: true });
  await app.settled();
  assert.equal(state(app)['back'], 1);
});
