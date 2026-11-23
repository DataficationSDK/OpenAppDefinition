import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, bob, def, loadOk, makeHost, state, ticks } from './helpers.ts';
import { MemoryStorage } from '../src/index.ts';
import type { App } from '../src/index.ts';

const ctxA = { surface: null } as const;

const scoped = def({
  state: {
    s: { type: 'number', initial: 1, scope: 'session' },
    d: { type: 'number', initial: 1, scope: 'device' },
    u: { type: 'number', initial: 1 },
    sh: { type: 'number', initial: 1, scope: 'shared' },
    today: { type: 'date', initial: '=env.today' },
  },
  actions: {
    bump: { description: 'B.', steps: [{ set: 'state.s', to: 2 }, { set: 'state.d', to: 2 }, { set: 'state.u', to: 2 }, { set: 'state.sh', to: 2 }] },
  },
});

async function shareWith(app: App, host: ReturnType<typeof makeHost>['host'], who = bob): Promise<void> {
  const access = host.grants.list({ kind: 'access', holder: 'alice', app: app.ref })[0]!;
  host.grants.grantAccess(app.ref, who, { actions: '*', resources: '*' }, alice);
  void access;
}

test('scopes: session is memory only; device, user and shared persist; user is per principal', async () => {
  const { host, storage } = makeHost();
  const a1 = await loadOk(host, scoped, alice, 'inst');
  assert.equal(state(a1)['today'], '2026-03-02');
  await a1.invoke('bump', {}, ctxA);
  await a1.dispose();
  const a2 = await loadOk(host, scoped, alice, 'inst');
  assert.deepEqual([state(a2)['s'], state(a2)['d'], state(a2)['u'], state(a2)['sh']], [1, 2, 2, 2]);
  await shareWith(a2, host);
  const b = await loadOk(host, scoped, bob, 'inst');
  // A device value belongs to one person on one device: Bob on the same device does not see Alice's.
  assert.deepEqual([state(b)['d'], state(b)['u'], state(b)['sh']], [1, 1, 2]);
  const keys = storage.dump().map((x) => JSON.parse(x.key) as string[]);
  assert.ok(keys.some((k) => k[2] === 'user' && k[3] === 'person:alice' && k[4] === '' && k[5] === 'u'));
  assert.ok(keys.some((k) => k[2] === 'device' && k[3] === 'person:alice' && k[4] === 'device' && k[5] === 'd'));
  assert.ok(keys.some((k) => k[2] === 'shared' && k[3] === '' && k[5] === 'sh'));
  assert.ok(!keys.some((k) => k[5] === 's'));
});

test('stored values that do not match their type are refused, and garbage in storage is ignored', async () => {
  const storage = new MemoryStorage();
  await storage.save({ app: 'com.example.test', instance: 'g', scope: 'shared', person: '', device: '', entry: 'sh' }, 'not a number', null);
  const { host } = makeHost({ storage });
  const app = await loadOk(host, scoped, alice, 'g');
  assert.equal(state(app)['sh'], 1);
  assert.ok(app.diagnostics().some((d) => d.code === 'state.invalidValue'));
});

test('derived entries recompute in dependency order; a failing derive yields null and a diagnostic', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: {
        a: { type: 'number', initial: 2 },
        b: { type: 'number', initial: 0 },
        loose: { type: 'any', initial: 2 },
        ratio: { type: 'number?', derive: 'state.a / state.b' },
        doubled: { type: 'number', derive: 'state.a * 2' },
        quad: { type: 'number', derive: 'state.doubled * 2' },
        wrongType: { type: 'string', derive: 'state.loose' },
      },
      actions: { setB: { description: 'S.', input: { v: { type: 'number', description: 'v' } }, steps: [{ set: 'state.b', to: '=input.v' }, { set: 'state.a', to: '=input.v * 3' }] } },
    }),
  );
  assert.equal(state(app)['ratio'], null);
  assert.equal(state(app)['quad'], 8);
  assert.equal(state(app)['wrongType'], null);
  assert.ok(app.diagnostics().some((d) => d.pointer === '/state/ratio/derive'));
  const before = app.snapshot();
  await app.invoke('setB', { v: 2 }, ctxA);
  const after = app.snapshot();
  assert.equal(after.state['ratio'], 3);
  assert.equal(after.state['quad'], 24);
  assert.ok(Object.isFrozen(after.state));
  assert.equal(before.capabilities, after.capabilities, 'snapshots share unchanged parts');
  assert.equal(before.state['ratio'], null, 'old snapshots never change');
});

test('subscribers hear once per committed transaction with what changed', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { a: { type: 'number', initial: 0 }, twice: { type: 'number', derive: 'state.a * 2' }, other: { type: 'number', initial: 0 } },
      actions: { inc: { description: 'I.', steps: [{ set: 'state.a', to: '=state.a + 1' }, { set: 'state.a', to: '=state.a + 1' }] }, noop: { description: 'N.', steps: [{ set: 'state.other', to: 0 }] } },
    }),
  );
  const seen: string[][] = [];
  app.subscribe((c) => seen.push(c.changed));
  await app.invoke('inc', {}, ctxA);
  await app.invoke('noop', {}, ctxA);
  assert.deepEqual(seen, [['state.a', 'state.twice']]);
});

