/**
 * `env.today` is the calendar date in `env.timezone` (core, the environment):
 * while an app is set up, in a session, in a derived value, in a rule that
 * runs with nobody present and when a new version adds an entry. The clocks
 * below sit where the date in UTC and the date in the zone differ: New York
 * in its evening is a day behind UTC, Tokyo in its morning a day ahead.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, agentFor, alice, bob, def, loadOk, makeHost, openSession, state } from './helpers.ts';

const MINUTE = 60_000;

/** 21:30 on March 1 in New York; March 2 in UTC. */
const WEST = { at: '2026-03-02T02:30:00Z', timezone: 'America/New_York', utc: '2026-03-02', zone: '2026-03-01' };
/** 05:30 on March 3 in Tokyo; March 2 in UTC. */
const EAST = { at: '2026-03-02T20:30:00Z', timezone: 'Asia/Tokyo', utc: '2026-03-02', zone: '2026-03-03' };

const dated = def({
  state: {
    opened: { type: 'date', initial: '=env.today' },
    openedShared: { type: 'date', scope: 'shared', initial: '=env.today' },
    day: { type: 'date', derive: 'env.today' },
  },
});

for (const c of [WEST, EAST]) {
  test(`an initial value and a derived value that read env.today hold the date in ${c.timezone}, not in UTC`, async () => {
    const { host } = makeHost({}, c.at);
    const app = await loadOk(host, dated, alice, 'i', { env: { timezone: c.timezone } });
    const s = state(app);
    assert.equal(s['opened'], c.zone, 'an entry of the person is set up on their date');
    assert.equal(s['openedShared'], c.zone, 'a shared entry is set up on the date of the person who sets up the app');
    assert.equal(s['day'], c.zone);
  });

  test(`a host whose own zone is ${c.timezone} sets an app up on the date there`, async () => {
    const { host } = makeHost({ env: { timezone: c.timezone } }, c.at);
    const app = await loadOk(host, dated);
    assert.deepEqual([state(app)['opened'], state(app)['openedShared'], state(app)['day']], [c.zone, c.zone, c.zone]);
  });
}

test('each session reads env.today in its own zone', async () => {
  // 10:30 in UTC on March 2 is 23:30 on March 1 in Pago Pago and 00:30 on March 3 in Kiritimati.
  const { host } = makeHost({}, '2026-03-02T10:30:00Z');
  const a = await loadOk(host, dated, alice, 'shared', { env: { timezone: 'Pacific/Pago_Pago' } });
  const b = await openSession(host, a, bob, { env: { timezone: 'Pacific/Kiritimati' } });
  assert.equal(state(a)['day'], '2026-03-01');
  assert.equal(state(b)['day'], '2026-03-03');
  // An initial value is evaluated once, when the instance is set up: a person who joins later starts from it.
  assert.deepEqual([state(b)['opened'], state(b)['openedShared']], ['2026-03-01', '2026-03-01']);
});

test('an action an agent invokes writes the date in the zone of its session', async () => {
  const { host } = makeHost({}, EAST.at);
  const d = def({
    state: { marked: { type: 'date?', scope: 'shared', initial: null } },
    actions: { mark: { description: 'M.', steps: [{ set: 'state.marked', to: '=env.today' }] } },
    surfaces: { agent: { tools: { include: ['mark'] } } },
  });
  const a = await loadOk(host, d, alice, 'i', { env: { timezone: EAST.timezone } });
  const agent = await openSession(host, a, agentFor(alice), { via: a, env: { timezone: EAST.timezone } });
  const r = await agent.invoke('mark', {}, { surface: 'agent' });
  assert.ok(r.ok, JSON.stringify(r));
  await agent.settled();
  assert.equal(state(a)['marked'], EAST.zone);
});

