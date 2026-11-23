/**
 * When a grant request is asked (core section 6, "When a request is asked",
 * and section 6.4.2): given by use, required, optional, once, together.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, agentFor, alice, bob, carol, def, loadOk, makeHost, openSession, state, ticks } from './helpers.ts';
import { ManualClock, SeededRandom } from '../src/index.ts';
import type { ApprovalContext, ApprovalRequest, Approver, CodeRunner, Decision, HostConfig } from '../src/index.ts';
import { AuditLog, GrantStore } from '@openappdefinition/grants';
import type { IssuedGrant } from '@openappdefinition/grants';

const VISUAL = { surface: 'visual' } as const;

/** An approver that records every call and answers from a table (default: approve), or never answers. */
class Recorder implements Approver {
  readonly calls: { requests: ApprovalRequest[]; ctx: ApprovalContext }[] = [];
  answers: Record<string, Decision | undefined> = {};
  hang = false;
  async decide(requests: ApprovalRequest[], ctx: ApprovalContext): Promise<Record<string, Decision>> {
    this.calls.push({ requests, ctx });
    if (this.hang) return new Promise(() => {});
    const out: Record<string, Decision> = {};
    for (const r of requests) {
      const a = Object.hasOwn(this.answers, `${ctx.principal.id}/${r.key}`) ? this.answers[`${ctx.principal.id}/${r.key}`] : {};
      if (a !== undefined) out[r.key] = a;
    }
    return out;
  }
  keys(i: number): string[] {
    return this.calls[i]!.requests.map((r) => r.key).sort();
  }
}

function app(extra: { grants?: Record<string, unknown>; capabilities?: Record<string, unknown>; actions?: Record<string, unknown>; state?: Record<string, unknown>; code?: Record<string, unknown> } = {}): ReturnType<typeof def> {
  return def({
    capabilities: {
      vault: { contract: 't:vault', description: 'Your vault.' },
      desk: { contract: 't:desk', description: 'The help desk.', config: { team: 'blue' } },
      ...(extra.capabilities ?? {}),
    },
    grants: {
      peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Read what you keep.' },
      choose: { capability: 'vault', scopes: ['vault.choose'], reason: 'Let you hand things over.' },
      desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.' },
      stash: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep notes for you.', required: false },
      ...(extra.grants ?? {}),
    },
    state: {
      log: { type: 'string[]', initial: [] },
      ...(extra.state ?? {}),
    },
    actions: {
      stashIt: { description: 'Stash.', steps: [{ call: 'vault.stash', with: { value: 'x' } }, { append: 'state.log', value: 'stashed' }] },
      chooseIt: { description: 'Choose.', output: 'string', steps: [{ call: 'vault.choose', as: 'v' }, { return: '=v' }] },
      status: { description: 'Status.', output: 'string', steps: [{ call: 'desk.status', as: 's' }, { return: '=s' }] },
      ...(extra.actions ?? {}),
    },
    ...(extra.code === undefined ? {} : { code: extra.code }),
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hello' } } } } } },
  });
}

function world(config: Partial<HostConfig> = {}): { host: ReturnType<typeof makeHost>['host']; clock: ReturnType<typeof makeHost>['clock']; approver: Recorder; vault: FakeProvider; desk: FakeProvider } {
  const approver = new Recorder();
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { peek: () => 'p', stash: () => true, choose: () => 'chosen' });
  const desk = new FakeProvider('test.desk', 'org.openappdefinition.test:desk', { status: () => 'open' });
  desk.pricing = { model: 'metered', terms: 'One cent a call.' };
  // The test catalog marks `vault.choose` as given by use; this host trusts it to.
  const { host, clock } = makeHost({ providers: [vault, desk], approver, trustedConsent: ['org.openappdefinition.test'], ...config });
  return { host, clock, approver, vault, desk };
}

