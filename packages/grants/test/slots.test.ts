import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuditLog, GrantError, GrantStore } from '../src/index.ts';
import { APP, CONTRACT, READ_SAVINGS, START, agent, alice, bob, ctx, declared, harness, installed, op, personalCtx, plus } from './helpers.ts';

const ONE_A_DAY = { ...READ_SAVINGS, rate: { count: 1, per: 'P1D' } };

function members() {
  const h = installed();
  h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
  return h;
}

function usesIn(h: ReturnType<typeof installed>, rounds: number, each: (round: number) => void): number {
  let allowed = 0;
  for (let round = 0; round < rounds; round++) {
    each(round);
    for (let i = 0; i < 3; i++) if (h.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed) allowed++;
  }
  return allowed;
}

describe('counted uses belong to the answer slot', () => {
  it('an agent cannot reset a rate by answering under a delegated authority and revoking it', () => {
    const h = installed();
    const a = agent('botA', alice);
    const b = agent('botB', alice);
    const auth = h.store.grantAuthority(a, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    let allowed = 0;
    for (let round = 0; round < 5; round++) {
      const sub = h.store.delegate(auth.id, b, {}, a);
      h.store.issue(ONE_A_DAY, {}, ctx({ issuer: b, authority: sub.id }));
      for (let i = 0; i < 3; i++) if (h.store.authorizeOperation(op()).allowed) allowed++;
      h.store.revoke(sub.id, a);
    }
    assert.equal(allowed, 1);
  });

  it('nor a person by revoking their answer and answering again', () => {
    const h = members();
    const allowed = usesIn(h, 5, () => {
      const g = h.store.issue(ONE_A_DAY, {}, personalCtx(bob));
      h.store.authorizeOperation(op('transactions.read', { principal: bob }));
      h.store.revoke(g.id, bob);
      h.store.issue(ONE_A_DAY, {}, personalCtx(bob));
    });
    assert.equal(allowed, 0, 'the one use of the day was spent before the revocation');
    h.advance('P1D');
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed, true);
  });

  it('nor by letting an answer expire and answering again', () => {
    const h = members();
    h.store.issue({ ...ONE_A_DAY, duration: 'PT1H' }, {}, personalCtx(bob));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed, true);
    h.advance('PT2H');
    const again = h.store.issue({ ...ONE_A_DAY, duration: 'PT1H' }, {}, personalCtx(bob));
    assert.equal(again.expiresAt, plus(START, 'PT3H'), 'a new answer after the old one is dead starts a new lifetime');
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed, false);
  });

  it('nor through a snapshot, which carries the slot and is checked on restore', () => {
    const h = members();
    const g = h.store.issue(ONE_A_DAY, {}, personalCtx(bob));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed, true);
    h.store.revoke(g.id, bob);
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    assert.deepEqual(snap.slots, [{ app: APP, request: 'mine', person: { id: 'bob', kind: 'person' }, rate: { count: 1, per: 'P1D' }, uses: [[START, 1]] }]);
    const h2 = harness(START, { newId: (() => { let k = 0; return () => `r${++k}`; })() });
    h2.store.restore(snap);
    h2.store.issue(ONE_A_DAY, {}, personalCtx(bob));
    assert.equal(h2.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed, false);
    for (const edit of [
      (x: Record<string, unknown>) => (x.request = 'undeclared'),
      (x: Record<string, unknown>) => delete x.person,
      (x: Record<string, unknown>) => (x.rate = { count: 0, per: 'P1D' }),
      (x: Record<string, unknown>) => (x.uses = []),
      (x: Record<string, unknown>) => (x.app = { ...APP, instance: 'nowhere' }),
    ]) {
      const copy = JSON.parse(JSON.stringify(snap));
      edit(copy.slots[0]);
      assert.throws(() => harness().store.restore(copy), (e: unknown) => e instanceof GrantError && e.reason === 'tampered');
    }
  });

  it('are kept per person and per request, and cleared only when the request is removed or its basis changes', () => {
    const h = members();
    h.store.issue(ONE_A_DAY, {}, personalCtx(bob));
    h.store.issue(ONE_A_DAY, {}, personalCtx(alice));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed, true);
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: alice })).allowed, true, 'another person\'s slot');
    // A change to another request keeps this slot.
    h.store.declareRequests(APP, declared().map((d) => (d.request === 'other' && d.part === undefined ? { ...d, basis: 'b2' } : d)), { by: alice });
    h.store.issue(ONE_A_DAY, {}, personalCtx(bob));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed, false);
    // A new basis for this request is a new request: asked again, and counted afresh.
    h.store.declareRequests(APP, declared('b9'), { by: alice });
    h.store.issue(ONE_A_DAY, {}, personalCtx(bob));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: bob })).allowed, true);
  });

  it('stay bounded: a slot with nothing left in its window is forgotten', () => {
    const h = members();
    const g = h.store.issue(ONE_A_DAY, {}, personalCtx(bob));
    h.store.authorizeOperation(op('transactions.read', { principal: bob }));
    h.store.revoke(g.id, bob);
    assert.equal(h.store.snapshot().slots.length, 1);
    h.advance('P2D');
    h.store.issue(READ_SAVINGS, {}, ctx({ request: 'other' }));
    assert.equal(h.store.snapshot().slots.length, 0);
  });
});

