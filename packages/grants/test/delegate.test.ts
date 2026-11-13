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
    const g = h.store.issue({ ...READ_SAVINGS, where: 'input.a == 1' }, {}, ctx());
    assert.ok(g);
    const child = h.store.delegate(g.id, appPrincipal, { where: 'input.b == 2', scopes: ['transactions.read'] }, appPrincipal);
    assert.deepEqual(child.where, ['input.a == 1', 'input.b == 2']);
    assert.deepEqual(child.rate, g.rate);
    assert.equal(child.expiresAt, g.expiresAt);
    assert.equal(child.capability, 'bank');
    assert.equal(child.contract, CONTRACT);
    throwsReason(() => h.store.delegate(g.id, appPrincipal, { scopes: ['transactions.write'] }, appPrincipal), 'widen');
  });

  it('keeps capability and code grants with their app instance', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, {}, ctx());
    assert.ok(g);
    throwsReason(() => h.store.delegate(g.id, agent('bot'), {}, appPrincipal), 'forbidden');
    throwsReason(() => h.store.delegate(g.id, appPrincipal, {}, alice), 'forbidden');
  });

  it('refuses to delegate an expired or revoked grant', () => {
    const h = installed();
    const child = h.store.delegate('g1', bob, { duration: 'P1D' }, alice);
    h.advance('P1D');
    throwsReason(() => h.store.delegate(child.id, agent('x'), {}, bob), 'inactive');
    const h2 = installed();
    const c2 = h2.store.delegate('g1', bob, {}, alice);
    h2.store.revoke('g1', alice);
    throwsReason(() => h2.store.delegate(c2.id, agent('x'), {}, bob), 'inactive');
  });

  it('refuses a child that would expire immediately', () => {
    const h = installed();
    throwsReason(() => h.store.delegate('g1', bob, { expiresAt: START }, alice), 'invalid');
  });

  it('supports chains of any depth, each valid only while every ancestor is', () => {
    const h = installed();
    let id = 'g1';
    let holder = alice;
    const ids = [id];
    for (let i = 0; i < 40; i++) {
      const next = agent(`a${i}`);
      id = h.store.delegate(id, next, { actions: ['setGoal'] }, holder).id;
      holder = next;
      ids.push(id);
    }
    assert.deepEqual(h.store.chain(id).map((g) => g.id), ids);
    assert.equal(h.store.authorizeAction({ app: APP, principal: holder, action: 'setGoal' }).allowed, true);
    h.store.revoke(ids[20] as string, agent('a18'));
    assert.equal(h.store.authorizeAction({ app: APP, principal: holder, action: 'setGoal' }).allowed, false);
    assert.deepEqual(h.store.validity(id), { valid: false, reason: 'ancestorRevoked', grant: ids[20] });
  });
});

describe('revoke', () => {
  it('invalidates every descendant at once', () => {
    const h = installed();
    const a = h.store.delegate('g1', bob, { actions: ['x'] }, alice);
    const b = h.store.delegate(a.id, agent('bot'), {}, bob);
    const ids = h.store.revoke(a.id, bob);
    assert.deepEqual(ids, [a.id, b.id]);
    assert.equal(h.store.get(a.id)?.revokedAt, START);
    assert.equal(h.store.get(b.id)?.revokedAt, undefined);
    assert.deepEqual(h.store.validity(b.id), { valid: false, reason: 'ancestorRevoked', grant: a.id });
    assert.equal(h.store.authorizeAction({ app: APP, principal: agent('bot'), action: 'x' }).allowed, false);
    assert.equal(h.log.query({ kind: 'grant.revoke' }).length, 1);
  });

  it('is permitted for the holder, the issuer, and any ancestor holder or issuer', () => {
    const h = installed();
    const a = h.store.delegate('g1', bob, {}, alice);
    const b = h.store.delegate(a.id, agent('bot'), {}, bob);
    const c = h.store.delegate(b.id, agent('sub'), {}, agent('bot'));
    for (const who of [agent('sub'), agent('bot'), bob, alice]) {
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

  it('is idempotent', () => {
    const h = installed();
    h.store.revoke('g1', alice);
    h.advance('PT1H');
    h.store.revoke('g1', alice);
    assert.equal(h.store.get('g1')?.revokedAt, START);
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
    assert.deepEqual(h.store.list({ valid: true }).map((g) => g.id), ['g1', c.id]);
    assert.deepEqual(h.store.list({ valid: false }).map((g) => g.id), [a.id, b.id]);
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
    const d = h.store.delegate(c.id, agent('x'), {}, person('carol'));
    h.store.revoke(c.id, alice);
    assert.deepEqual(h.store.validity(d.id), { valid: false, reason: 'ancestorRevoked', grant: c.id });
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
