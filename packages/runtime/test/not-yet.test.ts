/**
 * Constructs of the definition model this runtime does not carry out yet.
 * A definition that uses them loads, and the step, read or invocation that
 * meets one fails with `action.failed` and a message naming it: it is never
 * run wrongly or skipped. Every such place goes through `notImplemented`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, def, loadOk, makeHost, state } from './helpers.ts';
import { NotImplementedError } from '../src/index.ts';

const NOT_YET = /is not supported by this host yet/;

test('steps and fields left for later fail the invocation that meets them and change nothing', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => true, get: () => 'v' });
  const { host } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Store.' } },
      state: {
        n: { type: 'integer', initial: 0 },
        items: { type: { type: 'array', items: { type: 'object', additionalProperties: true } }, initial: [{ id: 'a', note: '' }] },
        src: { type: 'any', source: { call: 'kv.get', with: { key: 'k' }, refresh: { on: ['open'] } } },
      },
      actions: {
        withLet: { description: 'L.', steps: [{ set: 'state.n', to: 1 }, { let: 'x', to: 2 }] },
        withRefresh: { description: 'R.', steps: [{ set: 'state.n', to: 1 }, { refresh: 'state.src' }] },
        withOnce: { description: 'O.', steps: [{ set: 'state.n', to: 1 }, { call: 'kv.put', with: { key: 'a' }, once: 'put:a' }] },
        withOrElse: { description: 'E.', steps: [{ call: 'kv.get', with: { key: 'a' }, as: 'v', orElse: 'none' }] },
        withRequire: { description: 'Q.', require: [{ that: 'state.n >= 0', message: 'Never.' }], steps: [{ set: 'state.n', to: 1 }] },
        withMessage: { description: 'M.', confirm: { message: 'Sure?' }, steps: [{ set: 'state.n', to: 1 }] },
        keyed: { description: 'K.', steps: [{ set: 'state.items[id="a"].note', to: 'x' }] },
      },
    }),
  );
  for (const [action, construct] of [
    ['withLet', 'the let step'],
    ['withRefresh', 'the refresh step'],
    ['withOnce', 'once on a call step'],
    ['withOrElse', 'orElse'],
    ['withRequire', 'require on an action'],
    ['withMessage', 'confirm with a message'],
    ['keyed', 'a path that selects a list element'],
  ] as const) {
    const r = await app.invoke(action, {}, { surface: null, confirm: async () => true });
    assert.equal(r.ok, false, action);
    assert.equal(!r.ok && r.error.code, 'action.failed', action);
    assert.match(!r.ok ? r.error.message : '', NOT_YET, action);
    assert.ok(!r.ok && r.error.message.startsWith(construct), action);
  }
  assert.equal(state(app)['n'], 0, 'nothing any of them wrote remains');
  assert.equal(kv.count('put'), 0, 'and no call they would have made was made');
  assert.equal(new NotImplementedError('x').code, 'action.failed');
});

test('a source with when or pages fails its read clearly instead of reading without them', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { get: () => 'v' });
  const { host } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
      state: {
        on: { type: 'boolean', initial: false },
        gated: { type: 'any', source: { call: 'kv.get', with: { key: 'k' }, when: 'state.on' } },
      },
    }),
    alice,
  );
  await app.open('visual');
  await app.settled();
  const src = app.snapshot().sources['gated'] as { status: string; error: { code: string; message: string } };
  assert.equal(src.status, 'error');
  assert.equal(src.error.code, 'action.failed');
  assert.match(src.error.message, /source\.when is not supported by this host yet/);
  assert.equal(kv.count('get'), 0);
});

test('a host that does not trust a catalog treats its scopes given by use as asked', async () => {
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { choose: () => 'x' });
  const asked: string[] = [];
  const approver = { decide: async (rs: { key: string }[]) => (rs.forEach((r) => asked.push(r.key)), Object.fromEntries(rs.map((r) => [r.key, {}]))) };
  const d = def({
    capabilities: { vault: { contract: 't:vault', description: 'Vault.' } },
    grants: { choose: { capability: 'vault', scopes: ['vault.choose'], reason: 'Hand things over.' } },
  });
  const trusting = makeHost({ providers: [vault], approver });
  await loadOk(trusting.host, d, alice, 'a');
  assert.deepEqual(asked, []);
  const wary = makeHost({ providers: [vault], approver, untrustedConsent: ['org.openappdefinition.test'] });
  const app = await loadOk(wary.host, d, alice, 'b');
  assert.deepEqual(asked, ['choose']);
  assert.equal(app.grants().find((g) => g.key === 'choose')?.byUse, false);
});