test('everything asked at one moment goes to the approver together, with what each request needs to be judged', async () => {
  const runner: CodeRunner = { run: async () => 1 };
  const w = world({ codeRunner: runner });
  const d = app({ code: { score: { description: 'Scores.', runtime: 'js', input: {}, output: 'integer', source: 'export default function () { return 1; }' } }, grants: { scoring: { code: 'score', reason: 'Score.' } } });
  const a = await loadOk(w.host, d, alice, 'x');
  assert.equal(w.approver.calls.length, 1);
  // Required requests only; the optional `stash` waits; `choose` is given by use and never asked.
  assert.deepEqual(w.approver.keys(0), ['desk', 'peek', 'scoring']);
  const byKey = Object.fromEntries(w.approver.calls[0]!.requests.map((r) => [r.key, r]));
  assert.deepEqual(byKey['peek']!.askedOf, { id: 'alice', kind: 'person', name: 'Alice' });
  assert.equal(byKey['peek']!.personal, true);
  assert.equal(byKey['desk']!.personal, false);
  assert.equal(byKey['desk']!.required, true);
  assert.equal(byKey['desk']!.replaces, false);
  assert.equal(byKey['peek']!.sensitivity, 'medium');
  assert.deepEqual(byKey['desk']!.traits, { background: false, egress: false });
  assert.deepEqual(byKey['desk']!.provider, { id: 'test.desk', pricing: { model: 'metered', terms: 'One cent a call.' } });
  assert.equal(byKey['scoring']!.code, true);
  assert.equal(byKey['scoring']!.sensitivity, 'high');
  assert.equal(w.approver.calls[0]!.ctx.moment, 'load');
  const views = Object.fromEntries(a.grants().map((g) => [g.key, g.status]));
  assert.deepEqual(views, { peek: 'held', choose: 'held', desk: 'held', stash: 'unanswered', scoring: 'held' });
});

test('a request given by use is issued without asking, recorded so, and once revoked stays declined until the person allows it', async () => {
  const w = world();
  const optionalChoose = (): ReturnType<typeof def> => app({ grants: { choose: { capability: 'vault', scopes: ['vault.choose'], reason: 'Let you hand things over.', required: false } } });
  const a = await loadOk(w.host, optionalChoose(), alice, 'x');
  const issued = w.host.audit.query({ app: a.ref, kind: 'grant.issue' }).filter((r) => (r.data as Record<string, unknown>)['request'] === 'choose');
  assert.equal(issued.length, 1);
  assert.equal((issued[0]!.data as Record<string, unknown>)['byUse'], true);
  assert.ok(!w.approver.calls.some((c) => c.requests.some((r) => r.key === 'choose')));
  const r = await loadOk(w.host, optionalChoose(), alice, 'x');
  assert.ok(r.report.items.some((i) => i.name === 'choose' && i.status === 'satisfied' && /given by use/.test(i.note ?? '')));
  // Revoking leaves it declined: the root says so, and it is not given again by the next load or by use.
  assert.ok(a.revoke('choose').ok);
  assert.deepEqual(a.evaluate('=grants.choose'), { held: false, declined: true });
  await a.dispose();
  await r.dispose();
  const again = await loadOk(w.host, optionalChoose(), alice, 'x');
  assert.deepEqual(again.evaluate('=grants.choose'), { held: false, declined: true });
  await again.open('visual');
  const refused = await again.invoke('chooseIt', {}, VISUAL);
  assert.equal(!refused.ok && refused.error.code, 'grant.denied');
  // The person changes their answer in the host's own interface.
  assert.ok(again.allow('choose').ok);
  const ok = await again.invoke('chooseIt', {}, VISUAL);
  assert.deepEqual(ok.ok && ok.output, 'chosen');
});

test('personal requests are answered by each person for themselves; members are not asked about the instance\'s requests', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  assert.equal(w.approver.calls.length, 2);
  // Bob is asked only his personal request.
  assert.deepEqual(w.approver.keys(1), ['peek']);
  assert.equal(w.approver.calls[1]!.ctx.principal.id, 'bob');
  assert.deepEqual(w.approver.calls[1]!.requests[0]!.askedOf, { id: 'bob', kind: 'person', name: 'Bob' });
  // A member can read the instance's grants.
  const views = Object.fromEntries(b.grants().map((g) => [g.key, g]));
  assert.equal(views['desk']!.status, 'held');
  assert.equal(views['desk']!.answerable, false);
  assert.equal(views['peek']!.answerable, true);
  // Each person's grant covers only what is done on their behalf.
  assert.deepEqual(b.evaluate('=grants.peek'), { held: true, declined: false });
  assert.ok(b.revoke('peek').ok);
  assert.deepEqual(b.evaluate('=grants.peek'), { held: false, declined: true });
  assert.deepEqual(a.evaluate('=grants.peek'), { held: true, declined: false });
  // A member cannot revoke a grant of the instance.
  assert.equal(b.revoke('desk').ok, false);
  assert.deepEqual(a.evaluate('=grants.desk'), { held: true, declined: false });
});