test('with UTC, and with no zone at all, env.today is the date in UTC', async () => {
  for (const env of [{ timezone: 'UTC' }, {}]) {
    for (const c of [WEST, EAST]) {
      const { host } = makeHost({}, c.at);
      const app = await loadOk(host, dated, alice, 'i', { env });
      assert.deepEqual([state(app)['opened'], state(app)['openedShared'], state(app)['day']], [c.utc, c.utc, c.utc]);
    }
  }
});

test('an unknown zone falls back to the date in UTC', async () => {
  const { host } = makeHost({}, WEST.at);
  const app = await loadOk(host, dated, alice, 'i', { env: { timezone: 'Nowhere/Atlantis' } });
  assert.deepEqual([state(app)['opened'], state(app)['day']], [WEST.utc, WEST.utc]);
});

test('an entry a new version adds is set up on the date in the zone', async () => {
  const { host } = makeHost({}, WEST.at);
  const v1 = def({ state: { a: { type: 'date', initial: '=env.today' } } });
  const v2 = { ...(def({ state: { a: { type: 'date', initial: '=env.today' }, b: { type: 'date', initial: '=env.today' } } }) as object), version: '2.0.0' };
  const first = await loadOk(host, v1, alice, 'i', { env: { timezone: WEST.timezone } });
  await first.dispose();
  const second = await loadOk(host, v2, alice, 'i', { env: { timezone: WEST.timezone } });
  assert.deepEqual([state(second)['a'], state(second)['b']], [WEST.zone, WEST.zone]);
});

test('a rule that runs with nobody present writes the date in the zone of the host', async () => {
  const ticker = new FakeProvider('com.example.ticker', 'org.openappdefinition.test:ticker', { ping: () => 'pong' });
  const { host, clock } = makeHost({ providers: [ticker], env: { timezone: EAST.timezone } }, EAST.at);
  const d = def({
    capabilities: { ticker: { contract: 't:ticker', description: 'Runs.' } },
    grants: { bg: { capability: 'ticker', scopes: ['ticker.run'], reason: 'Run in the background.' } },
    state: { seen: { type: 'date?', scope: 'shared', initial: null }, runs: { type: 'integer', scope: 'shared', initial: 0 } },
    rules: { note: { description: 'N.', when: { every: 'PT1M' }, do: [{ set: 'state.seen', to: '=env.today' }, { set: 'state.runs', to: '=state.runs + 1' }] } },
  });
  const app = await loadOk(host, d, alice, 'w');
  await app.dispose();
  await advance(clock, app, MINUTE);
  const again = await loadOk(host, d, alice, 'w');
  assert.ok((state(again)['runs'] as number) >= 1, 'the rule ran with nobody present');
  assert.equal(state(again)['seen'], EAST.zone);
});

test("env.today moves on at the zone's midnight, not at UTC's", async () => {
  // 23:59:30 on March 1 in New York is 04:59:30 on March 2 in UTC.
  const { host, clock } = makeHost({}, '2026-03-02T04:59:30Z');
  const app = await loadOk(host, dated, alice, 'i', { env: { timezone: WEST.timezone } });
  const changes: string[][] = [];
  app.subscribe((c) => changes.push(c.changed));
  await app.open('visual');
  assert.equal(state(app)['day'], '2026-03-01');
  await advance(clock, app, MINUTE);
  assert.equal(state(app)['day'], '2026-03-02');
  assert.ok(changes.some((c) => c.includes('env.today') && c.includes('state.day')), 'what reads env.today is evaluated again');

  // Midnight in UTC is 19:00 in New York: the date there stays.
  const late = makeHost({}, '2026-03-02T23:59:30Z');
  const other = await loadOk(late.host, dated, alice, 'i', { env: { timezone: WEST.timezone } });
  const seen: string[][] = [];
  other.subscribe((c) => seen.push(c.changed));
  await other.open('visual');
  await advance(late.clock, other, MINUTE);
  assert.equal(state(other)['day'], '2026-03-02');
  assert.ok(!seen.some((c) => c.includes('env.today')), 'env.today did not change');
});
