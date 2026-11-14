import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APP, READ_SAVINGS, agent, alice, ctx, installed, op } from './helpers.ts';

describe('the grant store records its own audit trail', () => {
  it('records issue, delegation, denial and revocation, linked to their cause', () => {
    const h = installed();
    const action = h.log.append({ app: APP, kind: 'action', principal: alice, surface: 'visual', data: { action: 'approve' }, outcome: 'ok' });
    const g = h.store.issue(READ_SAVINGS, {}, ctx({ cause: action.id }));
    assert.ok(g);
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: ['logDeposit'] }, alice, { cause: action.id });
    h.store.authorizeAction({ app: APP, principal: bot, action: 'setGoal', cause: action.id });
    h.store.revoke(g.id, alice, { cause: action.id });
    const effects = h.log.effects(action.id).map((r) => r.kind);
    assert.deepEqual(effects, ['grant.issue', 'grant.delegate', 'grant.deny', 'grant.revoke']);
    const issued = h.log.query({ kind: 'grant.issue', cause: action.id })[0];
    assert.equal((issued?.data as { grant: { id: string } }).grant.id, g.id);
    assert.deepEqual(issued?.principal, { id: 'alice', kind: 'person' });
    const deny = h.log.query({ kind: 'grant.deny' })[0];
    assert.equal(deny?.outcome, 'error');
    assert.equal(deny?.error?.code, 'grant.denied');
    assert.deepEqual(deny?.data, { check: 'action', action: 'setGoal' });
    assert.deepEqual(h.log.why(deny?.id as string).map((r) => r.id), [action.id, deny?.id]);
  });

  it('records rate-limit and expiry codes on denials, without operation input', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'P1D' } }, {}, ctx());
    h.store.authorizeOperation(op('transactions.read', { input: { secret: 'pin-1234' } }));
    h.store.authorizeOperation(op('transactions.read', { input: { secret: 'pin-1234' } }));
    const deny = h.log.query({ kind: 'grant.deny' })[0];
    assert.equal(deny?.error?.code, 'grant.rateLimited');
    assert.ok(!JSON.stringify(deny).includes('pin-1234'));
    assert.deepEqual(deny?.principal, { id: 'alice', kind: 'person' });
    assert.deepEqual(deny?.data, { check: 'operation', capability: 'bank', operation: 'listTransactions', contract: 'com.example.finance:accounts', scope: 'transactions.read', grant: 'g2' });
  });

  it('still records a refusal whose cause is unknown, without the cause', () => {
    const h = installed();
    h.store.authorizeOperation(op('transactions.read', { cause: 'ghost' }));
    const deny = h.log.query({ kind: 'grant.deny' });
    assert.equal(deny.length, 1);
    assert.equal(deny[0]?.cause, undefined);
  });
});