test('a request that is held says when it was allowed, and by whom when that is the session\'s own person or the owner', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const allowedByAlice = w.clock.now();
  w.clock.advance(60_000);
  const b = await openSession(w.host, a, bob);
  const allowedByBob = w.clock.now();
  const agent = await openSession(w.host, a, agentFor(bob, 'aide'), { via: b });
  const view = (s: typeof a, key: string) => s.grants().find((g) => g.key === key)!;
  // The owner sees their own answers as theirs.
  assert.equal(view(a, 'desk').status, 'held');
  assert.deepEqual(view(a, 'desk').allowedBy, { id: 'alice', name: 'Alice', you: true });
  assert.equal(view(a, 'desk').allowedAt, allowedByAlice);
  assert.deepEqual(view(a, 'peek').allowedBy, { id: 'alice', name: 'Alice', you: true });
  // A member sees a request of the instance the owner allowed with the owner named, and their own personal request as theirs.
  assert.deepEqual(view(b, 'desk').allowedBy, { id: 'alice', name: 'Alice', you: false });
  assert.equal(view(b, 'desk').allowedAt, allowedByAlice);
  assert.deepEqual(view(b, 'peek').allowedBy, { id: 'bob', name: 'Bob', you: true });
  assert.equal(view(b, 'peek').allowedAt, allowedByBob);
  // An agent's session is told as its person would be.
  assert.deepEqual(view(agent, 'desk').allowedBy, view(b, 'desk').allowedBy);
  assert.deepEqual(view(agent, 'peek').allowedBy, view(b, 'peek').allowedBy);
  assert.equal(view(agent, 'peek').allowedAt, allowedByBob);
  // A request that is not held says neither.
  assert.equal(view(a, 'stash').status, 'unanswered');
  assert.ok(!('allowedAt' in view(a, 'stash')) && !('allowedBy' in view(a, 'stash')));
  assert.ok(b.revoke('peek').ok);
  assert.equal(view(b, 'peek').status, 'declined');
  assert.ok(!('allowedAt' in view(b, 'peek')) && !('allowedBy' in view(b, 'peek')));
  // Turned off and on again: the moment is the new one.
  w.clock.advance(60_000);
  assert.ok(b.allow('peek').ok);
  assert.equal(view(b, 'peek').status, 'held');
  assert.equal(view(b, 'peek').allowedAt, w.clock.now());
  assert.notEqual(view(b, 'peek').allowedAt, allowedByBob);
  assert.deepEqual(view(b, 'peek').allowedBy, { id: 'bob', name: 'Bob', you: true });
  // The owner's own personal request is not the member's to see: theirs stays as it was.
  assert.equal(view(a, 'peek').allowedAt, allowedByAlice);
});

