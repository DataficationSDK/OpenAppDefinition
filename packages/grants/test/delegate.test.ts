import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError } from '../src/index.ts';
import { APP, CONTRACT, READ_SAVINGS, START, agent, alice, bob, ctx, installed, op, person, plus } from './helpers.ts';

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

const appPrincipal = { id: APP.instance, kind: 'app' as const };

describe('delegate', () => {
  it('derives a narrower access grant for an agent', () => {
    const h = installed();
    const bot = agent('bot', alice);
    const g = h.store.delegate('g1', bot, { actions: ['setGoal'], resources: ['goal'], duration: 'P7D' }, alice);
    assert.equal(g.parent, 'g1');
    assert.deepEqual(g.holder, { id: 'bot', kind: 'agent' });
    assert.deepEqual(g.issuer, { id: 'alice', kind: 'person' });
    assert.deepEqual(g.actions, ['setGoal']);
    assert.equal(g.expiresAt, plus(START, 'P7D'));
    assert.equal(h.log.query({ kind: 'grant.delegate' }).length, 1);
  });

  it('only lets the holder delegate', () => {
    const h = installed();
    throwsReason(() => h.store.delegate('g1', agent('bot'), {}, bob), 'forbidden');
    throwsReason(() => h.store.delegate('g1', agent('bot'), {}, { id: 'alice', kind: 'agent' }), 'forbidden');
    throwsReason(() => h.store.delegate('nope', agent('bot'), {}, alice), 'unknown');
  });

  it('refuses to widen in any dimension', () => {
    const h = installed();
    const child = h.store.delegate('g1', bob, { actions: ['a', 'b'], resources: ['r'], expiresAt: plus(START, 'P10D'), rate: { count: 5, per: 'P1D' } }, alice);
    throwsReason(() => h.store.delegate(child.id, agent('x'), { actions: ['a', 'c'] }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { actions: '*' }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { resources: ['r', 's'] }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { expiresAt: plus(START, 'P11D') }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { duration: 'P11D' }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { rate: { count: 6, per: 'P1D' } }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { app: { id: 'x', instance: 'y' } } as never, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { scopes: ['a'] } as never, bob), 'widen');
  });

  it('inherits the parent rate and expiry, and adds conditions', () => {
    const h = installed();
    const g = h.store.grantAuthority(agent('bot', alice), { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'], where: 'input.a == 1', rate: { count: 5, per: 'P1D' }, expiresAt: plus(START, 'P2D') }, alice);
    const child = h.store.delegate(g.id, agent('sub', alice), { where: 'input.b == 2', scopes: ['transactions.read'] }, agent('bot', alice));
    assert.deepEqual(child.where, ['input.a == 1', 'input.b == 2']);
    assert.deepEqual(child.rate, g.rate);
    assert.equal(child.expiresAt, g.expiresAt);
    assert.equal(child.contract, CONTRACT);
    throwsReason(() => h.store.delegate(g.id, agent('sub', alice), { scopes: ['transactions.write'] }, agent('bot', alice)), 'widen');
  });

  it('never delegates capability or code grants, nor any grant to its own holder', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, {}, ctx());
    throwsReason(() => h.store.delegate(g.id, agent('bot'), {}, appPrincipal), 'forbidden');
    throwsReason(() => h.store.delegate(g.id, appPrincipal, {}, appPrincipal), 'forbidden');
    throwsReason(() => h.store.delegate(g.id, appPrincipal, {}, alice), 'forbidden');
    throwsReason(() => h.store.delegate('g1', alice, {}, alice), 'forbidden');
    const bot = agent('bot', alice);
    const access = h.store.delegate('g1', bot, {}, alice);
    throwsReason(() => h.store.delegate(access.id, bot, {}, bot), 'forbidden');
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read'] }, alice);
    throwsReason(() => h.store.delegate(auth.id, bot, {}, bot), 'forbidden');
    throwsReason(() => h.store.grantAuthority(alice, { contract: CONTRACT, scopes: ['transactions.read'] }, alice), 'forbidden');
  });

  it('refuses to delegate an expired or revoked grant', () => {
    const h = installed();
    const child = h.store.delegate('g1', bob, { duration: 'P1D' }, alice);
    h.advance('P1D');
    // An expired or revoked grant is purged, so it is no longer there to delegate.
    throwsReason(() => h.store.delegate(child.id, agent('x'), {}, bob), 'unknown');
    const h2 = installed();
    const c2 = h2.store.delegate('g1', bob, {}, alice);
    h2.store.revoke('g1', alice);
    throwsReason(() => h2.store.delegate(c2.id, agent('x'), {}, bob), 'unknown');
    // A grant not valid yet (the clock went back) is not purged, and is refused as inactive.
    const h3 = installed();
    h3.advance('PT1H');
    const later = h3.store.delegate('g1', bob, {}, alice);
    h3.set(START);
    throwsReason(() => h3.store.delegate(later.id, agent('x'), {}, bob), 'inactive');
  });

  it('refuses a child that would expire immediately', () => {
    const h = installed();
    throwsReason(() => h.store.delegate('g1', bob, { expiresAt: START }, alice), 'invalid');
  });

  it('supports chains 16 deep below the root, each valid only while every ancestor is', () => {
    const h = installed();
    let id = 'g1';
    let holder = alice;
    const ids = [id];
    for (let i = 0; i < 16; i++) {
      const next = agent(`a${i}`, alice);
      id = h.store.delegate(id, next, { actions: ['setGoal'] }, holder).id;
      holder = next;
      ids.push(id);
    }
    throwsReason(() => h.store.delegate(id, agent('a16', alice), { actions: ['setGoal'] }, holder), 'limit');
    assert.deepEqual(h.store.chain(id).map((g) => g.id), ids);
    assert.equal(h.store.authorizeAction({ app: APP, principal: holder, action: 'setGoal' }).allowed, true);
    const purged = h.store.revoke(ids[10] as string, agent('a8', alice));
    assert.deepEqual(purged, ids.slice(10));
    assert.equal(h.store.authorizeAction({ app: APP, principal: holder, action: 'setGoal' }).allowed, false);
    assert.deepEqual(h.store.validity(id), { valid: false, reason: 'unknown' });
    assert.equal(h.store.validity(ids[9] as string).valid, true);
  });
});

