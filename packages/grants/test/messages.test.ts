import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { READ_SAVINGS, alice, bob, ctx, installed, op } from './helpers.ts';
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
    const first = h.store.decline(READ_SAVINGS, { ...ctx({ issuer: bob }), answered: false });
    const second = h.store.decline(READ_SAVINGS, { ...ctx({ request: 'other' }), answered: true });
    assert.equal(first.remembered, false);
    assert.equal(second.remembered, true);
    assert.equal(h.log.get(first.record as string)?.kind, 'grant.deny');
    assert.equal(h.log.get(second.record as string)?.kind, 'grant.deny');
    const [unanswered, declined] = h.log.query({ kind: 'grant.deny' });
    assert.deepEqual(unanswered?.data, { check: 'issue', request: 'readSavings', part: [], personal: false, capability: 'bank', decision: 'declined', answered: false });
    assert.deepEqual(unanswered?.principal, { id: 'bob', kind: 'person' });
    assert.deepEqual(declined?.data, { check: 'issue', request: 'other', part: [], personal: false, capability: 'bank', decision: 'declined' });
    assert.deepEqual(declined?.principal, { id: 'alice', kind: 'person' });
    assert.equal(declined?.at, unanswered?.at);
  });
});

describe('refusal messages never quote a condition', () => {
  it('neither when the condition is malformed nor when it is not true', () => {
    const h = installed();
    const secret = "input.account == 'hidden-savings-7'";
    let message = '';
    try {
      h.store.issue({ ...READ_SAVINGS, where: `${secret} &&& 1` }, {}, ctx());
    } catch (e) {
      message = (e as Error).message;
    }
    assert.ok(message.length > 0 && !message.includes('hidden-savings-7') && !message.includes('&&&'), message);
    h.store.issue({ ...READ_SAVINGS, where: secret }, {}, ctx());
    const r = refused(h.store.authorizeOperation(op('transactions.read', { input: { account: 'other' } })));
    assert.ok(!r.reason.includes('hidden-savings-7'), r.reason);
    const missing = refused(h.store.authorizeOperation(op('transactions.read', { input: {} })));
    assert.ok(!missing.reason.includes('hidden-savings-7'), missing.reason);
    for (const d of h.log.query({ kind: 'grant.deny' })) assert.ok(!JSON.stringify(d).includes('hidden-savings-7'));
  });

  it('nor name a grant in errors thrown for widening or unknown grants', () => {
    const h = installed();
    const g = h.store.issue({ ...READ_SAVINGS, operations: ['listTransactions'] }, {}, ctx());
    const app = { id: 'inst1', kind: 'app' as const };
    for (const fn of [
      () => h.store.delegate(g.id, app, { scopes: ['transfers.create'] }, app),
      () => h.store.delegate(g.id, app, { operations: ['transfer'] } as never, app),
      () => h.store.delegate('g1', bob, { actions: ['x'] }, bob),
      () => h.store.delegate('nope-id', bob, {}, bob),
      () => h.store.revoke(g.id, bob),
      () => h.store.revoke('nope-id', bob),
    ]) {
      assert.throws(fn, (e: unknown) => {
        const m = (e as Error).message;
        return !m.includes(g.id) && !m.includes('nope-id') && !m.includes('"g1"');
      });
    }
  });
});