test('a session is never told of a member who allowed a request other than its own person, nor any person when it acts for no person', async () => {
  // A store that says another member issued every grant of `desk` and `peek`: the session is told when, never who.
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const random = new SeededRandom(5);
  const audit = new AuditLog({ now: () => clock.now(), newId: () => random.uuid() });
  class Elsewhere extends GrantStore {
    override list(filter?: Parameters<GrantStore['list']>[0]): IssuedGrant[] {
      return super.list(filter).map((g) => (g.request === 'desk' || g.request === 'peek' ? { ...g, issuer: { id: 'carol', kind: 'person' } } : g));
    }
  }
  const grants = new Elsewhere({ now: () => clock.now(), newId: () => random.uuid(), audit });
  const w = world({ clock, audit, grants });
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  const c = await openSession(w.host, a, carol);
  for (const s of [a, b]) {
    for (const key of ['desk', 'peek']) {
      const v = s.grants().find((g) => g.key === key)!;
      assert.equal(v.status, 'held');
      assert.equal(typeof v.allowedAt, 'string');
      assert.ok(!('allowedBy' in v), `${s.session.principal.id} is not told who allowed ${key}`);
      assert.ok(!JSON.stringify(v).includes('carol'));
    }
  }
  // Carol is told of her own answer, never of anyone else's.
  assert.deepEqual(c.grants().find((g) => g.key === 'peek')!.allowedBy, { id: 'carol', name: 'Carol', you: true });
  // A request answered by an agent names nobody.
  class ByAgent extends GrantStore {
    override list(filter?: Parameters<GrantStore['list']>[0]): IssuedGrant[] {
      return super.list(filter).map((g) => (g.request === 'desk' ? { ...g, issuer: { id: 'alice', kind: 'agent' } } : g));
    }
  }
  const clock2 = new ManualClock('2026-03-02T09:00:00Z');
  const audit2 = new AuditLog({ now: () => clock2.now(), newId: () => random.uuid() });
  const w2 = world({ clock: clock2, audit: audit2, grants: new ByAgent({ now: () => clock2.now(), newId: () => random.uuid(), audit: audit2 }) });
  const a2 = await loadOk(w2.host, app(), alice, 'x');
  const desk = a2.grants().find((g) => g.key === 'desk')!;
  assert.equal(desk.allowedAt, clock2.now());
  assert.ok(!('allowedBy' in desk));
});

test('a required personal request a person declines fails the load for that person only; a required instance request the owner declined fails it for everyone', async () => {
  const w = world();
  w.approver.answers['bob/peek'] = false;
  const a = await loadOk(w.host, app(), alice, 'x');
  w.host.admit(a.ref, bob);
  w.host.admit(a.ref, carol);
  const b = await w.host.load(app(), { principal: bob, instance: 'x' });
  assert.equal(b.ok, false);
  assert.match(!b.ok ? b.error.message : '', /peek was declined/);
  const failedLoad = w.host.audit.query({ app: a.ref, kind: 'lifecycle' }).filter((r) => r.outcome === 'error');
  assert.ok(failedLoad.length > 0);
  // The decline stands: Bob is not asked again.
  const before = w.approver.calls.length;
  assert.equal((await w.host.load(app(), { principal: bob, instance: 'x' })).ok, false);
  assert.equal(w.approver.calls.length, before);
  // Until he allows it in the host's own interface.
  const allowed = await w.host.load(app(), { principal: bob, instance: 'x', allow: ['peek'] });
  assert.ok(allowed.ok, !allowed.ok ? allowed.error.message : '');
  // Carol is unaffected.
  const c = await w.host.load(app(), { principal: carol, instance: 'x' });
  assert.ok(c.ok);
  // The owner declines the desk: nobody loads.
  assert.ok(a.revoke('desk').ok);
  for (const who of [alice, bob, carol]) {
    const r = await w.host.load(app(), { principal: who, instance: 'x' });
    assert.equal(r.ok, false, who.id);
    if (r.ok) continue;
    // Only the owner, who answers for it, is told which request and how it was asked; the others only that something the app needs was declined.
    if (who === alice) {
      assert.match(r.error.message, /desk was declined/);
      assert.deepEqual(r.declined?.requests.map((q) => q.key), ['desk']);
      assert.equal(r.declined?.others, false);
    } else {
      assert.equal(r.error.message, 'something this app needs was declined by the person who answers for it');
      assert.deepEqual(r.declined, { requests: [], others: true });
    }
  }
});

test('a required request nobody entitled is present to answer fails the load, is declined for that use only, and is asked when the person comes', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const access = w.host.admit(a.ref, bob);
  const helper = agentFor(bob, 'helper');
  // Bob gives his agent access before he ever loads the app himself.
  w.host.grants.delegate(access.id, helper, { roles: [] }, bob);
  const calls = w.approver.calls.length;
  const r = await w.host.load(app(), { principal: helper, instance: 'x' });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error.message : '', /peek is not answered yet/);
  // Nobody was asked on Bob's behalf, and the decline is not remembered.
  assert.equal(w.approver.calls.length, calls);
  const deny = w.host.audit.query({ app: a.ref, kind: 'grant.deny' }).find((x) => (x.data as Record<string, unknown>)['request'] === 'peek');
  assert.equal((deny?.data as Record<string, unknown>)['answered'], false);
  assert.equal(w.host.grants.declined({ app: a.ref, request: 'peek', principal: bob }), null);
  const b = await loadOk(w.host, app(), bob, 'x');
  assert.deepEqual(w.approver.keys(calls), ['peek']);
  assert.deepEqual(b.evaluate('=grants.peek'), { held: true, declined: false });
  // Now his agent loads under his grant.
  const again = await w.host.load(app(), { principal: helper, instance: 'x' });
  assert.ok(again.ok, !again.ok ? again.error.message : '');
  assert.equal(again.ok && again.app.grants().find((g) => g.key === 'peek')?.status, 'held');
});

