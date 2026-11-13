import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError } from '../src/index.ts';
import { APP, CONTRACT, HTTP, OTHER_APP, READ_SAVINGS, SCORING, START, agent, alice, bob, ctx, harness, installed, op, person, plus } from './helpers.ts';

function throwsReason(fn: () => unknown, reason: string, code = 'grant.denied'): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason && e.code === code, `expected ${reason}`);
}

describe('issue', () => {
  it('issues a capability grant as requested', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, {}, ctx());
    assert.ok(g);
    assert.equal(g.kind, 'capability');
    assert.deepEqual(g.app, APP);
    assert.equal(g.request, 'readSavings');
    assert.equal(g.capability, 'bank');
    assert.equal(g.contract, CONTRACT);
    assert.deepEqual(g.scopes, ['transactions.read', 'balances.read']);
    assert.deepEqual(g.rate, { count: 24, per: 'P1D' });
    assert.deepEqual(g.holder, { id: APP.instance, kind: 'app' });
    assert.deepEqual(g.issuer, { id: 'alice', kind: 'person' });
    assert.equal(g.issuedAt, START);
    assert.equal(g.expiresAt, plus(START, 'P90D'));
    assert.equal(g.parent, undefined);
    assert.ok(Object.isFrozen(g) && Object.isFrozen(g.scopes));
  });

  it('computes the expiry with calendar arithmetic', () => {
    const h = installed('2024-01-31T10:00:00Z');
    const g = h.store.issue({ ...READ_SAVINGS, duration: 'P1M' }, {}, ctx());
    assert.equal(g?.expiresAt, '2024-02-29T10:00:00Z');
  });

  it('applies a narrowing decision', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, { scopes: ['balances.read'], where: 'input.amount < 10', rate: { count: 2, per: 'P1D' }, duration: 'P7D' }, ctx());
    assert.deepEqual(g?.scopes, ['balances.read']);
    assert.deepEqual(g?.where, ['input.amount < 10']);
    assert.deepEqual(g?.rate, { count: 2, per: 'P1D' });
    assert.equal(g?.expiresAt, plus(START, 'P7D'));
  });

  it('keeps the request condition and adds the decision condition', () => {
    const h = installed();
    const g = h.store.issue({ ...READ_SAVINGS, where: "input.kind == 'savings'" }, { where: 'input.amount < 10' }, ctx());
    assert.deepEqual(g?.where, ["input.kind == 'savings'", 'input.amount < 10']);
  });

  it('declines with false and records it', () => {
    const h = installed();
    assert.equal(h.store.issue(READ_SAVINGS, false, ctx()), null);
    assert.equal(h.store.list({ kind: 'capability' }).length, 0);
    const denied = h.log.query({ kind: 'grant.deny' });
    assert.equal(denied.length, 1);
    assert.equal(denied[0]?.outcome, 'ok');
  });

  it('refuses a decision that widens', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, { scopes: ['transactions.write'] }, ctx()), 'widen');
    throwsReason(() => h.store.issue(READ_SAVINGS, { rate: { count: 100, per: 'P1D' } }, ctx()), 'widen');
    throwsReason(() => h.store.issue(READ_SAVINGS, { duration: 'P1Y' }, ctx()), 'widen');
    throwsReason(() => h.store.issue(READ_SAVINGS, { capability: 'card' } as never, ctx()), 'widen');
    assert.equal(h.store.list({ kind: 'capability' }).length, 0);
    assert.equal(h.log.query({ kind: 'grant.deny', outcome: 'error' }).length, 4);
  });

  it('requires an explicit decision', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, undefined, ctx()), 'invalid');
    throwsReason(() => h.store.issue(READ_SAVINGS, true, ctx()), 'invalid');
  });

  it('issues a code grant and refuses contract or origin on it', () => {
    const h = installed();
    const g = h.store.issue(SCORING, {}, { app: APP, request: 'scoring', issuer: alice });
    assert.equal(g?.kind, 'code');
    assert.equal(g?.code, 'scoreWord');
    assert.deepEqual(g?.where, []);
    throwsReason(() => h.store.issue(SCORING, {}, { app: APP, request: 'scoring', issuer: alice, contract: CONTRACT }), 'invalid');
  });

  it('records the part path and the origin', () => {
    const h = installed();
    const g = h.store.issue({ capability: 'web', scopes: ['http.read'], reason: 'Tiles' }, {}, ctx({ request: 'tiles', contract: HTTP, origin: 'https://tiles.example.com', part: ['map'] }));
    assert.deepEqual(g?.part, ['map']);
    assert.equal(g?.origin, 'https://tiles.example.com');
    const root = h.store.issue(READ_SAVINGS, {}, ctx({ part: [] }));
    assert.equal(root?.part, undefined);
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ origin: 'https://Tiles.example.com' })), 'invalid');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ origin: 'https://tiles.example.com/path' })), 'invalid');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ contract: 'finance:accounts' })), 'invalid');
  });

  it('requires the approving person to hold full access to the app', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bob })), 'forbidden');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ app: OTHER_APP })), 'forbidden');
    h.store.grantAccess(APP, bob, { actions: ['setGoal'], resources: '*' }, alice);
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bob })), 'forbidden');
  });

  it('refuses an app principal as approver and an authority from a person', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: { id: 'x', kind: 'app', roles: [], onBehalfOf: null } })), 'forbidden');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ authority: 'g1' })), 'invalid');
  });

  it('refuses unknown context keys and malformed principals', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, { ...ctx(), extra: 1 } as never), 'invalid');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: { id: 'alice', kind: 'root' } as never })), 'invalid');
  });

  it('refuses a duration beyond the calendar', () => {
    const h = installed('9999-06-01T00:00:00Z');
    throwsReason(() => h.store.issue({ ...READ_SAVINGS, duration: 'P1Y' }, {}, ctx()), 'invalid');
  });
});

