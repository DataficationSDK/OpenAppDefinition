import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError } from '../src/index.ts';
import type { AuthorizationResult, Principal } from '../src/index.ts';
import { APP, CONTRACT, READ_SAVINGS, START, agent, alice, backed, bob, carol, ctx, installed, op, person, personalCtx, plus } from './helpers.ts';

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

/** The app principal acting on behalf of `p`, as for a rule fired by p's write. */
function appFor(p: Principal | null): Principal {
  return { id: APP.id, kind: 'app', roles: [], onBehalfOf: p };
}

const UNLIMITED = { ...READ_SAVINGS, rate: undefined, duration: undefined };
/** An operation on the personal request `mine`, which covers bank like readSavings. */
const mineOp = (principal: Principal | null, extra: Record<string, unknown> = {}) => op('transactions.read', { principal, ...extra });

/** alice owns APP; bob and carol are members; each has an agent whose claim to act for them is backed. */
function members() {
  const h = installed();
  h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
  h.store.grantAccess(APP, carol, { actions: '*', resources: '*' }, alice);
  for (const p of [alice, bob, carol]) backed(h, p, agent(`${p.id}Bot`, p));
  return h;
}

describe('personal grants', () => {
  it('are answered by each person for themselves and cover only work done on their behalf', () => {
    const h = members();
    const g = h.store.issue(UNLIMITED, {}, personalCtx(bob));
    assert.deepEqual(g.person, { id: 'bob', kind: 'person' });
    assert.deepEqual(g.issuer, { id: 'bob', kind: 'person' });
    allowed(h.store.authorizeOperation(mineOp(bob)));
    allowed(h.store.authorizeOperation(mineOp(agent('bobBot', bob))));
    allowed(h.store.authorizeOperation(mineOp(appFor(bob))));
    allowed(h.store.authorizeOperation(mineOp(appFor(agent('bobBot', bob)))));
    denied(h.store.authorizeOperation(mineOp(alice)));
    denied(h.store.authorizeOperation(mineOp(carol)));
    denied(h.store.authorizeOperation(mineOp(agent('carolBot', carol))));
    denied(h.store.authorizeOperation(mineOp(appFor(alice))));
  });

  it('cover nothing for a principal with no person', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, personalCtx(bob));
    for (const principal of [null, agent('loner'), appFor(null), appFor(agent('loner'))]) {
      const r = h.store.authorizeOperation(mineOp(principal));
      denied(r);
      if (!r.allowed) assert.match(r.reason, /no person/);
    }
  });

  it('a grant for the instance covers everyone, a principal with no person included', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, ctx());
    for (const principal of [alice, bob, carol, agent('loner'), appFor(null), null]) allowed(h.store.authorizeOperation(mineOp(principal)));
  });

  it('count their rate per person, while an instance grant counts it for the instance', () => {
    const h = members();
    const limited = { ...UNLIMITED, rate: { count: 1, per: 'P1D' } };
    h.store.issue(limited, {}, personalCtx(bob));
    h.store.issue(limited, {}, personalCtx(carol));
    allowed(h.store.authorizeOperation(mineOp(bob)));
    denied(h.store.authorizeOperation(mineOp(bob)), 'grant.rateLimited');
    denied(h.store.authorizeOperation(mineOp(agent('bobBot', bob))), 'grant.rateLimited');
    allowed(h.store.authorizeOperation(mineOp(carol)));
    denied(h.store.authorizeOperation(mineOp(carol)), 'grant.rateLimited');

    const h2 = members();
    h2.store.issue(limited, {}, ctx());
    allowed(h2.store.authorizeOperation(mineOp(bob)));
    denied(h2.store.authorizeOperation(mineOp(carol)), 'grant.rateLimited');
  });

  it('are answered only by a person who holds access, or an agent holding that person\'s authority', () => {
    const h = members();
    const dave = person('dave');
    throwsReason(() => h.store.issue(UNLIMITED, {}, personalCtx(dave)), 'forbidden');
    const own = h.store.issue(UNLIMITED, {}, personalCtx(alice));
    assert.deepEqual(own.person, { id: 'alice', kind: 'person' });

    const bot = agent('bot', bob);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, bob);
    const viaBot = h.store.issue(UNLIMITED, {}, personalCtx(bot, { authority: auth.id }));
    assert.deepEqual(viaBot.person, { id: 'bob', kind: 'person' }, 'the grant is for the person whose authority the agent holds');
    assert.equal(viaBot.parent, auth.id);

    // An agent holding bob's authority cannot answer a request for the instance: only the owner can.
    throwsReason(() => h.store.issue(UNLIMITED, {}, ctx({ issuer: bot, authority: auth.id })), 'forbidden');
    // Authority from a person without access answers nothing.
    const daveBot = agent('daveBot', dave);
    const daveAuth = h.store.grantAuthority(daveBot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, dave);
    throwsReason(() => h.store.issue(UNLIMITED, {}, personalCtx(daveBot, { authority: daveAuth.id })), 'forbidden');
    // A member who loses access can no longer answer for themselves.
    h.store.revoke(h.store.list({ kind: 'access', holder: 'carol' })[0]!.id, alice);
    throwsReason(() => h.store.issue(UNLIMITED, {}, personalCtx(carol)), 'forbidden');
  });

  it('are revoked by their person or the owner, and by nobody else', () => {
    const h = members();
    const app = { id: APP.instance, kind: 'app' as const };
    for (const by of [carol, agent('bobBot', bob), app, person('dave'), { id: 'bob', kind: 'agent' as const }]) {
      const g = h.store.issue(UNLIMITED, {}, personalCtx(bob));
      throwsReason(() => h.store.revoke(g.id, by), 'forbidden');
      assert.equal(h.store.validity(g.id).valid, true);
    }
    const byBob = h.store.issue(UNLIMITED, {}, personalCtx(bob));
    h.store.revoke(byBob.id, bob);
    assert.equal(h.store.validity(byBob.id).valid, false);
    const byOwner = h.store.issue(UNLIMITED, {}, personalCtx(bob));
    h.store.revoke(byOwner.id, alice);
    assert.equal(h.store.validity(byOwner.id).valid, false);
  });

  it('a grant for the instance is revoked by the owner only', () => {
    const h = members();
    const app = { id: APP.instance, kind: 'app' as const };
    const g = h.store.issue(UNLIMITED, {}, ctx());
    for (const by of [bob, carol, agent('bot', alice), app]) throwsReason(() => h.store.revoke(g.id, by), 'forbidden');
    h.store.revoke(g.id, alice);
    denied(h.store.authorizeOperation(op()));
  });

  it('take effect for the person immediately and stop at revocation before the next operation', () => {
    const h = members();
    const g = h.store.issue(UNLIMITED, {}, personalCtx(bob));
    allowed(h.store.authorizeOperation(mineOp(bob)));
    h.store.revoke(g.id, bob);
    denied(h.store.authorizeOperation(mineOp(bob)));
  });
});

