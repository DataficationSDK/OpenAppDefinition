import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError } from '../src/index.ts';
import type { AuthorizationResult } from '../src/index.ts';
import { APP, CONTRACT, READ_SAVINGS, SCORING, agent, alice, ctx, harness, installed, op } from './helpers.ts';

const BASIS = 'sha256-AbC_dEf-123';
const appPrincipal = { id: APP.instance, kind: 'app' as const };

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

function refused(r: AuthorizationResult): void {
  assert.equal(r.allowed, false, 'expected a refusal');
}

describe('grant basis', () => {
  it('is stored on capability and code grants and listed with them', () => {
    const h = installed();
    const cap = h.store.issue(READ_SAVINGS, {}, ctx({ basis: BASIS }));
    const code = h.store.issue(SCORING, {}, { app: APP, request: 'scoring', issuer: alice, basis: 'v1:code/x=+.' });
    assert.equal(cap?.basis, BASIS);
    assert.equal(code?.basis, 'v1:code/x=+.');
    assert.equal(h.store.get(cap!.id)?.basis, BASIS);
    assert.deepEqual(h.store.list({ kind: 'capability' }).map((g) => g.basis), [BASIS]);
    assert.deepEqual(h.store.list({ kind: 'code' }).map((g) => g.basis), ['v1:code/x=+.']);
    const issued = h.log.query({ kind: 'grant.issue' }).map((r) => (r.data as { grant: { basis?: string } }).grant.basis);
    assert.deepEqual(issued.filter((b) => b !== undefined), [BASIS, 'v1:code/x=+.']);
  });

  it('is absent when not given', () => {
    const h = installed();
    const cap = h.store.issue(READ_SAVINGS, {}, ctx());
    assert.equal(cap?.basis, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(cap, 'basis'), false);
  });

  it('refuses a basis that is not a short safe string', () => {
    for (const bad of ['', 'x'.repeat(129), 'has space', 'semi;colon', 'new\nline', 'quote"', 7, null, ['a'], { a: 1 }]) {
      const h = installed();
      throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ basis: bad as string })), 'invalid');
      assert.deepEqual(h.store.list({ kind: 'capability' }), []);
    }
    const h = installed();
    assert.equal(h.store.issue(READ_SAVINGS, {}, ctx({ basis: 'x'.repeat(128) }))?.basis, 'x'.repeat(128));
  });

  it('survives a snapshot and a restore', () => {
    const h = installed();
    const cap = h.store.issue(READ_SAVINGS, {}, ctx({ basis: BASIS }));
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    assert.equal(snap.grants.find((g: { id: string }) => g.id === cap?.id).basis, BASIS);
    const h2 = harness();
    h2.store.restore(snap);
    assert.equal(h2.store.get(cap!.id)?.basis, BASIS);
    assert.deepEqual(h2.store.snapshot(), h.store.snapshot());
  });

  it('restores a snapshot without a basis as before', () => {
    const h = installed();
    const cap = h.store.issue(READ_SAVINGS, {}, ctx());
    const h2 = harness();
    h2.store.restore(JSON.parse(JSON.stringify(h.store.snapshot())));
    assert.equal(h2.store.get(cap!.id)?.basis, undefined);
    assert.equal(h2.store.authorizeOperation(op()).allowed, true);
  });

  it('refuses a snapshot with a malformed basis or a basis on another kind of grant', () => {
    const h = installed();
    const cap = h.store.issue(READ_SAVINGS, {}, ctx({ basis: BASIS }));
    const snap = h.store.snapshot();
    const tampered = (edit: (grants: Record<string, unknown>[]) => void): void => {
      const copy = JSON.parse(JSON.stringify(snap));
      edit(copy.grants);
      const h2 = harness();
      throwsReason(() => h2.store.restore(copy), 'tampered');
      assert.deepEqual(h2.store.list(), []);
    };
    tampered((gs) => {
      (gs.find((g) => g.id === cap?.id) as Record<string, unknown>).basis = 'not a basis';
    });
    tampered((gs) => {
      (gs.find((g) => g.id === cap?.id) as Record<string, unknown>).basis = 12;
    });
    tampered((gs) => {
      (gs.find((g) => g.kind === 'access') as Record<string, unknown>).basis = BASIS;
    });
  });

  it('is inherited down a chain and cannot be changed by a child', () => {
    const h = installed();
    const cap = h.store.issue(READ_SAVINGS, {}, ctx({ basis: BASIS }));
    const child = h.store.delegate(cap!.id, appPrincipal, { scopes: ['transactions.read'] }, appPrincipal);
    const grandchild = h.store.delegate(child.id, appPrincipal, { rate: { count: 1, per: 'P1D' } }, appPrincipal);
    assert.equal(child.basis, BASIS);
    assert.equal(grandchild.basis, BASIS);
    throwsReason(() => h.store.delegate(cap!.id, appPrincipal, { basis: 'other' } as never, appPrincipal), 'widen');

    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    const h2 = harness();
    h2.store.restore(snap);
    assert.equal(h2.store.get(grandchild.id)?.basis, BASIS);
    for (const edit of [(g: Record<string, unknown>) => (g.basis = 'other'), (g: Record<string, unknown>) => delete g.basis]) {
      const copy = JSON.parse(JSON.stringify(snap));
      edit(copy.grants.find((g: { id: string }) => g.id === child.id));
      throwsReason(() => harness().store.restore(copy), 'tampered');
    }
  });

  it('is set on a capability grant an agent approves under authority', () => {
    const h = installed();
    const bot = agent('bot', alice);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    const cap = h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: auth.id, basis: BASIS }));
    assert.equal(cap?.basis, BASIS);
    assert.equal(auth.basis, undefined);
    const h2 = harness();
    h2.store.restore(JSON.parse(JSON.stringify(h.store.snapshot())));
    assert.equal(h2.store.get(cap!.id)?.basis, BASIS);
  });
});

