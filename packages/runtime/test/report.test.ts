/**
 * The resolution report (core section 14): every kind of item and its
 * status, a catalog the host cannot find, `meta.derivedFrom`, the report as
 * it stands now on the session handle and who reads how much of it, what a
 * failed load says of required requests that stand declined, and what an
 * approval request says of what changed and where data goes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestSync } from '@openappdefinition/core';
import { CORE, FakeProvider, TEST, agentFor, alice, approver, bob, def, loadOk, makeHost, openSession, testRegistry } from './helpers.ts';
import type { ApprovalRequest, ReportItem } from '../src/index.ts';

const GONE = { id: 'com.example.gone', version: '^1.0.0' };
const MINUTE = 60_000;

function item(items: readonly ReportItem[], kind: string, name: string): ReportItem | undefined {
  return items.find((i) => i.kind === kind && i.name === name);
}

test('a catalog the host cannot find does not fail the load: its controls fall back, its capabilities are missing, its types are any and degraded', async () => {
  const lookup = new FakeProvider('com.example.lookup', 'org.openappdefinition.test:lookup', { get: () => 'v' });
  const { host } = makeHost({ providers: [lookup] });
  const d = def({
    uses: { catalogs: { core: CORE, t: TEST, gone: GONE } },
    capabilities: {
      fancy: { contract: 'gone:fancy', description: 'Fancy.', required: false },
      lookup: { contract: 't:lookup', description: 'Lookup.' },
    },
    grants: { look: { capability: 'lookup', scopes: ['lookup.read'], reason: 'Look.' } },
    types: { Wrapped: { type: 'object', properties: { inner: { $ref: 'gone:Money' } } } },
    state: {
      m: { type: 'gone:Money', scope: 'shared', initial: { a: 1 } },
      l: { type: 'gone:Money[]', scope: 'shared', initial: [] },
      w: { type: 'Wrapped?', scope: 'shared', initial: null },
    },
    actions: { put: { description: 'P.', input: { v: { type: 'gone:Money', description: 'V.' } }, steps: [{ set: 'state.m', to: '=input.v' }, { append: 'state.l', value: '=input.v' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: { home: { body: { control: 'core:stack', children: [{ control: 'gone:chart', props: {}, fallback: { control: 'core:text', props: { value: 'x' } } }, { control: 'gone:gauge', props: {} }] } } },
      },
    },
  });
  const r = await host.load(d, { principal: alice, instance: 'one' });
  assert.ok(r.ok, !r.ok ? `${r.error.message} ${JSON.stringify(r.diagnostics)}` : '');
  const items = r.report.items;
  assert.equal(item(items, 'catalog', 'gone')?.status, 'missing');
  assert.equal(item(items, 'catalog', 't')?.status, 'satisfied');
  // Controls of the missing catalog resolve to their fallbacks, or to a placeholder.
  const chart = items.find((i) => i.kind === 'control' && i.name === 'gone:chart');
  assert.equal(chart?.status, 'degraded');
  assert.equal((chart?.detail as { use: string }).use, 'fallback');
  const gauge = items.find((i) => i.kind === 'control' && i.name === 'gone:gauge');
  assert.equal(gauge?.status, 'missing');
  assert.equal((gauge?.detail as { use: string }).use, 'placeholder');
  // Its capability is missing; an optional one does not fail the load and is unavailable.
  assert.equal(item(items, 'capability', 'fancy')?.status, 'missing');
  assert.equal(r.app.evaluate('=capabilities.fancy.available'), false);
  assert.equal(item(items, 'capability', 'lookup')?.status, 'satisfied');
  // Each type through it is reported once, degraded, and taken as any type at run time.
  const types = items.filter((i) => i.kind === 'type');
  assert.deepEqual(types.map((i) => [i.name, i.status]), [['gone:Money', 'degraded']]);
  assert.match(types[0]!.pointer ?? '', /^\/types\/Wrapped\/properties\/inner\/\$ref$|^\/state\/m\/type$/);
  const put = await r.app.invoke('put', { v: 'anything at all' }, { surface: null });
  assert.ok(put.ok, !put.ok ? put.error.message : '');
  assert.deepEqual(r.app.snapshot().state['l'], ['anything at all']);

  // A required capability of a missing catalog fails the load.
  const required = def({ uses: { catalogs: { core: CORE, gone: GONE } }, capabilities: { fancy: { contract: 'gone:fancy', description: 'Fancy.' } } });
  const failed = await host.load(required, { principal: alice, instance: 'two' });
  assert.equal(failed.ok, false);
  assert.equal(!failed.ok && item(failed.report.items, 'capability', 'fancy')?.status, 'missing');
});

test('meta.derivedFrom with a digest is verified when the host holds the definition it names, fails the load on a mismatch, and is reported unverified otherwise', async () => {
  const origin = def({ state: { n: { type: 'integer', scope: 'shared', initial: 0 } } }, 'com.example.origin');
  const fork = (digest: string | undefined, version = '1.0.0') => {
    const d = def({ state: { n: { type: 'integer', scope: 'shared', initial: 0 } } }, 'com.example.fork') as unknown as { meta: Record<string, unknown> };
    d.meta = { ...d.meta, derivedFrom: { id: 'com.example.origin', version, ...(digest === undefined ? {} : { digest }) } };
    return d;
  };
  const { host } = makeHost({ registry: testRegistry([origin]) });
  const good = await host.load(fork(digestSync(origin)), { principal: alice, instance: 'a' });
  assert.ok(good.ok);
  const verified = good.ok ? item(good.report.items, 'origin', 'com.example.origin') : undefined;
  assert.equal(verified?.status, 'satisfied');
  assert.equal((verified?.detail as { verified: boolean }).verified, true);

  const wrong = await host.load(fork('sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), { principal: alice, instance: 'b' });
  assert.equal(wrong.ok, false);
  assert.equal(!wrong.ok && wrong.error.code, 'resolution.failed');
  assert.equal(!wrong.ok && item(wrong.report.items, 'origin', 'com.example.origin')?.status, 'missing');
  assert.equal(host.audit.query({ kind: 'lifecycle' }).filter((x) => (x.data as { event?: string }).event === 'install' && x.app?.instance === 'b').length, 0, 'nothing was installed');

  const elsewhere = await host.load(fork(digestSync(origin), '9.0.0'), { principal: alice, instance: 'c' });
  assert.ok(elsewhere.ok);
  const unverified = elsewhere.ok ? item(elsewhere.report.items, 'origin', 'com.example.origin') : undefined;
  assert.equal(unverified?.status, 'degraded');
  assert.match(unverified?.note ?? '', /unverified/);
  assert.equal((unverified?.detail as { verified: boolean }).verified, false);

  // Without a digest there is nothing to verify, and nothing to report.
  const plain = await host.load(fork(undefined), { principal: alice, instance: 'd' });
  assert.ok(plain.ok && item(plain.report.items, 'origin', 'com.example.origin') === undefined);
});

function bankDef() {
  return def({
    capabilities: {
      bank: { contract: 't:bank', description: 'Bank.' },
      vault: { contract: 't:vault', description: 'Vault.' },
      files: { contract: 'core:files', description: 'Files.' },
    },
    grants: {
      read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.', required: false },
      peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Peek.', required: false },
      pick: { capability: 'files', scopes: ['files.pick'], reason: 'Pick a file.' },
    },
    actions: { list: { description: 'L.', steps: [{ call: 'bank.listTransactions' }] } },
    surfaces: { agent: { tools: { include: ['list'] } }, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });
}

test('the report as it stands now follows the grants, and each principal reads as much of it as the text allows', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const vault = new FakeProvider('com.example.vault', 'org.openappdefinition.test:vault', { peek: () => 'x' });
  const files = new FakeProvider('com.example.files', 'org.openappdefinition.core:files', {}, '0.2.0');
  const { host } = makeHost({ providers: [bank, vault, files], approver: approver({}) });
  const a = await loadOk(host, bankDef(), alice, 'now');
  const read = () => item(a.currentReport().items, 'grant', 'read');
  assert.equal(read()?.status, 'missing');
  assert.equal(read()?.note, 'not asked yet');
  // A request given by use is satisfied, and the report says nobody was asked.
  assert.equal(item(a.currentReport().items, 'grant', 'pick')?.status, 'satisfied');
  assert.equal(item(a.currentReport().items, 'grant', 'pick')?.note, 'given by use; nobody was asked');
  assert.ok(a.allow('read').ok);
  assert.equal(read()?.status, 'satisfied');
  assert.equal(typeof (read()?.detail as { grant?: unknown }).grant, 'string', 'the owner sees which grant answers the instance request');
  assert.equal(item(a.report.items, 'grant', 'read')?.status, 'missing', 'the report of the load stays as it was');
  assert.ok(a.revoke('read').ok);
  assert.equal(read()?.note, 'declined');

  // A member: the instance's requests and their own personal ones, without the ids of grants they do not answer for.
  assert.ok(a.allow('read').ok);
  const b = await openSession(host, a, bob);
  const bobsRead = item(b.currentReport().items, 'grant', 'read');
  assert.equal(bobsRead?.status, 'satisfied');
  assert.equal((bobsRead?.detail as { grant?: unknown }).grant, undefined);
  assert.equal(item(b.currentReport().items, 'grant', 'peek')?.note, 'not asked yet');
  assert.ok(b.allow('peek').ok);
  assert.equal(item(b.currentReport().items, 'grant', 'peek')?.status, 'satisfied', 'Bob answered his own');
  assert.equal(item(a.currentReport().items, 'grant', 'peek')?.status, 'missing', "Bob's personal answer is not Alice's");
  assert.equal(item(b.currentReport().items, 'grant', 'access')?.note, 'holds access to this app instance');

  // An agent without full access reads names and statuses; with full access, everything. Bob's access lists every action
  // of the app (`list`), and an agent he gives that list to does not hold full access: a list never says every action.
  const helper = agentFor(bob);
  const ag = await openSession(host, a, helper, { via: b, admit: { actions: ['list'] } });
  const reduced = ag.currentReport().items;
  assert.ok(reduced.length > 0);
  assert.ok(reduced.every((i) => Object.keys(i).sort().join() === 'kind,name,status'), JSON.stringify(reduced[0]));
  assert.equal(item(reduced, 'grant', 'peek')?.status, 'satisfied', "the agent reads its person's personal grants");
  const full = await openSession(host, a, agentFor(alice, 'agent-2'), { via: a });
  assert.ok(full.currentReport().items.some((i) => i.note !== undefined));
  // Bob holds the default member access, which is full access; an agent he delegates all of it to holds full access too.
  const whole = await openSession(host, a, agentFor(bob, 'agent-3'), { via: b });
  assert.ok(whole.currentReport().items.some((i) => i.note !== undefined));

  // A session that ended reads nothing.
  await b.dispose();
  assert.deepEqual(b.currentReport(), { ok: false, items: [] });
});

test('a failed load names the required requests that stand declined to the person who answers them, and only that something was declined to anyone else', async () => {
  const vault = new FakeProvider('com.example.vault', 'org.openappdefinition.test:vault', { peek: () => 'x' });
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const asked: ApprovalRequest[][] = [];
  const decisions: Record<string, false> = {};
  const { host } = makeHost({ providers: [vault, bank], approver: approver(decisions, asked) });
  const d = def({
    capabilities: { vault: { contract: 't:vault', description: 'Vault.' }, bank: { contract: 't:bank', description: 'Bank.' } },
    grants: { peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Peek.' }, read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
  });
  const a = await loadOk(host, d, alice, 'dec');
  host.admit(a.ref, bob);
  // Bob declines his own personal request: he is told which, as it was asked, and how to come back.
  decisions['peek'] = false;
  const first = await host.load(d, { principal: bob, instance: 'dec' });
  assert.equal(first.ok, false);
  assert.ok(!first.ok && first.declined !== undefined);
  if (!first.ok) {
    assert.deepEqual(first.declined!.requests.map((q) => [q.key, q.askedOf.id, q.personal]), [['peek', 'bob', true]]);
    assert.equal(first.declined!.others, false);
    assert.match(first.error.message, /peek was declined/);
  }
  delete decisions['peek'];
  // The owner revokes the instance's request: Bob's own decline is named, the owner's only said to exist.
  assert.ok(a.revoke('read').ok);
  const second = await host.load(d, { principal: bob, instance: 'dec' });
  assert.ok(!second.ok);
  if (!second.ok) {
    assert.deepEqual(second.declined?.requests.map((q) => q.key), ['peek']);
    assert.equal(second.declined?.others, true);
    assert.doesNotMatch(JSON.stringify(second.declined), /"read"/);
  }
  // The way back: the person allows their own; the owner's stays declined.
  const third = await host.load(d, { principal: bob, instance: 'dec', allow: ['peek'] });
  assert.ok(!third.ok);
  if (!third.ok) {
    assert.deepEqual(third.declined, { requests: [], others: true });
    assert.equal(third.error.message, 'something this app needs was declined by the person who answers for it');
  }
  // The owner is named the instance's request.
  await a.dispose();
  const owners = await host.load(d, { principal: alice, instance: 'dec' });
  assert.ok(!owners.ok && owners.declined?.requests.length === 1 && owners.declined.requests[0]!.key === 'read' && owners.declined.others === false);
  // An agent never changes a decline: nothing is named to it.
  const back = await host.load(d, { principal: alice, instance: 'dec', allow: ['read'] });
  assert.ok(back.ok);
  if (back.ok) {
    assert.ok(back.app.delegate(agentFor(alice)).ok);
    assert.ok(back.app.revoke('read').ok);
    const agent = await host.load(d, { principal: agentFor(alice), instance: 'dec' });
    assert.ok(!agent.ok);
    assert.deepEqual(!agent.ok && agent.declined, { requests: [], others: true });
  }
});

test('an approval request says what changed since the answer it replaces, and where an egress capability sends data', async () => {
  const http = new FakeProvider('com.example.http', 'org.openappdefinition.core:http', { get: () => ({}) }, '0.2.0');
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const asked: ApprovalRequest[][] = [];
  const { host, clock } = makeHost({ providers: [http, bank], approver: approver({}, asked) });
  const d = def({
    capabilities: { cdn: { contract: 'core:http', description: 'Images.', config: { origin: 'https://img.example.com' } }, bank: { contract: 't:bank', description: 'Bank.' } },
    grants: {
      images: { capability: 'cdn', scopes: ['http.read'], reason: 'Show images.' },
      read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.', duration: 'PT1H', required: false },
    },
  });
  const a = await loadOk(host, d, alice, 'eg');
  const images = asked.flat().find((r) => r.key === 'images');
  assert.equal(images?.origin, 'https://img.example.com', 'the configured origin, a fact of the binding');
  assert.equal(images?.traits.egress, true);
  assert.equal(images?.changes, undefined, 'a first request replaces nothing');
  const view = a.grants().find((g) => g.key === 'read');
  assert.equal(view?.request?.origin, undefined, 'only an egress capability has an origin');
  await a.ask(['read']);
  await a.settled();
  assert.equal(a.grants().find((g) => g.key === 'read')?.status, 'held');
  // The grant runs out: the request is asked as replacing it, because it expired.
  clock.advance(61 * MINUTE);
  const again = a.grants().find((g) => g.key === 'read')?.request;
  assert.equal(again?.replaces, true);
  assert.deepEqual(again?.changes, ['expired']);
});

test('the people of an instance: the owner reads everyone admitted, a member the owner and themselves, an agent what its person would and only with full access', async () => {
  const { host, clock } = makeHost();
  const d = def({ roles: { editor: { description: 'Edits.' } }, actions: { noop: { description: 'N.', steps: [] } } });
  const a = await loadOk(host, d, alice, 'ppl');
  clock.advance(MINUTE);
  const b = await openSession(host, a, bob, { admit: { roles: ['editor'] } });
  clock.advance(MINUTE);
  const carol = { id: 'carol', kind: 'person' as const, name: 'Carol', roles: [], onBehalfOf: null };
  const c = await openSession(host, a, carol);
  const page = a.people();
  assert.deepEqual(page.people.map((p) => [p.id, p.name, p.owner, p.roles]), [['alice', 'Alice', true, ['editor']], ['bob', 'Bob', false, ['editor']], ['carol', 'Carol', false, []]]);
  assert.ok(page.people[0]!.since < page.people[1]!.since && page.people[1]!.since < page.people[2]!.since);
  assert.equal(page.next, null);
  // Paged and bounded.
  const one = a.people({ limit: 1 });
  assert.deepEqual(one.people.map((p) => p.id), ['alice']);
  const two = a.people({ after: one.next!, limit: 1 });
  assert.deepEqual(two.people.map((p) => p.id), ['bob']);
  assert.deepEqual(a.people({ after: two.next!, limit: 1 }), { people: [a.people().people[2]!], next: null });
  assert.equal(a.people({ limit: 100_000 }).people.length, 3);
  // A member reads the owner's entry and their own.
  assert.deepEqual(b.people().people.map((p) => p.id), ['alice', 'bob']);
  assert.deepEqual(c.people().people.map((p) => p.id), ['alice', 'carol']);
  // An agent without full access reads nothing; with full access, what its person would.
  // `noop` is every action the app has, but an access that lists actions is never full access.
  const limited = await openSession(host, a, agentFor(bob), { via: b, admit: { actions: ['noop'] } });
  assert.deepEqual(limited.people(), { people: [], next: null });
  const ownersAgent = await openSession(host, a, agentFor(alice, 'agent-2'), { via: a });
  assert.deepEqual(ownersAgent.people().people.map((p) => p.id), ['alice', 'bob', 'carol']);
  // An agent Bob delegated all of his default access to holds full access, and reads what Bob would.
  const bobsAgent = await openSession(host, a, agentFor(bob, 'agent-3'), { via: b });
  assert.deepEqual(bobsAgent.people().people.map((p) => p.id), ['alice', 'bob']);
  // A member whose access the host gave as a list naming every action does not hold full access: their agent reads nothing.
  const dave = { id: 'dave', kind: 'person' as const, name: 'Dave', roles: [], onBehalfOf: null };
  const dv = await openSession(host, a, dave, { admit: { actions: ['noop'] } });
  const davesAgent = await openSession(host, a, agentFor(dave, 'agent-4'), { via: dv });
  assert.deepEqual(davesAgent.people(), { people: [], next: null });
  // Someone dismissed leaves the list; a session that ended reads nothing.
  host.dismiss(a.ref, carol);
  host.dismiss(a.ref, dave);
  assert.deepEqual(a.people().people.map((p) => p.id), ['alice', 'bob']);
  assert.deepEqual(c.people(), { people: [], next: null });
});

test('an approval request carries the host\'s name for the provider beside its id, when it gives one that is plain text of at most 80 characters', async () => {
  // A name that is not a string is given as a host written in plain JavaScript might give it.
  const named = (id: string, name: unknown): FakeProvider => Object.assign(new FakeProvider(id, 'org.openappdefinition.test:lookup', { get: () => 'v' }), name === undefined ? {} : { name }) as FakeProvider;
  const providerOf = async (name: unknown): Promise<ApprovalRequest['provider']> => {
    const asked: ApprovalRequest[][] = [];
    const { host } = makeHost({ providers: [named('org.example.providers.bank', name)], approver: approver({}, asked) });
    await loadOk(host, def({ capabilities: { kv: { contract: 't:lookup', description: 'Store.' } }, grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } } }), alice, 'n');
    const request = asked.flat().find((r) => r.name === 'kv');
    assert.ok(request !== undefined);
    return request.provider;
  };
  assert.deepEqual(await providerOf('  Example Bank '), { id: 'org.example.providers.bank', name: 'Example Bank' });
  assert.deepEqual(await providerOf(undefined), { id: 'org.example.providers.bank' });
  assert.deepEqual(await providerOf('x'.repeat(81)), { id: 'org.example.providers.bank' });
  assert.deepEqual(await providerOf('x'.repeat(80)), { id: 'org.example.providers.bank', name: 'x'.repeat(80) });
  assert.deepEqual(await providerOf(42), { id: 'org.example.providers.bank' });
  assert.deepEqual(await providerOf('   '), { id: 'org.example.providers.bank' });
  assert.deepEqual(await providerOf('Bank\nline'), { id: 'org.example.providers.bank' });
});