describe('one answer at a time', () => {
  it('a new answer for the instance replaces the one in force, keeping its uses and its lifetime', () => {
    const h = members();
    const req = { ...READ_SAVINGS, rate: { count: 1, per: 'P1D' }, duration: 'P2D' };
    const first = h.store.issue(req, {}, ctx());
    allowed(h.store.authorizeOperation(op()));
    h.advance('PT12H');
    const second = h.store.issue(req, {}, ctx());
    assert.equal(h.store.get(first.id), undefined, 'the old grant is revoked and purged');
    assert.equal(second.expiresAt, first.expiresAt, 'answering again gives no second lifetime');
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
    for (let i = 0; i < 4; i++) h.store.issue(req, {}, ctx());
    denied(h.store.authorizeOperation(op()), 'grant.rateLimited');
    assert.equal(h.store.list({ kind: 'capability' }).length, 1);
    h.advance('PT12H');
    allowed(h.store.authorizeOperation(op()));
    const issue = h.log.query({ kind: 'grant.issue' }).find((r) => (r.data as { grant: { id: string } }).grant.id === second.id);
    assert.deepEqual((issue?.data as { replaces?: string[] }).replaces, [first.id]);
    const revoked = h.log.query({ kind: 'grant.revoke' }).find((r) => (r.data as { grant: string }).grant === first.id);
    assert.equal(revoked?.cause, issue?.id);
    assert.equal((revoked?.data as { replaced?: boolean }).replaced, true);
  });

  it('a person answering again replaces only their own answer', () => {
    const h = members();
    const req = { ...READ_SAVINGS, rate: { count: 1, per: 'P1D' } };
    for (let i = 0; i < 4; i++) h.store.issue(req, {}, personalCtx(bob));
    h.store.issue(req, {}, personalCtx(carol));
    let ok = 0;
    for (let i = 0; i < 10; i++) if (h.store.authorizeOperation(mineOp(bob)).allowed) ok++;
    assert.equal(ok, 1);
    allowed(h.store.authorizeOperation(mineOp(carol)));
    assert.equal(h.store.list({ kind: 'capability', person: 'bob' }).length, 1);
    assert.equal(h.store.list({ kind: 'capability', person: 'carol' }).length, 1);
  });

  it('a new answer after the old one expired starts afresh', () => {
    const h = members();
    const req = { ...READ_SAVINGS, rate: { count: 1, per: 'P1D' }, duration: 'PT1H' };
    h.store.issue(req, {}, ctx());
    allowed(h.store.authorizeOperation(op()));
    h.advance('PT2H');
    const again = h.store.issue(req, {}, ctx());
    assert.equal(again.expiresAt, plus(START, 'PT3H'));
  });
});

