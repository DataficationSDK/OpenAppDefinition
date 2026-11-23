import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, def, loadOk, makeHost, state, ticks } from './helpers.ts';

const ctx = { surface: null } as const;
const BANK = 'org.openappdefinition.test:bank';
const tx = (id: string, amount: number, extra: Record<string, unknown> = {}) => ({ id, amount, date: '2026-03-01', ...extra });

function bankDef(grant: Record<string, unknown> = {}, body: Record<string, unknown> = {}) {
  return def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.', ...grant } },
    ...body,
  });
}

test('sourced entries read on open, keep their value while loading and after a failure, and expose sources', async () => {
  let fail = false;
  let list = [tx('t1', 10)];
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => { if (fail) throw new Error('offline'); return list; } });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(
    host,
    bankDef({}, {
      state: {
        since: { type: 'date', initial: '2026-01-01' },
        txs: { type: 't:Transaction[]', source: { call: 'bank.listTransactions', with: { since: '=state.since' } } },
        total: { type: 'number', derive: 'default(state.txs, []).sumBy(t, t.amount)' },
      },
      actions: { setSince: { description: 'S.', input: { d: { type: 'date', description: 'd' } }, steps: [{ set: 'state.since', to: '=input.d' }] } },
    }),
  );
  assert.deepEqual(app.snapshot().sources['txs'], { status: 'idle', error: null, updatedAt: null, partial: false });
  assert.equal(bank.count('listTransactions'), 0);
  const statuses: unknown[] = [];
  app.subscribe(() => statuses.push((app.snapshot().sources['txs'] as { status: string }).status));
  await app.open('visual');
  await app.settled();
  assert.deepEqual(statuses, ['loading', 'ready']);
  assert.equal(state(app)['total'], 10);
  assert.deepEqual(bank.calls[0]!.input, { since: '2026-01-01', accountKind: 'checking' });
  list = [tx('t1', 10), tx('t2', 5)];
  await app.invoke('setSince', { d: '2026-02-01' }, ctx);
  await app.settled();
  assert.equal(bank.count('listTransactions'), 2, 'a change of a with dependency re-reads');
  assert.equal(state(app)['total'], 15);
  fail = true;
  await app.invoke('setSince', { d: '2026-02-02' }, ctx);
  await app.settled();
  const src = app.snapshot().sources['txs'] as { status: string; error: { code: string } };
  assert.equal(src.status, 'error');
  assert.equal(src.error.code, 'capability.failed');
  assert.equal(state(app)['total'], 15, 'the previous value is kept');
});

test('provider output that does not match the contract is refused with capability.failed', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [{ id: 1, amount: 'lots' }] });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(host, bankDef({}, { state: { txs: { type: 't:Transaction[]', source: { call: 'bank.listTransactions' } } } }));
  await app.open('agent');
  await app.settled();
  assert.equal(state(app)['txs'], null);
  assert.equal((app.snapshot().sources['txs'] as { error: { code: string } }).error.code, 'capability.failed');
});

test('providers that throw, hang or return non-data fail the step, never the host', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, {
    transfer: (i) => {
      if (i['amount'] === 1) throw new Error('boom');
      if (i['amount'] === 2) return new Promise(() => {});
      if (i['amount'] === 3) return { toJSON: () => 'x', f: () => 1 };
      return 'ok';
    },
  });
  const { host, clock } = makeHost({ providers: [bank], callTimeoutMs: 5000 });
  const app = await loadOk(
    host,
    def({
      capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
      grants: { move: { capability: 'bank', scopes: ['transactions.write'], reason: 'Move.' } },
      actions: { pay: { description: 'P.', input: { amount: { type: 'number', description: 'a' } }, steps: [{ call: 'bank.transfer', with: { amount: '=input.amount' }, as: 'r' }, { return: '=r' }] } },
    }),
  );
  const codeOf = async (amount: number) => {
    const r = await app.invoke('pay', { amount }, ctx);
    return r.ok ? r.output : r.error.code;
  };
  assert.equal(await codeOf(1), 'capability.failed');
  const hanging = app.invoke('pay', { amount: 2 }, ctx);
  await ticks();
  clock.advance(5000);
  const r = await hanging;
  assert.equal(r.ok ? null : r.error.code, 'capability.failed');
  assert.equal(await codeOf(3), 'capability.failed');
  assert.equal(await codeOf(4), 'ok');
});

