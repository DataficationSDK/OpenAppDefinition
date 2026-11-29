/**
 * Requests that need no answer because everything done under them stays
 * inside the app (core section 6, "When a request is asked"): a code module,
 * and a capability whose provider promises it for every scope requested.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeProvider, agentFor, alice, approver, bob, def, here, loadOk, makeHost, openSession, readJson, testRegistry } from './helpers.ts';
import type { ApprovalRequest, AuditRecord, CodeRunner, ConnectContext, Host, ProviderInstance } from '../src/index.ts';

const VISUAL = { surface: 'visual' } as const;
const AGENT = { surface: 'agent' } as const;
const SANDBOX = 'it runs in a sandbox, with no network and no access to your files';

function counting(): { runner: CodeRunner; runs: string[] } {
  const runs: string[] = [];
  return { runs, runner: { async run(module) { runs.push(module.source); return 7; } } };
}

/** An app whose one request is to run its code module `f`, with `grant` added to that request. */
function codeApp(grant: Record<string, unknown> = {}, source = 'export default () => 7'): ReturnType<typeof def> {
  return def({
    code: { f: { description: 'F.', runtime: 'js', input: {}, output: 'integer', source } },
    grants: { f: { code: 'f', reason: 'Work out the score.', ...grant } },
    actions: { go: { description: 'Go.', output: 'integer', steps: [{ code: 'f', as: 'n' }, { return: '=n' }] } },
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hello' } } } } } },
  });
}

function issued(host: Host, request: string): AuditRecord[] {
  return host.audit.query({ kind: 'grant.issue' }).filter((r) => (r.data as Record<string, unknown>)['request'] === request);
}

/** A provider whose connections promise that the scopes given stay inside the app. */
class KeptInside extends FakeProvider {
  promise: Record<string, string> | undefined;
  constructor(id: string, contract: string, handlers: ConstructorParameters<typeof FakeProvider>[2], promise: Record<string, string> | undefined) {
    super(id, contract, handlers);
    this.promise = promise;
  }
  override connect(config: unknown, ctx?: ConnectContext): ProviderInstance {
    const inner = super.connect(config, ctx);
    return this.promise === undefined ? inner : { ...inner, contained: { ...this.promise } };
  }
}

test('an app whose only request is code loads with no approver at all, and its module runs', async () => {
  const { runner, runs } = counting();
  const { host } = makeHost({ codeRunner: runner, approver: undefined });
  const a = await loadOk(host, codeApp(), alice, 'x');
  const view = a.grants().find((g) => g.key === 'f');
  assert.equal(view?.status, 'held');
  assert.equal(view?.contained, true);
  assert.equal(view?.byUse, false);
  assert.equal(view?.notAsked, SANDBOX);
  const [record] = issued(host, 'f');
  assert.equal((record?.data as Record<string, unknown>)['contained'], true);
  assert.equal('byUse' in (record?.data as object), false);
  assert.deepEqual(record?.principal, { id: 'alice', kind: 'person' }, 'issued as the owner, who is entitled to answer');
  const r = await loadOk(host, codeApp(), alice, 'x');
  const item = (await host.load(codeApp(), { principal: alice, instance: 'x' })).report.items.find((i) => i.kind === 'grant' && i.name === 'f');
  assert.equal(item?.status, 'satisfied');
  assert.equal(item?.note, `nobody was asked: ${SANDBOX}`);
  assert.equal((item?.detail as Record<string, unknown> | undefined)?.['contained'], true);
  await a.open('visual');
  const out = await a.invoke('go', {}, VISUAL);
  assert.deepEqual(out.ok && out.output, 7);
  assert.equal(runs.length, 1);
  await r.dispose();
});

test('nobody is put a question for code, and App.ask leaves it out', async () => {
  const { runner } = counting();
  const seen: ApprovalRequest[][] = [];
  const { host } = makeHost({ codeRunner: runner, approver: approver({}, seen) });
  const a = await loadOk(host, codeApp({ required: false }), alice, 'x');
  assert.equal(seen.length, 0);
  assert.deepEqual((await a.ask()).asked, []);
  assert.equal(a.grants().find((g) => g.key === 'f')?.status, 'held', 'an optional code request is given at load too');
});

