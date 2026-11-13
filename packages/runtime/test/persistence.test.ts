/**
 * What an instance keeps between loads besides stored values: the result of
 * each dynamic `initial`, evaluated once, and the last value read for each
 * sourced entry, kept for the person it was read for.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, bob, def, loadOk, makeHost, state } from './helpers.ts';
import type { App } from '../src/index.ts';

const DAY = 24 * 3600_000;
const BANK = 'org.openappdefinition.test:bank';
const tx = (id: string, amount: number) => ({ id, amount, date: '2026-03-01' });

const dated = def({
  state: {
    start: { type: 'date', initial: '=env.today' },
    shared: { type: 'date', initial: '=env.today', scope: 'shared' },
    session: { type: 'datetime', initial: '=env.now', scope: 'session' },
    fixed: { type: 'number', initial: 5 },
  },
  actions: { touch: { description: 'T.', steps: [{ set: 'state.fixed', to: 6 }] } },
});

test('a dynamic initial is evaluated once, when the instance is created, and kept for every later load and person', async () => {
  const { host, clock } = makeHost();
  const first = await loadOk(host, dated, alice, 'inst');
  assert.deepEqual([state(first)['start'], state(first)['shared'], state(first)['session']], ['2026-03-02', '2026-03-02', '2026-03-02T09:00:00Z']);
  await first.dispose();

  clock.advance(10 * DAY);
  const later = await loadOk(host, dated, alice, 'inst');
  assert.equal(state(later)['start'], '2026-03-02', 'the day the app was installed, not the day of this start');
  assert.equal(state(later)['shared'], '2026-03-02');
  assert.equal(state(later)['session'], '2026-03-02T09:00:00Z', 'a new session starts from the same result');

  host.grants.grantAccess(later.ref, bob, { actions: '*', resources: '*' }, alice);
  const other = await loadOk(host, dated, bob, 'inst');
  assert.equal(state(other)['start'], '2026-03-02', 'a new person starts from the same result too');
});

test('an entry a later version adds is evaluated the first time that version loads, and kept from then on', async () => {
  const { host, clock } = makeHost();
  const v1 = def({ state: { a: { type: 'date', initial: '=env.today' } } });
  await (await loadOk(host, v1, alice, 'inst')).dispose();
  clock.advance(3 * DAY);
  const v2 = def({ state: { a: { type: 'date', initial: '=env.today' }, b: { type: 'date', initial: '=env.today' } } });
  (v2 as { version: string }).version = '1.1.0';
  const updated = await loadOk(host, v2, alice, 'inst');
  assert.deepEqual([state(updated)['a'], state(updated)['b']], ['2026-03-02', '2026-03-05']);
  await updated.dispose();
  clock.advance(3 * DAY);
  const again = await loadOk(host, v2, alice, 'inst');
  assert.deepEqual([state(again)['a'], state(again)['b']], ['2026-03-02', '2026-03-05']);
});

function sourcedDef(): ReturnType<typeof def> {
  return def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
    state: {
      txs: { type: 't:Transaction[]', source: { call: 'bank.listTransactions' } },
      total: { type: 'number', derive: 'default(state.txs, []).sumBy(t, t.amount)' },
    },
    rules: { big: { description: 'B.', when: { becomes: 'state.total >= 10' }, do: [] } },
  });
}

function firings(host: ReturnType<typeof makeHost>['host'], app: App): number {
  return host.audit.query({ app: app.ref, kind: 'rule' }).filter((r) => (r.data as Record<string, unknown>)['phase'] === 'fire').length;
}

test('the last value read is kept with the instance and restored at load, with no edge for a becomes trigger', async () => {
  let fail = false;
  const bank = new FakeProvider('com.example.bank', BANK, {
    listTransactions: () => {
      if (fail) throw new Error('offline');
      return [tx('t1', 10)];
    },
  });
  const { host, clock } = makeHost({ providers: [bank] });
  const first = await loadOk(host, sourcedDef(), alice, 'inst');
  assert.equal(state(first)['txs'], null, 'nothing was ever read');
  await first.open('visual');
  await first.settled();
  assert.equal(state(first)['total'], 10);
  assert.equal(firings(host, first), 1, 'the first read makes the edge');
  await first.dispose();

  clock.advance(60_000);
  fail = true;
  const again = await loadOk(host, sourcedDef(), alice, 'inst');
  assert.deepEqual(state(again)['txs'], [tx('t1', 10)], 'restored before any read');
  const status = again.snapshot().sources['txs'] as { status: string; updatedAt: string | null };
  assert.deepEqual([status.status, status.updatedAt], ['idle', '2026-03-02T09:00:00Z']);
  await again.open('visual');
  await again.settled();
  assert.equal((again.snapshot().sources['txs'] as { status: string }).status, 'error');
  assert.equal(state(again)['total'], 10, 'a failed read keeps the restored value');
  assert.equal(firings(host, again), 1, 'a restored value makes no edge');
  await again.dispose();

  fail = false;
  const third = await loadOk(host, sourcedDef(), alice, 'inst');
  await third.open('visual');
  await third.settled();
  assert.equal(firings(host, third), 1, 'reading the same value again makes no edge either');

  host.grants.grantAccess(third.ref, bob, { actions: '*', resources: '*' }, alice);
  const other = await loadOk(host, sourcedDef(), bob, 'inst');
  assert.equal(state(other)['txs'], null, 'the value is kept for the person it was read for');
});
