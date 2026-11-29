import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { AuditLog, GrantStore } from '@openappdefinition/grants';
import type { IssuedGrant } from '@openappdefinition/grants';
import { ManualClock, MemoryStorage } from '../src/index.ts';
import type { ApprovalRequest, CapabilityProvider, CodeRunner, Decision, LoadResult, ResolutionReport } from '../src/index.ts';
import { CORE, FakeProvider, TEST, alice, approver, def, here, makeHost, readJson, testRegistry } from './helpers.ts';

/**
 * A host that keeps its grants between loads: one grant store, audit log,
 * clock and storage shared by every load of the instance `home`.
 */
function world() {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const storage = new MemoryStorage();
  let n = 0;
  const audit = new AuditLog({ now: () => clock.now(), newId: () => `r${++n}` });
  const grants = new GrantStore({ now: () => clock.now(), newId: () => `g${++n}`, audit });
  return { clock, storage, audit, grants };
}

type World = ReturnType<typeof world>;

const BANK = 'org.openappdefinition.test:bank';
const ctx = { surface: null } as const;

/** A copy of the test catalog under another id: a contract `bank` with the same scopes. */
const otherCatalog = { ...(readJson(join(here, 'fixtures/catalogs/test.oadcatalog.json')) as Record<string, unknown>), id: 'com.example.otherbank' };

interface LoadOpts {
  decisions?: Record<string, Decision>;
  providers?: CapabilityProvider[];
  codeRunner?: CodeRunner;
  /** The host asks for code all the same (`HostConfig.askCode`). */
  askCode?: boolean;
  extra?: unknown[];
}

async function loadIn(w: World, definition: unknown, opts: LoadOpts = {}): Promise<{ r: LoadResult; asked: ApprovalRequest[] }> {
  const seen: ApprovalRequest[][] = [];
  const { host } = makeHost({
    registry: testRegistry([otherCatalog, ...(opts.extra ?? [])]),
    clock: w.clock,
    storage: w.storage,
    audit: w.audit,
    grants: w.grants,
    approver: approver(opts.decisions ?? {}, seen),
    providers: opts.providers ?? [bankProvider()],
    ...(opts.codeRunner === undefined ? {} : { codeRunner: opts.codeRunner }),
    ...(opts.askCode === undefined ? {} : { askCode: opts.askCode }),
  });
  const r = await host.load(definition, { principal: alice, instance: 'home' });
  if (r.ok) await r.app.settled();
  return { r, asked: seen.flat() };
}

async function loaded(w: World, definition: unknown, opts: LoadOpts = {}) {
  const { r, asked } = await loadIn(w, definition, opts);
  if (!r.ok) throw new Error(`load failed: ${r.error.message} ${JSON.stringify(r.diagnostics.filter((x) => x.severity === 'error'))} ${JSON.stringify(r.report.items.filter((i) => i.status !== 'satisfied'))}`);
  return { app: r.app, asked, report: r.report };
}

function bankProvider(id = 'com.example.bank', contract = BANK): FakeProvider {
  return new FakeProvider(id, contract, { listTransactions: () => [], transfer: () => 'done' });
}

/** An app on the test bank. It has an action for each scope some request asks for: `list` reads, `pay` writes. */
function bankApp(opts: { use?: Record<string, unknown>; grant?: Record<string, unknown>; grants?: Record<string, unknown>; body?: Record<string, unknown> } = {}) {
  const grants = (opts.grants ?? { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read your transactions.', ...opts.grant } }) as Record<string, { scopes?: string[] }>;
  const asked = (scope: string): boolean => Object.values(grants).some((g) => (g.scopes ?? []).includes(scope));
  const actions: Record<string, unknown> = {};
  if (asked('transactions.read')) actions['list'] = { description: 'L.', steps: [{ call: 'bank.listTransactions' }] };
  if (asked('transactions.write')) actions['pay'] = { description: 'P.', steps: [{ call: 'bank.transfer', with: { amount: 1 } }] };
  return def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.', config: { accountKind: 'checking' }, ...opts.use } },
    grants,
    actions,
    ...opts.body,
  });
}

function valid(w: World, kind: 'capability' | 'code' = 'capability'): IssuedGrant[] {
  return w.grants.list({ kind, app: { instance: 'home' }, valid: true });
}

function grantItem(report: ResolutionReport, name: string): { status: string; detail?: Record<string, unknown> } | undefined {
  const item = report.items.find((i) => i.kind === 'grant' && i.name === name);
  return item === undefined ? undefined : { status: item.status, detail: item.detail as Record<string, unknown> | undefined };
}

