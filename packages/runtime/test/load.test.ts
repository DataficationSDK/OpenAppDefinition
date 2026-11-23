import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeProvider, alice, approver, bob, def, here, loadOk, makeHost, readJson, state } from './helpers.ts';
import type { ApprovalRequest } from '../src/index.ts';

const savings = readJson(join(here, 'fixtures/savings-tracker.oad.json'));
const BANK = 'org.openappdefinition.test:bank';
const bankDef = (prefer?: string[]) =>
  def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.', ...(prefer === undefined ? {} : { prefer }) } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
  });

test('a definition that fails its checks fails the load with resolution.failed and diagnostics', async () => {
  const { host } = makeHost();
  const r = await host.load(def({ state: { x: { type: 'number', derive: 'state.nope' } } }), { principal: alice });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error.code, 'resolution.failed');
  assert.ok(!r.ok && r.diagnostics.some((d) => d.code === 'reference.unknownState'));
  const junk = await host.load('not json', { principal: alice });
  assert.equal(!junk.ok && junk.error.code, 'resolution.failed');
  const nobody = await host.load(def({}), { principal: { id: '', kind: 'robot' } as never });
  assert.equal(!nobody.ok && nobody.error.code, 'resolution.failed');
});

test('provider choice: explicit binding, then prefer, then the first registered match of a matching version', async () => {
  const first = new FakeProvider('com.a', BANK);
  const second = new FakeProvider('com.b', BANK);
  const old = new FakeProvider('com.old', BANK, {}, '0.9.0');
  const pick = async (prefer: string[] | undefined, bindings?: Record<string, string>) => {
    const { host } = makeHost({ providers: [old, first, second], ...(bindings === undefined ? {} : { bindings }) });
    const r = await host.load(bankDef(prefer), { principal: alice });
    return r.ok ? (r.app.snapshot().capabilities['bank'] as { provider: string }).provider : r.report.items.find((i) => i.kind === 'capability')?.note;
  };
  assert.equal(await pick(undefined), 'com.a');
  assert.equal(await pick(['com.b']), 'com.b');
  assert.equal(await pick(['com.b'], { bank: 'com.a' }), 'com.a');
  assert.match(String(await pick(undefined, { bank: 'com.old' })), /does not implement/);
});

test('a missing required capability fails the load; nothing stays connected', async () => {
  const { host } = makeHost();
  const r = await host.load(bankDef(), { principal: alice });
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.report.items.some((i) => i.kind === 'capability' && i.status === 'missing'));
});

test('a declined required grant fails the load; an optional one does not, and is not asked at load', async () => {
  const bank = new FakeProvider('com.b', BANK, { listTransactions: () => [] });
  const notify = new FakeProvider('com.n', 'org.openappdefinition.core:notify', { send: () => 'x' }, '0.2.0');
  const { host } = makeHost({ providers: [bank, notify], approver: approver({ readSavings: false }) });
  const r = await host.load(savings, { principal: alice });
  assert.equal(r.ok, false);
  assert.equal(host.grants.list({ kind: 'capability', valid: true }).length, 0);
  assert.equal(bank.disposed, 1);
  const { host: h2 } = makeHost({ providers: [bank, notify], approver: approver({ celebrate: false }) });
  const ok = await h2.load(savings, { principal: alice });
  assert.ok(ok.ok);
  assert.ok(ok.ok && ok.report.items.some((i) => i.name === 'celebrate' && i.status === 'missing'));
  const { host: h3 } = makeHost({ providers: [bank], approver: undefined });
  const none = await h3.load(savings, { principal: alice });
  assert.equal(none.ok, false, 'with no approver, nothing is granted');
});