describe('issue by an agent', () => {
  function withAuthority(spec: Record<string, unknown> = {}) {
    const h = installed();
    const bot = agent('bot', alice);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'], ...spec }, alice);
    return { h, bot, auth };
  }

  it('issues under an authority grant it holds, as a child of it', () => {
    const { h, bot, auth } = withAuthority({ where: 'input.amount < 100', expiresAt: plus(START, 'P30D') });
    const g = h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: auth.id }));
    assert.equal(g?.parent, auth.id);
    assert.deepEqual(g?.issuer, { id: 'bot', kind: 'agent' });
    assert.ok(g?.where.includes('input.amount < 100'));
    assert.equal(g?.expiresAt, plus(START, 'P30D'));
    assert.deepEqual(h.store.chain(g?.id as string).map((x) => x.id), [auth.id, g?.id]);
  });

  it('refuses without authority', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: agent('bot', alice) })), 'forbidden');
  });

  it('refuses with insufficient authority', () => {
    const { h, bot, auth } = withAuthority({ scopes: ['balances.read'] });
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: auth.id })), 'forbidden');
    // A decision that narrows to what the authority covers is still refused: the authority must cover the request.
    throwsReason(() => h.store.issue(READ_SAVINGS, { scopes: ['balances.read'] }, ctx({ issuer: bot, authority: auth.id })), 'forbidden');
    const other = h.store.grantAuthority(bot, { contract: 'com.example.finance:cards', scopes: ['transactions.read', 'balances.read'] }, alice);
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: other.id })), 'forbidden');
  });

  it('refuses with expired or revoked authority', () => {
    const { h, bot, auth } = withAuthority({ expiresAt: plus(START, 'P1D') });
    h.advance('P1D');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: auth.id })), 'inactive', 'grant.expired');
    const h2 = withAuthority();
    h2.h.store.revoke(h2.auth.id, alice);
    throwsReason(() => h2.h.store.issue(READ_SAVINGS, {}, ctx({ issuer: h2.bot, authority: h2.auth.id })), 'inactive');
  });

  it('refuses authority held by someone else, and grants of other kinds', () => {
    const { h, auth } = withAuthority();
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: agent('mallory'), authority: auth.id })), 'forbidden');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: { ...agent('bot'), kind: 'agent' }, authority: 'g1' })), 'forbidden');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: agent('bot'), authority: 'nope' })), 'unknown');
  });

  it('refuses when the person behind the authority cannot approve for the app', () => {
    const h = installed();
    const bot = agent('bot', bob);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, bob);
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: auth.id })), 'forbidden');
  });

  it('can never outlive the authority, and takes its rate as a fallback', () => {
    const { h, bot, auth } = withAuthority({ expiresAt: plus(START, 'P2D'), rate: { count: 3, per: 'P1D' } });
    const g = h.store.issue({ ...READ_SAVINGS, rate: undefined }, {}, ctx({ issuer: bot, authority: auth.id }));
    assert.equal(g?.expiresAt, plus(START, 'P2D'));
    assert.deepEqual(g?.rate, { count: 3, per: 'P1D' });
  });

  it('refuses code requests from agents', () => {
    const { h, bot, auth } = withAuthority();
    throwsReason(() => h.store.issue(SCORING, {}, { app: APP, request: 'scoring', issuer: bot, authority: auth.id }), 'forbidden');
  });

  it('lets agents receive authority only by delegation', () => {
    const h = installed();
    throwsReason(() => h.store.grantAuthority(agent('a'), { contract: CONTRACT, scopes: ['x'] }, agent('b')), 'forbidden');
    const auth = h.store.grantAuthority(agent('a'), { contract: CONTRACT, scopes: ['transactions.read'] }, alice);
    const sub = h.store.delegate(auth.id, agent('b'), {}, agent('a'));
    assert.equal(sub.parent, auth.id);
  });
});