describe('held', () => {
  const q = (principal: Principal | null, extra: Record<string, unknown> = {}) => ({ app: APP, request: 'readSavings', principal, ...extra });
  const qm = (principal: Principal | null) => q(principal, { request: 'mine' });

  it('is true for an instance grant whoever acts, and false without one', () => {
    const h = members();
    assert.equal(h.store.held(q(alice)), false);
    h.store.issue(UNLIMITED, {}, ctx());
    for (const p of [alice, bob, agent('loner'), appFor(null), null]) assert.equal(h.store.held(q(p)), true);
    assert.equal(h.store.held(q(alice, { request: 'other' })), false);
    assert.equal(h.store.held(q(alice, { part: ['budget'] })), false);
    assert.equal(h.store.held(q(alice, { app: { ...APP, instance: 'inst2' } })), false);
  });

  it('is true for a personal request only for the person whose grant is in force', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, personalCtx(bob));
    assert.equal(h.store.held(qm(bob)), true);
    assert.equal(h.store.held(qm(agent('bobBot', bob))), true);
    assert.equal(h.store.held(qm(appFor(bob))), true);
    assert.equal(h.store.held(qm(carol)), false);
    assert.equal(h.store.held(qm(alice)), false);
    assert.equal(h.store.held(qm(null)), false);
    assert.equal(h.store.held(qm(agent('loner'))), false);
  });

  it('follows expiry and revocation, and ignores rates and conditions', () => {
    const h = members();
    const g = h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'P1D' }, duration: 'P1D', where: 'input.n == 1' }, {}, ctx());
    assert.equal(h.store.held(q(bob)), true);
    h.store.authorizeOperation(op('transactions.read', { input: { n: 1 } }));
    assert.equal(h.store.held(q(bob)), true, 'a grant whose window is full is still held');
    h.set(plus(START, 'P1D'));
    assert.equal(h.store.held(q(bob)), false);
    h.set(START);
    h.store.revoke(g.id, alice);
    assert.equal(h.store.held(q(bob)), false);
  });

  it('consumes nothing and writes nothing', () => {
    const h = members();
    h.store.issue({ ...UNLIMITED, rate: { count: 1, per: 'P1D' } }, {}, ctx());
    const before = h.log.size;
    for (let i = 0; i < 50; i++) h.store.held(q(bob));
    assert.equal(h.log.size, before);
    allowed(h.store.authorizeOperation(op()));
  });

  it('is false for anything malformed, without throwing', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, ctx());
    const loop = agent('loop');
    (loop as { onBehalfOf: unknown }).onBehalfOf = loop;
    for (const bad of [
      null,
      {},
      { app: APP, request: 'readSavings' },
      q(alice, { extra: 1 }),
      q(alice, { request: 'Read' }),
      q(alice, { part: 'x' }),
      q({ id: 'carol', kind: 'person', roles: [], onBehalfOf: null, person: { id: 'bob', name: 'Bob' } }),
      q(loop),
      q({ id: 'someOtherApp', kind: 'app', roles: [], onBehalfOf: null }),
      Object.defineProperty({}, 'app', { get: () => { throw new Error('boom'); }, enumerable: true }),
    ]) {
      assert.equal(h.store.held(bad as never), false);
    }
    h.set('not a time');
    assert.equal(h.store.held(q(alice)), false);
  });

  it('sees a part\'s own requests under their own names only', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, ctx({ part: ['budget'] }));
    assert.equal(h.store.held(q(alice, { part: ['budget'] })), true);
    assert.equal(h.store.held(q(alice)), false);
    assert.equal(h.store.held(q(alice, { part: ['budget', 'inner'] })), false);
  });
});

