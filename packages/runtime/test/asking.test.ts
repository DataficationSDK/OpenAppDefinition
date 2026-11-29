/**
 * When a grant request is asked (core section 6, "When a request is asked",
 * and section 6.4.2): given by use, required, optional, once, together.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, FakeProvider, TEST, advance, agentFor, alice, bob, carol, def, loadOk, makeHost, openSession, state, testRegistry, ticks } from './helpers.ts';
import { ManualClock, MemoryStorage, SeededRandom } from '../src/index.ts';
import type { SaveResult, StorageKey } from '../src/index.ts';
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

function app(extra: { grants?: Record<string, unknown>; capabilities?: Record<string, unknown>; actions?: Record<string, unknown>; state?: Record<string, unknown>; code?: Record<string, unknown>; rules?: Record<string, unknown> } = {}): ReturnType<typeof def> {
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
    ...(extra.rules === undefined ? {} : { rules: extra.rules }),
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
  // A host that asks for code all the same puts the code request with the others, set apart.
  const w = world({ codeRunner: runner, askCode: true });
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

/**
 * A person's act changes `n`; a rule sets `mid` from it; a second rule, two
 * levels down the cascade, calls the vault (a personal request, optional)
 * and the desk (an instance request, made optional here). A timer sets
 * `mid` too, so the same rule also runs in work that time started.
 */