test('a request put to an approver that gives no decision is declined for that use only and asked again; only an answer of no stands', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  w.host.admit(a.ref, bob);
  // The approver returns nothing for Bob's required personal request.
  w.approver.answers['bob/peek'] = undefined;
  const first = await w.host.load(app(), { principal: bob, instance: 'x' });
  assert.equal(first.ok, false);
  assert.match(!first.ok ? first.error.message : '', /peek received no answer/);
  assert.equal(w.host.grants.declined({ app: a.ref, request: 'peek', principal: bob }), null, 'not remembered as declined');
  const deny = w.host.audit.query({ app: a.ref, kind: 'grant.deny' }).filter((x) => (x.data as Record<string, unknown>)['request'] === 'peek');
  assert.equal((deny.at(-1)?.data as Record<string, unknown>)['answered'], false);
  // No answer in time is the same.
  w.approver.hang = true;
  const pending = w.host.load(app(), { principal: bob, instance: 'x' });
  await ticks();
  w.clock.advance(60_000);
  const second = await pending;
  assert.equal(second.ok, false);
  assert.equal(w.host.grants.declined({ app: a.ref, request: 'peek', principal: bob }), null);
  // Asked again, and answered this time.
  w.approver.hang = false;
  delete w.approver.answers['bob/peek'];
  const calls = w.approver.calls.length;
  const b = await loadOk(w.host, app(), bob, 'x');
  assert.deepEqual(w.approver.keys(calls), ['peek']);
  assert.deepEqual(b.evaluate('=grants.peek'), { held: true, declined: false });
  // An optional request put to the approver with no decision is neither held nor declined, and is put again.
  w.approver.answers['bob/stash'] = undefined;
  const asked = await b.ask(['stash']);
  assert.deepEqual(asked.asked, ['stash']);
  assert.deepEqual(b.evaluate('=grants.stash'), { held: false, declined: false });
  w.approver.answers['bob/stash'] = false;
  await b.ask(['stash']);
  assert.deepEqual(b.evaluate('=grants.stash'), { held: false, declined: true }, 'an answer of no stands');
  const third = await b.ask(['stash']);
  assert.deepEqual(third.asked, [], 'and is not asked again');
});

test('an optional request waits, and is asked when the person\'s own work from an active surface needs it, while the call waits', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  assert.deepEqual(a.evaluate('=grants.stash'), { held: false, declined: false });
  const loads = w.approver.calls.length;
  // Not from an active surface: nobody is asked and the call fails at once.
  const quiet = await a.invoke('stashIt', {});
  assert.equal(!quiet.ok && quiet.error.code, 'grant.denied');
  assert.equal(w.approver.calls.length, loads);
  await a.open('visual');
  const r = await a.invoke('stashIt', {}, VISUAL);
  assert.ok(r.ok, !r.ok ? r.error.message : '');
  assert.equal(w.approver.calls.length, loads + 1);
  const asked = w.approver.calls.at(-1)!;
  assert.equal(asked.ctx.moment, 'call');
  assert.deepEqual(asked.requests.map((q) => q.key), ['stash']);
  assert.deepEqual(state(a)['log'], ['stashed']);
  assert.deepEqual(a.evaluate('=grants.stash'), { held: true, declined: false });
});

