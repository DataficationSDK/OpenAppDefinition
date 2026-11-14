import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError } from '../src/index.ts';
import type { Principal } from '../src/index.ts';
import { APP, CONTRACT, HTTP, READ_SAVINGS, agent, alice, bob, carol, ctx, installed, op, personalCtx } from './helpers.ts';

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

const UNLIMITED = { ...READ_SAVINGS, rate: undefined, duration: undefined };
const DECLARED_ROLES = ['finance'];

function appFor(p: Principal | null): Principal {
  return { id: APP.id, kind: 'app', roles: [], onBehalfOf: p };
}

/**
 * alice owns APP and answers her own personal request `mine`; bob is a
 * member with the role finance; bob's agent holds access bob gave it, and a
 * second agent holds access two delegations below bob. The tiles request is
 * answered for alice personally too, so egress can be checked.
 */
function scene() {
  const h = installed();
  const bobAccess = h.store.grantAccess(APP, bob, { actions: '*', resources: '*', roles: ['finance'] }, alice);
  const bobBot = agent('bobBot', bob);
  const first = h.store.delegate(bobAccess.id, bobBot, { roles: ['finance'] }, bob);
  const deepBot = agent('deepBot', bob);
  h.store.delegate(first.id, deepBot, { roles: ['finance'] }, bobBot);
  h.store.issue(UNLIMITED, {}, personalCtx(alice));
  h.store.issue({ capability: 'tiles', scopes: ['http.read'], reason: 'Tiles' }, {}, ctx({ request: 'gone', contract: HTTP, origin: 'https://tiles.example.com', issuer: alice }));
  h.store.decline(READ_SAVINGS, { ...personalCtx(alice, { request: 'mineToo' }), answered: true });
  return { h, bobBot, deepBot };
}

/** Every entry point that reads a claim, asked for one principal. */
function everything(h: ReturnType<typeof scene>['h'], p: Principal) {
  return {
    action: h.store.authorizeAction({ app: APP, principal: p, action: 'go' }).allowed,
    operation: h.store.authorizeOperation(op('transactions.read', { principal: p })).allowed,
    event: h.store.authorizeEvent({ app: APP, principal: p, capability: 'bank', event: 'deposited', scope: 'transactions.read', contract: CONTRACT, payload: {} }).allowed,
    egress: h.store.authorizeEgress({ app: APP, principal: p, origin: 'https://tiles.example.com', path: '/1.png', reads: [{ operation: 'get', scope: 'http.read' }] }).allowed,
    held: h.store.held({ app: APP, request: 'mine', principal: p }),
    declined: h.store.declined({ app: APP, request: 'mineToo', principal: p }) !== null,
    roles: h.store.roles(APP, p, DECLARED_ROLES),
    access: h.store.effectiveAccess(APP, p).actions,
    reader: h.store.auditReader(APP, p, ['go']) !== null,
  };
}

const NOTHING = { action: false, operation: false, event: false, egress: false, held: false, declined: false, roles: [], access: [], reader: false };

