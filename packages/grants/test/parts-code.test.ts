import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, attenuateRequest } from '../src/index.ts';
import type { AuthorizationResult, GrantRequest } from '../src/index.ts';
import { APP, DIGEST, OTHER_DIGEST, READ_SAVINGS, SCORING, agent, alice, codeCheck, codeCtx, ctx, harness, installed, op } from './helpers.ts';

function allowed(r: AuthorizationResult): void {
  assert.equal(r.allowed, true, r.allowed ? '' : r.reason);
}

function denied(r: AuthorizationResult, code = 'grant.denied'): void {
  assert.equal(r.allowed, false, 'expected a refusal');
  if (!r.allowed) assert.equal(r.code, code);
}

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

const appPrincipal = { id: APP.instance, kind: 'app' as const };

describe('code grants check the text at use', () => {
  it('allow a run only of the text the grant was issued for', () => {
    const h = installed();
    h.store.issue(SCORING, {}, codeCtx());
    allowed(h.store.authorizeCode(codeCheck()));
    const r = h.store.authorizeCode(codeCheck({ digest: OTHER_DIGEST }));
    denied(r);
    if (!r.allowed) assert.equal(r.reason, 'the text of scoreWord is not the text its permission was approved for; it must be approved again');
  });

  it('refuse a check without a digest, or with a malformed one', () => {
    const h = installed();
    h.store.issue(SCORING, {}, codeCtx());
    const { digest: _d, ...without } = codeCheck();
    denied(h.store.authorizeCode(without as never));
    for (const digest of ['', 'sha256-', DIGEST.slice(0, -1), `${DIGEST}A`, DIGEST.replace('sha256', 'SHA256'), null, 7]) {
      denied(h.store.authorizeCode(codeCheck({ digest })));
    }
  });

  it('a grant for one text and a grant for another are separate', () => {
    const h = installed();
    const first = h.store.issue(SCORING, {}, codeCtx());
    allowed(h.store.authorizeCode(codeCheck()));
    // Answering again for new text replaces the grant for the old text.
    const second = h.store.issue(SCORING, {}, codeCtx({ digest: OTHER_DIGEST }));
    assert.equal(h.store.get(first.id), undefined);
    denied(h.store.authorizeCode(codeCheck()));
    const b = h.store.authorizeCode(codeCheck({ digest: OTHER_DIGEST }));
    assert.equal(b.allowed && b.grant.id, second.id);
  });

  it('cannot change the text through delegation or restore', () => {
    const h = installed();
    const g = h.store.issue(SCORING, {}, codeCtx());
    throwsReason(() => h.store.delegate(g.id, appPrincipal, { digest: OTHER_DIGEST } as never, appPrincipal), 'forbidden');
    throwsReason(() => h.store.delegate(g.id, appPrincipal, {}, appPrincipal), 'forbidden');
    assert.equal(h.store.get(g.id)?.digest, DIGEST);
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    snap.grants.find((x: { id: string }) => x.id === g.id).digest = 'sha256-short';
    throwsReason(() => harness().store.restore(snap), 'tampered');
  });

  it('are answered by the owner only, never by an agent', () => {
    const h = installed();
    const bot = agent('bot', alice);
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ issuer: bot })), 'forbidden');
  });
});

describe('part and parent requests', () => {
  it('a part\'s call is covered only by the part\'s requests, and the parent\'s only by the parent\'s', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx({ part: ['budget'] }));
    allowed(h.store.authorizeOperation(op('transactions.read', { part: ['budget'] })));
    denied(h.store.authorizeOperation(op()));
    const h2 = installed();
    h2.store.issue(READ_SAVINGS, {}, ctx());
    allowed(h2.store.authorizeOperation(op()));
    denied(h2.store.authorizeOperation(op('transactions.read', { part: ['budget'] })));
  });

  it('each request has its own rate, also when the part\'s capability is mapped to the parent\'s', () => {
    const h = installed();
    // The part's alias `bank` is mapped to the parent's `bank`: the same alias and contract on both sides.
    const parentReq: GrantRequest = { ...READ_SAVINGS, rate: { count: 1, per: 'P1D' } };
    const partReq = attenuateRequest({ ...READ_SAVINGS, rate: { count: 5, per: 'P1D' } }, { rate: { count: 2, per: 'P1D' } }) as GrantRequest;
    h.store.issue(parentReq, {}, ctx());
    h.store.issue(partReq, {}, ctx({ part: ['budget'] }));
    allowed(h.store.authorizeOperation(op()));
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
    allowed(h.store.authorizeOperation(op('transactions.read', { part: ['budget'] })));
    allowed(h.store.authorizeOperation(op('transactions.read', { part: ['budget'] })));
    denied(h.store.authorizeOperation(op('transactions.read', { part: ['budget'] })), 'grant.rateLimited');
  });

  it('a part\'s exhausted or revoked grant leaves the parent\'s untouched, and the other way round', () => {
    const h = installed();
    const parent = h.store.issue({ ...READ_SAVINGS, rate: undefined }, {}, ctx());
    const part = h.store.issue({ ...READ_SAVINGS, rate: undefined }, {}, ctx({ part: ['budget'] }));
    h.store.revoke(part.id, alice);
    allowed(h.store.authorizeOperation(op()));
    denied(h.store.authorizeOperation(op('transactions.read', { part: ['budget'] })));
    h.store.revoke(parent.id, alice);
    denied(h.store.authorizeOperation(op()));
  });

  it('a part nested in a part is its own definition', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx({ part: ['budget', 'savings'] }));
    allowed(h.store.authorizeOperation(op('transactions.read', { part: ['budget', 'savings'] })));
    for (const part of [['budget'], ['savings'], ['savings', 'budget'], ['budget', 'savings', 'x']]) denied(h.store.authorizeOperation(op('transactions.read', { part })));
  });

  it('the parent\'s attenuation of a part\'s request is an upper bound for the approver', () => {
    const partReq = attenuateRequest(READ_SAVINGS, { scopes: ['transactions.read'], where: 'input.n < 5', rate: { count: 4, per: 'P1D' } }) as GrantRequest;
    const h = installed();
    throwsReason(() => h.store.issue(partReq, { scopes: ['transactions.read', 'balances.read'] }, ctx({ part: ['budget'] })), 'widen');
    throwsReason(() => h.store.issue(partReq, { rate: { count: 5, per: 'P1D' } }, ctx({ part: ['budget'] })), 'widen');
    const g = h.store.issue(partReq, {}, ctx({ part: ['budget'] }));
    allowed(h.store.authorizeOperation(op('transactions.read', { part: ['budget'], input: { n: 1 } })));
    denied(h.store.authorizeOperation(op('transactions.read', { part: ['budget'], input: { n: 9 } })));
    assert.deepEqual(g.where, ['input.n < 5']);
  });
});
