/**
 * Constructs of the definition model this runtime does not carry out yet
 * (`source.when` and `source.pages` above 1). A definition that uses them
 * loads, and the read that meets one fails with `action.failed` and a
 * message naming it: it is never run wrongly or skipped. Every such place
 * goes through `notImplemented`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, FakeProvider, TEST, alice, def, loadOk, makeHost, state, testRegistry } from './helpers.ts';
import { NotImplementedError } from '../src/index.ts';
import type { ApprovalRequest } from '../src/index.ts';

const NOT_YET = /is not supported by this host yet/;

test('the steps and fields of actions are all carried out: none of them meets a construct left for later', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => true, get: () => { throw new Error('down'); } });
  const { host } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Store.' } },
      state: {
        n: { type: 'integer', initial: 0 },
        items: { type: { type: 'array', items: { type: 'object', additionalProperties: true } }, initial: [{ id: 'a', note: '' }] },
        got: { type: 'string', initial: '' },
        src: { type: 'any', source: { call: 'kv.get', with: { key: 'k' }, refresh: { on: ['open'] } } },
      },
      actions: {
        withLet: { description: 'L.', steps: [{ let: 'x', to: 2 }, { set: 'state.n', to: '=x' }] },
        withRefresh: { description: 'R.', steps: [{ set: 'state.n', to: 1 }, { refresh: 'state.src' }] },
        withOnce: { description: 'O.', steps: [{ set: 'state.n', to: 1 }, { call: 'kv.put', with: { key: 'a' }, once: 'put:a' }] },
        withOrElse: { description: 'E.', steps: [{ call: 'kv.get', with: { key: 'a' }, as: 'v', orElse: 'none' }, { set: 'state.got', to: '=v' }] },
        withRequire: { description: 'Q.', require: [{ that: 'state.n >= 0', message: 'Never.' }], steps: [{ set: 'state.n', to: 1 }] },
        withMessage: { description: 'M.', confirm: { message: 'Sure?' }, steps: [{ set: 'state.n', to: 1 }] },
        keyed: { description: 'K.', steps: [{ set: 'state.items[id="a"].note', to: 'x' }] },
      },
    }),
  );
  for (const action of ['withLet', 'withRefresh', 'withOnce', 'withOrElse', 'withRequire', 'withMessage', 'keyed']) {
    const r = await app.invoke(action, {}, { surface: null, confirm: async () => true });
    assert.ok(r.ok, `${action}: ${JSON.stringify(r)}`);
  }
  await app.settled();
  assert.equal(state(app)['got'], 'none');
  assert.deepEqual(state(app)['items'], [{ id: 'a', note: 'x' }]);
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

test('a scope given by use counts only from the core catalog and the catalogs the host was told to trust', async () => {
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { choose: () => 'x' });
  const asked: string[] = [];
  const approver = { decide: async (rs: { key: string }[]) => (rs.forEach((r) => asked.push(r.key)), Object.fromEntries(rs.map((r) => [r.key, {}]))) };
  const d = def({
    capabilities: { vault: { contract: 't:vault', description: 'Vault.' } },
    grants: { choose: { capability: 'vault', scopes: ['vault.choose'], reason: 'Hand things over.' } },
  });
  // By default only the core catalog's marks count: the test catalog's scope is asked.
  const wary = makeHost({ providers: [vault], approver });
  const app = await loadOk(wary.host, d, alice, 'b');
  assert.deepEqual(asked, ['choose']);
  assert.equal(app.grants().find((g) => g.key === 'choose')?.byUse, false);
  asked.length = 0;
  const trusting = makeHost({ providers: [vault], approver, trustedConsent: ['org.openappdefinition.test'] });
  const trusted = await loadOk(trusting.host, d, alice, 'a');
  assert.deepEqual(asked, []);
  assert.equal(trusted.grants().find((g) => g.key === 'choose')?.byUse, true);
});

test('the core catalog\'s marks count by default, and a capability that runs in the background or sends data out is never given by use', async () => {
  const asked: string[] = [];
  const consent: Record<string, unknown> = {};
  const approver = {
    decide: async (rs: ApprovalRequest[]) => {
      for (const r of rs) {
        asked.push(r.key);
        consent[r.key] = 'scopes' in r.target ? r.target.scopes.map((x) => x.consent) : null;
      }
      return Object.fromEntries(rs.map((r) => [r.key, {}]));
    },
  };
  const files = new FakeProvider('test.files', 'org.openappdefinition.core:files', { pick: () => [] }, '0.2.0');
  const scope = (traits: string[]) => ({
    kind: 'capability',
    intent: 'Hand things over.',
    interface: {
      operations: { give: { description: 'Give.', input: {}, output: 'string', scope: 'hand.give', effect: 'read', interactive: true } },
      scopes: { 'hand.give': { description: 'Hand something over, each time you do it.', sensitivity: 'low', consent: 'use' } },
      traits,
    },
  });
  const catalog = { oadCatalog: '0.2', id: 'com.example.hands', version: '1.0.0', meta: { name: 'Hands', description: 'Hands.' }, contracts: { quiet: scope([]), beacon: scope(['background']), courier: scope(['egress']) } };
  const providers = ['quiet', 'beacon', 'courier'].map((c) => new FakeProvider(`test.${c}`, `com.example.hands:${c}`, { give: () => 'x' }, '1.0.0'));
  const { host } = makeHost({ registry: testRegistry([catalog]), providers: [files, ...providers], approver, trustedConsent: ['com.example.hands'] });
  const d = def({
    uses: { catalogs: { core: CORE, t: TEST, h: { id: 'com.example.hands', version: '^1.0.0' } } },
    capabilities: {
      files: { contract: 'core:files', description: 'Files.' },
      quiet: { contract: 'h:quiet', description: 'Q.' },
      beacon: { contract: 'h:beacon', description: 'B.' },
      courier: { contract: 'h:courier', description: 'C.' },
    },
    grants: {
      pick: { capability: 'files', scopes: ['files.pick'], reason: 'Choose files.' },
      quiet: { capability: 'quiet', scopes: ['hand.give'], reason: 'Q.' },
      beacon: { capability: 'beacon', scopes: ['hand.give'], reason: 'B.' },
      courier: { capability: 'courier', scopes: ['hand.give'], reason: 'C.' },
    },
  });
  const loaded = await host.load(d, { principal: alice, instance: 'hands' });
  assert.ok(loaded.ok, JSON.stringify(!loaded.ok && [loaded.error, loaded.report.items.filter((i) => i.status === 'missing')]));
  const byUse = Object.fromEntries(loaded.app.grants().map((g) => [g.key, g.byUse]));
  assert.deepEqual(byUse, { pick: true, quiet: true, beacon: false, courier: false });
  assert.deepEqual(asked.sort(), ['beacon', 'courier']);
  // The approver is not told such a scope is given by use.
  assert.deepEqual(consent, { beacon: ['asked'], courier: ['asked'] });
});
