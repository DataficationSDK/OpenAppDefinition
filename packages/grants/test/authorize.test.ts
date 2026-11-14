import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AuthorizationResult } from '../src/index.ts';
import { APP, CONTRACT, HTTP, OTHER_APP, OTHER_DIGEST, READ_SAVINGS, SCORING, START, agent, alice, bob, codeCheck, codeCtx, ctx, installed, op, plus } from './helpers.ts';

function denied(r: AuthorizationResult, code = 'grant.denied'): void {
  assert.equal(r.allowed, false, 'expected a refusal');
  if (!r.allowed) assert.equal(r.code, code);
}

const appPrincipal = { id: APP.instance, kind: 'app' as const };

describe('authorizeOperation', () => {
  it('checks app, alias, part and scope exactly', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    denied(h.store.authorizeOperation(op('transactions.write')));
    denied(h.store.authorizeOperation(op('transactions.read', { capability: 'card' })));
    denied(h.store.authorizeOperation(op('transactions.read', { app: OTHER_APP })));
    denied(h.store.authorizeOperation(op('transactions.read', { app: { id: 'com.example.other', instance: APP.instance } })));
    denied(h.store.authorizeOperation(op('transactions.read', { part: ['budget'] })));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { part: [] })).allowed, true);
  });

  it('evaluates where with input and env', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: undefined, where: "input.kind == 'savings' && env.online" }, {}, ctx());
    assert.equal(h.store.authorizeOperation(op('transactions.read', { input: { kind: 'savings' }, env: { online: true } })).allowed, true);
    denied(h.store.authorizeOperation(op('transactions.read', { input: { kind: 'checking' }, env: { online: true } })));
    denied(h.store.authorizeOperation(op('transactions.read', { input: { kind: 'savings' }, env: { online: false } })));
    denied(h.store.authorizeOperation(op('transactions.read', { input: {}, env: { online: true } })));
    denied(h.store.authorizeOperation(op('transactions.read', { input: undefined, env: undefined })));
  });

  it('honours expiry and refuses with grant.expired', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, duration: 'P1D' }, {}, ctx());
    h.set(plus(START, 'PT23H59M59.999S'));
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    h.set(plus(START, 'P1D'));
    denied(h.store.authorizeOperation(op()), 'grant.expired');
  });

  it('refuses before a grant is issued', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    h.set('2025-12-31T23:59:59Z');
    denied(h.store.authorizeOperation(op()));
  });

  it('prefers the grant that expires first, deterministically', () => {
    const h = installed();
    // Three requests on one capability, each answered once.
    const long = h.store.issue(READ_SAVINGS, {}, ctx());
    const short = h.store.issue(READ_SAVINGS, { duration: 'P1D' }, ctx({ request: 'other' }));
    const none = h.store.issue({ ...READ_SAVINGS, duration: undefined }, {}, ctx({ request: 'kept' }));
    const r = h.store.authorizeOperation(op());
    assert.equal(r.allowed && r.grant.id, short?.id);
    h.advance('P1D');
    const r2 = h.store.authorizeOperation(op());
    assert.equal(r2.allowed && r2.grant.id, long?.id);
    h.store.revoke(long?.id as string, alice);
    const r3 = h.store.authorizeOperation(op());
    assert.equal(r3.allowed && r3.grant.id, none?.id);
  });

  it('falls through to another grant when one fails its condition', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, where: 'input.n < 5' }, { duration: 'P1D' }, ctx());
    const wide = h.store.issue(READ_SAVINGS, {}, ctx({ request: 'other' }));
    const r = h.store.authorizeOperation(op('transactions.read', { input: { n: 9 } }));
    assert.equal(r.allowed && r.grant.id, wide?.id);
  });
});

