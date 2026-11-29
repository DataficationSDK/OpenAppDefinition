import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, outline } from '../src/index.ts';
import { APP, BASIS, CONTRACT, DIGEST, HTTP, OTHER_APP, READ_SAVINGS, SCORING, START, agent, alice, bob, codeCtx, ctx, declared, harness, installed, op, person, plus } from './helpers.ts';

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
    assert.equal(g.basis, BASIS);
    assert.equal(g.person, undefined);
    assert.ok(Object.isFrozen(g) && Object.isFrozen(g.scopes));
  });

  it('takes the basis and whether the request is personal from the declaration', () => {
    const h = installed();
    assert.equal(h.store.issue(READ_SAVINGS, {}, ctx()).basis, BASIS);
    const h2 = installed();
    throwsReason(() => h2.store.issue(READ_SAVINGS, {}, ctx({ basis: 'b0' })), 'forbidden');
    throwsReason(() => h2.store.issue(READ_SAVINGS, {}, ctx({ personal: true })), 'invalid');
    throwsReason(() => h2.store.issue(READ_SAVINGS, {}, ctx({ personal: 'yes' as never })), 'invalid');
    throwsReason(() => h2.store.issue(READ_SAVINGS, {}, ctx({ request: 'undeclared' })), 'forbidden');
    throwsReason(() => h2.store.issue(READ_SAVINGS, {}, ctx({ request: 'scoring' })), 'invalid');
    throwsReason(() => h2.store.issue(READ_SAVINGS, {}, ctx({ part: ['elsewhere'] })), 'forbidden');
    assert.equal(h2.store.issue(READ_SAVINGS, {}, ctx({ basis: BASIS, personal: false })).basis, BASIS);
    const h3 = harness();
    h3.store.install(APP, alice);
    throwsReason(() => h3.store.issue(READ_SAVINGS, {}, ctx()), 'forbidden');
    throwsReason(() => h3.store.issue(SCORING, {}, codeCtx()), 'forbidden');
    assert.equal(h3.store.list({ kind: 'capability' }).length, 0);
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

  it('refuses false: a decline is recorded with decline()', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, false, ctx()), 'invalid');
    assert.equal(h.store.list({ kind: 'capability' }).length, 0);
    const denied = h.log.query({ kind: 'grant.deny' });
    assert.equal(denied.length, 1);
    assert.equal(denied[0]?.outcome, 'error');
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

  it('issues a code grant for the digest of the module text, and refuses contract or origin on it', () => {
    const h = installed();
    const g = h.store.issue(SCORING, {}, codeCtx());
    assert.equal(g?.kind, 'code');
    assert.equal(g?.code, 'scoreWord');
    assert.equal(g?.digest, DIGEST);
    assert.deepEqual(g?.where, []);
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ contract: CONTRACT })), 'invalid');
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ origin: 'https://example.com' })), 'invalid');
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ personal: true })), 'invalid');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ digest: DIGEST })), 'invalid');
  });

  it('refuses a code request without the digest of its text, or with a malformed one', () => {
    const h = installed();
    for (const digest of [undefined, '', 'sha256-short', `sha512-${DIGEST.slice(7)}`, `${DIGEST}=`, DIGEST.toUpperCase(), 42]) {
      throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ digest: digest as string })), 'invalid');
    }
    assert.equal(h.store.list({ kind: 'code' }).length, 0);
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

  it('lets only the owner answer a request for the instance', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bob })), 'forbidden');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ app: OTHER_APP })), 'forbidden');
    // A member with every action is still not the owner.
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bob })), 'forbidden');
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ issuer: bob })), 'forbidden');
    // The owner who no longer holds access answers nothing.
    h.store.revoke('g1', alice);
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx()), 'forbidden');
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
    // A revoked authority is purged.
    throwsReason(() => h2.h.store.issue(READ_SAVINGS, {}, ctx({ issuer: h2.bot, authority: h2.auth.id })), 'unknown');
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
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ issuer: bot, authority: auth.id })), 'forbidden');
  });

  it('lets agents receive authority only by delegation', () => {
    const h = installed();
    throwsReason(() => h.store.grantAuthority(agent('a'), { contract: CONTRACT, scopes: ['x'] }, agent('b')), 'forbidden');
    const auth = h.store.grantAuthority(agent('a', alice), { contract: CONTRACT, scopes: ['transactions.read'] }, alice);
    const sub = h.store.delegate(auth.id, agent('b', alice), {}, agent('a', alice));
    assert.equal(sub.parent, auth.id);
  });
});