test('an agent\'s work never waits for an answer; it fails with grant.denied and asks nobody', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  await b.open('visual');
  const ag = await openSession(w.host, a, agentFor(bob, 'helper'), { via: b });
  const before = w.approver.calls.length;
  const r = await ag.invoke('stashIt', {});
  assert.equal(!r.ok && r.error.code, 'grant.denied');
  assert.equal(w.approver.calls.length, before);
  assert.deepEqual(b.evaluate('=grants.stash'), { held: false, declined: false });
});

test('a call waiting for an answer is bounded: with none in time it fails with grant.denied and the request stays unanswered; reads go on meanwhile', async () => {
  const w = world({ askTimeoutMs: 30_000 });
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  await a.open('visual');
  w.approver.hang = true;
  const pending = a.invoke('stashIt', {}, VISUAL);
  await ticks();
  // Another session reads while the call waits.
  assert.deepEqual(state(b)['log'], []);
  assert.deepEqual(b.read('log'), { ok: true, value: [] });
  w.clock.advance(30_000);
  const r = await pending;
  assert.equal(!r.ok && r.error.code, 'grant.denied');
  assert.deepEqual(a.evaluate('=grants.stash'), { held: false, declined: false });
  // A request declined when asked is never asked again.
  w.approver.hang = false;
  w.approver.answers['alice/stash'] = false;
  const declined = await a.invoke('stashIt', {}, VISUAL);
  assert.equal(declined.ok, false);
  assert.deepEqual(a.evaluate('=grants.stash'), { held: false, declined: true });
  const count = w.approver.calls.length;
  await a.invoke('stashIt', {}, VISUAL);
  assert.equal(w.approver.calls.length, count);
});

test('a host may ask optional requests at load, or when it chooses, all or some', async () => {
  const w = world({ askOptional: 'load' });
  await loadOk(w.host, app(), alice, 'x');
  assert.deepEqual(w.approver.keys(0), ['desk', 'peek', 'stash']);
  const later = world();
  const a = await loadOk(later.host, app({ grants: { extra: { capability: 'desk', scopes: ['desk.read'], reason: 'More desk.', required: false } } }), alice, 'x');
  const r = await a.ask(['stash']);
  assert.deepEqual(r.asked, ['stash']);
  assert.deepEqual(r.held, ['stash']);
  assert.equal(later.approver.calls.at(-1)!.ctx.moment, 'ask');
  const all = await a.ask();
  assert.deepEqual(all.asked, ['extra']);
  // Nothing left to ask: the approver is not called.
  const calls = later.approver.calls.length;
  assert.deepEqual((await a.ask()).asked, []);
  assert.equal(later.approver.calls.length, calls);
});

test('the owner revokes a member\'s personal grant, which leaves it declined for the member', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  assert.ok(a.revoke('peek', { id: 'bob', kind: 'person' }).ok);
  assert.deepEqual(b.evaluate('=grants.peek'), { held: false, declined: true });
  assert.deepEqual(a.evaluate('=grants.peek'), { held: true, declined: false });
  // Carol, a member, cannot revoke Bob's.
  const c = await openSession(w.host, a, carol);
  assert.equal(c.revoke('peek', { id: 'bob', kind: 'person' }).ok, false);
});

test('configuration a definition leaves out is supplied by the host, shown to the approver and in the report; without it the capability is missing', async () => {
  const noTeam = (): ReturnType<typeof def> => app({ capabilities: { desk: { contract: 't:desk', description: 'The help desk.' } } });
  const missing = world();
  const r = await missing.host.load(noTeam(), { principal: alice, instance: 'x' });
  assert.equal(r.ok, false);
  assert.ok(r.report.items.some((i) => i.kind === 'capability' && i.name === 'desk' && i.status === 'missing' && /team/.test(i.note ?? '')));
  const seen: unknown[] = [];
  const w = world({ config: (ctx) => (seen.push(ctx), ctx.field === 'team' ? 'red' : undefined) });
  const ok = await loadOk(w.host, noTeam(), alice, 'x');
  assert.deepEqual(w.desk.connects, [{ team: 'red' }]);
  assert.deepEqual(seen, [{ app: ok.ref, part: [], alias: 'desk', contract: 'org.openappdefinition.test:desk', field: 'team' }]);
  const desk = w.approver.calls[0]!.requests.find((q) => q.key === 'desk')!;
  assert.deepEqual(desk.config, { team: 'red' });
  assert.ok(ok.report.items.some((i) => i.kind === 'capability' && i.name === 'desk' && JSON.stringify(i.detail).includes('red')));
});