describe('rate limits', () => {
  it('uses a sliding window, exact at the boundary', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 2, per: 'PT1H' } }, {}, ctx());
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    h.advance('PT30M');
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
    h.set(plus(START, 'PT59M59.999S'));
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
    h.set(plus(START, 'PT1H'));
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
  });

  it('counts calendar windows with calendar arithmetic', () => {
    const h = installed('2024-01-31T00:00:00Z');
    h.store.issue({ ...READ_SAVINGS, duration: 'P1Y', rate: { count: 1, per: 'P1M' } }, {}, ctx());
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    h.set('2024-02-28T23:59:59Z');
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
    h.set('2024-02-29T00:00:00Z');
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
  });

  it('does not count refused uses', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'P1D' }, where: 'input.ok' }, {}, ctx());
    denied(h.store.authorizeOperation(op('transactions.read', { input: { ok: false } })));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { input: { ok: true } })).allowed, true);
  });

  it('shares an authority window across the grants answered under it', () => {
    const h2 = installed();
    const bot = agent('bot', alice);
    const root = h2.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'], rate: { count: 3, per: 'P1D' }, where: 'input.k > 0' }, alice);
    const c1 = h2.store.issue({ ...READ_SAVINGS, where: 'input.k == 1', rate: { count: 2, per: 'P1D' } }, {}, ctx({ issuer: bot, authority: root.id }));
    const c2 = h2.store.issue({ ...READ_SAVINGS, where: 'input.k == 2', rate: { count: 2, per: 'P1D' } }, {}, ctx({ request: 'other', issuer: bot, authority: root.id }));
    const use = (k: number) => h2.store.authorizeOperation(op('transactions.read', { input: { k } }));
    let r = use(1);
    assert.equal(r.allowed && r.grant.id, c1.id);
    r = use(1);
    assert.equal(r.allowed && r.grant.id, c1.id);
    r = use(2);
    assert.equal(r.allowed && r.grant.id, c2.id);
    // The authority has seen three uses: neither grant answered under it may be used again today.
    denied(use(2), 'grant.rateLimited');
    denied(use(1), 'grant.rateLimited');
    h2.advance('P1D');
    assert.equal(use(1).allowed, true);
  });

  it('snapshots usage so a reload does not reset the window', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'P1D' } }, {}, ctx());
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    const h2 = installed();
    h2.store.restore(snap);
    denied(h2.store.authorizeOperation(op()), 'grant.rateLimited');
  });
});

describe('authorizeEgress', () => {
  function setup() {
    const h = installed();
    h.store.issue(
      { capability: 'tiles', scopes: ['http.read'], reason: 'Map tiles', where: "input.path.startsWith('/v1/tiles/')" },
      {},
      ctx({ request: 'tiles', contract: HTTP, origin: 'https://tiles.example.com' }),
    );
    return h;
  }
  const READS = [{ operation: 'get', scope: 'http.read' }];
  const egress = (extra: Record<string, unknown> = {}) => ({ app: APP, principal: alice, origin: 'https://tiles.example.com', path: '/v1/tiles/1/2/3.png', reads: READS, env: {}, ...extra });

  it('permits requests to the granted origin that satisfy where', () => {
    const h = setup();
    assert.equal(h.store.authorizeEgress(egress()).allowed, true);
    assert.equal(h.store.authorizeEgress(egress({ query: { z: '3' } })).allowed, true);
  });

  it('refuses other origins, paths and scopes', () => {
    const h = setup();
    denied(h.store.authorizeEgress(egress({ path: '/v2/secrets' })));
    denied(h.store.authorizeEgress(egress({ origin: 'https://tiles.example.com.evil.net' })));
    denied(h.store.authorizeEgress(egress({ origin: 'http://tiles.example.com' })));
    denied(h.store.authorizeEgress(egress({ origin: 'https://tiles.example.com:443' })));
    denied(h.store.authorizeEgress(egress({ origin: 'https://TILES.example.com' })));
    denied(h.store.authorizeEgress(egress({ origin: 'https://tiles.example.com/' })));
    denied(h.store.authorizeEgress(egress({ reads: [{ operation: 'get', scope: 'http.readAll' }] })));
    denied(h.store.authorizeEgress(egress({ reads: [{ operation: 'get', scope: 'http' }] })));
    denied(h.store.authorizeEgress(egress({ app: OTHER_APP })));
    denied(h.store.authorizeEgress(egress({ part: ['map'] })));
  });

  it('does not let a grant without origin cover egress', () => {
    const h = installed();
    h.store.issue({ capability: 'tiles', scopes: ['http.read'], reason: 'x' }, {}, ctx({ request: 'tiles', contract: HTTP }));
    denied(h.store.authorizeEgress(egress()));
  });
});