test('operations are refused without a covering grant, beyond rate, outside where, and after revocation', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host, clock } = makeHost({ providers: [bank] });
  const app = await loadOk(
    host,
    bankDef(
      { rate: { count: 2, per: 'PT1H' }, where: "input.accountKind == 'savings'" },
      {
        actions: {
          list: { description: 'L.', input: { kind: { type: 'string', description: 'k' } }, steps: [{ call: 'bank.listTransactions', with: { accountKind: '=input.kind' } }] },
        },
      },
    ),
  );
  const code = async (kind: string) => {
    const r = await app.invoke('list', { kind }, ctx);
    return r.ok ? 'ok' : r.error.code;
  };
  assert.equal(await code('checking'), 'grant.denied');
  assert.equal(await code('savings'), 'ok');
  assert.equal(await code('savings'), 'ok');
  assert.equal(await code('savings'), 'grant.rateLimited');
  clock.advance(3_600_000);
  assert.equal(await code('savings'), 'ok');
  const g = host.grants.list({ kind: 'capability', app: app.ref })[0]!;
  host.grants.revoke(g.id, alice);
  assert.equal(await code('savings'), 'grant.denied');
  assert.equal(bank.count('listTransactions'), 3);
  const denials = host.audit.query({ kind: 'grant.deny' });
  assert.ok(denials.length >= 3);
});

test('an optional capability with no provider is unavailable', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      capabilities: { notify: { contract: 'core:notify', description: 'Tell you.', required: false } },
      grants: { tell: { capability: 'notify', scopes: ['notify.self'], reason: 'Tell.', required: false } },
      state: { has: { type: 'boolean', derive: 'capabilities.notify.available' }, msg: { type: 'string?' } },
      actions: { ping: { description: 'P.', steps: [{ call: 'notify.send', with: { title: 'Hi' }, onError: [{ set: 'state.msg', to: '=error.code' }] }] } },
    }),
  );
  assert.equal(state(app)['has'], false);
  await app.invoke('ping', {}, ctx);
  assert.equal(state(app)['msg'], 'capability.unavailable');
  const item = app.report.items.find((i) => i.kind === 'capability' && i.name === 'notify')!;
  assert.equal(item.status, 'missing');
});

const eventDef = (where?: string, rate?: unknown) =>
  def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.', ...(where === undefined ? {} : { where }), ...(rate === undefined ? {} : { rate }) } },
    state: {
      seen: { type: 'string[]', initial: [] },
      txs: { type: 't:Transaction[]', source: { call: 'bank.listTransactions', with: { accountKind: 'savings' }, refresh: { on: ['bank.transactionPosted'] } } },
    },
    rules: { posted: { description: 'P.', when: { event: 'bank.transactionPosted' }, do: [{ append: 'state.seen', value: '=event.transaction.id' }] } },
  });

test('capability events: a grant condition narrows delivery to rules and refresh.on; delivery is not metered', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [tx('s1', 1)] });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(host, eventDef("input.accountKind == 'savings'", { count: 1, per: 'P1D' }));
  // An event that concerns no person reaches each active session (core section 6.4.4).
  await app.open('visual');
  bank.emit('transactionPosted', { transaction: tx('a', 1), accountKind: 'savings' });
  bank.emit('transactionPosted', { transaction: tx('b', 1), accountKind: 'checking' });
  bank.emit('transactionPosted', { transaction: tx('c', 1) });
  bank.emit('transactionPosted', { transaction: tx('d', 1), accountKind: 'savings' });
  bank.emit('transactionPosted', { garbage: true });
  await app.settled();
  assert.deepEqual(state(app)['seen'], ['a', 'd']);
  assert.ok(bank.count('listTransactions') >= 1, 'refresh.on runs for delivered events');
  assert.ok(bank.calls.every((c) => c.input['accountKind'] === 'savings'));
  const delivered = host.audit.query({ kind: 'event' }).filter((r) => (r.data as Record<string, unknown>)['event'] === 'transactionPosted');
  assert.equal(delivered.filter((r) => r.outcome === 'ok').length, 2);
  assert.equal(delivered.filter((r) => r.outcome === 'error').length, 1, 'only the malformed payload is recorded; filtered events are not');
});

test('delivering events does not count against the grant rate', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const d = eventDef(undefined, { count: 1, per: 'P1D' }) as unknown as { state: Record<string, unknown> };
  delete d.state['txs'];
  const app = await loadOk(host, { ...d, actions: { list: { description: 'L.', steps: [{ call: 'bank.listTransactions' }] } } });
  await app.open('visual');
  for (const id of ['a', 'b', 'c']) bank.emit('transactionPosted', { transaction: tx(id, 1) });
  await app.settled();
  assert.deepEqual(state(app)['seen'], ['a', 'b', 'c']);
  assert.ok((await app.invoke('list', {}, ctx)).ok, 'the one call the rate allows is still available');
  const again = await app.invoke('list', {}, ctx);
  assert.equal(again.ok ? null : again.error.code, 'grant.rateLimited');
});