describe('revoke', () => {
  it('invalidates every descendant at once', () => {
    const h = installed();
    const a = h.store.delegate('g1', bob, { actions: ['x'] }, alice);
    const b = h.store.delegate(a.id, agent('bot'), {}, bob);
    const ids = h.store.revoke(a.id, bob);
    assert.deepEqual(ids, [a.id, b.id]);
    // Both are purged; the revocation record names both.
    assert.equal(h.store.get(a.id), undefined);
    assert.equal(h.store.get(b.id), undefined);
    assert.deepEqual((h.log.query({ kind: 'grant.revoke' })[0]?.data as { descendants: string[] }).descendants, [b.id]);
    assert.equal(h.store.authorizeAction({ app: APP, principal: agent('bot'), action: 'x' }).allowed, false);
    assert.equal(h.log.query({ kind: 'grant.revoke' }).length, 1);
  });

  it('is permitted for the holder, the issuer, and any ancestor holder or issuer', () => {
    const h = installed();
    for (const who of [agent('sub', bob), agent('bot', bob), bob, alice]) {
      const a = h.store.list({ kind: 'access', holder: 'bob' })[0] ?? h.store.delegate('g1', bob, {}, alice);
      const b = h.store.list({ kind: 'access', holder: 'bot' })[0] ?? h.store.delegate(a.id, agent('bot', bob), {}, bob);
      const c = h.store.delegate(b.id, agent('sub', bob), {}, agent('bot', bob));
      assert.doesNotThrow(() => h.store.revoke(c.id, who));
    }
  });

  it('is refused for anyone else, and the refusal is recorded', () => {
    const h = installed();
    const a = h.store.delegate('g1', bob, {}, alice);
    const sibling = h.store.delegate('g1', person('carol'), {}, alice);
    throwsReason(() => h.store.revoke(a.id, person('carol')), 'forbidden');
    throwsReason(() => h.store.revoke('g1', bob), 'forbidden');
    throwsReason(() => h.store.revoke(sibling.id, { id: 'bob', kind: 'agent' }), 'forbidden');
    throwsReason(() => h.store.revoke('missing', alice), 'unknown');
    assert.equal(h.log.query({ kind: 'grant.deny' }).length, 4);
    assert.equal(h.store.validity(a.id).valid, true);
  });

  it('purges the grant, so revoking it again finds nothing and records nothing more', () => {
    const h = installed();
    h.store.revoke('g1', alice);
    h.advance('PT1H');
    throwsReason(() => h.store.revoke('g1', alice), 'unknown');
    assert.equal(h.store.get('g1'), undefined);
    assert.equal(h.log.query({ kind: 'grant.revoke' }).length, 1);
  });

  it('takes effect before the next operation', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, {}, ctx());
    assert.ok(g);
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    h.store.revoke(g.id, alice);
    const r = h.store.authorizeOperation(op());
    assert.equal(r.allowed, false);
  });

  it('stays revoked even if the clock goes backwards', () => {
    const h = installed();
    h.advance('P1D');
    h.store.revoke('g1', alice);
    h.set(START);
    assert.equal(h.store.validity('g1').valid, false);
  });
});

