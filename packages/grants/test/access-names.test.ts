import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, type AuthorizationResult } from '../src/index.ts';
import { APP, READ_SAVINGS, agent, alice, bob, ctx, installed, op } from './helpers.ts';

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

function denied(r: AuthorizationResult, code = 'grant.denied'): void {
  assert.equal(r.allowed, false);
  if (!r.allowed) assert.equal(r.code, code);
}

describe('what a part exports, in access lists', () => {
  it('an access list names a part\'s exported action or entry as part.name, matched exactly', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: ['setGoal', 'budget.logDeposit'], resources: ['goal', 'budget.remaining'] }, alice);
    assert.equal(h.store.authorizeAction({ app: APP, principal: bob, action: 'budget.logDeposit' }).allowed, true);
    assert.equal(h.store.authorizeAction({ app: APP, principal: bob, action: 'setGoal' }).allowed, true);
    denied(h.store.authorizeAction({ app: APP, principal: bob, action: 'budget.other' }));
    denied(h.store.authorizeAction({ app: APP, principal: bob, action: 'budget' }));
    denied(h.store.authorizeAction({ app: APP, principal: bob, action: 'logDeposit' }));
    denied(h.store.authorizeAction({ app: APP, principal: bob, action: 'other.logDeposit' }));
    assert.equal(h.store.authorizeResource({ app: APP, principal: bob, resource: 'budget.remaining' }).allowed, true);
    denied(h.store.authorizeResource({ app: APP, principal: bob, resource: 'budget.logDeposit' }));
    denied(h.store.authorizeResource({ app: APP, principal: bob, resource: 'remaining' }));
  });

  it('access to every action covers a part\'s exported action', () => {
    const h = installed();
    assert.equal(h.store.authorizeAction({ app: APP, principal: alice, action: 'budget.logDeposit' }).allowed, true);
  });

  it('delegation narrows such names and never widens them', () => {
    const h = installed();
    const member = h.store.grantAccess(APP, bob, { actions: ['setGoal', 'budget.logDeposit'], resources: ['budget.remaining'] }, alice);
    const bot = agent('bot', bob);
    h.store.delegate(member.id, bot, { actions: ['budget.logDeposit'], resources: [] }, bob);
    assert.equal(h.store.authorizeAction({ app: APP, principal: bot, action: 'budget.logDeposit' }).allowed, true);
    denied(h.store.authorizeAction({ app: APP, principal: bot, action: 'setGoal' }));
    throwsReason(() => h.store.delegate(member.id, agent('other', bob), { actions: ['budget.other'] }, bob), 'widen');
    throwsReason(() => h.store.delegate(member.id, agent('other', bob), { resources: ['budget.logDeposit'] }, bob), 'widen');
  });

  it('refuses anything that is not a name or one part and a name', () => {
    const h = installed();
    for (const bad of ['a.b.c', '.a', 'a.', 'a..b', 'A.b', 'a.B', 'a b', 'a.true', 'null.a', 'in.a', 'a.in', 'a/b', '']) {
      throwsReason(() => h.store.grantAccess(APP, bob, { actions: [bad], resources: [] }, alice), 'invalid');
      throwsReason(() => h.store.grantAccess(APP, bob, { actions: [], resources: [bad] }, alice), 'invalid');
      denied(h.store.authorizeAction({ app: APP, principal: alice, action: bad }));
      denied(h.store.authorizeResource({ app: APP, principal: alice, resource: bad }));
    }
  });

  it('a role is a plain name and never part.name', () => {
    const h = installed();
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: [], resources: [], roles: ['budget.lead'] }, alice), 'invalid');
  });
});

describe('a call that repeats an effect already made', () => {
  it('needs a grant that covers it and is not counted against the rate', () => {
    const h = installed();
    const g = h.store.issue({ ...READ_SAVINGS, rate: { count: 2, per: 'PT1H' } }, {}, ctx());
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    for (let i = 0; i < 5; i++) assert.equal(h.store.authorizeOperation(op('transactions.read', { repeated: true })).allowed, true);
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
    // A repeat is still allowed when the rate is used up, and uses nothing.
    assert.equal(h.store.authorizeOperation(op('transactions.read', { repeated: true })).allowed, true);
    h.advance('PT1H');
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
    // With the grant revoked nothing covers the repeat.
    h.store.revoke(g.id, alice);
    denied(h.store.authorizeOperation(op('transactions.read', { repeated: true })));
  });

  it('is refused for a scope or an input the grant does not cover', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: undefined, where: "input.kind == 'savings'" }, {}, ctx());
    assert.equal(h.store.authorizeOperation(op('transactions.read', { repeated: true, input: { kind: 'savings' } })).allowed, true);
    denied(h.store.authorizeOperation(op('transactions.read', { repeated: true, input: { kind: 'checking' } })));
    denied(h.store.authorizeOperation(op('transfers.create', { repeated: true, input: { kind: 'savings' } })));
  });

  it('takes only true or false', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    denied(h.store.authorizeOperation(op('transactions.read', { repeated: 'yes' })));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { repeated: false })).allowed, true);
  });
});
