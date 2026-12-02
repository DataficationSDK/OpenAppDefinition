import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, keptForLife } from '../src/index.ts';
import type { AuthorizationResult, DeclaredRequest } from '../src/index.ts';
import { APP, BASIS, CONTRACT, READ_SAVINGS, SCORING, START, agent, alice, backed, bob, codeCtx, ctx, declare, declared, harness, installed, op, personalCtx } from './helpers.ts';

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

function refused(r: AuthorizationResult): void {
  assert.equal(r.allowed, false, 'expected a refusal');
}

/** alice owns APP; bob is a member. */
function members() {
  const h = installed();
  h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
  return h;
}

/** The test declaration with one request changed by `edit`. */
function changed(request: string, edit: Partial<DeclaredRequest>, part: string[] = []): DeclaredRequest[] {
  return declared().map((d) => (d.request === request && (d.part ?? []).join('.') === part.join('.') ? { ...d, ...edit } : d));
}

describe('declared requests', () => {
  it('are recorded with the instance and are part of the snapshot', () => {
    const h = installed();
    assert.equal(h.store.instance(APP)?.requests?.length, declared().length);
    assert.deepEqual(h.store.instance(APP)?.requests?.find((d) => d.request === 'mine' && d.part === undefined), { request: 'mine', kind: 'capability', basis: BASIS, personal: true });
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    const h2 = harness();
    h2.store.restore(snap);
    assert.deepEqual(h2.store.instance(APP), h.store.instance(APP));
    assert.deepEqual(h2.store.snapshot(), snap);
  });

  it('a declaration equal to the recorded one changes nothing, whoever makes it', () => {
    const h = members();
    const g = h.store.issue(READ_SAVINGS, {}, ctx());
    for (const by of [bob, agent('stranger'), alice]) {
      assert.deepEqual(h.store.declareRequests(APP, declared(), { by }), { changed: false, withdrawn: [], forgotten: [] });
    }
    assert.equal(h.store.validity(g.id).valid, true);
    assert.equal(h.log.query({ kind: 'update' }).length, 1, 'only the first declaration was recorded');
  });

  it('a declaration that changes anything is refused to anyone but the owner, and changes nothing', () => {
    const h = members();
    const g = h.store.issue(READ_SAVINGS, {}, ctx());
    h.store.decline(READ_SAVINGS, { ...ctx({ request: 'other' }), answered: true });
    for (const next of [[], changed('readSavings', { basis: 'b2' }), changed('other', { basis: 'b2' }), [...declared(), { request: 'added', kind: 'capability', basis: 'b1', personal: false } as DeclaredRequest]]) {
      throwsReason(() => h.store.declareRequests(APP, next, { by: bob }), 'forbidden');
      throwsReason(() => h.store.declareRequests(APP, next, { by: agent('aliceBot', alice) }), 'forbidden');
    }
    assert.equal(h.store.validity(g.id).valid, true);
    assert.ok(h.store.declined({ app: APP, request: 'other', principal: alice }));
    assert.equal(h.store.instance(APP)?.requests?.length, declared().length);
  });

  it('a change by the owner withdraws every grant that no longer answers, whatever its validity, and forgets stale declines', () => {
    const h = members();
    h.advance('PT1H');
    const ahead = h.store.issue(READ_SAVINGS, {}, ctx());
    const same = h.store.issue(READ_SAVINGS, { scopes: ['transactions.read'] }, ctx({ request: 'other' }));
    const expiring = h.store.issue({ ...READ_SAVINGS, duration: 'PT1H' }, {}, ctx({ request: 'kept' }));
    const personal = h.store.issue(READ_SAVINGS, {}, personalCtx(bob));
    const code = h.store.issue(SCORING, {}, codeCtx());
    h.store.decline(READ_SAVINGS, { ...ctx({ request: 'later' }), answered: true });
    h.store.decline(READ_SAVINGS, { ...ctx({ request: 'x' }), answered: true });
    // The clock steps back, so one grant is not valid yet, and another expires unpurged.
    h.set(START);
    let next = changed('readSavings', { basis: 'b2' });
    next = next.filter((d) => !(d.request === 'kept' && d.part === undefined));
    next = next.map((d) => (d.request === 'mine' && d.part === undefined ? { ...d, personal: false } : d));
    next = next.map((d) => (d.request === 'scoring' && d.part === undefined ? { ...d, kind: 'capability' } : d));
    next = next.map((d) => (d.request === 'later' && d.part === undefined ? { ...d, basis: 'b2' } : d));
    const result = h.store.declareRequests(APP, next, { by: alice });
    assert.equal(result.changed, true);
    assert.deepEqual(result.withdrawn.map((w) => [w.grant, w.reason]).sort(), [[ahead.id, 'changed'], [code.id, 'changed'], [expiring.id, 'removed'], [personal.id, 'changed']].sort());
    assert.deepEqual(result.forgotten, [{ request: 'later', part: [], reason: 'changed' }]);
    assert.equal(h.store.validity(same.id).valid, false, 'not valid yet');
    assert.equal(h.store.get(same.id)?.revokedAt, undefined, 'answers its request as declared, so it stays');
    for (const w of result.withdrawn) assert.equal(h.store.get(w.grant), undefined, 'withdrawn grants are purged');
    h.advance('PT2H');
    const r = h.store.authorizeOperation(op());
    assert.equal(r.allowed && r.grant.id, same.id, 'only the grant that answers as declared is used');
    assert.ok(h.store.declined({ app: APP, request: 'x', principal: alice }));
    const update = h.log.get(result.record as string);
    assert.equal(update?.kind, 'update');
    assert.deepEqual((update as { data: unknown }).data, { check: 'declare', requests: next.length });
    const revokes = h.log.query({ kind: 'grant.revoke', cause: result.record as string });
    assert.equal(revokes.length, 5);
    for (const rec of revokes) assert.equal(keptForLife(rec), true);
  });

  it('host policy may make a change, which every record of it states', () => {
    const h = members();
    const g = h.store.issue(READ_SAVINGS, {}, ctx());
    const result = h.store.declareRequests(APP, changed('readSavings', { basis: 'b2' }), { by: bob, hostPolicy: 'the bank configuration the host supplies changed' });
    assert.deepEqual(result.withdrawn.map((w) => w.grant), [g.id]);
    assert.equal((h.log.get(result.record as string) as { data: { hostPolicy?: string } }).data.hostPolicy, 'the bank configuration the host supplies changed');
    assert.equal((h.log.query({ kind: 'grant.revoke' })[0]?.data as { hostPolicy?: string }).hostPolicy, 'the bank configuration the host supplies changed');
    for (const hostPolicy of ['', 'x'.repeat(257), 7, true]) {
      throwsReason(() => h.store.declareRequests(APP, declared('b3'), { by: alice, hostPolicy: hostPolicy as string }), 'invalid');
    }
  });

  it('is refused when malformed, for an instance not installed, or without who makes it', () => {
    const h = installed();
    const bad: unknown[] = [
      null,
      [{ request: 'a', kind: 'capability', basis: 'b1' }],
      [{ request: 'a', kind: 'code', basis: 'b1', personal: true }],
      [{ request: 'a', kind: 'thing', basis: 'b1', personal: false }],
      [{ request: 'a', kind: 'capability', basis: 'not a basis', personal: false }],
      [{ request: 'a', kind: 'capability', basis: 'b1', personal: false }, { request: 'a', kind: 'code', basis: 'b2', personal: false }],
      [{ request: 'a', kind: 'capability', basis: 'b1', personal: false, extra: 1 }],
    ];
    for (const requests of bad) throwsReason(() => h.store.declareRequests(APP, requests as never, { by: alice }), 'invalid');
    throwsReason(() => h.store.declareRequests(APP, [], {} as never), 'invalid');
    throwsReason(() => h.store.declareRequests({ ...APP, instance: 'nowhere' }, [], { by: alice }), 'forbidden');
    assert.equal(h.store.instance(APP)?.requests?.length, declared().length);
  });

  it('decides whether a request is personal for issue and decline; an answer to an earlier form is refused', () => {
    const h = members();
    throwsReason(() => h.store.decline(READ_SAVINGS, { ...ctx({ basis: 'b0' }), answered: true }), 'forbidden');
    throwsReason(() => h.store.decline(READ_SAVINGS, { ...ctx({ request: 'undeclared' }), answered: false }), 'forbidden');
    throwsReason(() => h.store.decline(READ_SAVINGS, { ...ctx({ request: 'mine', personal: false }), answered: true }), 'invalid');
    // An instance decline of a personal request cannot be recorded: the declaration says personal.
    const d = h.store.decline(READ_SAVINGS, { ...personalCtx(alice), answered: true });
    assert.equal(d.remembered, true);
    assert.equal(h.store.declined({ app: APP, request: 'mine', principal: bob }), null, 'the owner\'s own decline is the owner\'s alone');
    assert.equal(h.store.issue(READ_SAVINGS, {}, personalCtx(bob)).person?.id, 'bob');
  });

  it('a snapshot is refused when a grant or decline does not answer its declared request', () => {
    const h = members();
    const own = h.store.issue(READ_SAVINGS, {}, personalCtx(alice));
    const inst = h.store.issue(READ_SAVINGS, {}, ctx());
    h.store.decline(READ_SAVINGS, { ...ctx({ request: 'other' }), answered: true });
    const snap = h.store.snapshot();
    const tampered = (edit: (s: Record<string, any>) => void): void => {
      const copy = JSON.parse(JSON.stringify(snap));
      edit(copy);
      throwsReason(() => harness().store.restore(copy), 'tampered');
    };
    const grant = (s: Record<string, any>, id: string) => s.grants.find((x: { id: string }) => x.id === id);
    // The owner's personal grant with its person removed would cover every member.
    tampered((s) => delete grant(s, own.id).person);
    tampered((s) => (grant(s, inst.id).person = { id: 'alice', kind: 'person' }));
    tampered((s) => (grant(s, inst.id).basis = 'b0'));
    tampered((s) => (grant(s, inst.id).request = 'undeclared'));
    tampered((s) => (s.instances[0].requests = s.instances[0].requests.filter((d: DeclaredRequest) => !(d.request === 'readSavings' && d.part === undefined))));
    tampered((s) => delete s.instances[0].requests);
    tampered((s) => (s.instances[0].requests[0].personal = 'yes'));
    tampered((s) => (s.declines[0].basis = 'b0'));
    tampered((s) => (s.declines[0].person = { id: 'alice', kind: 'person' }));
    // A second answer in force for one request.
    tampered((s) => s.grants.push({ ...grant(s, inst.id), id: 'twin' }));
    const h2 = harness();
    h2.store.restore(JSON.parse(JSON.stringify(snap)));
    assert.equal(h2.store.get(own.id)?.person?.id, 'alice');
  });

  it('checks at use that a grant answers its request as declared now', () => {
    const h = members();
    const bot = agent('bobBot', bob);
    backed(h, bob, bot);
    h.store.issue(READ_SAVINGS, {}, personalCtx(bob));
    assert.equal(h.store.held({ app: APP, request: 'mine', principal: bob }), true);
    h.store.declareRequests(APP, changed('mine', { basis: 'b2' }), { by: alice });
    assert.equal(h.store.held({ app: APP, request: 'mine', principal: bob }), false);
    refused(h.store.authorizeOperation(op('transactions.read', { principal: bob })));
    refused(h.store.authorizeOperation(op('transactions.read', { principal: bot })));
  });

  it('withdraws nothing that answers as declared, so a grant the approver narrowed stays', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, { scopes: ['transactions.read'], rate: { count: 1, per: 'P1D' } }, ctx());
    assert.equal(h.store.declareRequests(APP, changed('other', { basis: 'b2' }), { by: alice }).withdrawn.length, 0);
    assert.equal(h.store.validity(g.id).valid, true);
    declare(h, APP, declared());
    assert.equal(h.store.validity(g.id).valid, true);
  });
});