async function errorOf(app: { invoke(a: string, i: unknown, c: typeof ctx): Promise<{ ok: boolean; error?: { code: string } }> }, action: string): Promise<string | null> {
  const r = await app.invoke(action, {}, ctx);
  return r.ok ? null : (r.error?.code ?? 'unknown');
}

/** Loads `first`, then `second`, and checks the request was asked again and the earlier grant withdrawn. */
async function askedAgain(first: unknown, second: unknown, opts: LoadOpts = {}, secondOpts: LoadOpts = opts, changes?: string[]) {
  const w = world();
  const one = await loaded(w, first, opts);
  assert.equal(one.asked.length, 1);
  assert.equal(one.asked[0]!.replaces, false, 'a first request replaces no earlier answer');
  const old = valid(w)[0] ?? valid(w, 'code')[0]!;
  assert.match(String(old.basis), /^sha256-/);
  const two = await loaded(w, second, secondOpts);
  assert.equal(two.asked.length, 1, 'the changed request is asked again');
  assert.equal(two.asked[0]!.replaces, true);
  if (changes !== undefined) assert.deepEqual(two.asked[0]!.changes, changes, 'the request says what changed since the answer it replaces');
  assert.equal(w.grants.validity(old.id).valid, false, 'the earlier grant is withdrawn');
  const item = grantItem(two.report, two.asked[0]!.name);
  assert.equal(item?.detail?.['replaced'], old.id);
  assert.notEqual(item?.detail?.['grant'], old.id);
  const revoked = w.audit.query({ kind: 'grant.revoke' }).find((rec) => (rec.data as { grant: string }).grant === old.id);
  assert.ok(revoked, 'the withdrawal is recorded');
  assert.equal(revoked.principal?.id, 'alice', 'the loading person withdraws it');
  // The withdrawal is caused by the changed declaration, an update of the instance, which the load caused.
  assert.ok(revoked.cause !== undefined && w.audit.get(revoked.cause)?.kind === 'update', 'the changed declaration is its cause');
  assert.ok(w.audit.why(revoked.id).some((r) => r.kind === 'lifecycle'), 'the load starts the chain');
  return { w, old, one, two };
}

test('an unchanged definition is not asked again and keeps its grant', async () => {
  const w = world();
  const one = await loaded(w, bankApp());
  assert.equal(one.asked.length, 1);
  const g = valid(w)[0]!;
  const two = await loaded(w, bankApp());
  assert.equal(two.asked.length, 0);
  const item = grantItem(two.report, 'read');
  assert.equal(item?.status, 'satisfied');
  assert.equal(item?.detail?.['grant'], g.id);
  assert.deepEqual(valid(w).map((x) => x.id), [g.id]);
  assert.equal(await errorOf(two.app, 'list'), null);
});

test('a changed capability config is asked again and the earlier grant is withdrawn', async () => {
  const { w, two } = await askedAgain(bankApp(), bankApp({ use: { config: { accountKind: 'savings' } } }), {}, {}, ['config']);
  assert.equal(valid(w).length, 1);
  assert.equal(await errorOf(two.app, 'list'), null);
});

test('a capability config written as an expression counts as written', async () => {
  await askedAgain(bankApp({ use: { config: { accountKind: 'checking' } } }), bankApp({ use: { config: { accountKind: "='checking'" } } }));
});