describe('install', () => {
  it('gives the owner a root grant over every action, resource and role', () => {
    const h = harness();
    const g = h.store.install(APP, alice);
    assert.equal(g.kind, 'access');
    assert.equal(g.actions, '*');
    assert.equal(g.resources, '*');
    assert.equal(g.roles, '*');
    assert.equal(g.parent, undefined);
    assert.deepEqual(h.store.owner(APP), { id: 'alice', kind: 'person' });
    assert.deepEqual(h.store.instance(APP), { app: APP, owner: { id: 'alice', kind: 'person' }, installedAt: START });
    assert.equal(h.store.owner(OTHER_APP), undefined);
  });

  it('takes the owner roles from policy when given', () => {
    const h = harness();
    const g = h.store.install(APP, alice, { roles: ['finance'] });
    assert.deepEqual(g.roles, ['finance']);
  });

  it('is done by a person only, once', () => {
    const h = harness();
    throwsReason(() => h.store.install(APP, agent('a')), 'forbidden');
    throwsReason(() => h.store.install(APP, { id: 'x', kind: 'app' }), 'forbidden');
    h.store.install(APP, alice);
    throwsReason(() => h.store.install(APP, bob), 'forbidden');
    throwsReason(() => h.store.install(APP, alice), 'invalid');
  });

  it('lets the owner renew a root grant that is no longer valid, and nobody else', () => {
    const h = harness();
    const first = h.store.install(APP, alice);
    h.store.revoke(first.id, alice);
    throwsReason(() => h.store.install(APP, bob), 'forbidden');
    const again = h.store.install(APP, alice);
    assert.equal(again.parent, undefined);
    assert.equal(h.store.validity(again.id).valid, true);
  });
});

describe('grantAccess', () => {
  it('refuses on an instance that is not installed', () => {
    const h = harness();
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice), 'forbidden');
    throwsReason(() => h.store.grantAccess(APP, alice, { actions: '*', resources: '*' }, alice), 'forbidden');
  });

  it('is given only by the owner', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    throwsReason(() => h.store.grantAccess(APP, person('carol'), { actions: ['setGoal'], resources: [] }, bob), 'forbidden');
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, bob), 'forbidden');
    throwsReason(() => h.store.grantAccess(APP, { id: 'x', kind: 'app' }, { actions: [], resources: [] }, alice), 'forbidden');
  });

  it('derives member access from the owner access', () => {
    const h = installed();
    const g = h.store.grantAccess(APP, bob, { actions: ['setGoal'], resources: ['goal'], expiresAt: plus(START, 'P1D') }, alice);
    assert.equal(g.parent, 'g1');
    assert.equal(g.expiresAt, plus(START, 'P1D'));
    assert.deepEqual(g.roles, []);
    h.store.revoke('g1', alice);
    assert.equal(h.store.validity(g.id).valid, false);
  });

  it('validates names and expiry', () => {
    const h = installed();
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: ['*'], resources: [] }, alice), 'invalid');
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: ['a', 'a'], resources: [] }, alice), 'invalid');
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: [], resources: [], roles: ['Finance'] }, alice), 'invalid');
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

describe('issue: a request given by use', () => {
  it('is issued like any other grant, and its record says that nobody was asked', () => {
    const h = installed();
    const plain = h.store.issue(READ_SAVINGS, {}, ctx({ request: 'other' }));
    const g = h.store.issue(READ_SAVINGS, {}, ctx({ byUse: true }));
    const strip = (x: object) => {
      const { id: _id, request: _request, ...rest } = x as { id: string; request: string };
      return rest;
    };
    assert.deepEqual(strip(g), strip(plain), 'nothing about the grant differs');
    const [issued] = h.log.query({ kind: 'grant.issue' }).filter((r) => (r.data as { grant?: { id: string } }).grant?.id === g.id);
    assert.equal((issued?.data as { byUse?: unknown }).byUse, true);
    assert.deepEqual(issued?.principal, { id: 'alice', kind: 'person' }, 'the issuer is still the one entitled to answer');
    const other = h.log.query({ kind: 'grant.issue' }).find((r) => (r.data as { grant?: { id: string } }).grant?.id === plain.id);
    assert.equal('byUse' in (other?.data as object), false);
  });

  it('keeps byUse in the outline of its record', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, {}, ctx({ byUse: true }));
    const record = h.log.query({ kind: 'grant.issue' }).find((r) => (r.data as { grant?: { id: string } }).grant?.id === g.id);
    const view = outline(record as never) as { data: Record<string, unknown> };
    assert.equal(view.data['byUse'], true);
    assert.equal('grant' in view.data, false);
  });

  it('applies every check on who may answer unchanged', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    // An instance request is still the owner's; a personal one still the person's own.
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bob, byUse: true })), 'forbidden');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ request: 'mine', issuer: person('stranger'), byUse: true })), 'forbidden');
    const mine = h.store.issue(READ_SAVINGS, {}, ctx({ request: 'mine', issuer: bob, byUse: true }));
    assert.deepEqual(mine.person, { id: 'bob', kind: 'person' });
    assert.deepEqual(mine.issuer, { id: 'bob', kind: 'person' });
  });

  it('is refused for a code request, which is never given by use, and for any value but true', () => {
    const h = installed();
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ byUse: true })), 'invalid');
    for (const bad of [false, 'yes', 1, null]) throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ byUse: bad } as never)), 'invalid');
    assert.equal(h.store.list({ kind: 'code' }).length, 0);
    assert.equal(h.store.list({ kind: 'capability' }).length, 0);
  });

  it('is not given to decline', () => {
    const h = installed();
    throwsReason(() => h.store.decline(READ_SAVINGS, { ...ctx(), answered: true, byUse: true } as never), 'invalid');
    assert.equal(h.store.declined({ app: APP, request: 'readSavings', principal: alice }), null);
  });

  it('is refused while a decline of the request stands, and allowed once someone entitled allows it', () => {
    const h = installed();
    h.store.decline(READ_SAVINGS, { ...ctx(), answered: true });
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ byUse: true })), 'forbidden');
    const revoked = h.store.issue(READ_SAVINGS, {}, ctx({ request: 'other' }));
    h.store.revoke(revoked.id, alice);
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ request: 'other', byUse: true })), 'forbidden');
    // The owner allows it: the decline is forgotten, and the next issue by use is allowed.
    h.store.issue(READ_SAVINGS, {}, ctx());
    h.store.issue(READ_SAVINGS, {}, ctx({ byUse: true }));
    // A changed request is asked again, so a decline of its earlier form does not stand.
    h.store.declareRequests(APP, declared('b2'), { by: alice });
    h.store.issue(READ_SAVINGS, {}, ctx({ request: 'other', byUse: true }));
  });
});