test('an interactive operation is asked of the acting principal\'s person, on an active surface of theirs', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  const closed = await b.invoke('chooseIt', {});
  assert.equal(!closed.ok && closed.error.code, 'capability.unavailable');
  await b.open('visual');
  const open = await b.invoke('chooseIt', {}, VISUAL);
  assert.deepEqual(open.ok && open.output, 'chosen');
  // Alice's open surface does not let Bob's agent pick for him.
  await a.open('visual');
  await b.close('visual');
  const ag = await openSession(w.host, a, agentFor(bob, 'helper'), { via: b });
  const viaAgent = await ag.invoke('chooseIt', {});
  assert.equal(!viaAgent.ok && viaAgent.error.code, 'capability.unavailable');
});

test('a changed request is asked again of the owner and says it replaces an earlier answer; the old grant is withdrawn', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  await a.dispose();
  const changed = app({ grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk, now for more.' } } });
  const r = await loadOk(w.host, { ...(changed as object), version: '1.1.0' }, alice, 'x');
  const last = w.approver.calls.at(-1)!;
  assert.equal(last.ctx.moment, 'update');
  const desk = last.requests.find((q) => q.key === 'desk')!;
  assert.equal(desk.replaces, true);
  assert.deepEqual(r.evaluate('=grants.desk'), { held: true, declined: false });
});

test('a grant narrowed to operations covers only those; a code module runs only as the text its grant was issued for', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { get: () => 'v', count: () => 3 });
  const ran: string[] = [];
  const runner: CodeRunner = { run: async (m) => (ran.push(m.source), 1) };
  // The approver narrows the request to one operation.
  const narrowing: Approver = { decide: async (rs) => Object.fromEntries(rs.map((r) => [r.key, r.key === 'counting' ? { operations: ['count'] } : {}])) };
  const { host } = makeHost({ providers: [kv], codeRunner: runner, approver: narrowing });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { counting: { capability: 'kv', scopes: ['lookup.read'], reason: 'Count.' }, scoring: { code: 'score', reason: 'Score.' } },
    code: { score: { description: 'Scores.', runtime: 'js', input: {}, output: 'integer', source: 'export default function () { return 1; }' } },
    actions: {
      get: { description: 'G.', steps: [{ call: 'kv.get', with: { key: 'a' } }] },
      count: { description: 'C.', output: 'integer', steps: [{ call: 'kv.count', as: 'n' }, { return: '=n' }] },
      score: { description: 'S.', output: 'integer', steps: [{ code: 'score', as: 's' }, { return: '=s' }] },
    },
  });
  const app = await loadOk(host, d, alice, 'ops');
  const got = await app.invoke('get', {});
  assert.equal(!got.ok && got.error.code, 'grant.denied');
  const counted = await app.invoke('count', {});
  assert.deepEqual(counted.ok && counted.output, 3);
  assert.deepEqual((await app.invoke('score', {})).ok, true);
  // The text about to run is checked against the grant: other text does not run.
  (app.definition.code as Record<string, { source: string }>)['score']!.source = 'export default function () { return 2; }';
  const changed = await app.invoke('score', {});
  assert.equal(!changed.ok && changed.error.code, 'grant.denied');
  assert.equal(ran.length, 1);
});