describe('adversarial: personal grants', () => {
  it('cannot be reached by a principal that claims a person it is not', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, personalCtx(bob));
    const forged: unknown[] = [
      { id: 'carol', kind: 'person', roles: [], onBehalfOf: null, person: { id: 'bob', name: 'Bob' } },
      { id: 'bob', kind: 'agent', roles: [], onBehalfOf: null },
      { id: 'bob', kind: 'app', roles: [], onBehalfOf: null },
      { id: 'carol', kind: 'person', roles: [], onBehalfOf: bob },
      { ...agent('carolBot', carol), person: { id: 'bob', name: 'Bob' } },
      { ...agent('loner'), person: { id: 'bob', name: 'Bob' } },
      { ...agent('bobBot', bob), person: null },
      agent('bot', { id: 'bob', kind: 'agent', roles: [], onBehalfOf: null }),
      agent('bot', { id: 'bob' } as never),
      { id: 'bob', kind: 'Person', roles: [], onBehalfOf: null },
      Object.defineProperty({ kind: 'person', roles: [], onBehalfOf: null }, 'id', { get: () => 'bob', enumerable: true }),
    ];
    for (const principal of forged) denied(h.store.authorizeOperation(mineOp(principal as Principal)));
  });

  it('an agent that merely says it acts for a person uses none of that person\'s grants', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, personalCtx(bob));
    // aliceBot holds access alice gave it, and claims to act for bob.
    const claims = agent('aliceBot', bob);
    denied(h.store.authorizeAction({ app: APP, principal: claims, action: 'go' }));
    denied(h.store.authorizeOperation(mineOp(claims)));
    assert.equal(h.store.held({ app: APP, request: 'mine', principal: claims }), false);
    // An agent nobody gave access to at all.
    const stranger = agent('stranger', bob);
    denied(h.store.authorizeOperation(mineOp(stranger)));
    assert.equal(h.store.held({ app: APP, request: 'mine', principal: stranger }), false);
    denied(h.store.authorizeEvent({ app: APP, principal: stranger, capability: 'bank', event: 'deposited', scope: 'transactions.read', contract: CONTRACT, payload: {} }));
    // An app principal is the host's statement, but only with the instance's own app id.
    allowed(h.store.authorizeOperation(mineOp(appFor(bob))));
    denied(h.store.authorizeOperation(mineOp({ id: 'com.example.other', kind: 'app', roles: [], onBehalfOf: bob })));
    denied(h.store.authorizeOperation(mineOp({ id: APP.instance, kind: 'app', roles: [], onBehalfOf: bob })));
    // The app acting for an agent whose claim is not backed acts for no person.
    denied(h.store.authorizeOperation(mineOp(appFor(stranger))));
  });

  it('an agent stops counting as its person when the access that backs it ends', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, personalCtx(bob));
    const bot = agent('bobBot', bob);
    allowed(h.store.authorizeOperation(mineOp(bot)));
    h.store.revoke(h.store.list({ kind: 'access', holder: 'bobBot' })[0]!.id, bob);
    denied(h.store.authorizeOperation(mineOp(bot)));
  });

  it('cannot be reached through a malformed, cyclic or over-deep chain', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, personalCtx(bob));
    const loop = agent('loop', person('bob'));
    (loop.onBehalfOf as { onBehalfOf: unknown }).onBehalfOf = loop;
    let deep: Principal = bob;
    for (let i = 0; i < 20; i++) deep = agent(`a${i}`, deep);
    const proxy = new Proxy({}, { get: () => { throw new Error('boom'); }, ownKeys: () => { throw new Error('boom'); } });
    for (const principal of [loop, deep, proxy, agent('x', proxy as never)]) denied(h.store.authorizeOperation(mineOp(principal as Principal)));
  });

  it('cannot be reached by leaving the principal out', () => {
    const h = members();
    h.store.issue(UNLIMITED, {}, personalCtx(bob));
    h.store.issue(UNLIMITED, {}, ctx({ request: 'shared' }));
    const { principal: _p, ...without } = op();
    denied(h.store.authorizeOperation(without as never));
    denied(h.store.authorizeOperation({ ...without, principal: undefined } as never));
  });

  it('an agent answers under a person\'s authority only when it acts for that person, and only for them', () => {
    const h = members();
    const auth = h.store.grantAuthority(agent('bot', carol), { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, bob);
    // It holds bob's authority but says it acts for carol: refused, whoever it names.
    for (const claim of [carol, alice, null]) {
      throwsReason(() => h.store.issue(UNLIMITED, {}, personalCtx(agent('bot', claim), { authority: auth.id })), 'forbidden');
    }
    const honest = h.store.grantAuthority(agent('bot2', bob), { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, bob);
    const g = h.store.issue(UNLIMITED, {}, personalCtx(agent('bot2', bob), { authority: honest.id }));
    assert.deepEqual(g.person, { id: 'bob', kind: 'person' });
    denied(h.store.authorizeOperation(mineOp(carol)));
    allowed(h.store.authorizeOperation(mineOp(bob)));
  });

  it('cannot move to another person or holder through delegation', () => {
    const h = members();
    const app = { id: APP.instance, kind: 'app' as const };
    const g = h.store.issue(UNLIMITED, {}, personalCtx(bob));
    throwsReason(() => h.store.delegate(g.id, app, { person: { id: 'carol', kind: 'person' } } as never, app), 'forbidden');
    throwsReason(() => h.store.delegate(g.id, carol, {}, app), 'forbidden');
    throwsReason(() => h.store.delegate(g.id, app, {}, bob), 'forbidden');
    denied(h.store.authorizeOperation(mineOp(carol)));
  });

  it('interleaved use by several people keeps every person\'s window and revocation their own', () => {
    const h = members();
    const limited = { ...UNLIMITED, rate: { count: 3, per: 'P1D' } };
    const grants = new Map([bob, carol, alice].map((p) => [p.id, h.store.issue(limited, {}, personalCtx(p))]));
    const used = new Map<string, number>([['bob', 0], ['carol', 0], ['alice', 0]]);
    const order = [bob, carol, bob, alice, carol, bob, bob, carol, alice, alice, carol, alice, bob];
    for (const [i, p] of order.entries()) {
      if (i === 6) h.store.revoke(grants.get('carol')!.id, carol);
      const r = h.store.authorizeOperation(mineOp(i % 2 === 0 ? p : agent(`${p.id}Bot`, p)));
      const revoked = p.id === 'carol' && i >= 6;
      const n = used.get(p.id) as number;
      if (revoked) denied(r);
      else if (n >= 3) denied(r, 'grant.rateLimited');
      else {
        allowed(r);
        assert.deepEqual(r.allowed && r.grant.person, { id: p.id, kind: 'person' });
        used.set(p.id, n + 1);
      }
    }
  });
});