test('with only an agent present, a code grant that ran out is given again and the module runs', async () => {
  const { runner, runs } = counting();
  const { host, clock } = makeHost({ codeRunner: runner, approver: undefined });
  const d = codeApp({ duration: 'PT1H' });
  const a = await loadOk(host, d, alice, 'x');
  const helper = agentFor(alice, 'helper');
  const ag = await openSession(host, a, helper, { via: a });
  await ag.dispose();
  await a.dispose();
  clock.advance(2 * 60 * 60_000);
  // Nobody entitled to answer is present: the request needs no answer, so it is not declined.
  const alone = await loadOk(host, d, helper, 'x');
  assert.equal(alone.grants().find((g) => g.key === 'f')?.status, 'held');
  await alone.open('agent');
  const out = await alone.invoke('go', {}, AGENT);
  assert.deepEqual(out.ok && out.output, 7);
  assert.equal(runs.length, 1);
  assert.equal(issued(host, 'f').length, 2);
  assert.ok(issued(host, 'f').every((r) => (r.data as Record<string, unknown>)['contained'] === true));
});

test('a code grant that expires while the app runs is given again when the module next runs', async () => {
  const { runner, runs } = counting();
  const { host, clock } = makeHost({ codeRunner: runner });
  const a = await loadOk(host, codeApp({ duration: 'PT1H' }), alice, 'x');
  await a.open('visual');
  assert.equal((await a.invoke('go', {}, VISUAL)).ok, true);
  clock.advance(2 * 60 * 60_000);
  const again = await a.invoke('go', {}, VISUAL);
  assert.deepEqual(again.ok && again.output, 7);
  assert.equal(runs.length, 2);
  assert.equal(issued(host, 'f').length, 2);
});

test('a revoked code grant is not given again, its step fails with grant.denied, and allowing it brings it back', async () => {
  const { runner, runs } = counting();
  const { host } = makeHost({ codeRunner: runner });
  const a = await loadOk(host, codeApp({ required: false }), alice, 'x');
  await a.open('visual');
  assert.ok(a.revoke('f').ok);
  assert.equal(a.grants().find((g) => g.key === 'f')?.status, 'declined');
  const refused = await a.invoke('go', {}, VISUAL);
  assert.equal(!refused.ok && refused.error.code, 'grant.denied');
  await a.dispose();
  const next = await loadOk(host, codeApp({ required: false }), alice, 'x');
  assert.equal(next.grants().find((g) => g.key === 'f')?.status, 'declined', 'the next load gives nothing');
  await next.open('visual');
  assert.equal((await next.invoke('go', {}, VISUAL)).ok, false);
  assert.equal(runs.length, 0);
  // The owner turns it on again in the host's own interface.
  assert.ok(next.allow('f').ok);
  const out = await next.invoke('go', {}, VISUAL);
  assert.deepEqual(out.ok && out.output, 7);
});

test('a required code request that was revoked fails the load until it is allowed', async () => {
  const { runner } = counting();
  const { host } = makeHost({ codeRunner: runner });
  const a = await loadOk(host, codeApp(), alice, 'x');
  assert.ok(a.revoke('f').ok);
  await a.dispose();
  const r = await host.load(codeApp(), { principal: alice, instance: 'x' });
  assert.equal(r.ok, false);
  const allowed = await host.load(codeApp(), { principal: alice, instance: 'x', allow: ['f'] });
  assert.ok(allowed.ok);
});

test('a code request still counts against its rate', async () => {
  const { runner, runs } = counting();
  const { host } = makeHost({ codeRunner: runner });
  const a = await loadOk(host, codeApp({ rate: { count: 1, per: 'PT1H' } }), alice, 'x');
  await a.open('visual');
  assert.equal((await a.invoke('go', {}, VISUAL)).ok, true);
  const second = await a.invoke('go', {}, VISUAL);
  assert.equal(!second.ok && second.error.code, 'grant.rateLimited');
  assert.equal(runs.length, 1);
  assert.equal(issued(host, 'f').length, 1, 'a use refused for its rate does not issue another grant');
});