function cascading(): ReturnType<typeof def> {
  return app({
    grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read the desk.', required: false } },
    state: { n: { type: 'integer', initial: 0 }, mid: { type: 'integer', initial: 0 }, deskTold: { type: 'string', initial: '' } },
    actions: {
      bump: { description: 'Bump.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
      ask: { description: 'Ask the desk.', steps: [{ set: 'state.deskTold', to: 'ask' }] },
    },
    rules: {
      first: { description: 'First.', when: { changes: 'state.n' }, do: [{ set: 'state.mid', to: '=state.n' }] },
      second: { description: 'Second.', when: { changes: 'state.mid' }, do: [{ call: 'vault.stash', with: { value: 'deep' } }, { append: 'state.log', value: '=user.person.id' }] },
      desk: { description: 'Desk.', when: { changes: 'state.deskTold' }, do: [{ call: 'desk.status', as: 's' }, { set: 'state.deskTold', to: '=s' }] },
      clock: { description: 'Clock.', when: { every: 'PT1M' }, do: [{ set: 'state.mid', to: '=state.mid + 100' }] },
    },
  });
}

test("a rule two levels down the cascade of a person's own act asks that person once, and its call goes on with the answer", async () => {
  const w = world();
  const a = await loadOk(w.host, cascading(), alice, 'x');
  await a.open('visual');
  const before = w.approver.calls.length;
  const r = await a.invoke('bump', {}, VISUAL);
  assert.ok(r.ok, !r.ok ? r.error.message : '');
  assert.equal(w.approver.calls.length, before + 1, 'asked once');
  const asked = w.approver.calls.at(-1)!;
  assert.equal(asked.ctx.moment, 'call');
  assert.equal(asked.ctx.principal.id, 'alice');
  assert.deepEqual(asked.requests.map((q) => q.key), ['stash']);
  // The call went on: the rule's steps after it ran, still as the app on Alice's behalf.
  assert.deepEqual(state(a)['log'], ['alice']);
  const call = w.vault.calls.find((c) => c.op === 'stash')!;
  assert.equal(call.principal.kind, 'app');
  assert.equal(call.person?.id, 'alice');
  assert.deepEqual(a.evaluate('=grants.stash'), { held: true, declined: false });
  // Held now: the next act asks nothing.
  assert.ok((await a.invoke('bump', {}, VISUAL)).ok);
  assert.equal(w.approver.calls.length, before + 1);
  assert.deepEqual(state(a)['log'], ['alice', 'alice']);
});

test('the same rule run by time asks nobody; neither does work from no active surface, a member for a request of the instance, or a declined request', async () => {
  const w = world();
  const a = await loadOk(w.host, cascading(), alice, 'x');
  await a.open('visual');
  const loads = w.approver.calls.length;
  // Time started the work: the rule's call fails with grant.denied and nobody is asked.
  await advance(w.clock, a, 60_000);
  assert.equal(state(a)['mid'], 100);
  assert.equal(w.approver.calls.length, loads);
  assert.equal(w.vault.count('stash'), 0);
  assert.deepEqual(a.evaluate('=grants.stash'), { held: false, declined: false });
  // The same act made from no active surface asks nobody either.
  assert.ok((await a.invoke('bump', {})).ok);
  assert.equal(w.approver.calls.length, loads);
  // A member's act whose cascade needs the instance's request: only the owner may answer it, so nobody is asked.
  const b = await openSession(w.host, a, bob);
  await b.open('visual');
  const members = w.approver.calls.length;
  assert.ok((await b.invoke('ask', {}, VISUAL)).ok);
  assert.equal(w.approver.calls.length, members, 'a member is never asked a request of the instance');
  assert.deepEqual(a.evaluate('=grants.desk'), { held: false, declined: false });
  // The owner's own act asks her.
  assert.ok((await a.invoke('ask', {}, VISUAL)).ok);
  assert.deepEqual(w.approver.calls.at(-1)!.requests.map((q) => q.key), ['desk']);
  assert.equal(w.approver.calls.at(-1)!.ctx.principal.id, 'alice');
  assert.equal(state(a)['deskTold'], 'open');
  // A decline stands: the person's act deep in the cascade does not ask it again.
  assert.ok(a.decline('stash').ok);
  const declined = w.approver.calls.length;
  assert.ok((await a.invoke('bump', {}, VISUAL)).ok);
  assert.equal(w.approver.calls.length, declined);
  assert.deepEqual(state(a)['log'], []);
});

test("an agent's call asks the person it acts for, on their own surface, only while a session of theirs is active and they may answer", async () => {
  const w = world();
  const a = await loadOk(w.host, cascading(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  const ag = await openSession(w.host, a, agentFor(bob, 'helper'), { via: b });
  const before = w.approver.calls.length;
  // Bob has no active surface: nobody is asked, and the call fails at once.
  const quiet = await ag.invoke('stashIt', {});
  assert.equal(!quiet.ok && quiet.error.code, 'grant.denied');
  assert.equal(w.approver.calls.length, before);
  // Bob is present: he is asked, the agent is not, and its call goes on with his answer.
  await b.open('visual');
  const r = await ag.invoke('stashIt', {});
  assert.ok(r.ok, !r.ok ? r.error.message : '');
  assert.equal(w.approver.calls.length, before + 1);
  const asked = w.approver.calls.at(-1)!;
  assert.equal(asked.ctx.moment, 'call');
  assert.equal(asked.ctx.principal.id, 'bob');
  assert.deepEqual(asked.requests.map((q) => [q.key, q.askedOf.id]), [['stash', 'bob']]);
  const call = w.vault.calls.find((c) => c.op === 'stash')!;
  assert.equal(call.principal.id, 'helper', 'the call is still the agent\'s');
  assert.deepEqual(b.evaluate('=grants.stash'), { held: true, declined: false });
  // Deep in the cascade of the agent's call too.
  const deeper = await ag.invoke('bump', {});
  assert.ok(deeper.ok);
  // A request of the instance is the owner's to answer: Bob's agent asks nobody.
  const members = w.approver.calls.length;
  assert.ok((await ag.invoke('ask', {})).ok);
  assert.equal(w.approver.calls.length, members);
  assert.deepEqual(a.evaluate('=grants.desk'), { held: false, declined: false });
  // The owner's agent, with the owner present, asks her.
  await a.open('visual');
  const mine = await openSession(w.host, a, agentFor(alice, 'alice-ag'), { via: a });
  assert.ok((await mine.invoke('ask', {})).ok);
  assert.equal(w.approver.calls.at(-1)!.ctx.principal.id, 'alice');
  assert.deepEqual(w.approver.calls.at(-1)!.requests.map((q) => q.key), ['desk']);
  assert.equal(state(a)['deskTold'], 'open');
});

test("an agent causes at most one unanswered question per request and person; the person's own act still asks, and a decline stands for both", async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  await b.open('visual');
  const ag = await openSession(w.host, a, agentFor(bob, 'helper'), { via: b });
  // Bob closes the question without an answer.
  w.approver.answers['bob/stash'] = undefined;
  const start = w.approver.calls.length;
  const first = await ag.invoke('stashIt', {});
  assert.equal(!first.ok && first.error.code, 'grant.denied');
  assert.equal(w.approver.calls.length, start + 1);
  // The agent repeats the call: no second question.
  for (let i = 0; i < 5; i++) assert.equal((await ag.invoke('stashIt', {})).ok, false);
  assert.equal(w.approver.calls.length, start + 1, 'no second question for an agent');
  const other = await openSession(w.host, a, agentFor(bob, 'other-helper'), { via: b });
  assert.equal((await other.invoke('stashIt', {})).ok, false);
  assert.equal(w.approver.calls.length, start + 1, 'nor for another agent of the same person');
  // Bob's own act asks it again; he declines.
  w.approver.answers['bob/stash'] = false;
  assert.equal((await b.invoke('stashIt', {}, VISUAL)).ok, false);
  assert.equal(w.approver.calls.length, start + 2);
  assert.deepEqual(b.evaluate('=grants.stash'), { held: false, declined: true });
  // A decline stands: neither route asks it.
  assert.equal((await ag.invoke('stashIt', {})).ok, false);
  assert.equal((await b.invoke('stashIt', {}, VISUAL)).ok, false);
  assert.equal(w.approver.calls.length, start + 2);
});

test("the wait for an agent's call ends when the person's last active surface closes, or the agent's session ends; one with no answer in time is not asked again for an agent", async () => {
  const w = world({ askTimeoutMs: 30_000 });
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  await b.open('visual');
  const ag = await openSession(w.host, a, agentFor(bob, 'helper'), { via: b });
  w.approver.hang = true;
  const pending = ag.invoke('stashIt', {});
  await ticks();
  assert.equal(w.approver.calls.at(-1)!.ctx.principal.id, 'bob');
  // Bob closes his page: the call stops waiting at once, with no time passing.
  await b.close('visual');
  const r = await pending;
  assert.equal(!r.ok && r.error.code, 'grant.denied');
  // The question itself runs out unanswered: an agent's work does not bring it back.
  await b.open('visual');
  w.clock.advance(30_000);
  await ticks();
  const asked = w.approver.calls.length;
  assert.equal((await ag.invoke('stashIt', {})).ok, false);
  assert.equal(w.approver.calls.length, asked);
  // Alice's agent waits on Alice; its session ends, and so does its wait.
  await a.open('visual');
  const mine = await openSession(w.host, a, agentFor(alice, 'alice-ag'), { via: a });
  const waiting = mine.invoke('stashIt', {});
  await ticks();
  assert.equal(w.approver.calls.at(-1)!.ctx.principal.id, 'alice');
  await mine.dispose();
  assert.equal((await waiting).ok, false);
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

test('a request asked again because its grant ran out says it replaces an answer, also once the store has let the grant go', async () => {
  // A grant given at a call, standing alone: no other grant of the instance runs out at the same moment.
  const w = world();
  w.approver.answers['alice/stash'] = { duration: 'PT1H' };
  const a = await loadOk(w.host, app(), alice, 'x');
  await a.open('visual');
  assert.ok((await a.invoke('stashIt', {}, VISUAL)).ok);
  assert.deepEqual(a.evaluate('=grants.stash'), { held: true, declined: false });
  // It runs out while the instance runs; the store lets go of grants that ended.
  await advance(w.clock, a, 2 * 60 * 60_000);
  w.host.grants.snapshot();
  const stash = a.grants().find((g) => g.key === 'stash')!;
  assert.equal(stash.status, 'unanswered');
  assert.equal(stash.request?.replaces, true);
  assert.deepEqual(stash.request?.changes, ['expired']);
  await a.dispose();
  const back = await loadOk(w.host, app(), alice, 'x');
  assert.equal(back.grants().find((g) => g.key === 'stash')!.request?.replaces, true, 'kept across a stop and a load until it is answered');
  await back.dispose();

  // A required request whose grant ran out while nothing ran is asked at the next load as one that replaces an answer.
  const v = world();
  v.approver.answers['alice/desk'] = { duration: 'PT1H' };
  await (await loadOk(v.host, app(), alice, 'x')).dispose();
  v.clock.advance(24 * 60 * 60_000);
  v.host.grants.snapshot();
  const again = await loadOk(v.host, app(), alice, 'x');
  const desk = v.approver.calls.at(-1)!.requests.find((q) => q.key === 'desk')!;
  assert.equal(desk.replaces, true);
  assert.deepEqual(desk.changes, ['expired']);
  // Answered: it replaces nothing any more.
  assert.equal(again.grants().find((g) => g.key === 'desk')!.request?.replaces, false);
  // This time it runs out while nothing runs, and the store lets it go before the next load.
  await again.dispose();
  v.clock.advance(2 * 60 * 60_000);
  v.host.grants.snapshot();
  v.approver.answers['alice/desk'] = {};
  await loadOk(v.host, app(), alice, 'x');
  const third = v.approver.calls.at(-1)!.requests.find((q) => q.key === 'desk')!;
  assert.equal(third.replaces, true);
  assert.deepEqual(third.changes, ['expired']);
});

/** A storage that keeps the last value saved under each entry. */
class KeptStorage extends MemoryStorage {
  readonly last = new Map<string, unknown>();
  override async save(key: StorageKey, value: unknown, expected: string | null): Promise<SaveResult> {
    this.last.set(key.entry, value);
    return super.save(key, value, expected);
  }
}

/** The test app with `stash` declared with `changes` over its first terms, at a version. */
function stashed(changes: Record<string, unknown>, version: string): ReturnType<typeof def> {
  const d = app({ grants: { stash: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep notes for you.', required: false, ...changes } } });
  (d as { version: string }).version = version;
  return d;
}

test('a request whose grant ran out and that an update changed since is asked as changed: every member that differs, and expired', async () => {
  const cases: [string, Record<string, unknown>, string[]][] = [
    ['its scopes', { scopes: ['vault.write', 'vault.read'] }, ['scopes', 'expired']],
    ['its reason', { reason: 'Keep notes and drafts for you.' }, ['reason', 'expired']],
    ['nothing', {}, ['expired']],
  ];
  for (const via of ['App.ask', 'a call'] as const) {
    for (const [what, change, expected] of cases) {
      const label = `given through ${via}, then ${what} changed`;
      const w = world();
      w.approver.answers['alice/stash'] = { duration: 'PT1H' };
      const a = await loadOk(w.host, stashed({}, '1.0.0'), alice, 'x');
      await a.open('visual');
      if (via === 'App.ask') await a.ask(['stash']);
      else assert.ok((await a.invoke('stashIt', {}, VISUAL)).ok);
      assert.deepEqual(a.evaluate('=grants.stash'), { held: true, declined: false }, label);
      await advance(w.clock, a, 2 * 60 * 60_000);
      w.host.grants.snapshot();
      assert.deepEqual(a.grants().find((g) => g.key === 'stash')!.request?.changes, ['expired'], `${label}: before the update only the time ran out`);
      await a.dispose();
      // The owner updates; the request as declared now is compared with the one the answer that ran out was given for.
      const b = await loadOk(w.host, stashed(change, Object.keys(change).length === 0 ? '1.0.0' : '2.0.0'), alice, 'x');
      const view = b.grants().find((g) => g.key === 'stash')!.request!;
      assert.equal(view.replaces, true, label);
      assert.deepEqual(view.changes, expected, `${label}: App.grants`);
      await b.dispose();
      // Kept across a stop and a load, and told to the person when a call needs it.
      const c = await loadOk(w.host, stashed(change, Object.keys(change).length === 0 ? '1.0.0' : '2.0.0'), alice, 'x');
      await c.open('visual');
      w.approver.answers['alice/stash'] = {};
      assert.ok((await c.invoke('stashIt', {}, VISUAL)).ok);
      const asked = w.approver.calls.at(-1)!.requests.find((q) => q.key === 'stash')!;
      assert.equal(asked.replaces, true, label);
      assert.deepEqual(asked.changes, expected, `${label}: at the call`);
      assert.equal(c.grants().find((g) => g.key === 'stash')!.request?.replaces, false, `${label}: answered, it replaces nothing any more`);
      await c.dispose();
    }
  }
});

test('what is kept of a grant that ran out goes with a request an update removed', async () => {
  const storage = new KeptStorage();
  const w = world({ storage });
  w.approver.answers['alice/stash'] = { duration: 'PT1H' };
  const a = await loadOk(w.host, stashed({}, '1.0.0'), alice, 'x');
  await a.ask(['stash']);
  await advance(w.clock, a, 2 * 60 * 60_000);
  const kept = (): string => JSON.stringify([...storage.last].filter(([entry]) => entry.endsWith('$replacing')));
  assert.match(kept(), /stash/, 'the grant that ran out is kept');
  await a.dispose();
  const d = stashed({}, '2.0.0') as unknown as { grants: Record<string, unknown>; actions: Record<string, unknown> };
  delete d.grants['stash'];
  delete d.actions['stashIt'];
  const b = await loadOk(w.host, d, alice, 'x');
  await b.settled();
  assert.doesNotMatch(kept(), /stash/, 'nothing is kept for a request no longer declared');
  await b.dispose();
});

/** An app with five optional requests that each cover `vault.stash`, and an action of the instance's own. */
function fiveWays(): ReturnType<typeof def> {
  const grants: Record<string, unknown> = { peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Read.' } };
  for (let i = 0; i < 5; i++) grants[`s${i}`] = { capability: 'vault', scopes: ['vault.write'], reason: `Keep notes ${i}.`, required: false };
  return def({
    capabilities: { vault: { contract: 't:vault', description: 'Your vault.' } },
    grants,
    state: { n: { type: 'integer', initial: 0, scope: 'shared' } },
    actions: {
      stashIt: { description: 'Stash.', steps: [{ call: 'vault.stash', with: { value: 'x' } }] },
      bump: { description: 'Bump.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
    },
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'x' } } } } } },
  });
}

test('one call waits for answers no longer than one limit, however many requests could cover it, and other work does not wait for them', async () => {
  const LIMIT = 60_000;
  for (const by of ['agent', 'person'] as const) {
    const asked: string[][] = [];
    const approver: Approver = {
      decide(requests, ctx) {
        if (ctx.moment === 'call') {
          asked.push(requests.map((r) => r.key));
          return new Promise(() => {});
        }
        return Promise.resolve(Object.fromEntries(requests.map((r) => [r.key, {}])));
      },
    };
    const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { peek: () => 'p', stash: () => true });
    const { host, clock } = makeHost({ providers: [vault], approver, askTimeoutMs: LIMIT });
    const a = await loadOk(host, fiveWays(), alice, 'x');
    await a.open('visual');
    const b = await openSession(host, a, bob);
    await b.open('visual');
    const caller = by === 'agent' ? await openSession(host, a, agentFor(bob, 'helper'), { via: b }) : b;
    const t0 = clock.time;
    let callEnded = -1;
    let otherEnded = -1;
    const call = (by === 'agent' ? caller.invoke('stashIt', {}) : caller.invoke('stashIt', {}, VISUAL)).then((r) => {
      callEnded = clock.time - t0;
      return r;
    });
    await ticks();
    // Another person's unrelated act does not wait for the question: the work that asks holds nothing meanwhile.
    const other = a.invoke('bump', {}, VISUAL).then((r) => {
      otherEnded = clock.time - t0;
      return r;
    });
    await ticks();
    for (let ms = 0; ms < 5 * LIMIT && callEnded < 0; ms += 10_000) {
      clock.advance(10_000);
      await ticks();
    }
    const r = await call;
    assert.ok((await other).ok);
    assert.equal(r.ok, false, `${by}: with no answer the call goes on without`);
    assert.equal(callEnded, LIMIT, `${by}: the call ends after one limit, not one for each request`);
    assert.equal(otherEnded, 0, `${by}: the other work ends at once, while the question is open`);
    assert.deepEqual(asked, [['s0']], `${by}: once the limit passed, no further question is put for that call`);
    await a.dispose();
  }
});

test('a first question declined quickly leaves the rest of the limit, not a new one, to the next', async () => {
  const LIMIT = 60_000;
  const asked: string[] = [];
  let clockRef: ManualClock | undefined;
  const approver: Approver = {
    decide(requests, ctx) {
      if (ctx.moment !== 'call') return Promise.resolve(Object.fromEntries(requests.map((r) => [r.key, {}])));
      const key = requests[0]!.key;
      asked.push(key);
      // The first is declined ten seconds after it is put; the next is never answered.
      if (key === 's0') return new Promise((resolve) => clockRef!.setTimer(() => resolve({ s0: false }), 10_000));
      return new Promise(() => {});
    },
  };
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { peek: () => 'p', stash: () => true });
  const { host, clock } = makeHost({ providers: [vault], approver, askTimeoutMs: LIMIT });
  clockRef = clock;
  const a = await loadOk(host, fiveWays(), alice, 'x');
  await a.open('visual');
  let ended = -1;
  const t0 = clock.time;
  const call = a.invoke('stashIt', {}, VISUAL).then((r) => {
    ended = clock.time - t0;
    return r;
  });
  await ticks();
  clock.advance(10_000);
  await ticks();
  assert.deepEqual(asked, ['s0', 's1'], 'declined, the next request is asked');
  clock.advance(LIMIT - 10_000 - 1);
  await ticks();
  assert.equal(ended, -1, 'still waiting just before the limit');
  clock.advance(1);
  await ticks();
  assert.equal((await call).ok, false);
  assert.equal(ended, LIMIT, 'the call ends one limit after its first question was put');
  assert.deepEqual(asked, ['s0', 's1']);
  assert.deepEqual(a.evaluate('=grants.s0'), { held: false, declined: true });
  await a.dispose();
});

const notesPart = () =>
  def(
    {
      capabilities: { vault: { contract: 't:vault', description: 'Your vault.' } },
      grants: { keepNotes: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep the part\'s notes.', required: false } },
      state: { notes: { type: 'integer', scope: 'shared', initial: 0 } },
      actions: { note: { description: 'Note.', steps: [{ set: 'state.notes', to: '=state.notes + 1' }] } },
      rules: { keep: { description: 'Keep.', when: { changes: 'state.notes' }, do: [{ call: 'vault.stash', with: { value: 'n' } }] } },
      exports: { actions: ['note'] },
    },
    'com.example.notes',
  );

