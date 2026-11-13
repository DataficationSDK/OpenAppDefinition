import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { READ_SAVINGS, alice, ctx, installed, op } from './helpers.ts';
import type { AuthorizationResult } from '../src/index.ts';

function refused(r: AuthorizationResult): { code: string; reason: string; grantId?: string } {
  assert.equal(r.allowed, false);
  return r as { code: string; reason: string; grantId?: string };
}

describe('refusal messages', () => {
  it('never name a grant id, while the denial record keeps it', () => {
    const h = installed();
    const g = h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'P1D' } }, { where: 'input.account == "savings"' }, ctx())!;
    assert.equal(h.store.authorizeOperation(op('transactions.read', { input: { account: 'savings' } })).allowed, true);

    const limited = refused(h.store.authorizeOperation(op('transactions.read', { input: { account: 'savings' } })));
    assert.equal(limited.code, 'grant.rateLimited');
    const condition = refused(h.store.authorizeOperation(op('transactions.read', { input: { account: 'checking' } })));
    assert.equal(condition.code, 'grant.denied');
    h.advance('P91D');
    const expired = refused(h.store.authorizeOperation(op('transactions.read', { input: { account: 'savings' } })));
    assert.equal(expired.code, 'grant.expired');

    for (const r of [limited, condition, expired]) {
      assert.ok(!r.reason.includes(g.id), r.reason);
      assert.equal(r.grantId, g.id);
    }
    const denials = h.log.query({ kind: 'grant.deny' });
    assert.equal(denials.length, 3);
    for (const d of denials) {
      assert.ok(!String(d.error?.message).includes(g.id), d.error?.message);
      assert.equal((d.data as { grant?: string }).grant, g.id, 'the record names the grant');
    }
  });

  it('a revoked grant is refused without naming it', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, {}, ctx())!;
    h.store.revoke(g.id, alice);
    const r = refused(h.store.authorizeOperation(op()));
    assert.ok(!r.reason.includes(g.id), r.reason);
  });
});

describe('declined requests', () => {
  it('a request nobody answered is recorded as declined and unanswered', () => {
    const h = installed();
    assert.equal(h.store.issue(READ_SAVINGS, false, ctx({ answered: false })), null);
    assert.equal(h.store.issue(READ_SAVINGS, false, ctx({ request: 'other' })), null);
    const [unanswered, declined] = h.log.query({ kind: 'grant.deny' });
    assert.deepEqual(unanswered?.data, { check: 'issue', request: 'readSavings', part: [], decision: 'declined', answered: false });
    assert.deepEqual(declined?.data, { check: 'issue', request: 'other', part: [], decision: 'declined' });
    assert.deepEqual(declined?.principal, { id: 'alice', kind: 'person' });
  });
});