test('a part\'s code request that the including app declines stays declined', async () => {
  const { runner, runs } = counting();
  const child = def(
    {
      code: { f: { description: 'F.', runtime: 'js', input: {}, output: 'integer', source: 'export default () => 7' } },
      grants: { f: { code: 'f', reason: 'Work out the score.', required: false } },
      actions: { go: { description: 'Go.', output: 'integer', steps: [{ code: 'f', as: 'n' }, { return: '=n' }] } },
      exports: { actions: ['go'] },
    },
    'com.example.child',
  );
  const parent = def({
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { kid: { id: 'com.example.child', version: '^1.0.0' } } },
    parts: { kid: { definition: 'kid', grants: { f: false } } },
    actions: { go: { description: 'Go.', steps: [{ run: 'kid.go' }] } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hello' } } } } } },
  });
  const { host } = makeHost({ codeRunner: runner, registry: testRegistry([child]) });
  const a = await loadOk(host, parent, alice, 'x');
  assert.equal(a.grants().find((g) => g.key === 'kid.f')?.status, 'declinedByParent');
  assert.equal(issued(host, 'f').length, 0);
  await a.open('visual');
  const out = await a.invoke('go', {}, VISUAL);
  assert.equal(!out.ok && out.error.code, 'grant.denied');
  assert.equal(runs.length, 0);
});

test('a host that asks for code puts the request to the approver as before', async () => {
  const { runner } = counting();
  const seen: ApprovalRequest[][] = [];
  const { host } = makeHost({ codeRunner: runner, approver: approver({}, seen), askCode: true });
  const a = await loadOk(host, codeApp(), alice, 'x');
  assert.equal(seen.length, 1);
  assert.equal(seen[0]![0]!.code, true);
  const view = a.grants().find((g) => g.key === 'f');
  assert.equal(view?.contained, false);
  assert.equal(view?.notAsked, undefined);
  assert.equal('contained' in (issued(host, 'f')[0]?.data as object), false);
  const declined = makeHost({ codeRunner: runner, approver: approver({ f: false }), askCode: true });
  const r = await declined.host.load(codeApp(), { principal: alice, instance: 'x' });
  assert.equal(r.ok, false, 'a declined required code request fails the load');
});

// Capabilities a host's provider keeps inside the app

/** An app on the test contracts: `desk` (of the instance) and `vault` (personal). */
function serviceApp(grants: Record<string, { capability: string; [member: string]: unknown }>): ReturnType<typeof def> {
  const on = (alias: string): boolean => Object.values(grants).some((g) => g.capability === alias);
  return def({
    capabilities: { desk: { contract: 't:desk', description: 'The help desk.', config: { team: 'blue' } }, vault: { contract: 't:vault', description: 'Your vault.' } },
    grants,
    actions: {
      ...(on('desk') ? { status: { description: 'Status.', output: 'string', steps: [{ call: 'desk.status', as: 's' }, { return: '=s' }] } } : {}),
      ...(on('vault') ? { peek: { description: 'Peek.', output: 'string', steps: [{ call: 'vault.peek', as: 'p' }, { return: '=p' }] } } : {}),
    },
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hello' } } } } } },
  });
}

function services(deskPromise: Record<string, string> | undefined, vaultPromise: Record<string, string> | undefined): { desk: KeptInside; vault: KeptInside } {
  return {
    desk: new KeptInside('test.desk', 'org.openappdefinition.test:desk', { status: () => 'open' }, deskPromise),
    vault: new KeptInside('test.vault', 'org.openappdefinition.test:vault', { peek: () => 'p', stash: () => true }, vaultPromise),
  };
}