describe('issue: a contained request', () => {
  const recordOf = (h: ReturnType<typeof installed>, id: string) => h.log.query({ kind: 'grant.issue' }).find((r) => (r.data as { grant?: { id: string } }).grant?.id === id);

  it('issues a code grant without an answer, for the module text, and its record says contained', () => {
    const h = installed();
    const g = h.store.issue(SCORING, {}, codeCtx({ contained: true }));
    assert.equal(g.kind, 'code');
    assert.deepEqual(g.issuer, { id: 'alice', kind: 'person' }, 'the issuer is still the one entitled to answer');
    const data = recordOf(h, g.id)?.data as Record<string, unknown>;
    assert.equal(data['contained'], true);
    assert.equal('byUse' in data, false);
    const view = outline(recordOf(h, g.id) as never) as { data: Record<string, unknown> };
    assert.equal(view.data['contained'], true, 'the outline keeps it');
  });

  it('issues a capability grant without an answer when the host says it is contained', () => {
    const h = installed();
    const plain = h.store.issue(READ_SAVINGS, {}, ctx({ request: 'other' }));
    const g = h.store.issue(READ_SAVINGS, {}, ctx({ contained: true }));
    const strip = (x: object) => {
      const { id: _id, request: _request, ...rest } = x as { id: string; request: string };
      return rest;
    };
    assert.deepEqual(strip(g), strip(plain), 'nothing about the grant differs');
    assert.equal((recordOf(h, g.id)?.data as Record<string, unknown>)['contained'], true);
    assert.equal('contained' in (recordOf(h, plain.id)?.data as object), false);
  });

  it('is refused together with byUse, for any value but true, and in a decline', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ byUse: true, contained: true } as never)), 'invalid');
    for (const bad of [false, 'yes', 1, null]) throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ contained: bad } as never)), 'invalid');
    throwsReason(() => h.store.decline(SCORING, { ...codeCtx(), answered: true, contained: true } as never), 'invalid');
    assert.equal(h.store.list({ kind: 'code' }).length, 0);
    assert.equal(h.store.list({ kind: 'capability' }).length, 0);
  });

  it('applies every check on who may answer unchanged', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ issuer: bob, contained: true })), 'forbidden');
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bob, contained: true })), 'forbidden');
  });

  it('issues nothing while a decline or a revocation stands, until someone entitled allows it', () => {
    const h = installed();
    h.store.decline(SCORING, { ...codeCtx(), answered: true });
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ contained: true })), 'forbidden');
    assert.equal(h.store.list({ kind: 'code' }).length, 0);
    // The owner allows it: the decline is forgotten, and a contained grant may be issued again.
    const allowed = h.store.issue(SCORING, {}, codeCtx());
    h.store.revoke(allowed.id, alice);
    throwsReason(() => h.store.issue(SCORING, {}, codeCtx({ contained: true })), 'forbidden');
    h.store.issue(SCORING, {}, codeCtx());
    const again = h.store.issue(SCORING, {}, codeCtx({ contained: true }));
    assert.equal(again.kind, 'code');
  });
});
