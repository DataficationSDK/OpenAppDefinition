import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuditLog, GrantError, GrantStore, keptForLife } from '../src/index.ts';
import { APP, CONTRACT, READ_SAVINGS, SCORING, agent, alice, backed, bob, carol, codeCtx, ctx, declared, harness, installed, personalCtx } from './helpers.ts';

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

function members() {
  const h = installed();
  h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
  h.store.grantAccess(APP, carol, { actions: '*', resources: '*' }, alice);
  return h;
}

const asked = (principal: typeof alice | null, extra: Record<string, unknown> = {}) => ({ app: APP, request: 'readSavings', basis: 'b1', principal, ...extra });
const askedMine = (principal: typeof alice | null) => asked(principal, { request: 'mine' });

describe('declined requests', () => {
  it('an owner\'s decline of an instance request is remembered while the request is unchanged', () => {
    const h = members();
    const r = h.store.decline(READ_SAVINGS, { ...ctx(), answered: true });
    assert.equal(r.remembered, true);
    for (const p of [alice, bob, agent('loner'), null]) {
      assert.deepEqual(h.store.declined(asked(p)), { app: APP, request: 'readSavings', basis: 'b1', by: { id: 'alice', kind: 'person' }, at: '2026-01-01T00:00:00Z' });
    }
    assert.equal(h.store.declined(asked(alice, { basis: 'b2' })), null, 'a changed request is asked again');
    assert.equal(h.store.declined(asked(alice, { request: 'other' })), null);
    assert.equal(h.store.declined(asked(alice, { part: ['budget'] })), null);
    const record = h.log.get(r.record as string);
    assert.equal(record?.kind, 'grant.deny');
    assert.deepEqual(record?.principal, { id: 'alice', kind: 'person' });
    assert.equal(keptForLife(record as never), true);
  });

  it('a decline because nobody entitled was present holds for that use only', () => {
    const h = members();
    for (const issuer of [bob, agent('loner'), alice]) {
      const r = h.store.decline(READ_SAVINGS, { ...ctx({ issuer }), answered: false });
      assert.equal(r.remembered, false);
    }
    assert.equal(h.store.declined(asked(alice)), null);
    const records = h.log.query({ kind: 'grant.deny' });
    assert.equal(records.length, 3);
    for (const rec of records) {
      assert.equal((rec.data as { answered?: boolean }).answered, false);
      assert.equal(keptForLife(rec), false, 'an unanswered decline is an ordinary record');
    }
    // It is asked again later, and can then be granted.
    h.store.issue(READ_SAVINGS, {}, ctx());
  });

  it('a decline that is remembered must come from someone entitled to answer', () => {
    const h = members();
    throwsReason(() => h.store.decline(READ_SAVINGS, { ...ctx({ issuer: bob }), answered: true }), 'forbidden');
    throwsReason(() => h.store.decline(SCORING, { ...codeCtx({ issuer: agent('bot', alice) }), answered: true }), 'forbidden');
    assert.equal(h.store.declined(asked(alice)), null);
    const bot = agent('bot', alice);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    assert.equal(h.store.decline(READ_SAVINGS, { ...ctx({ issuer: bot, authority: auth.id }), answered: true }).remembered, true);
    assert.deepEqual(h.store.declined(asked(alice))?.by, { id: 'bot', kind: 'agent' });
  });

  it('a person\'s decline of a personal request is theirs alone', () => {
    const h = members();
    h.store.decline(READ_SAVINGS, { ...personalCtx(bob), answered: true });
    assert.deepEqual(h.store.declined(askedMine(bob))?.person, { id: 'bob', kind: 'person' });
    const bobsBot = agent('bobsBot', bob);
    assert.equal(h.store.declined(askedMine(bobsBot)), null, 'an agent whose claim bob has not backed does not count as bob');
    backed(h, bob, bobsBot);
    assert.ok(h.store.declined(askedMine(bobsBot)));
    assert.equal(h.store.declined(askedMine(carol)), null);
    assert.equal(h.store.declined(askedMine(alice)), null);
    assert.equal(h.store.declined(askedMine(null)), null);
    assert.equal(h.store.declined(askedMine(agent('loner'))), null);
  });

  it('declining again what is remembered writes no second record', () => {
    const h = members();
    const first = h.store.decline(READ_SAVINGS, { ...ctx(), answered: true });
    const again = h.store.decline(READ_SAVINGS, { ...ctx(), answered: true });
    assert.deepEqual(again, first);
    assert.equal(h.log.query({ kind: 'grant.deny' }).length, 1);
    // Once the request changes, the decline is forgotten and a new one is a new answer.
    h.store.declareRequests(APP, declared('b2'), { by: alice });
    assert.equal(h.store.declined(asked(alice, { basis: 'b2' })), null);
    const changed = h.store.decline(READ_SAVINGS, { ...ctx({ basis: 'b2' }), answered: true });
    assert.notEqual(changed.record, first.record);
    assert.ok(h.store.declined(asked(alice, { basis: 'b2' })));
    assert.equal(h.store.declined(asked(alice)), null, 'a query naming the old basis gets nothing');
  });

  it('issuing a grant for the request forgets the decline', () => {
    const h = members();
    h.store.decline(READ_SAVINGS, { ...personalCtx(bob), answered: true });
    h.store.decline(READ_SAVINGS, { ...personalCtx(carol), answered: true });
    h.store.issue(READ_SAVINGS, {}, personalCtx(bob));
    assert.equal(h.store.declined(askedMine(bob)), null);
    assert.ok(h.store.declined(askedMine(carol)), 'another person\'s decline stays');
  });

  it('its record can be the cause of the record of a load that failed because of it', () => {
    const h = members();
    const r = h.store.decline(READ_SAVINGS, { ...ctx(), answered: true });
    const load = h.log.append({ app: APP, kind: 'lifecycle', principal: alice, cause: r.record as string, data: { event: 'load', phase: 'result', request: 'readSavings', part: [] }, outcome: 'error', error: { code: 'resolution.failed', message: 'the required grant readSavings was declined' } });
    assert.deepEqual(h.log.why(load.id).map((e) => e.id), [r.record, load.id]);
    // A member sees in outline which request the failed load was about, but not the message.
    const asBob = h.log.readFor(APP, h.store.auditReader(APP, bob, false) as never).find((v) => v.id === load.id) as { data: unknown; error?: unknown };
    assert.deepEqual(asBob.data, { event: 'load', phase: 'result', request: 'readSavings', part: [] });
    assert.deepEqual(asBob.error, { code: 'resolution.failed' });
  });

  it('is refused on an instance that is not installed, and without saying whether a person answered', () => {
    const h = harness();
    throwsReason(() => h.store.decline(READ_SAVINGS, { ...ctx(), answered: false }), 'forbidden');
    const h2 = members();
    throwsReason(() => h2.store.decline(READ_SAVINGS, ctx() as never), 'invalid');
    throwsReason(() => h2.store.decline(READ_SAVINGS, { ...ctx(), answered: 'yes' } as never), 'invalid');
  });

  it('declined() never throws', () => {
    const h = members();
    h.store.decline(READ_SAVINGS, { ...ctx(), answered: true });
    for (const bad of [null, {}, asked(alice, { extra: 1 }), asked(alice, { basis: 'not a basis' }), { ...asked(alice), principal: undefined }]) {
      assert.equal(h.store.declined(bad as never), null);
    }
  });
});

