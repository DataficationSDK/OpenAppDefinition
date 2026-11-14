import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AuthorizationResult } from '../src/index.ts';
import { APP, CONTRACT, OTHER_APP, READ_SAVINGS, START, alice, ctx, installed, op, plus } from './helpers.ts';

function withheld(r: AuthorizationResult, code = 'grant.denied'): void {
  assert.equal(r.allowed, false, 'expected the event to be withheld');
  if (!r.allowed) assert.equal(r.code, code);
}

function event(payload: unknown = {}, extra: Record<string, unknown> = {}) {
  return { app: APP, principal: alice, capability: 'bank', event: 'deposited', scope: 'transactions.read', contract: CONTRACT, payload, env: {}, ...extra };
}

describe('authorizeEvent', () => {
  it('needs a grant for exactly this app, alias, part and scope', () => {
    const h = installed();
    withheld(h.store.authorizeEvent(event()));
    h.store.issue(READ_SAVINGS, {}, ctx());
    assert.equal(h.store.authorizeEvent(event()).allowed, true);
    withheld(h.store.authorizeEvent(event({}, { scope: 'transactions.write' })));
    withheld(h.store.authorizeEvent(event({}, { scope: 'transactions' })));
    withheld(h.store.authorizeEvent(event({}, { capability: 'card' })));
    withheld(h.store.authorizeEvent(event({}, { app: OTHER_APP })));
    withheld(h.store.authorizeEvent(event({}, { part: ['budget'] })));
  });

  it('applies the grant conditions to the payload', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, where: "input.accountKind == 'savings' && input.direction == 'in'" }, {}, ctx());
    assert.equal(h.store.authorizeEvent(event({ accountKind: 'savings', direction: 'in', amount: 50 })).allowed, true);
    withheld(h.store.authorizeEvent(event({ accountKind: 'checking', direction: 'out', amount: -12 })));
    withheld(h.store.authorizeEvent(event({ accountKind: 'savings', direction: 'out', amount: -50 })));
  });

  it('withholds an event whose payload cannot answer a condition', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, where: "input.accountKind == 'savings'" }, {}, ctx());
    withheld(h.store.authorizeEvent(event({ transaction: { accountKind: 'savings' } })));
    withheld(h.store.authorizeEvent(event({})));
    withheld(h.store.authorizeEvent(event(undefined)));
    withheld(h.store.authorizeEvent(event(null)));
  });

  it('applies conditions added when the request was approved', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, where: "input.accountKind == 'savings'" }, { where: 'input.amount < 1000' }, ctx());
    assert.equal(h.store.authorizeEvent(event({ accountKind: 'savings', amount: 50 })).allowed, true);
    withheld(h.store.authorizeEvent(event({ accountKind: 'savings', amount: 5000 })));
  });

  it('neither checks nor consumes the rate', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 2, per: 'PT1H' } }, {}, ctx());
    for (let i = 0; i < 10; i++) assert.equal(h.store.authorizeEvent(event()).allowed, true);
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    const third = h.store.authorizeOperation(op());
    assert.equal(third.allowed, false);
    if (!third.allowed) assert.equal(third.code, 'grant.rateLimited');
    assert.equal(h.store.authorizeEvent(event()).allowed, true);
  });

  it('stops at expiry and at revocation', () => {
    const h = installed();
    const g = h.store.issue({ ...READ_SAVINGS, duration: 'P1D' }, {}, ctx());
    assert.equal(h.store.authorizeEvent(event()).allowed, true);
    h.set(plus(START, 'P1D'));
    withheld(h.store.authorizeEvent(event()), 'grant.expired');
    const h2 = installed();
    const g2 = h2.store.issue(READ_SAVINGS, {}, ctx());
    h2.store.revoke(g2?.id as string, alice);
    withheld(h2.store.authorizeEvent(event()));
    assert.ok(g);
  });

  it('writes nothing to the audit log, allowed or withheld', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, where: "input.accountKind == 'savings'" }, {}, ctx());
    const before = h.log.query({}).length;
    h.store.authorizeEvent(event({ accountKind: 'savings' }));
    h.store.authorizeEvent(event({ accountKind: 'checking' }));
    h.store.authorizeEvent(event({}, { capability: 'card' }));
    assert.equal(h.log.query({}).length, before);
  });

  it('refuses a malformed check instead of throwing', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    withheld(h.store.authorizeEvent({ ...event(), extra: 1 } as never));
    withheld(h.store.authorizeEvent({ app: APP, capability: 'bank' } as never));
    withheld(h.store.authorizeEvent(null as never));
    const { principal: _p, ...noPrincipal } = event();
    withheld(h.store.authorizeEvent(noPrincipal as never));
    const { event: _e, ...noName } = event();
    withheld(h.store.authorizeEvent(noName as never));
    const { contract: _c, ...noContract } = event();
    withheld(h.store.authorizeEvent(noContract as never));
  });
});