describe('contract in operation and event checks', () => {
  const OTHER = 'com.example.payroll:accounts';

  it('excludes a grant for another contract from an operation', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    assert.equal(h.store.authorizeOperation(op('transactions.read', { contract: CONTRACT })).allowed, true);
    const { contract: _c, ...noContract } = op();
    refused(h.store.authorizeOperation(noContract as never));
    refused(h.store.authorizeOperation(op('transactions.read', { contract: OTHER })));
    const denial = h.log.query({ kind: 'grant.deny' }).at(-1);
    assert.equal((denial?.data as { contract?: string }).contract, OTHER);
  });

  it('picks the grant whose contract matches when the alias has several', () => {
    const h = installed();
    // Two requests on one alias, bound to different contracts.
    const old = h.store.issue(READ_SAVINGS, {}, ctx({ request: 'other', contract: OTHER }));
    const current = h.store.issue(READ_SAVINGS, {}, ctx());
    const r = h.store.authorizeOperation(op('transactions.read', { contract: CONTRACT }));
    assert.equal(r.allowed && r.grant.id, current?.id);
    const r2 = h.store.authorizeOperation(op('transactions.read', { contract: OTHER }));
    assert.equal(r2.allowed && r2.grant.id, old?.id);
  });

  it('excludes a grant for another contract from an event', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    const event = (extra: Record<string, unknown>) => ({ app: APP, principal: alice, capability: 'bank', event: 'deposited', scope: 'transactions.read', payload: {}, env: {}, ...extra }) as never;
    assert.equal(h.store.authorizeEvent(event({ contract: CONTRACT })).allowed, true);
    refused(h.store.authorizeEvent(event({})));
    refused(h.store.authorizeEvent(event({ contract: OTHER })));
  });

  it('refuses a malformed contract in either check', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    for (const bad of ['accounts', 'com.example.finance', 42, '']) {
      refused(h.store.authorizeOperation(op('transactions.read', { contract: bad })));
      refused(h.store.authorizeEvent({ app: APP, principal: alice, capability: 'bank', event: 'deposited', scope: 'transactions.read', payload: {}, contract: bad as string }));
    }
  });

  it('still refuses unknown keys in either check', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    refused(h.store.authorizeOperation(op('transactions.read', { contracts: CONTRACT })));
    refused(h.store.authorizeEvent({ app: APP, capability: 'bank', scope: 'transactions.read', basis: BASIS } as never));
  });
});