test('an agent answers only under authority from the person entitled to answer that very request', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  const bobAgent = agentFor(bob, 'bob-ag');
  const aliceAgent = agentFor(alice, 'alice-ag');
  assert.ok(b.delegate(bobAgent).ok);
  assert.ok(a.delegate(aliceAgent).ok);
  const contract = 'org.openappdefinition.test:desk';
  const fromBob = w.host.grants.grantAuthority(bobAgent, { contract, scopes: ['desk.read'] }, bob);
  const fromAlice = w.host.grants.grantAuthority(aliceAgent, { contract, scopes: ['desk.read'] }, alice);
  // The owner changes the desk request and gives no answer to it now: it is left unanswered.
  w.approver.answers['alice/desk'] = undefined;
  const changed = { ...(app({ grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk, changed.' } } }) as object), version: '2.0.0' };
  assert.equal((await w.host.load(changed, { principal: alice, instance: 'x' })).ok, false);
  // Bob's agent presents Bob's authority: the desk is the owner's to answer, so nobody is asked.
  const calls = w.approver.calls.length;
  const r = await w.host.load(changed, { principal: bobAgent, instance: 'x', authority: [fromBob.id] });
  assert.equal(r.ok, false);
  assert.equal(w.approver.calls.length, calls, 'no question for work nobody entitled started');
  // The mirror: the owner's agent presenting the owner's authority answers it.
  const ok = await w.host.load(changed, { principal: aliceAgent, instance: 'x', authority: [fromAlice.id] });
  assert.ok(ok.ok, !ok.ok ? ok.error.message : '');
  assert.equal(w.approver.calls.at(-1)?.ctx.principal.id, 'alice-ag');
  assert.deepEqual(w.approver.calls.at(-1)?.requests.map((q) => q.key), ['desk']);
});

test('only the person entitled changes a declined answer: an agent presenting authority cannot allow it at load', async () => {
  const w = world();
  const a = await loadOk(w.host, app({ grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Desk.', required: false } } }), alice, 'x');
  assert.ok(a.decline('desk').ok);
  const authority = w.host.grants.grantAuthority(agentFor(alice, 'alice-ag'), { contract: 'org.openappdefinition.test:desk', scopes: ['desk.read'] }, alice);
  assert.ok(a.delegate(agentFor(alice, 'alice-ag')).ok);
  const r = await w.host.load(app({ grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Desk.', required: false } } }), { principal: agentFor(alice, 'alice-ag'), instance: 'x', authority: [authority.id], allow: ['desk'] });
  assert.ok(r.ok);
  assert.deepEqual(a.evaluate('=grants.desk'), { held: false, declined: true });
  // Alice herself can.
  const again = await w.host.load(app({ grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Desk.', required: false } } }), { principal: alice, instance: 'x', allow: ['desk'] });
  assert.ok(again.ok);
  assert.deepEqual(a.evaluate('=grants.desk'), { held: true, declined: false });
});

test('that a request replaces an earlier answer is kept until it is answered, across a restart', async () => {
  const w = world();
  const opt = (reason: string): ReturnType<typeof def> => app({ grants: { stash: { capability: 'vault', scopes: ['vault.write'], reason, required: false } } });
  const a = await loadOk(w.host, opt('Keep notes.'), alice, 'x');
  await a.open('visual');
  assert.ok((await a.invoke('stashIt', {}, VISUAL)).ok);
  await a.dispose();
  // The owner updates: the optional request changed, and nobody answers it now.
  const two = await loadOk(w.host, { ...(opt('Keep notes, changed.') as object), version: '2.0.0' }, alice, 'x');
  await two.dispose();
  // The instance stops and comes back: asked later, the request still says it replaces an answer.
  const three = await loadOk(w.host, { ...(opt('Keep notes, changed.') as object), version: '2.0.0' }, alice, 'x');
  const view = three.grants().find((g) => g.key === 'stash')!;
  assert.equal(view.status, 'unanswered');
  assert.equal(view.request?.replaces, true);
  await three.ask(['stash']);
  assert.equal(three.grants().find((g) => g.key === 'stash')!.request?.replaces, false, 'answered: it replaces nothing any more');
});

test('one question per request and answerer at a time: a second call waits for the answer on its way', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  await a.open('visual');
  w.approver.hang = true;
  const first = a.invoke('stashIt', {}, VISUAL);
  await ticks();
  const asked = w.approver.calls.length;
  // While it is at the approver, `ask` leaves it out and nothing puts it again.
  assert.deepEqual((await a.ask(['stash'])).asked, []);
  assert.equal(w.approver.calls.length, asked);
  w.clock.advance(60_000);
  assert.equal((await first).ok, false);
});

test('an instance with a required personal request does not load for a principal acting for no person', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const robot = { id: 'robot', kind: 'agent' as const, name: 'Robot', roles: [], onBehalfOf: null };
  w.host.admit(a.ref, robot);
  const r = await w.host.load(app(), { principal: robot, instance: 'x' });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error.message : '', /peek is personal, and this principal acts for no person/);
});