describe('authorizeCode', () => {
  it('needs a grant naming the module, app and part', () => {
    const h = installed();
    h.store.issue(SCORING, {}, codeCtx({ part: ['game'] }));
    assert.equal(h.store.authorizeCode(codeCheck({ part: ['game'] })).allowed, true);
    denied(h.store.authorizeCode(codeCheck()));
    denied(h.store.authorizeCode(codeCheck({ module: 'scoreWords', part: ['game'] })));
    denied(h.store.authorizeCode(codeCheck({ app: OTHER_APP, part: ['game'] })));
    denied(h.store.authorizeCode(codeCheck({ part: ['game'], digest: OTHER_DIGEST })));
  });

  it('applies the code grant rate', () => {
    const h = installed();
    h.store.issue({ ...SCORING, rate: { count: 1, per: 'PT1M' } }, {}, codeCtx());
    assert.equal(h.store.authorizeCode(codeCheck()).allowed, true);
    denied(h.store.authorizeCode(codeCheck()), 'grant.rateLimited');
  });
});

describe('authorizeAction and authorizeResource', () => {
  it('lets the installer use everything', () => {
    const h = installed();
    assert.equal(h.store.authorizeAction({ app: APP, principal: alice, action: 'setGoal' }).allowed, true);
    assert.equal(h.store.authorizeResource({ app: APP, principal: alice, resource: 'goal' }).allowed, true);
    denied(h.store.authorizeAction({ app: OTHER_APP, principal: alice, action: 'setGoal' }));
    denied(h.store.authorizeAction({ app: APP, principal: bob, action: 'setGoal' }));
  });

  it('limits a delegated agent to what was delegated', () => {
    const h = installed();
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: ['logDeposit'], resources: ['saved'] }, alice);
    assert.equal(h.store.authorizeAction({ app: APP, principal: bot, action: 'logDeposit' }).allowed, true);
    assert.equal(h.store.authorizeResource({ app: APP, principal: bot, resource: 'saved' }).allowed, true);
    denied(h.store.authorizeAction({ app: APP, principal: bot, action: 'setGoal' }));
    denied(h.store.authorizeResource({ app: APP, principal: bot, resource: 'goal' }));
    denied(h.store.authorizeAction({ app: APP, principal: bot, action: 'saved' }));
  });

  it('lets an agent act only for the person whose access it uses', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    const viaBob = h.store.delegate('g2', agent('bot', bob), { actions: ['x'] }, bob);
    assert.equal(viaBob.parent, 'g2');
    assert.equal(h.store.authorizeAction({ app: APP, principal: agent('bot', bob), action: 'x' }).allowed, true);
    // bob's access derives from the owner's, but that does not let the agent act for the owner.
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot', alice), action: 'x' }));
    // Acting for someone who never delegated is refused; acting for nobody uses the access delegated to it.
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot', { ...bob, id: 'carol' }), action: 'x' }));
    assert.equal(h.store.authorizeAction({ app: APP, principal: agent('bot'), action: 'x' }).allowed, true);
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot'), action: 'y' }));
    // A chain in which a person acts on behalf of someone is malformed, in either order.
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot', { ...bob, onBehalfOf: alice }), action: 'x' }));
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot', { ...alice, onBehalfOf: bob }), action: 'x' }));
    // Agents in the middle of the chain lend nothing and change nothing.
    assert.equal(h.store.authorizeAction({ app: APP, principal: agent('bot', agent('middle', bob)), action: 'x' }).allowed, true);
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot', agent('middle', alice)), action: 'x' }));
  });

  it('refuses a malformed or cyclic onBehalfOf chain', () => {
    const h = installed();
    h.store.delegate('g1', agent('bot'), {}, alice);
    const loop = agent('bot');
    (loop as { onBehalfOf: unknown }).onBehalfOf = loop;
    denied(h.store.authorizeAction({ app: APP, principal: loop, action: 'x' }));
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot', { id: 'alice' } as never), action: 'x' }));
    let deep = alice;
    for (let i = 0; i < 20; i++) deep = agent(`p${i}`, deep);
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot', deep), action: 'x' }));
  });

  it('records refusals with the acting principal', () => {
    const h = installed();
    const bot = agent('bot', alice);
    denied(h.store.authorizeAction({ app: APP, principal: bot, action: 'setGoal' }));
    const r = h.log.query({ kind: 'grant.deny', principal: 'bot' });
    assert.equal(r.length, 1);
    assert.deepEqual(r[0]?.principal, { id: 'bot', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'person' } });
    assert.equal(h.log.query({ kind: 'grant.deny', principal: 'alice' }).length, 1);
  });
});