describe('inspection', () => {
  it('lists, gets and walks grants', () => {
    const h = installed();
    const a = h.store.delegate('g1', bob, { actions: ['x'] }, alice);
    const b = h.store.delegate(a.id, agent('bot'), {}, bob);
    const c = h.store.delegate('g1', person('carol'), {}, alice);
    assert.equal(h.store.list().length, 4);
    assert.deepEqual(h.store.list({ holder: 'bob' }).map((g) => g.id), [a.id]);
    assert.deepEqual(h.store.list({ issuer: 'alice' }).map((g) => g.id), ['g1', a.id, c.id]);
    assert.deepEqual(h.store.list({ parent: null }).map((g) => g.id), ['g1']);
    assert.deepEqual(h.store.list({ parent: 'g1' }).map((g) => g.id), [a.id, c.id]);
    assert.deepEqual(h.store.descendants('g1').map((g) => g.id), [a.id, c.id, b.id]);
    assert.deepEqual(h.store.chain(b.id).map((g) => g.id), ['g1', a.id, b.id]);
    assert.deepEqual(h.store.chain('nope'), []);
    h.store.revoke(a.id, alice);
    // A revoked grant and those below it are purged.
    assert.deepEqual(h.store.list({ valid: true }).map((g) => g.id), ['g1', c.id]);
    assert.deepEqual(h.store.list({ valid: false }).map((g) => g.id), []);
    assert.deepEqual(h.store.list().map((g) => g.id), ['g1', c.id]);
    assert.deepEqual(h.store.list({ app: { instance: 'other' } }), []);
  });

  it('reports why a grant is not valid', () => {
    const h = installed();
    const a = h.store.delegate('g1', bob, { duration: 'P1D' }, alice);
    const b = h.store.delegate(a.id, agent('bot'), { duration: 'PT1H' }, bob);
    assert.deepEqual(h.store.validity(b.id), { valid: true });
    h.advance('PT1H');
    assert.deepEqual(h.store.validity(b.id), { valid: false, reason: 'expired', grant: b.id });
    h.advance('P1D');
    assert.deepEqual(h.store.validity(b.id), { valid: false, reason: 'expired', grant: b.id });
    const c = h.store.delegate('g1', person('carol'), {}, alice);
    // The expired grants were purged by that change.
    assert.deepEqual(h.store.validity(b.id), { valid: false, reason: 'unknown' });
    const d = h.store.delegate(c.id, agent('x'), {}, person('carol'));
    h.set(plus(START, 'PT1H'));
    assert.deepEqual(h.store.validity(d.id), { valid: false, reason: 'notYetValid', grant: d.id });
    h.advance('P1DT1H');
    h.store.revoke(c.id, alice);
    assert.deepEqual(h.store.validity(d.id), { valid: false, reason: 'unknown' });
    assert.deepEqual(h.store.validity('none'), { valid: false, reason: 'unknown' });
  });

  it('reports an expired ancestor', () => {
    const h = installed();
    const a = h.store.delegate('g1', bob, { duration: 'P1D' }, alice);
    const b = h.store.delegate(a.id, agent('bot'), {}, bob);
    assert.equal(b.expiresAt, a.expiresAt);
    h.set(plus(START, 'P1D'));
    assert.deepEqual(h.store.validity(b.id), { valid: false, reason: 'expired', grant: b.id });
  });

  it('reports a broken clock as invalid and denies under it', () => {
    const h = installed();
    for (const bad of ['yesterday', '2026-01-01', '2026-13-01T00:00:00Z', '']) {
      h.set(bad);
      assert.deepEqual(h.store.validity('g1'), { valid: false, reason: 'clock' });
      assert.equal(h.store.authorizeAction({ app: APP, principal: alice, action: 'x' }).allowed, false);
      assert.deepEqual(h.store.list({ valid: true }), []);
      throwsReason(() => h.store.delegate('g1', bob, {}, alice), 'clock');
    }
  });

  it('hands out frozen grants', () => {
    const h = installed();
    const g = h.store.get('g1');
    assert.ok(g);
    assert.throws(() => {
      (g as { actions: unknown }).actions = [];
    });
    assert.equal(h.store.get('g1')?.actions, '*');
  });
});