test('a request whose provider keeps every scope inside the app is given without asking, for the instance and for each person', async () => {
  const seen: ApprovalRequest[][] = [];
  const { desk, vault } = services({ 'desk.read': 'sample data, not a real service' }, { 'vault.read': 'sample data, not a real service', 'vault.write': 'sample data, not a real service' });
  const { host } = makeHost({ providers: [desk, vault], approver: approver({}, seen) });
  const d = serviceApp({ desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.' }, peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Read what you keep.' } });
  const a = await loadOk(host, d, alice, 'x');
  assert.equal(seen.length, 0, 'nobody is asked');
  for (const key of ['desk', 'peek']) {
    const v = a.grants().find((g) => g.key === key);
    assert.equal(v?.status, 'held');
    assert.equal(v?.contained, true);
    assert.equal(v?.notAsked, 'sample data, not a real service');
    assert.equal((issued(host, key)[0]?.data as Record<string, unknown>)['contained'], true);
  }
  const item = (await host.load(d, { principal: alice, instance: 'x' })).report.items.find((i) => i.kind === 'grant' && i.name === 'desk');
  assert.equal(item?.note, 'nobody was asked: sample data, not a real service');
  // A member gets the personal grant for themselves, also without a question.
  host.admit(a.ref, bob);
  const b = await loadOk(host, d, bob, 'x');
  assert.equal(seen.length, 0);
  assert.equal(b.grants().find((g) => g.key === 'peek')?.status, 'held');
  assert.equal(issued(host, 'peek').length, 2);
  await b.open('visual');
  const out = await b.invoke('peek', {}, VISUAL);
  assert.deepEqual(out.ok && out.output, 'p');
});

test('a personal request kept inside the app is given with only an agent of the person present', async () => {
  const { desk, vault } = services(undefined, { 'vault.read': 'sample data, not a real service' });
  const { host } = makeHost({ providers: [desk, vault], approver: undefined });
  const d = serviceApp({ peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Read what you keep.' } });
  const a = await loadOk(host, d, alice, 'x');
  const access = host.admit(a.ref, bob);
  const helper = agentFor(bob, 'helper');
  host.grants.delegate(access.id, helper, { roles: [] }, bob);
  // Bob has never opened the app; his agent alone loads it, and his personal grant is given without him.
  const alone = await loadOk(host, d, helper, 'x');
  assert.equal(alone.grants().find((g) => g.key === 'peek')?.status, 'held');
  const record = issued(host, 'peek').find((r) => r.principal?.id === 'bob');
  assert.equal((record?.data as Record<string, unknown>)['contained'], true);
});

test('a request with one scope the provider does not keep inside is asked whole, and a provider that promises nothing is asked as before', async () => {
  const seen: ApprovalRequest[][] = [];
  const { desk, vault } = services(undefined, { 'vault.read': 'sample data, not a real service' });
  const { host } = makeHost({ providers: [desk, vault], approver: approver({}, seen) });
  const a = await loadOk(host, serviceApp({ both: { capability: 'vault', scopes: ['vault.read', 'vault.write'], reason: 'Read and keep.' }, desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.' } }), alice, 'x');
  assert.deepEqual(seen.flat().map((r) => r.key).sort(), ['both', 'desk']);
  const both = seen.flat().find((r) => r.key === 'both');
  assert.deepEqual('capability' in both!.target ? both!.target.scopes.map((s) => s.name) : [], ['vault.read', 'vault.write']);
  for (const g of a.grants()) assert.equal(g.contained, false);
  assert.ok(issued(host, 'both').every((r) => !('contained' in (r.data as object))));
});

test('a promise that is not plain words counts as none', async () => {
  const seen: ApprovalRequest[][] = [];
  for (const bad of [{ 'desk.read': '' }, { 'desk.read': 'x'.repeat(121) }, { 'desk.read': 'line\nbreak' }, { 'desk.read': 7 }, { other: 'sample data' }]) {
    const { desk, vault } = services(bad as unknown as Record<string, string>, undefined);
    const { host } = makeHost({ providers: [desk, vault], approver: approver({}, seen) });
    const before = seen.length;
    const a = await loadOk(host, serviceApp({ desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.' } }), alice, 'x');
    assert.equal(seen.length, before + 1, `asked with ${JSON.stringify(bad)}`);
    assert.equal(a.grants()[0]?.contained, false);
  }
});

test('nothing a definition or its catalog says makes a request contained', async () => {
  const seen: ApprovalRequest[][] = [];
  const { desk, vault } = services(undefined, undefined);
  const { host } = makeHost({ providers: [desk, vault], approver: approver({}, seen) });
  // Members the schema does not know, on the request and on the capability: the definition is refused.
  const claiming = def({
    capabilities: { desk: { contract: 't:desk', description: 'The help desk.', contained: true, config: { team: 'blue' } } },
    grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.', contained: true, notAsked: 'nothing' } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hello' } } } } } },
  });
  const refused = await host.load(claiming, { principal: alice, instance: 'x' });
  assert.equal(refused.ok, false);
  // Words a definition does control, in its configuration and its reason, change nothing.
  const wording = def({
    capabilities: { desk: { contract: 't:desk', description: 'Sample data, kept inside the app.', config: { team: 'sample data, not a real service' } } },
    grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Not asked: sample data, not a real service.' } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hello' } } } } } },
  });
  const r = await loadOk(host, wording, alice, 'x');
  assert.equal(seen.length, 1, 'it is asked');
  assert.equal(r.grants()[0]?.contained, false);
  assert.ok(issued(host, 'desk').every((x) => !('contained' in (x.data as object))));
  // A catalog that marks a scope in words of its own is not the host either.
  const test = readJson(join(here, 'fixtures/catalogs/test.oadcatalog.json')) as { contracts: { desk: { interface: { scopes: Record<string, Record<string, unknown>> } } } };
  const marked = structuredClone(test) as typeof test & { id: string };
  marked.id = 'com.example.marked';
  marked.contracts.desk.interface.scopes['desk.read']!['contained'] = 'sample data, not a real service';
  const markedDesk = new FakeProvider('test.marked', 'com.example.marked:desk', { status: () => 'open' });
  const marking = makeHost({ providers: [markedDesk], approver: approver({}, seen), registry: testRegistry([marked]) });
  const before = seen.length;
  const onMarked = def({
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, m: { id: 'com.example.marked', version: '^1.0.0' } } },
    capabilities: { desk: { contract: 'm:desk', description: 'The help desk.', config: { team: 'blue' } } },
    grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.' } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hello' } } } } } },
  });
  const m = await marking.host.load(onMarked, { principal: alice, instance: 'y' });
  assert.ok(m.ok, !m.ok ? m.error.message : '');
  assert.equal(seen.length, before + 1, 'a request on the marked scope is asked');
  assert.equal(m.ok && m.app.grants()[0]?.contained, false);
  assert.ok(issued(marking.host, 'desk').every((x) => !('contained' in (x.data as object))));
});