describe('decline records stay bounded', () => {
  it('a further decline of a remembered request writes no record, whoever declines', () => {
    const h = members();
    const bot = agent('bobBot', bob);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, bob);
    const before = h.log.keptSize;
    const first = h.store.decline(READ_SAVINGS, { ...personalCtx(bob), answered: true });
    for (let i = 0; i < 200; i++) {
      const again = i % 3 === 0
        ? h.store.decline(READ_SAVINGS, { ...personalCtx(bob), answered: true })
        : i % 3 === 1
          ? h.store.decline(READ_SAVINGS, { ...personalCtx(bot, { authority: auth.id }), answered: true })
          : h.store.decline(READ_SAVINGS, { ...personalCtx(bob), answered: false });
      assert.deepEqual(again, first);
    }
    assert.equal(h.log.keptSize - before, 1);
    // The owner's decline of an instance request, repeated by an agent holding the owner's authority.
    const aliceBot = agent('aliceBot', alice);
    const aliceAuth = h.store.grantAuthority(aliceBot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    const own = h.store.decline(READ_SAVINGS, { ...ctx(), answered: true });
    assert.deepEqual(h.store.decline(READ_SAVINGS, { ...ctx({ issuer: aliceBot, authority: aliceAuth.id }), answered: true }), own);
    assert.deepEqual(h.store.decline(READ_SAVINGS, { ...ctx({ issuer: carol }), answered: false }), own);
    assert.equal(h.log.keptSize - before, 2);
  });

  it('a member who answers, revokes and delegates in a loop is stopped by the act budget, and the owner is not', () => {
    let n = 0;
    let m = 0;
    const log = new AuditLog({ now: () => '2026-01-01T00:00:00Z', newId: () => `a${++m}` });
        const store = new GrantStore({ now: () => '2026-01-01T00:00:00Z', newId: () => `g${++n}`, audit: log, maxActs: 20 });
    store.install(APP, alice);
    store.declareRequests(APP, declared(), { by: alice });
    store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    let refusedWith = '';
    for (let i = 0; i < 100 && refusedWith === ''; i++) {
      try {
        const g = store.issue(READ_SAVINGS, {}, personalCtx(bob));
        store.revoke(g.id, bob);
      } catch (e) {
        refusedWith = (e as GrantError).reason;
      }
    }
    assert.equal(refusedWith, 'limit');
    const kept = log.keptSize;
    assert.ok(kept <= 20 + 10, `kept ${kept}`);
    // The owner still answers, gives access and declines.
    store.issue(READ_SAVINGS, {}, ctx());
    store.grantAccess(APP, carol, { actions: '*', resources: '*' }, alice);
    store.decline(READ_SAVINGS, { ...ctx({ request: 'other' }), answered: true });
    // A change of what the app asks for gives the member a fresh budget.
    store.declareRequests(APP, declared('b2'), { by: alice });
    assert.equal(store.issue(READ_SAVINGS, {}, personalCtx(bob)).person?.id, 'bob');
  });
});