describe('other forms of a declared request', () => {
  it('an answer given for another form is kept with that form, holds while the declaration still names it, and goes when no form matches', () => {
    const h = installed();
    h.store.declareRequests(APP, changed('readSavings', { bases: ['ar1', 'ja1'] }), { by: alice });
    const g = h.store.issue(READ_SAVINGS, {}, ctx({ basis: 'ar1' }));
    assert.equal(g.basis, 'ar1', 'the grant keeps the form its approver read');
    assert.equal(h.store.instance(APP)?.requests?.find((d) => d.request === 'readSavings' && d.part === undefined)?.bases?.join(), 'ar1,ja1');
    // The snapshot keeps the other forms.
    const h2 = harness();
    h2.store.restore(JSON.parse(JSON.stringify(h.store.snapshot())));
    assert.deepEqual(h2.store.instance(APP), h.store.instance(APP));
    // Another form changes, the one read stays: the grant holds.
    h.store.declareRequests(APP, changed('readSavings', { basis: 'b2', bases: ['ar1', 'ja2', 'fr1'] }), { by: alice });
    assert.equal(h.store.validity(g.id).valid, true);
    // The form read changes: the grant goes.
    const r = h.store.declareRequests(APP, changed('readSavings', { basis: 'b2', bases: ['ar2', 'ja2', 'fr1'] }), { by: alice });
    assert.ok(r.withdrawn.some((x) => x.grant === g.id));
    assert.equal(h.store.validity(g.id).valid, false);
    // An answer for a form the declaration does not name is refused.
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ basis: 'ar1' })), 'forbidden');
  });

  it('a decline given for another form is remembered while that form is declared', () => {
    const h = installed();
    h.store.declareRequests(APP, changed('other', { bases: ['ar1'] }), { by: alice });
    h.store.decline(READ_SAVINGS, { ...ctx({ request: 'other', basis: 'ar1' }), answered: true });
    assert.equal(h.store.declined({ app: APP, request: 'other', principal: alice })?.basis, 'ar1');
    h.store.declareRequests(APP, changed('other', { basis: 'b9', bases: ['ar1'] }), { by: alice });
    assert.ok(h.store.declined({ app: APP, request: 'other', principal: alice }));
    h.store.declareRequests(APP, changed('other', { basis: 'b9' }), { by: alice });
    assert.equal(h.store.declined({ app: APP, request: 'other', principal: alice }), null);
  });

  it('a list of other forms that is not a list of bases is refused', () => {
    const h = installed();
    throwsReason(() => h.store.declareRequests(APP, changed('readSavings', { bases: ['ok', 'not ok'] }), { by: alice }), 'invalid');
  });
});