describe('grantAccess', () => {
  it('gives the installing person a root grant over everything', () => {
    const h = harness();
    const g = h.store.grantAccess(APP, alice, { actions: '*', resources: '*' }, alice);
    assert.equal(g.kind, 'access');
    assert.equal(g.actions, '*');
    assert.equal(g.resources, '*');
    assert.equal(g.parent, undefined);
  });

  it('refuses a root grant for someone else, and from a non-person', () => {
    const h = harness();
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice), 'forbidden');
    throwsReason(() => h.store.grantAccess(APP, agent('a'), { actions: '*', resources: '*' }, agent('a')), 'forbidden');
  });

  it('refuses a second person self-installing an instance someone owns', () => {
    const h = installed();
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, bob), 'forbidden');
  });

  it('derives later access from the issuer access', () => {
    const h = installed();
    const g = h.store.grantAccess(APP, bob, { actions: ['setGoal'], resources: ['goal'], expiresAt: plus(START, 'P1D') }, alice);
    assert.equal(g.parent, 'g1');
    throwsReason(() => h.store.grantAccess(APP, person('carol'), { actions: ['logDeposit'], resources: [] }, bob), 'forbidden');
    const narrower = h.store.grantAccess(APP, person('carol'), { actions: ['setGoal'], resources: [] }, bob);
    assert.equal(narrower.expiresAt, plus(START, 'P1D'));
  });

  it('lets the installer renew after their root grant expired', () => {
    const h = harness();
    h.store.grantAccess(APP, alice, { actions: '*', resources: '*', expiresAt: plus(START, 'P1D') }, alice);
    h.advance('P2D');
    const again = h.store.grantAccess(APP, alice, { actions: '*', resources: '*' }, alice);
    assert.equal(again.parent, undefined);
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, bob), 'forbidden');
  });

  it('validates names and expiry', () => {
    const h = installed();
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: ['*'], resources: [] }, alice), 'invalid');
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: ['a', 'a'], resources: [] }, alice), 'invalid');
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: [], resources: [], expiresAt: START }, alice), 'invalid');
  });
});

describe('authorization basics', () => {
  it('authorizes only what an issued grant covers', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, { scopes: ['transactions.read'] }, ctx());
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    const r = h.store.authorizeOperation(op('balances.read'));
    assert.equal(r.allowed, false);
    assert.equal(!r.allowed && r.code, 'grant.denied');
  });
});