test('sensitive values are redacted in audit records and hidden from agents', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { transfer: () => 'ok' });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(
    host,
    def({
      capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
      grants: { move: { capability: 'bank', scopes: ['transactions.write'], reason: 'Move money.' } },
      state: { pin: { type: 'string?', sensitive: true }, note: { type: 'string?' } },
      actions: {
        setPin: { description: 'P.', input: { pin: { type: 'string', description: 'p' }, note: { type: 'string', description: 'n' } }, steps: [{ set: 'state.pin', to: '=input.pin' }, { set: 'state.note', to: '=input.note' }] },
        pay: { description: 'Pay.', steps: [{ call: 'bank.transfer', with: { amount: '=size(state.pin)' } }] },
      },
      surfaces: { agent: {} },
    }),
  );
  await app.invoke('setPin', { pin: '1234', note: 'hi' }, ctxA);
  await app.invoke('pay', {}, ctxA);
  const text = JSON.stringify(host.audit.snapshot());
  assert.ok(!text.includes('1234'));
  assert.ok(text.includes('"note":"hi"'));
  const op = host.audit.query({ kind: 'operation' })[0]!;
  // Field by field: the one field computed from the pin is redacted.
  assert.deepEqual((op.data as Record<string, unknown>)['input'], { amount: '[redacted]' });
  const agent = { id: 'ag', kind: 'agent' as const, roles: [], onBehalfOf: alice };
  assert.ok(app.delegate(agent, {}).ok);
  const ag = await loadOk(host, app.definition, agent, app.ref.instance);
  assert.equal(ag.read('pin').ok, false);
  assert.deepEqual(ag.read('note'), { ok: true, value: 'hi' });
  assert.deepEqual(app.read('pin'), { ok: true, value: '1234' });
});

const sharedDef = (conflict: string, extra: Record<string, unknown> = {}) =>
  def({
    state: {
      board: { type: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, v: { type: 'number' } }, required: ['id', 'v'] } }, initial: [], scope: 'shared', conflict, ...(conflict === 'merge' ? { key: 'id' } : {}) },
      total: { type: 'number', derive: 'state.board.sumBy(x, x.v)' },
      ...extra,
    },
    actions: {
      add: { description: 'A.', input: { id: { type: 'string', description: 'i' }, v: { type: 'number', description: 'v' } }, steps: [{ append: 'state.board', value: { id: '=input.id', v: '=input.v' } }] },
    },
  });

test('two sessions of one instance see each other\'s shared writes', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, sharedDef('lastWrite'), alice, 'team');
  await shareWith(a, host);
  const b = await loadOk(host, sharedDef('lastWrite'), bob, 'team');
  const seen: string[][] = [];
  b.subscribe((c) => seen.push(c.changed));
  await a.invoke('add', { id: 'x', v: 1 }, ctxA);
  await b.settled();
  assert.deepEqual(state(b)['board'], [{ id: 'x', v: 1 }]);
  assert.equal(state(b)['total'], 1);
  assert.deepEqual(seen, [['state.board', 'state.total']]);
  await b.invoke('add', { id: 'y', v: 2 }, { surface: null });
  await a.settled();
  assert.deepEqual(state(a)['board'], [{ id: 'x', v: 1 }, { id: 'y', v: 2 }]);
});

test('conflict policies apply to stale shared writes from another host sharing the storage: reject, merge and lastWrite', async () => {
  for (const [policy, expectA, expectB] of [
    ['reject', 'state.conflict', [{ id: 'b', v: 2 }]],
    ['merge', null, [{ id: 'b', v: 2 }, { id: 'a', v: 1 }]],
    ['lastWrite', null, [{ id: 'a', v: 1 }]],
  ] as const) {
    const storage = new MemoryStorage({ holdNotifications: true });
    const { host } = makeHost({ storage });
    const a = await loadOk(host, sharedDef(policy), alice, `c-${policy}`);
    await shareWith(a, host);
    // A second host runs the same instance on the same storage and grant store.
    const { host: other } = makeHost({ storage, grants: host.grants, audit: host.audit, clock: host.clock as never });
    const b = await loadOk(other, sharedDef(policy), bob, `c-${policy}`);
    assert.ok((await b.invoke('add', { id: 'b', v: 2 }, { surface: null })).ok);
    const r = await a.invoke('add', { id: 'a', v: 1 }, ctxA);
    assert.equal(r.ok ? null : r.error.code, expectA, policy);
    storage.deliver();
    await a.settled();
    await b.settled();
    await ticks();
    await a.settled();
    await b.settled();
    assert.deepEqual(state(a)['board'], expectB, `${policy}: a`);
    assert.deepEqual(state(b)['board'], expectB, `${policy}: b`);
  }
});

test('storage that fails does not crash the app: loads fall back to initial, saves fail the action', async () => {
  const broken = {
    async load() {
      throw new Error('disk on fire');
    },
    async save(): Promise<never> {
      throw new Error('disk on fire');
    },
  };
  const { host } = makeHost({ storage: broken as unknown as MemoryStorage });
  const app = await loadOk(host, scoped, alice, 'x');
  assert.equal(state(app)['u'], 1);
  const r = await app.invoke('bump', {}, ctxA);
  assert.equal(r.ok ? null : r.error.code, 'action.failed');
  assert.equal(state(app)['s'], 1, 'nothing is committed when saving fails');
});