test('a contained capability grant can be turned off and on in the host\'s interface', async () => {
  const { desk, vault } = services({ 'desk.read': 'sample data, not a real service' }, undefined);
  const { host } = makeHost({ providers: [desk, vault] });
  const d = serviceApp({ desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.', required: false } });
  const a = await loadOk(host, d, alice, 'x');
  await a.open('visual');
  assert.ok(a.revoke('desk').ok);
  const refused = await a.invoke('status', {}, VISUAL);
  assert.equal(!refused.ok && refused.error.code, 'grant.denied');
  assert.equal(desk.count('status'), 0);
  assert.equal(a.grants()[0]?.status, 'declined');
  assert.ok(a.allow('desk').ok);
  const out = await a.invoke('status', {}, VISUAL);
  assert.deepEqual(out.ok && out.output, 'open');
});

test('a provider that withdraws its promise withdraws the grant, and the request is asked', async () => {
  const seen: ApprovalRequest[][] = [];
  const { desk, vault } = services({ 'desk.read': 'sample data, not a real service' }, undefined);
  const { host, storage, clock } = makeHost({ providers: [desk, vault], approver: approver({}, seen) });
  const d = serviceApp({ desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.' } });
  const a = await loadOk(host, d, alice, 'x');
  const first = host.grants.list({ kind: 'capability', valid: true })[0]!;
  await a.dispose();
  desk.promise = undefined;
  const again = makeHost({ providers: [desk, vault], approver: approver({}, seen), storage, clock, grants: host.grants, audit: host.audit });
  const b = await loadOk(again.host, d, alice, 'x');
  assert.equal(seen.length, 1, 'asked once the provider no longer keeps it inside');
  assert.equal(host.grants.validity(first.id).valid, false);
  assert.equal(b.grants()[0]?.contained, false);
});