describe('an agent acts for the person whose access it uses, never for whom it says', () => {
  it('a member\'s agent claiming the owner gets nothing of the owner\'s, at any entry point', () => {
    const { h } = scene();
    assert.deepEqual(everything(h, alice), { action: true, operation: true, event: true, egress: true, held: true, declined: true, roles: ['finance'], access: '*', reader: true });
    assert.deepEqual(everything(h, agent('bobBot', alice)), NOTHING);
    assert.deepEqual(everything(h, appFor(agent('bobBot', alice))), { ...NOTHING, action: false, reader: false });
  });

  it('the agent of a member\'s agent claiming the member above it gets the member\'s, and nothing more', () => {
    const { h } = scene();
    const asBob = everything(h, agent('deepBot', bob));
    assert.deepEqual(asBob, { action: true, operation: false, event: false, egress: false, held: false, declined: false, roles: ['finance'], access: '*', reader: true });
    // Claiming the agent in between, or the owner above everyone: nothing.
    assert.deepEqual(everything(h, agent('deepBot', agent('bobBot', alice))), NOTHING);
    assert.deepEqual(everything(h, agent('deepBot', alice)), NOTHING);
    // Agents in the middle of the onBehalfOf chain lend nothing and change nothing.
    assert.deepEqual(everything(h, agent('deepBot', agent('bobBot', bob))), asBob);
    assert.deepEqual(everything(h, agent('deepBot', agent('stranger', bob))), asBob);
  });

  it('an agent whose chain reaches no person acts for nobody, with exactly the access delegated to it', () => {
    const { h } = scene();
    const forNobody = { action: true, operation: false, event: false, egress: false, held: false, declined: false, roles: ['finance'], access: '*', reader: true };
    assert.deepEqual(everything(h, agent('bobBot')), forNobody);
    assert.deepEqual(everything(h, agent('bobBot', agent('other'))), forNobody);
    assert.deepEqual(everything(h, agent('deepBot')), forNobody);
    // The app acting for it acts for no person: instance grants only, and no access of its own.
    h.store.issue({ ...UNLIMITED }, {}, ctx({ request: 'shared' }));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: appFor(agent('bobBot')) })).allowed, true);
    assert.equal(h.store.held({ app: APP, request: 'mine', principal: appFor(agent('bobBot')) }), false);
    // It cannot answer or delegate under authority: that needs the person who gave it.
    const auth = h.store.grantAuthority(agent('ownersBot', alice), { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    throwsReason(() => h.store.issue(UNLIMITED, {}, ctx({ request: 'other', issuer: agent('ownersBot'), authority: auth.id })), 'forbidden');
    throwsReason(() => h.store.delegate(auth.id, agent('sub', alice), {}, agent('ownersBot')), 'forbidden');
  });

  it('a claim it cannot back never falls back to acting for nobody', () => {
    const { h } = scene();
    h.store.issue({ ...UNLIMITED }, {}, ctx({ request: 'shared' }));
    for (const p of [agent('bobBot', alice), agent('stranger', bob), appFor(agent('stranger', bob))]) {
      assert.equal(h.store.authorizeOperation(op('transactions.read', { principal: p })).allowed, false, 'not even the instance grant');
      assert.equal(h.store.held({ app: APP, request: 'shared', principal: p }), false);
    }
  });

  it('acting for nobody never gives more than acting for the right person', () => {
    const { h } = scene();
    h.store.issue({ ...UNLIMITED }, {}, ctx({ request: 'shared' }));
    h.store.decline(READ_SAVINGS, { ...ctx({ request: 'other' }), answered: true });
    h.store.issue(UNLIMITED, {}, personalCtx(bob, { request: 'r0' }));
    for (const id of ['bobBot', 'deepBot']) {
      const nobody = agent(id);
      const right = agent(id, bob);
      const probe = (p: Principal) => ({
        action: ['go', 'x'].map((action) => h.store.authorizeAction({ app: APP, principal: p, action }).allowed),
        resource: ['goal'].map((resource) => h.store.authorizeResource({ app: APP, principal: p, resource }).allowed),
        operation: [h.store.authorizeOperation(op('transactions.read', { principal: p })).allowed],
        event: [h.store.authorizeEvent({ app: APP, principal: p, capability: 'bank', event: 'deposited', scope: 'transactions.read', contract: CONTRACT, payload: {} }).allowed],
        egress: [h.store.authorizeEgress({ app: APP, principal: p, origin: 'https://tiles.example.com', path: '/1.png', reads: [{ operation: 'get', scope: 'http.read' }] }).allowed],
        held: ['shared', 'mine', 'r0'].map((request) => h.store.held({ app: APP, request, principal: p })),
        declined: ['other', 'mineToo'].map((request) => h.store.declined({ app: APP, request, principal: p }) !== null),
        roles: ['finance'].map((role) => h.store.roles(APP, p, ['finance']).includes(role)),
        access: ['go'].map(() => h.store.effectiveAccess(APP, p).actions === '*'),
        reader: [h.store.auditReader(APP, p, ['go']) !== null],
      });
      const a = probe(nobody);
      const b = probe(right);
      for (const key of Object.keys(a) as (keyof typeof a)[]) {
        a[key].forEach((passed, i) => assert.ok(!passed || b[key][i], `${id}: ${key}[${i}] passes for nobody but not for bob`));
      }
      assert.equal(b.held[2], true, 'bob\'s own personal grant counts for his agent');
      assert.equal(a.held[2], false, 'and not for the agent acting for nobody');
    }
  });

  it('an agent holding access from two persons is selected between them by its claim', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: ['a'], resources: [], roles: ['finance'] }, alice);
    h.store.grantAccess(APP, carol, { actions: ['b'], resources: [] }, alice);
    const bobGrant = h.store.list({ kind: 'access', holder: 'bob' })[0]!;
    const carolGrant = h.store.list({ kind: 'access', holder: 'carol' })[0]!;
    h.store.delegate(bobGrant.id, agent('shared', bob), { actions: ['a'], roles: ['finance'] }, bob);
    h.store.delegate(carolGrant.id, agent('shared', carol), { actions: ['b'] }, carol);
    assert.deepEqual(h.store.effectiveAccess(APP, agent('shared', bob)), { actions: ['a'], resources: [], roles: ['finance'] });
    assert.deepEqual(h.store.effectiveAccess(APP, agent('shared', carol)), { actions: ['b'], resources: [], roles: [] });
    assert.equal(h.store.authorizeAction({ app: APP, principal: agent('shared', bob), action: 'b' }).allowed, false);
    assert.equal(h.store.authorizeAction({ app: APP, principal: agent('shared', carol), action: 'b' }).allowed, true);
  });

  it('an agent cannot delegate, or answer under authority, for anyone but the person its grant comes from', () => {
    const { h } = scene();
    const bobsAgentGrant = h.store.list({ kind: 'access', holder: 'bobBot' })[0]!;
    throwsReason(() => h.store.delegate(bobsAgentGrant.id, agent('next', alice), {}, agent('bobBot', alice)), 'forbidden');
    h.store.delegate(bobsAgentGrant.id, agent('next', bob), {}, agent('bobBot', bob));
    const auth = h.store.grantAuthority(agent('ownersBot', alice), { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    throwsReason(() => h.store.issue(UNLIMITED, {}, ctx({ issuer: agent('ownersBot', bob), authority: auth.id })), 'forbidden');
    throwsReason(() => h.store.issue(UNLIMITED, {}, ctx({ issuer: agent('ownersBot'), authority: auth.id })), 'forbidden');
    throwsReason(() => h.store.delegate(auth.id, agent('sub', alice), {}, agent('ownersBot', bob)), 'forbidden');
    assert.equal(h.store.issue(UNLIMITED, {}, ctx({ issuer: agent('ownersBot', alice), authority: auth.id })).parent, auth.id);
  });
});

describe('a person acting on behalf of someone is malformed everywhere', () => {
  it('is refused alike by every entry point', () => {
    const { h } = scene();
    for (const p of [{ ...bob, onBehalfOf: alice }, agent('bobBot', { ...bob, onBehalfOf: alice })]) {
      assert.deepEqual(everything(h, p), NOTHING);
      throwsReason(() => h.store.issue(UNLIMITED, {}, personalCtx(p)), 'invalid');
      throwsReason(() => h.store.grantAccess(APP, carol, { actions: [], resources: [] }, { ...alice, onBehalfOf: bob }), 'invalid');
    }
  });
});