describe('a decline answers the slot too', () => {
  it('a decline by someone entitled replaces the answer in force, and the slot\'s uses stay', () => {
    const h = installed();
    const g = h.store.issue(ONE_A_DAY, {}, ctx());
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    const d = h.store.decline(ONE_A_DAY, { ...ctx(), answered: true });
    assert.equal(h.store.held({ app: APP, request: 'readSavings', principal: alice }), false);
    assert.ok(h.store.declined({ app: APP, request: 'readSavings', principal: alice }));
    assert.equal(h.store.authorizeOperation(op()).allowed, false);
    assert.equal(h.store.get(g.id), undefined);
    const revoked = h.log.query({ kind: 'grant.revoke' }).find((r) => (r.data as { grant: string }).grant === g.id);
    assert.equal(revoked?.cause, d.record);
    assert.equal((revoked?.data as { replaced?: boolean }).replaced, true);
    // Answering again forgets the decline and starts from the uses already counted.
    h.store.issue(ONE_A_DAY, {}, ctx());
    assert.equal(h.store.declined({ app: APP, request: 'readSavings', principal: alice }), null);
    assert.equal(h.store.authorizeOperation(op()).allowed, false);
  });

  it('a decline nobody answered never touches an answer in force, and writes nothing', () => {
    const h = members();
    h.store.issue(ONE_A_DAY, {}, ctx());
    const before = h.log.size;
    assert.deepEqual(h.store.decline(ONE_A_DAY, { ...ctx({ issuer: bob }), answered: false }), { remembered: false, inForce: true });
    assert.equal(h.log.size, before);
    assert.equal(h.store.held({ app: APP, request: 'readSavings', principal: bob }), true);
  });
});

describe('acts under an authority are counted against its root authority', () => {
  function bounded(maxActs: number) {
    let n = 0;
    let m = 0;
    const log = new AuditLog({ now: () => START, newId: () => `a${++m}` });
    const store = new GrantStore({ now: () => START, newId: () => `g${++n}`, audit: log, maxActs });
    store.install(APP, alice);
    store.declareRequests(APP, declared(), { by: alice });
    return { store, log };
  }

  it('the owner\'s agent cannot write records kept for life without bound', () => {
    const { store, log } = bounded(10);
    const bot = agent('bot', alice);
    const auth = store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    let refused = '';
    for (let i = 0; i < 100 && refused === ''; i++) {
      try {
        store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: auth.id }));
        store.decline(READ_SAVINGS, { ...ctx({ request: 'other', issuer: bot, authority: auth.id }), answered: true });
        store.issue(READ_SAVINGS, {}, ctx({ request: 'other', issuer: bot, authority: auth.id }));
      } catch (e) {
        refused = (e as GrantError).reason;
      }
    }
    assert.equal(refused, 'limit');
    assert.ok(log.keptSize <= 1 + 1 + 10 * 2 + 2, `kept ${log.keptSize}`);
    // The owner's own acts are not counted; a new authority starts a new count.
    store.issue(READ_SAVINGS, {}, ctx());
    const fresh = store.grantAuthority(agent('bot2', alice), { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    store.issue(READ_SAVINGS, {}, ctx({ issuer: agent('bot2', alice), authority: fresh.id }));
  });

  it('a member giving new authority in a loop is still bounded by the member\'s own budget', () => {
    const { store, log } = bounded(6);
    store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    let refused = '';
    for (let i = 0; i < 50 && refused === ''; i++) {
      try {
        const bot = agent(`b${i}`, bob);
        const auth = store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, bob);
        store.issue(READ_SAVINGS, {}, personalCtx(bot, { authority: auth.id }));
        store.revoke(auth.id, bob);
      } catch (e) {
        refused = (e as GrantError).reason;
      }
    }
    assert.equal(refused, 'limit');
    assert.ok(log.keptSize <= 4 + 6 * 2, `kept ${log.keptSize}`);
  });

  it('acts under a delegated authority count against the root one', () => {
    const { store } = bounded(4);
    const a = agent('a', alice);
    const auth = store.grantAuthority(a, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    let made = 0;
    try {
      for (let i = 0; i < 20; i++) {
        const sub = store.delegate(auth.id, agent(`s${i}`, alice), {}, a);
        store.issue(READ_SAVINGS, {}, ctx({ issuer: agent(`s${i}`, alice), authority: sub.id }));
        made++;
      }
    } catch (e) {
      assert.equal((e as GrantError).reason, 'limit');
    }
    assert.equal(made, 4);
  });
});