describe('contract in operation and event checks', () => {
  const OTHER = 'com.example.payroll:accounts';

  it('excludes a grant for another contract from an operation', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    assert.equal(h.store.authorizeOperation(op('transactions.read', { contract: CONTRACT })).allowed, true);
    assert.equal(h.store.authorizeOperation(op()).allowed, true, 'a check without a contract behaves as before');
    refused(h.store.authorizeOperation(op('transactions.read', { contract: OTHER })));
    const denial = h.log.query({ kind: 'grant.deny' }).at(-1);
    assert.equal((denial?.data as { contract?: string }).contract, OTHER);
  });

  it('picks the grant whose contract matches when the alias has several', () => {
    const h = installed();
    const old = h.store.issue(READ_SAVINGS, {}, ctx({ contract: OTHER }));
    const current = h.store.issue(READ_SAVINGS, {}, ctx());
    const r = h.store.authorizeOperation(op('transactions.read', { contract: CONTRACT }));
    assert.equal(r.allowed && r.grant.id, current?.id);
    const r2 = h.store.authorizeOperation(op('transactions.read', { contract: OTHER }));
    assert.equal(r2.allowed && r2.grant.id, old?.id);
  });

  it('excludes a grant for another contract from an event', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    const event = (extra: Record<string, unknown>) => ({ app: APP, capability: 'bank', scope: 'transactions.read', payload: {}, env: {}, ...extra });
    assert.equal(h.store.authorizeEvent(event({ contract: CONTRACT })).allowed, true);
    assert.equal(h.store.authorizeEvent(event({})).allowed, true);
    refused(h.store.authorizeEvent(event({ contract: OTHER })));
  });

  it('refuses a malformed contract in either check', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    for (const bad of ['accounts', 'com.example.finance', 42, '']) {
      refused(h.store.authorizeOperation(op('transactions.read', { contract: bad })));
      refused(h.store.authorizeEvent({ app: APP, capability: 'bank', scope: 'transactions.read', payload: {}, contract: bad as string }));
    }
  });

  it('still refuses unknown keys in either check', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    refused(h.store.authorizeOperation(op('transactions.read', { contracts: CONTRACT })));
    refused(h.store.authorizeEvent({ app: APP, capability: 'bank', scope: 'transactions.read', basis: BASIS } as never));
  });
});