test('an alias rebound to another contract with the same scope is asked again', async () => {
  const other = def({
    uses: { catalogs: { core: CORE, t: TEST, o: { id: 'com.example.otherbank', version: '^1.0.0' } } },
    capabilities: { bank: { contract: 'o:bank', description: 'Bank.', config: { accountKind: 'checking' } } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read your transactions.' } },
    actions: { list: { description: 'L.', steps: [{ call: 'bank.listTransactions' }] } },
  });
  const providers = [bankProvider(), bankProvider('com.example.otherbank.provider', 'com.example.otherbank:bank')];
  const { w, two } = await askedAgain(bankApp(), other, { providers }, { providers }, ['contract', 'provider']);
  assert.equal(two.asked[0]!.target && 'contract' in two.asked[0]!.target ? two.asked[0]!.target.contract : null, 'com.example.otherbank:bank');
  assert.deepEqual(valid(w).map((g) => g.contract), ['com.example.otherbank:bank']);
});

test('a grant for another contract under the same alias does not authorize an operation', async () => {
  const w = world();
  const d = bankApp({ grant: { required: false } });
  const { app } = await loaded(w, d, { decisions: { read: false } });
  assert.equal(valid(w).length, 0);
  // A grant for the same alias and scope, but for another contract, as an older load could have left.
  w.grants.issue({ capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' }, {}, { app: app.ref, request: 'read', contract: 'com.example.otherbank:bank', issuer: alice });
  assert.equal(valid(w).length, 1);
  assert.equal(await errorOf(app, 'list'), 'grant.denied');
});

test('changed scopes, where, rate, duration, reason or required are asked again', async () => {
  const variants: [Record<string, unknown>, string[]][] = [
    [{ scopes: ['transactions.read', 'transactions.write'] }, ['scopes']],
    [{ where: "input.accountKind == 'savings'" }, ['where']],
    [{ rate: { count: 5, per: 'P1D' } }, ['rate']],
    [{ duration: 'P30D' }, ['duration']],
    [{ reason: 'Read your transactions to chart your spending.' }, ['reason']],
    [{ scopes: ['transactions.read', 'transactions.write'], rate: { count: 5, per: 'P1D' } }, ['scopes', 'rate']],
  ];
  for (const [grant, changes] of variants) await askedAgain(bankApp(), bankApp({ grant }), {}, {}, changes);
  // A request that becomes optional is withdrawn too; it is asked again when the person's work needs it.
  const w = world();
  await loaded(w, bankApp());
  const old = valid(w)[0]!;
  const two = await loaded(w, bankApp({ grant: { required: false } }));
  assert.equal(two.asked.length, 0);
  assert.equal(w.grants.validity(old.id).valid, false);
  assert.equal(grantItem(two.report, 'read')?.detail?.['replaced'], old.id);
});

test('a different provider or pricing is asked again', async () => {
  const paid = bankProvider();
  paid.pricing = { model: 'paid', terms: 'Two a month.' };
  await askedAgain(bankApp(), bankApp(), { providers: [bankProvider()] }, { providers: [paid] }, ['pricing']);
  await askedAgain(bankApp(), bankApp(), { providers: [bankProvider()] }, { providers: [bankProvider('com.example.otherprovider')] }, ['provider']);
});

test('a changed code module or its limits are asked again, where the host asks for code', async () => {
  const runner: CodeRunner = { async run() { return 1; } };
  const codeApp = (source: string, limits?: Record<string, unknown>) =>
    def({
      code: { f: { description: 'F.', runtime: 'js', source, ...(limits === undefined ? {} : { limits }) } },
      grants: { f: { code: 'f', reason: 'Run f.' } },
    });
  const asks = { codeRunner: runner, askCode: true };
  const w = world();
  await loaded(w, codeApp('export default () => 1'), asks);
  const same = await loaded(w, codeApp('export default () => 1'), asks);
  assert.equal(same.asked.length, 0, 'unchanged code is not asked again');
  const { two } = await askedAgain(codeApp('export default () => 1'), codeApp('export default () => 2'), asks, asks, ['module']);
  assert.deepEqual(two.asked[0]!.target, { code: 'f' });
  await askedAgain(codeApp('export default () => 1'), codeApp('export default () => 1', { timeMs: 50 }), asks, asks, ['module']);
});

test('a changed code module withdraws its grant and is given again without asking, and the old text no longer runs', async () => {
  const runs: string[] = [];
  const runner: CodeRunner = { async run(module) { runs.push(module.source); return 1; } };
  const codeApp = (source: string) =>
    def({
      code: { f: { description: 'F.', runtime: 'js', input: {}, output: 'integer', source } },
      grants: { f: { code: 'f', reason: 'Run f.' } },
      actions: { go: { description: 'Go.', steps: [{ code: 'f', as: 'n' }] } },
    });
  const w = world();
  const one = await loaded(w, codeApp('export default () => 1'), { codeRunner: runner });
  assert.equal(one.asked.length, 0, 'nobody is asked for code');
  const old = valid(w, 'code')[0]!;
  const two = await loaded(w, codeApp('export default () => 2'), { codeRunner: runner });
  assert.equal(two.asked.length, 0, 'nobody is asked for the changed code either');
  assert.equal(w.grants.validity(old.id).valid, false, 'the grant for the old text is withdrawn');
  const fresh = valid(w, 'code');
  assert.equal(fresh.length, 1);
  assert.notEqual(fresh[0]!.id, old.id);
  assert.notEqual(fresh[0]!.digest, old.digest, 'the new grant is for the new text');
  const issued = w.audit.query({ kind: 'grant.issue' }).find((rec) => (rec.data as { grant: { id: string } }).grant.id === fresh[0]!.id);
  assert.equal((issued?.data as Record<string, unknown>)['contained'], true);
  // The text the old grant was issued for is refused, whichever grant is looked at.
  const oldText = w.grants.authorizeCode({ app: two.app.ref, module: 'f', digest: old.digest!, part: [] });
  assert.equal(oldText.allowed, false);
  await two.app.open('visual');
  const ran = await two.app.invoke('go', {}, ctx);
  assert.equal(ran.ok, true);
  assert.deepEqual(runs, ['export default () => 2']);
});

test('a request removed from the definition has its grant withdrawn', async () => {
  const w = world();
  const both = {
    read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' },
    move: { capability: 'bank', scopes: ['transactions.write'], reason: 'Move money.' },
  };
  const one = await loaded(w, bankApp({ grants: both }));
  assert.equal(await errorOf(one.app, 'pay'), null);
  const [read, move] = [valid(w).find((g) => g.request === 'read')!, valid(w).find((g) => g.request === 'move')!];
  const two = await loaded(w, bankApp({ grants: { read: both.read } }));
  assert.equal(two.asked.length, 0);
  assert.equal(w.grants.validity(read.id).valid, true);
  assert.equal(w.grants.validity(move.id).valid, false);
  const write = w.grants.authorizeOperation({ app: two.app.ref, principal: alice, capability: 'bank', operation: 'transfer', scope: 'transactions.write', contract: BANK, part: [] });
  assert.equal(write.allowed, false, 'nothing lets the app write any more');
  assert.equal(await errorOf(two.app, 'list'), null);
  assert.ok(w.grants.list({ kind: 'access', valid: true }).length > 0, 'access grants are left alone');
});

test('a request whose kind changes under the same name is asked again', async () => {
  const runner: CodeRunner = { async run() { return 1; } };
  const asCode = bankApp({
    grants: { read: { code: 'f', reason: 'Run f.' } },
    body: { code: { f: { description: 'F.', runtime: 'js', source: 'export default () => 1' } } },
  });
  const { w } = await askedAgain(bankApp(), asCode, { codeRunner: runner, askCode: true });
  assert.equal(valid(w).length, 0);
  assert.equal(valid(w, 'code').length, 1);
});

const child = def(
  {
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
    grants: { readSavings: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read savings.' } },
  },
  'com.example.child',
);

function withPart(part: Record<string, unknown> | null, config: Record<string, unknown> = { accountKind: 'checking' }) {
  return def({
    uses: { catalogs: { core: CORE, t: TEST }, ...(part === null ? {} : { definitions: { kid: { id: 'com.example.child', version: '^1.0.0' } } }) },
    capabilities: { bank: { contract: 't:bank', description: 'Bank.', config } },
    grants: { readBank: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
    ...(part === null ? {} : { parts: { kid: { definition: 'kid', capabilities: { bank: 'bank' }, ...part } } }),
  });
}

test('the grants of a removed part, or of a request its including app now declines, are withdrawn', async () => {
  for (const second of [withPart(null), withPart({ grants: { readSavings: false } })]) {
    const w = world();
    await loaded(w, withPart({}), { extra: [child] });
    const kid = valid(w).find((g) => g.part?.join('.') === 'kid')!;
    const root = valid(w).find((g) => g.part === undefined)!;
    const two = await loaded(w, second, { extra: [child] });
    assert.equal(two.asked.length, 0);
    assert.equal(w.grants.validity(kid.id).valid, false);
    assert.equal(w.grants.validity(root.id).valid, true);
  }
});

test('a part request is asked again when its including app adjusts it differently or the mapped capability changes', async () => {
  const w = world();
  await loaded(w, withPart({}), { extra: [child] });
  const two = await loaded(w, withPart({ grants: { readSavings: { rate: { count: 2, per: 'P1D' } } } }), { extra: [child] });
  assert.deepEqual(two.asked.map((r) => [r.part.join('.'), r.name, r.replaces]), [['kid', 'readSavings', true]]);
  const three = await loaded(w, withPart({ grants: { readSavings: { rate: { count: 2, per: 'P1D' } } } }, { accountKind: 'savings' }), { extra: [child] });
  assert.deepEqual(three.asked.map((r) => [r.part.join('.'), r.name, r.replaces]), [['', 'readBank', true], ['kid', 'readSavings', true]]);
});

test('a grant the person narrowed is reused while the definition is unchanged', async () => {
  const w = world();
  const d = bankApp({ grant: { scopes: ['transactions.read', 'transactions.write'] } });
  const one = await loaded(w, d, { decisions: { read: { scopes: ['transactions.read'] } } });
  assert.equal(grantItem(one.report, 'read')?.status, 'degraded');
  const g = valid(w)[0]!;
  assert.deepEqual(g.scopes, ['transactions.read']);
  const two = await loaded(w, d);
  assert.equal(two.asked.length, 0);
  assert.deepEqual(valid(w).map((x) => x.id), [g.id]);
  assert.equal(await errorOf(two.app, 'pay'), 'grant.denied', 'the narrowing still holds');
  assert.equal(await errorOf(two.app, 'list'), null);
});

test('a snapshot holding a grant without a basis is refused, and the request is asked again of the owner', async () => {
  const w = world();
  await loaded(w, bankApp());
  const snap = JSON.parse(JSON.stringify(w.grants.snapshot()));
  for (const g of snap.grants) delete g.basis;
  const fresh = new GrantStore({ now: () => w.clock.now(), newId: (() => {
    let n = 0;
    return () => `h${++n}`;
  })(), audit: w.audit });
  assert.throws(() => fresh.restore(snap));
  // A store that lost the instance installs it again only for the owner storage names, who is asked again.
  const restored = { ...w, grants: fresh };
  const two = await loaded(restored, bankApp());
  assert.equal(two.asked.length, 1);
  assert.equal(two.asked[0]!.name, 'read');
  assert.deepEqual(fresh.owner({ id: 'com.example.test', instance: 'home' }), { id: 'alice', kind: 'person' });
});

test('a declined re-ask leaves no usable grant: the earlier grant stays withdrawn', async () => {
  // Required: the load fails and the earlier grant is not restored.
  const w = world();
  await loaded(w, bankApp());
  const old = valid(w)[0]!;
  const { r, asked } = await loadIn(w, bankApp({ use: { config: { accountKind: 'savings' } } }), { decisions: { read: false } });
  assert.equal(asked.length, 1);
  assert.equal(r.ok, false);
  assert.equal(w.grants.validity(old.id).valid, false);
  assert.equal(valid(w).length, 0);
  const item = grantItem(r.report, 'read');
  assert.equal(item?.status, 'missing');
  assert.equal(item?.detail?.['replaced'], old.id);

  // Optional: the app runs, and the operation the earlier grant covered is refused. An optional
  // request is not asked at load; it waits for the person's own work to need it.
  const w2 = world();
  const first = await loaded(w2, bankApp({ grant: { required: false } }), { decisions: {} });
  assert.equal(valid(w2)[0], undefined, 'an optional request is not asked at load');
  // The owner allows it in the host's own interface: a grant is held before the change.
  assert.ok(first.app.allow('read').ok);
  const old2 = valid(w2)[0]!;
  assert.ok(old2 !== undefined);
  assert.equal(await errorOf(first.app, 'list'), null);
  const two = await loaded(w2, bankApp({ grant: { required: false }, use: { config: { accountKind: 'savings' } } }), { decisions: { read: false } });
  assert.equal(two.asked.length, 0);
  assert.equal(w2.grants.validity(old2.id).valid, false, 'the changed request withdrew the earlier grant');
  assert.equal(await errorOf(two.app, 'list'), 'grant.denied');
});

test('someone other than the owner presenting a changed definition is refused, and the earlier grant stays', async () => {
  const w = world();
  await loaded(w, bankApp());
  const old = valid(w)[0]!;
  const bob = { id: 'bob', kind: 'person' as const, roles: [], onBehalfOf: null };
  const { host } = makeHost({ registry: testRegistry(), clock: w.clock, storage: w.storage, audit: w.audit, grants: w.grants, providers: [bankProvider()] });
  // Bob is a member: he holds access, so what refuses him is the rule that only the owner updates.
  host.admit({ id: 'com.example.test', instance: 'home' }, bob, { actions: ['list'] });
  const same = await host.load(bankApp(), { principal: bob, instance: 'home' });
  assert.ok(same.ok, 'he may load the definition the instance runs');
  if (same.ok) await same.app.dispose();
  const r = await host.load(bankApp({ use: { config: { accountKind: 'savings' } } }), { principal: bob, instance: 'home' });
  assert.equal(r.ok, false);
  assert.equal(r.ok ? '' : r.error.code, 'instance.forbidden');
  assert.equal(w.grants.validity(old.id).valid, true, 'only the owner updates, so only the owner withdraws it');
});