test("a part's rule in the cascade of a person's act asks that person for the part's own request, not the including app's", async () => {
  const w = world({ registry: testRegistry([notesPart()]) });
  const d = def({
    uses: { catalogs: { core: CORE, t: TEST }, definitions: { notes: { id: 'com.example.notes', version: '^1.0.0' } } },
    capabilities: { vault: { contract: 't:vault', description: 'Your vault.' } },
    grants: {
      peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Read what you keep.' },
      stash: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep notes for you.', required: false },
    },
    parts: { notes: { definition: 'notes', capabilities: { vault: 'vault' } } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:button', props: { label: 'Note' }, on: { press: { run: 'notes.note' } } } } } } },
  });
  const a = await loadOk(w.host, d, alice, 'x');
  await a.open('visual');
  const b = await openSession(w.host, a, bob);
  await b.open('visual');
  for (const [who, handle] of [['bob', b], ['alice', a]] as const) {
    const before = w.approver.calls.length;
    // The button of the including app's view runs the part's action.
    const r = await handle.dispatch('/surfaces/visual/views/home/body/on/press', VISUAL);
    assert.ok(r.ok, !r.ok ? r.error.message : '');
    const calls = w.approver.calls.slice(before);
    assert.equal(calls.length, 1, `${who} is asked once`);
    assert.equal(calls[0]!.ctx.moment, 'call');
    assert.equal(calls[0]!.ctx.principal.id, who, `the person whose act it was is asked: ${who}`);
    assert.deepEqual(calls[0]!.requests.map((q) => [q.part.join('.'), q.key]), [['notes', 'notes.keepNotes']], "the part's own request, never the including app's");
  }
  assert.equal(w.vault.calls.filter((c) => c.op === 'stash').length, 2, 'each call went on with the answer');
});