test('capability events stop when the grant is revoked or expires, recorded once per subscription', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host, clock } = makeHost({ providers: [bank] });
  const app = await loadOk(host, eventDef(undefined));
  await app.open('visual');
  bank.emit('transactionPosted', { transaction: tx('a', 1) });
  await app.settled();
  const g = host.grants.list({ kind: 'capability', app: app.ref })[0]!;
  host.grants.revoke(g.id, alice);
  bank.emit('transactionPosted', { transaction: tx('b', 1) });
  bank.emit('transactionPosted', { transaction: tx('c', 1) });
  await app.settled();
  assert.deepEqual(state(app)['seen'], ['a']);
  const refused = host.audit.query({ kind: 'event', outcome: 'error' });
  assert.equal(refused.length, 1);

  const { host: h2, clock: c2 } = makeHost({ providers: [bank] });
  const app2 = await loadOk(h2, def({ ...eventDef(undefined), grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.', duration: 'PT1H' } } }));
  await app2.open('visual');
  bank.emit('transactionPosted', { transaction: tx('x', 1) });
  await app2.settled();
  c2.advance(3_600_001);
  bank.emit('transactionPosted', { transaction: tx('y', 1) });
  await app2.settled();
  assert.deepEqual(state(app2)['seen'], ['x']);
  void clock;
});

test('egress: http(s) needs a matching egress grant; other values only when the host issued them', async () => {
  const http = new FakeProvider('com.example.http', 'org.openappdefinition.core:http', {}, '0.2.0');
  const { host } = makeHost({ providers: [http], isHostReference: (v) => v.startsWith('host-file:') });
  const app = await loadOk(
    host,
    def({
      capabilities: { cdn: { contract: 'core:http', description: 'Images.', config: { origin: 'https://img.example.com' } } },
      grants: { images: { capability: 'cdn', scopes: ['http.read'], reason: 'Show images.', where: "!input.path.startsWith('/private')" } },
    }),
  );
  const decide = (url: string, a = app) => {
    const r = a.egress(url);
    assert.equal(host.audit.get(r.record)?.kind ?? (r.record === '' ? 'none' : 'egress'), 'egress');
    return r.allowed ? { allowed: true } : { allowed: false, code: r.code };
  };
  assert.deepEqual(decide('https://img.example.com/a.png?w=10'), { allowed: true });
  assert.deepEqual(decide('https://img.example.com/private/a.png'), { allowed: false, code: 'egress.denied' });
  assert.deepEqual(decide('https://evil.example.com/a.png'), { allowed: false, code: 'egress.denied' });
  assert.deepEqual(decide('/relative.png'), { allowed: false, code: 'egress.denied' });
  assert.deepEqual(decide('data:image/png;base64,AAAA'), { allowed: false, code: 'egress.denied' });
  assert.deepEqual(decide('host-file:123'), { allowed: true });
  const recs = host.audit.query({ kind: 'egress' });
  assert.equal(recs.length, 6);

  const { host: bare } = makeHost();
  const plain = await loadOk(bare, def({}));
  for (const url of ['https://img.example.com/a.png', 'host-file:1']) {
    const r = plain.egress(url);
    assert.equal(r.allowed, false, url);
    assert.equal(r.code, 'egress.denied');
    assert.equal(bare.audit.get(r.record)?.kind, 'egress');
  }
});

test('interactive operations need an open surface', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { pick: () => 'chosen' });
  const { host } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'V.' } },
      grants: { r: { capability: 'kv', scopes: ['lookup.read'], reason: 'R.' } },
      actions: { pick: { description: 'P.', steps: [{ call: 'kv.pick', as: 'v' }, { return: '=v' }] } },
    }),
  );
  const closed = await app.invoke('pick', {}, ctx);
  assert.equal(closed.ok ? null : closed.error.code, 'capability.unavailable');
  await app.open('visual');
  const open = await app.invoke('pick', {}, ctx);
  assert.deepEqual(open.ok && open.output, 'chosen');
});

test('provider calls carry a signal that is aborted on timeout and when the app is disposed', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { transfer: () => new Promise(() => {}) });
  const { host, clock } = makeHost({ providers: [bank], callTimeoutMs: 1000 });
  const app = await loadOk(
    host,
    def({
      capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
      grants: { move: { capability: 'bank', scopes: ['transactions.write'], reason: 'Move.' } },
      actions: { pay: { description: 'P.', steps: [{ call: 'bank.transfer', with: { amount: 1 } }] } },
    }),
  );
  const first = app.invoke('pay', {}, ctx);
  await ticks();
  assert.equal(bank.calls[0]!.signal.aborted, false);
  clock.advance(1000);
  assert.equal((await first).ok, false);
  assert.equal(bank.calls[0]!.signal.aborted, true);
  const second = app.invoke('pay', {}, ctx);
  await ticks();
  await app.dispose();
  assert.equal(bank.calls[1]!.signal.aborted, true);
  const r = await second;
  assert.equal(r.ok ? null : r.error.code, 'capability.failed');
});