test('approvers see scopes, sensitivity, limits and the provider', async () => {
  const bank = new FakeProvider('com.b', BANK, { listTransactions: () => [] });
  bank.pricing = { model: 'paid', terms: 'https://example.com/terms' };
  const seen: ApprovalRequest[][] = [];
  const { host } = makeHost({ providers: [bank], approver: approver({}, seen) });
  await loadOk(host, savings);
  const req = seen[0]!.find((r) => r.name === 'readSavings')!;
  assert.deepEqual(req.target, { capability: 'bank', contract: BANK, scopes: [{ name: 'transactions.read', description: 'Read your transactions.', sensitivity: 'high', consent: 'asked' }] });
  assert.deepEqual(req.rate, { count: 50, per: 'P1D' });
  assert.deepEqual(req.provider, { id: 'com.b', pricing: { model: 'paid', terms: 'https://example.com/terms' } });
  assert.equal(seen[0]!.some((r) => r.name === 'celebrate'), false, 'requests for a missing capability are not asked');
});

test('the report covers catalogs, controls with degradation, surfaces and code', async () => {
  const bank = new FakeProvider('com.b', BANK, { listTransactions: () => [] });
  const { host } = makeHost({
    providers: [bank],
    surfaces: ['visual'],
    controls: (_c, name) => (name === 'chart' ? 'none' : name === 'progress' ? 'degraded' : 'full'),
  });
  const app = await loadOk(host, savings);
  const items = app.report.items;
  const by = (kind: string, name: string) => items.find((i) => i.kind === kind && i.name === name);
  assert.equal(by('catalog', 'core')?.status, 'satisfied');
  assert.equal(by('control', 'core:chart')?.status, 'degraded');
  assert.match(String(by('control', 'core:chart')?.note), /fallback/);
  assert.equal(by('control', 'core:progress')?.status, 'degraded');
  assert.equal(by('surface', 'agent')?.status, 'missing');
  assert.equal(by('surface', 'visual')?.status, 'satisfied');
  assert.equal(app.report.ok, true);
  const r = await app.invoke('setGoal', { amount: 5 }, { surface: 'agent' });
  assert.equal(r.ok ? null : r.error.code, 'action.forbidden', 'a surface the host does not serve is not served');

  const code = def({ code: { f: { description: 'F.', runtime: 'js', source: 'export default () => 1' } }, grants: { f: { code: 'f', reason: 'Run f.' } } });
  const noRunner = await loadOk(makeHost().host, code);
  assert.equal(noRunner.report.items.find((i) => i.kind === 'code')?.status, 'missing');
});

test('the loading person installs and holds every action and declared role; a second person needs access given to them, and roles come from the grant store only', async () => {
  const { host } = makeHost();
  const d = def({
    roles: { manager: { description: 'M.' }, clerk: { description: 'C.' } },
    state: { who: { type: 'any', initial: null } },
    actions: { whoami: { description: 'W.', steps: [{ set: 'state.who', to: '=user.roles' }] } },
  });
  const a = await loadOk(host, d, alice, 'shop');
  await a.invoke('whoami', {}, { surface: null });
  assert.deepEqual(state(a)['who'], ['manager', 'clerk']);
  // Without access the load is refused and shows nothing.
  const r = await host.load(d, { principal: bob, instance: 'shop' });
  assert.equal(!r.ok && r.error.code, 'instance.forbidden');
  assert.deepEqual(!r.ok && r.report.items, []);
  host.admit(a.ref, bob, { roles: ['clerk'] });
  const b = await loadOk(host, d, bob, 'shop');
  await b.invoke('whoami', {}, { surface: null });
  assert.deepEqual(state(b)['who'], ['clerk']);
  // Roles a principal carries are never taken: Carol installs her own instance and holds what the store gives the owner.
  const carol = { id: 'carol', kind: 'person' as const, roles: ['clerk'], onBehalfOf: null };
  const c = await loadOk(host, d, carol, 'other', { ownerRoles: ['manager'] });
  await c.invoke('whoami', {}, { surface: null });
  assert.deepEqual(state(c)['who'], ['manager'], 'the owner holds the roles host policy assigns');
});