describe('a revoked grant leaves its request declined', () => {
  it('the owner\'s revocation of an instance grant is remembered as a decline by the owner', () => {
    const h = members();
    const g = h.store.issue(READ_SAVINGS, {}, ctx());
    h.advance('PT1H');
    const before = h.log.keptSize;
    h.store.revoke(g.id, alice);
    for (const p of [alice, bob, null]) {
      assert.deepEqual(h.store.declined(asked(p)), { app: APP, request: 'readSavings', basis: 'b1', by: { id: 'alice', kind: 'person' }, at: h.now() });
    }
    assert.equal(h.store.held({ app: APP, request: 'readSavings', principal: alice }), false);
    // One kept record, the revocation's, which says the request is left declined.
    assert.equal(h.log.keptSize - before, 1);
    const [revoked] = h.log.query({ kind: 'grant.revoke' });
    assert.equal((revoked?.data as { declined?: unknown }).declined, true);
    // A later decline is the same decline, and gives the revocation's record.
    assert.deepEqual(h.store.decline(READ_SAVINGS, { ...ctx(), answered: true }), { remembered: true, record: revoked?.id });
    assert.equal(h.log.keptSize - before, 1);
  });

  it('a person\'s revocation of their personal grant is theirs, and the owner\'s revocation of it names the owner', () => {
    const h = members();
    const bobs = h.store.issue(READ_SAVINGS, {}, personalCtx(bob));
    const carols = h.store.issue(READ_SAVINGS, {}, personalCtx(carol));
    h.store.revoke(bobs.id, bob);
    h.store.revoke(carols.id, alice);
    assert.deepEqual(h.store.declined(askedMine(bob)), { app: APP, request: 'mine', basis: 'b1', person: { id: 'bob', kind: 'person' }, by: { id: 'bob', kind: 'person' }, at: h.now() });
    assert.deepEqual(h.store.declined(askedMine(carol)), { app: APP, request: 'mine', basis: 'b1', person: { id: 'carol', kind: 'person' }, by: { id: 'alice', kind: 'person' }, at: h.now() });
    assert.equal(h.store.declined(askedMine(alice)), null, 'only the slot of the revoked grant is declined');
    // The owner answering the request for herself does not lift carol's decline; carol can.
    h.store.issue(READ_SAVINGS, {}, personalCtx(alice));
    assert.ok(h.store.declined(askedMine(carol)));
    h.store.issue(READ_SAVINGS, {}, personalCtx(carol));
    assert.equal(h.store.declined(askedMine(carol)), null);
    assert.ok(h.store.declined(askedMine(bob)));
  });

  it('applies to code grants and to grants answered under authority', () => {
    const h = members();
    const code = h.store.issue(SCORING, {}, codeCtx());
    h.store.revoke(code.id, alice);
    assert.deepEqual(h.store.declined({ app: APP, request: 'scoring', principal: alice })?.by, { id: 'alice', kind: 'person' });
    const bot = agent('bobBot', bob);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, bob);
    const answered = h.store.issue(READ_SAVINGS, {}, personalCtx(bot, { authority: auth.id }));
    h.store.revoke(answered.id, bob);
    assert.deepEqual(h.store.declined(askedMine(bob))?.by, { id: 'bob', kind: 'person' });
  });

  it('a declaration that changes or removes the request forgets it', () => {
    const h = members();
    h.store.revoke(h.store.issue(READ_SAVINGS, {}, ctx()).id, alice);
    h.store.revoke(h.store.issue(READ_SAVINGS, {}, ctx({ request: 'kept' })).id, alice);
    h.store.revoke(h.store.issue(READ_SAVINGS, {}, ctx({ request: 'removed' })).id, alice);
    const next = declared().filter((d) => d.request !== 'removed').map((d) => (d.request === 'readSavings' && d.part === undefined ? { ...d, basis: 'b2' } : d));
    const result = h.store.declareRequests(APP, next, { by: alice });
    assert.equal(result.forgotten.length, 2);
    assert.equal(h.store.declined(asked(alice, { basis: 'b2' })), null);
    assert.equal(h.store.declined(asked(alice, { request: 'removed' })), null);
    assert.ok(h.store.declined(asked(alice, { request: 'kept' })), 'an unchanged request stays declined');
  });

  it('a snapshot keeps it, and restore accepts it', () => {
    const h = members();
    h.store.revoke(h.store.issue(READ_SAVINGS, {}, personalCtx(carol)).id, alice);
    h.store.revoke(h.store.issue(READ_SAVINGS, {}, ctx()).id, alice);
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    assert.equal(snap.declines.length, 2);
    const copy = new GrantStore({ now: h.now, newId: () => 'copy1' });
    copy.restore(snap);
    assert.deepEqual(copy.snapshot(), snap);
    assert.deepEqual(copy.declined(askedMine(carol)), h.store.declined(askedMine(carol)));
    assert.deepEqual(copy.declined(asked(alice)), h.store.declined(asked(alice)));
  });

  it('every other death leaves no decline: replacement, a decline, withdrawal, expiry, purging and a revoked authority', () => {
    const h = members();
    // Replacement by a new answer.
    h.store.issue(READ_SAVINGS, {}, ctx());
    h.store.issue(READ_SAVINGS, {}, ctx());
    assert.equal(h.store.declined(asked(alice)), null);
    // Expiry, and the purging that follows it.
    h.store.issue({ ...READ_SAVINGS, duration: 'PT1H' }, {}, ctx({ request: 'other' }));
    h.advance('PT2H');
    h.store.issue(READ_SAVINGS, {}, ctx({ request: 'kept' }));
    assert.equal(h.store.list({ app: APP, kind: 'capability' }).some((g) => g.request === 'other'), false, 'the expired grant was purged');
    assert.equal(h.store.declined(asked(alice, { request: 'other' })), null);
    // Withdrawal by a changed declaration.
    h.store.issue(READ_SAVINGS, {}, ctx({ request: 'changed' }));
    h.store.declareRequests(APP, declared().map((d) => (d.request === 'changed' ? { ...d, basis: 'b3' } : d)), { by: alice });
    assert.equal(h.store.declined(asked(alice, { request: 'changed', basis: 'b3' })), null);
    // The revocation of the authority a grant was answered under.
    const bot = agent('bobBot', bob);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, bob);
    const answered = h.store.issue(READ_SAVINGS, {}, personalCtx(bot, { authority: auth.id }));
    assert.deepEqual(h.store.revoke(auth.id, bob), [auth.id, answered.id]);
    assert.equal(h.store.held({ app: APP, request: 'mine', principal: bob }), false);
    assert.equal(h.store.declined(askedMine(bob)), null);
    // Revoking an access grant revokes nothing that answers a request.
    const access = h.store.list({ kind: 'access', holder: 'carol', valid: true })[0];
    h.store.revoke(access?.id as string, alice);
    assert.equal(h.store.declined(askedMine(carol)), null);
  });

  it('takes the room of the grant it replaces, and gives it to the answer that lifts it', () => {
    let n = 0;
    const store = new GrantStore({ now: () => '2026-01-01T00:00:00Z', newId: () => `g${++n}`, maxPerInstance: 4 });
    store.install(APP, alice);
    store.declareRequests(APP, declared(), { by: alice });
    const grants = ['readSavings', 'other', 'kept'].map((request) => store.issue(READ_SAVINGS, {}, ctx({ request })));
    for (const g of grants) store.revoke(g.id, alice);
    assert.equal(store.snapshot().declines.length, 3);
    assert.equal(store.list({ app: APP }).length, 1, 'only the root access grant is left');
    // The room is as it was: full, so a new request does not fit, but allowing a declined one again does.
    assert.throws(() => store.issue(READ_SAVINGS, {}, ctx({ request: 'later' })), (e: unknown) => e instanceof GrantError && e.reason === 'limit');
    store.issue(READ_SAVINGS, {}, ctx({ request: 'other' }));
    assert.equal(store.snapshot().declines.length, 2);
  });
});
