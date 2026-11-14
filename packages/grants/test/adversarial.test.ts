import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuditLog, GrantError, GrantStore } from '../src/index.ts';
import type { AuthorizationResult, IssuedGrant, Principal } from '../src/index.ts';
import { APP, CONTRACT, READ_SAVINGS, SCORING, START, agent, alice, bob, codeCheck, codeCtx, ctx, declare, declared, harness, installed, op, person, plus, rng } from './helpers.ts';

function denied(r: AuthorizationResult, code = 'grant.denied'): void {
  assert.equal(r.allowed, false, 'expected a refusal');
  if (!r.allowed) assert.equal(r.code, code);
}

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

const appPrincipal = { id: APP.instance, kind: 'app' as const };

function withWhere(where: string) {
  const h = installed();
  h.store.issue({ ...READ_SAVINGS, rate: undefined, where }, {}, ctx());
  return h;
}

describe('adversarial: widening', () => {
  it('a decision cannot add scopes, raise the rate or lengthen the duration', () => {
    const h = installed();
    throwsReason(() => h.store.issue(READ_SAVINGS, { scopes: ['transactions.read', 'transfers.create'] }, ctx()), 'widen');
    throwsReason(() => h.store.issue(READ_SAVINGS, { rate: { count: 24, per: 'PT1H' } }, ctx()), 'widen');
    throwsReason(() => h.store.issue(READ_SAVINGS, { duration: 'P90DT1S' }, ctx()), 'widen');
    throwsReason(() => h.store.issue(READ_SAVINGS, { duration: 'P3M' }, ctx()), 'widen');
  });

  it('a capability or code grant is never delegated, and a delegation cannot swap what it covers', () => {
    const h = installed();
    const g = h.store.issue(READ_SAVINGS, {}, ctx()) as IssuedGrant;
    const code = h.store.issue(SCORING, {}, codeCtx()) as IssuedGrant;
    for (const id of [g.id, code.id]) {
      throwsReason(() => h.store.delegate(id, appPrincipal, {}, appPrincipal), 'forbidden');
      throwsReason(() => h.store.delegate(id, agent('bot'), {}, appPrincipal), 'forbidden');
    }
    for (const key of ['app', 'request', 'capability', 'contract', 'origin', 'code', 'part', 'holder', 'issuer', 'parent', 'kind', 'id', 'operations', 'person', 'digest']) {
      throwsReason(() => h.store.delegate('g1', agent('bot'), { [key]: 'x' } as never, alice), 'widen');
    }
    const auth = h.store.grantAuthority(agent('bot', alice), { contract: CONTRACT, scopes: ['transactions.read'] }, alice);
    throwsReason(() => h.store.delegate(auth.id, agent('sub', alice), { contract: 'com.example.finance:cards' } as never, agent('bot', alice)), 'widen');
    throwsReason(() => h.store.delegate(auth.id, agent('sub', alice), { scopes: ['transactions.write'] }, agent('bot', alice)), 'widen');
  });

  it('a delegation cannot widen actions, resources, rate or expiry', () => {
    const h = installed();
    const child = h.store.delegate('g1', bob, { actions: ['a'], resources: ['r'], rate: { count: 3, per: 'P1D' }, duration: 'P1D' }, alice);
    throwsReason(() => h.store.delegate(child.id, agent('x'), { actions: ['a', 'b'] }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { resources: '*' }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { rate: { count: 3, per: 'PT23H' } }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { duration: 'P2D' }, bob), 'widen');
    throwsReason(() => h.store.delegate(child.id, agent('x'), { expiresAt: plus(START, 'P1DT1S') }, bob), 'widen');
  });
});

describe('adversarial: where', () => {
  it('an erroring condition denies', () => {
    const h = withWhere('input.missing.deeper == 1');
    denied(h.store.authorizeOperation(op('transactions.read', { input: {} })));
    const h2 = withWhere('1 / input.n > 0');
    denied(h2.store.authorizeOperation(op('transactions.read', { input: { n: 0 } })));
  });

  it('a non-boolean or truthy result denies', () => {
    for (const where of ['1', "'true'", 'null', '[true]', '{ ok: true }', 'input.flag']) {
      const h = withWhere(where);
      denied(h.store.authorizeOperation(op('transactions.read', { input: { flag: 'yes' } })));
    }
  });

  it('effectful functions cannot be granted, smuggled or called', () => {
    const h = installed();
    for (const where of ['random() < 2', "uuid() != ''", "default(null, uuid()) != ''", "input.x.map(v, random())[0] < 2"]) {
      throwsReason(() => h.store.issue({ ...READ_SAVINGS, where }, {}, ctx()), 'invalid');
      throwsReason(() => h.store.issue(READ_SAVINGS, { where }, ctx()), 'invalid');
    }
    const g = h.store.issue(READ_SAVINGS, {}, ctx()) as IssuedGrant;
    const auth = h.store.grantAuthority(agent('bot', alice), { contract: CONTRACT, scopes: ['transactions.read'] }, alice);
    throwsReason(() => h.store.delegate(auth.id, agent('sub', alice), { where: 'random() < 2' }, agent('bot', alice)), 'invalid');
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    snap.grants.find((x: IssuedGrant) => x.id === g.id).where = ['random() < 2'];
    throwsReason(() => harness().store.restore(snap), 'tampered');
  });

  it('a condition cannot read state, user or anything but input and env', () => {
    const h = installed();
    for (const where of ['state.isAdmin', "user.id == 'alice'", 'sources.x.status == "ready"', 'x']) {
      throwsReason(() => h.store.issue({ ...READ_SAVINGS, where }, {}, ctx()), 'invalid');
    }
  });

  it('a condition crafted to exhaust the budget denies promptly', () => {
    const where = 'range(1000).map(x, range(1000).map(y, x)).size() > 0';
    const h = withWhere(where);
    const t0 = Date.now();
    denied(h.store.authorizeOperation(op()));
    const big = Array.from({ length: 50_000 }, (_, i) => ({ v: i }));
    const h2 = withWhere('input.rows.filter(r, input.rows.exists(s, s.v == r.v)).size() >= 0');
    denied(h2.store.authorizeOperation(op('transactions.read', { input: { rows: big } })));
    const h3 = withWhere("size(input.s + input.s + input.s) > 0");
    denied(h3.store.authorizeOperation(op('transactions.read', { input: { s: 'x'.repeat(600_000) } })));
    assert.ok(Date.now() - t0 < 5000, 'budget exhaustion must be bounded');
  });

  it('input with __proto__ and constructor keys is plain data', () => {
    const h = withWhere('input.admin == true');
    const input = JSON.parse('{"__proto__": {"admin": true}}');
    denied(h.store.authorizeOperation(op('transactions.read', { input })));
    assert.equal(({} as Record<string, unknown>).admin, undefined);
    const h2 = withWhere('has(input.constructor)');
    denied(h2.store.authorizeOperation(op('transactions.read', { input: {} })));
    const h3 = withWhere("input.constructor == 'x' && input['__proto__'] == 1");
    assert.equal(h3.store.authorizeOperation(op('transactions.read', { input: JSON.parse('{"constructor": "x", "__proto__": 1}') })).allowed, true);
  });

  it('host objects, proxies and throwing getters in input deny instead of throwing', () => {
    const h = withWhere('input.a == 1');
    const proxy = new Proxy({}, { get: () => { throw new Error('boom'); }, ownKeys: () => { throw new Error('boom'); } });
    denied(h.store.authorizeOperation(op('transactions.read', { input: proxy })));
    denied(h.store.authorizeOperation(op('transactions.read', { input: new Date() })));
    const getter = Object.defineProperty({}, 'a', { get: () => { throw new Error('boom'); }, enumerable: true });
    denied(h.store.authorizeOperation(op('transactions.read', { input: getter })));
  });
});

describe('adversarial: malformed checks never throw', () => {
  it('denies garbage', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    const store = h.store as unknown as Record<string, (x: unknown) => AuthorizationResult>;
    const garbage: unknown[] = [
      null, undefined, 1, 'x', [], {}, { app: APP }, { ...op(), extra: 1 }, { ...op(), app: null }, { ...op(), scope: '' }, { ...op(), scope: 'Transactions.read' },
      { ...op(), part: 'a' }, { ...op(), part: ['A'] }, Object.create({ app: APP }),
      new Proxy({}, { ownKeys: () => { throw new Error('boom'); } }),
      Object.defineProperty({}, 'app', { get: () => { throw new Error('boom'); }, enumerable: true }),
    ];
    for (const name of ['authorizeOperation', 'authorizeEgress', 'authorizeCode', 'authorizeAction', 'authorizeResource']) {
      for (const g of garbage) {
        const r = (store[name] as (x: unknown) => AuthorizationResult).call(h.store, g);
        denied(r);
      }
    }
  });

  it('denies even when the audit sink throws', () => {
    const store = new GrantStore({ now: () => START, newId: (() => { let n = 0; return () => `g${++n}`; })(), audit: { append: () => { throw new Error('disk full'); } } });
    denied(store.authorizeOperation(op()));
  });

  it('refuses to issue when the issue cannot be recorded', () => {
    let fail = false;
    let n = 0;
    const log = new AuditLog({ now: () => START, newId: () => `a${++n}` });
    const store = new GrantStore({
      now: () => START,
      newId: (() => { let k = 0; return () => `g${++k}`; })(),
      audit: { append: (x) => { if (fail) throw new Error('disk full'); return log.append(x); } },
    });
    store.install(APP, alice);
    store.declareRequests(APP, declared(), { by: alice });
    fail = true;
    assert.throws(() => store.issue(READ_SAVINGS, {}, ctx()), /disk full/);
    assert.equal(store.list({ kind: 'capability' }).length, 0);
    // Revocation still takes effect, then reports the recording failure.
    assert.throws(() => store.revoke('g1', alice), /disk full/);
    assert.equal(store.validity('g1').valid, false);
  });
});

describe('adversarial: time', () => {
  it('expiry takes effect exactly at the boundary instant', () => {
    const h = installed();
    const g = h.store.issue({ ...READ_SAVINGS, duration: 'PT1H' }, {}, ctx()) as IssuedGrant;
    h.set('2026-01-01T00:59:59.999Z');
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
    h.set(g.expiresAt as string);
    denied(h.store.authorizeOperation(op()), 'grant.expired');
    h.set('2026-01-01T01:00:00+00:00');
    denied(h.store.authorizeOperation(op()), 'grant.expired');
    h.set('2026-01-01T00:59:59.999-00:00');
    assert.equal(h.store.authorizeOperation(op()).allowed, true);
  });

  it('a grant is not valid before it was issued', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    h.set('2025-12-31T23:59:59.999Z');
    denied(h.store.authorizeOperation(op()));
  });

  it('a child can never outlive its parent', () => {
    const h = installed();
    const g = h.store.grantAccess(APP, bob, { actions: '*', resources: '*', expiresAt: plus(START, 'P1D') }, alice);
    throwsReason(() => h.store.delegate(g.id, agent('bobBot', bob), { duration: 'P2D' }, bob), 'widen');
    const child = h.store.delegate(g.id, agent('bobBot', bob), {}, bob);
    assert.equal(child.expiresAt, g.expiresAt);
    const bot = agent('bot', alice);
    const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'], expiresAt: plus(START, 'PT1H') }, alice);
    const issued = h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: auth.id })) as IssuedGrant;
    assert.equal(issued.expiresAt, plus(START, 'PT1H'));
  });
});

describe('adversarial: chains', () => {
  it('revoking an authority mid-chain disables every capability grant answered below it, and purges them', () => {
    const h = installed();
    const top = agent('top', alice);
    const root = h.store.grantAuthority(top, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'], where: 'input.k == 1' }, alice);
    const sub = agent('sub', alice);
    const mid = h.store.delegate(root.id, sub, { where: 'input.j == 1' }, top);
    const cap = h.store.issue(READ_SAVINGS, {}, ctx({ issuer: sub, authority: mid.id }));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { input: { k: 1, j: 1 } })).allowed, true);
    assert.deepEqual(h.store.revoke(root.id, alice), [root.id, mid.id, cap.id]);
    for (const input of [{ k: 1, j: 1 }, { k: 1 }, {}]) denied(h.store.authorizeOperation(op('transactions.read', { input })));
    for (const id of [root.id, mid.id, cap.id]) assert.deepEqual(h.store.validity(id), { valid: false, reason: 'unknown' });
  });

  it('an agent acting for a person cannot use the access of that person', () => {
    const h = installed();
    const bot = agent('bot', alice);
    denied(h.store.authorizeAction({ app: APP, principal: bot, action: 'setGoal' }));
    h.store.delegate('g1', bot, { actions: ['logDeposit'], resources: [] }, alice);
    denied(h.store.authorizeAction({ app: APP, principal: bot, action: 'setGoal' }));
    denied(h.store.authorizeResource({ app: APP, principal: bot, resource: 'goal' }));
    // Same id as the person, different kind: not the person.
    denied(h.store.authorizeAction({ app: APP, principal: { ...bot, id: 'alice' }, action: 'setGoal' }));
    // A person-shaped principal acting on behalf of the agent still holds nothing.
    denied(h.store.authorizeAction({ app: APP, principal: person('mallory'), action: 'setGoal' }));
  });

  it('an agent holding a delegation from one person cannot claim to act for another', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    h.store.delegate('g1', agent('bot'), { actions: ['x'] }, alice);
    denied(h.store.authorizeAction({ app: APP, principal: agent('bot', bob), action: 'x' }));
  });
});

describe('adversarial: names', () => {
  it('scope names that are prefixes of each other do not match', () => {
    const h = installed();
    const web = (scope: string) => op(scope, { capability: 'web', operation: 'get' });
    h.store.issue({ capability: 'web', scopes: ['http.read'], reason: 'x' }, {}, ctx({ request: 'web' }));
    denied(h.store.authorizeOperation(web('http.readAll')));
    denied(h.store.authorizeOperation(web('http')));
    denied(h.store.authorizeOperation(web('http.read.all')));
    denied(h.store.authorizeOperation(web('http.rea')));
    assert.equal(h.store.authorizeOperation(web('http.read')).allowed, true);
    const h2 = installed();
    h2.store.issue({ capability: 'web', scopes: ['http.readAll'], reason: 'x' }, {}, ctx({ request: 'web' }));
    denied(h2.store.authorizeOperation(web('http.read')));
  });

  it('a grant for one part authorizes neither another part nor the parent', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx({ part: ['a'] }));
    h.store.issue(SCORING, {}, codeCtx({ part: ['a', 'b'] }));
    assert.equal(h.store.authorizeOperation(op('transactions.read', { part: ['a'] })).allowed, true);
    denied(h.store.authorizeOperation(op('transactions.read', { part: ['b'] })));
    denied(h.store.authorizeOperation(op()));
    denied(h.store.authorizeOperation(op('transactions.read', { part: ['a', 'a'] })));
    denied(h.store.authorizeOperation(op('transactions.read', { part: ['a.b'] })));
    assert.equal(h.store.authorizeCode(codeCheck({ part: ['a', 'b'] })).allowed, true);
    denied(h.store.authorizeCode(codeCheck({ part: ['a'] })));
    denied(h.store.authorizeCode(codeCheck({ part: ['b', 'a'] })));
    denied(h.store.authorizeCode(codeCheck()));
  });

  it('aliases do not leak across parts or capabilities', () => {
    const h = installed();
    h.store.issue(READ_SAVINGS, {}, ctx());
    denied(h.store.authorizeOperation(op('transactions.read', { capability: 'bankAccounts' })));
    denied(h.store.authorizeOperation(op('transactions.read', { capability: 'Bank' })));
    denied(h.store.authorizeOperation(op('transactions.read', { part: ['bank'] })));
  });
});

describe('adversarial: ids', () => {
  it('refuses colliding ids from a bad generator and commits nothing', () => {
    const h = harness(START, { newId: () => 'same' });
    h.store.install(APP, alice);
    declare(h);
    throwsReason(() => h.store.issue(READ_SAVINGS, {}, ctx()), 'collision');
    throwsReason(() => h.store.delegate('same', bob, {}, alice), 'collision');
    assert.equal(h.store.list().length, 1);
    assert.equal(h.log.query({ kind: 'grant.issue' }).length, 1);
    assert.equal(h.log.query({ kind: 'grant.deny' }).length, 2);
  });

  it('refuses unusable ids and failing generators', () => {
    for (const newId of [() => '', () => 42 as unknown as string, () => 'x'.repeat(1000), () => { throw new Error('no entropy'); }]) {
      const store = new GrantStore({ now: () => START, newId });
      throwsReason(() => store.install(APP, alice), 'collision');
      assert.equal(store.list().length, 0);
    }
  });

  it('refuses ids that collide with restored grants', () => {
    const h = installed();
    const snap = h.store.snapshot();
    const h2 = harness();
    h2.store.restore(snap);
    throwsReason(() => h2.store.delegate('g1', bob, {}, alice), 'collision');
  });
});

describe('property: no descendant authorizes what its ancestor would deny', () => {
  const ACTIONS = ['a', 'b', 'c', 'd', 'e'];

  function subset(r: () => number, from: readonly string[]): string[] {
    return from.filter(() => r() < 0.6);
  }

  for (let seed = 1; seed <= 30; seed++) {
    it(`random delegation tree ${seed}`, () => {
      const r = rng(seed);
      const h = installed();
      const grants: IssuedGrant[] = [h.store.get('g1') as IssuedGrant];
      const holderOf = new Map<string, Principal>([['g1', alice]]);
      for (let i = 0; i < 30; i++) {
        // Revoked grants are purged with everything below them.
        for (let k = grants.length - 1; k >= 0; k--) if (h.store.get((grants[k] as IssuedGrant).id) === undefined) grants.splice(k, 1);
        const parent = h.store.get((grants[Math.floor(r() * grants.length)] as IssuedGrant).id) as IssuedGrant;
        const by = holderOf.get(parent.id) as Principal;
        const deep = h.store.chain(parent.id).length > 16;
        const to = r() < 0.5 ? agent(`agent${i}`, by) : person(`person${i}`);
        // Only the owner gives a person access; anyone holding access may delegate to an agent.
        const forbidden = to.kind === 'person' && by.id !== 'alice';
        const parentActions = parent.actions === '*' ? ACTIONS : (parent.actions as string[]);
        const widenActions = parent.actions !== '*' && r() < 0.25;
        const narrowing: Record<string, unknown> = { actions: widenActions ? [...parentActions, 'z'] : subset(r, parentActions) };
        let widen = widenActions;
        if (r() < 0.5) {
          const duration = `PT${1 + Math.floor(r() * 48)}H`;
          narrowing.duration = duration;
          if (parent.expiresAt !== undefined && plus(h.now(), duration) > parent.expiresAt) widen = true;
        }
        if (r() < 0.3) {
          const count = 1 + Math.floor(r() * 5);
          narrowing.rate = { count, per: 'P1D' };
          if (parent.rate !== undefined && count > parent.rate.count) widen = true;
        }
        const active = h.store.validity(parent.id).valid;
        let outcome: IssuedGrant | GrantError;
        try {
          outcome = h.store.delegate(parent.id, to, narrowing, by);
        } catch (e) {
          assert.ok(e instanceof GrantError, String(e));
          outcome = e;
        }
        if (outcome instanceof GrantError) {
          if (outcome.reason === 'widen') assert.ok(widen, `refused a narrowing: ${outcome.message}`);
          else if (outcome.reason === 'forbidden') assert.ok(forbidden, `unexpected refusal: ${outcome.message}`);
          else if (outcome.reason === 'limit') assert.ok(deep, `unexpected refusal: ${outcome.message}`);
          // An expired parent is purged by the delegation itself, before it is looked at.
          else assert.ok((outcome.reason === 'inactive' || outcome.reason === 'unknown') && !active, `unexpected refusal: ${outcome.message}`);
        } else {
          assert.equal(forbidden, false, 'only the owner may give a person access');
          assert.equal(deep, false, 'a chain is at most 16 below its root');
          assert.equal(widen, false, 'a widening delegation must not succeed');
          assert.equal(active, true, 'an inactive grant must not be delegated');
          grants.push(outcome);
          holderOf.set(outcome.id, to);
        }
        if (r() < 0.1) {
          const victim = grants[Math.floor(r() * grants.length)] as IssuedGrant;
          if (victim.id !== 'g1' && h.store.get(victim.id) !== undefined) h.store.revoke(victim.id, alice);
        }
        if (r() < 0.2) h.advance(`PT${Math.floor(r() * 6)}H`);
      }
      for (let step = 0; step < 6; step++) {
        h.advance(`PT${Math.floor(r() * 12)}H`);
        for (const listed of grants) {
          const g = h.store.get(listed.id);
          if (g === undefined || g.parent === undefined) continue;
          const p = h.store.get(g.parent) as IssuedGrant;
          for (const action of [...ACTIONS, 'z']) {
            const covers = (x: IssuedGrant) => h.store.validity(x.id).valid && (x.actions === '*' || (x.actions as string[]).includes(action));
            if (covers(g)) assert.ok(covers(p), `${g.id} covers ${action} but its parent ${p.id} does not`);
          }
        }
        // Every holder except alice holds exactly one grant, so a permitted action is permitted by that grant.
        for (const listed of grants) {
          const g = h.store.get(listed.id);
          if (g === undefined || g.parent === undefined) continue;
          const holder = holderOf.get(g.id) as Principal;
          const action = ACTIONS[Math.floor(r() * ACTIONS.length)] as string;
          const child = h.store.authorizeAction({ app: APP, principal: holder, action });
          if (!child.allowed) continue;
          assert.equal(child.grant.id, g.id);
          for (const ancestor of h.store.chain(g.id).slice(0, -1)) {
            assert.equal(h.store.validity(ancestor.id).valid, true);
            assert.ok(ancestor.actions === '*' || (ancestor.actions as string[]).includes(action), `${ancestor.id} lacks ${action}`);
          }
        }
      }
    });
  }
});

describe('property: capability grants answered under authority chains never exceed an ancestor', () => {
  const SCOPES = ['transactions.read', 'balances.read'];

  for (let seed = 1; seed <= 20; seed++) {
    it(`random authority tree ${seed}`, () => {
      const r = rng(1000 + seed);
      const h = installed();
      const top = agent('top', alice);
      const root = h.store.grantAuthority(top, { contract: CONTRACT, scopes: SCOPES, rate: { count: 50, per: 'P1D' }, where: 'input.n >= 0' }, alice);
      const authorities: { grant: IssuedGrant; holder: Principal }[] = [{ grant: root, holder: top }];
      for (let i = 0; i < 15; i++) {
        const live = authorities.filter((a) => h.store.get(a.grant.id) !== undefined);
        if (live.length === 0) break;
        const parent = live[Math.floor(r() * live.length)] as { grant: IssuedGrant; holder: Principal };
        const narrowing: Record<string, unknown> = {};
        if (r() < 0.5) narrowing.scopes = [(parent.grant.scopes as string[])[Math.floor(r() * (parent.grant.scopes as string[]).length)]];
        if (r() < 0.7) narrowing.where = `input.n < ${1 + Math.floor(r() * 20)}`;
        if (r() < 0.3) narrowing.rate = { count: 1 + Math.floor(r() * 60), per: 'P1D' };
        const looser = narrowing.rate !== undefined && parent.grant.rate !== undefined && (narrowing.rate as { count: number }).count > parent.grant.rate.count;
        const holder = agent(`a${i}`, alice);
        try {
          authorities.push({ grant: h.store.delegate(parent.grant.id, holder, narrowing, parent.holder), holder });
          assert.ok(!looser, 'a looser rate must not be delegated');
        } catch (e) {
          assert.ok(e instanceof GrantError, String(e));
          assert.ok(e.reason === 'widen' && looser, e.message);
        }
        if (r() < 0.1) {
          const victim = authorities[Math.floor(r() * authorities.length)] as { grant: IssuedGrant };
          if (h.store.get(victim.grant.id) !== undefined) h.store.revoke(victim.grant.id, alice);
        }
      }
      // Answer the request once under a random live authority; a new answer replaces the one in force.
      for (let k = 0; k < 5; k++) {
        const live = authorities.filter((a) => h.store.get(a.grant.id) !== undefined && (a.grant.scopes as string[]).length === SCOPES.length);
        if (live.length === 0) break;
        const pick = live[Math.floor(r() * live.length)] as { grant: IssuedGrant; holder: Principal };
        h.store.issue({ ...READ_SAVINGS, rate: undefined }, {}, ctx({ issuer: pick.holder, authority: pick.grant.id }));
        assert.equal(h.store.list({ kind: 'capability', valid: true }).length, 1, 'one answer in force at a time');
      }
      for (let k = 0; k < 60; k++) {
        const scope = SCOPES[Math.floor(r() * SCOPES.length)] as string;
        const n = Math.floor(r() * 25) - 2;
        const res = h.store.authorizeOperation(op(scope, { input: { n } }));
        if (!res.allowed) continue;
        for (const a of h.store.chain(res.grant.id)) {
          assert.ok((a.scopes as string[]).includes(scope), `${a.id} lacks ${scope}`);
          assert.equal(h.store.validity(a.id).valid, true);
          for (const w of a.where) {
            const m = /^input\.n (<|>=) (\d+)$/.exec(w);
            assert.ok(m, w);
            const bound = Number(m[2]);
            assert.ok(m[1] === '<' ? n < bound : n >= bound, `${a.id} condition ${w} fails for n = ${n}`);
          }
        }
      }
    });
  }
});

describe('property: people, operations and roles never widen under interleaved use', () => {
  const PEOPLE = ['alice', 'bob', 'carol'];
  const OPS = ['listTransactions', 'getBalance', 'transfer'];

  for (let seed = 1; seed <= 20; seed++) {
    it(`random interleaving ${seed}`, () => {
      const r = rng(5000 + seed);
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
      const h = installed();
      for (const id of ['bob', 'carol']) h.store.grantAccess(APP, person(id), { actions: '*', resources: '*', roles: r() < 0.5 ? ['finance'] : [] }, alice);
      for (const id of PEOPLE) {
        const access = h.store.list({ kind: 'access', holder: id })[0] as IssuedGrant;
        h.store.delegate(access.id, agent(`${id}Bot`, person(id)), { actions: [] }, person(id));
      }
      const live: IssuedGrant[] = [];
      /** Uses counted for each person's answer to each request, carried across re-answers. */
      const used = new Map<string, number>();
      for (let i = 0; i < 40; i++) {
        const step = r();
        if (step < 0.3) {
          const who = person(pick(PEOPLE));
          const request = `r${Math.floor(r() * 3)}`;
          const operations = r() < 0.6 ? OPS.filter(() => r() < 0.5) : undefined;
          try {
            live.push(h.store.issue({ ...READ_SAVINGS, scopes: ['transactions.read'], rate: { count: 3, per: 'P1D' }, duration: undefined, ...(operations !== undefined && operations.length > 0 ? { operations } : {}) }, {}, ctx({ issuer: who, request })));
            const valid = h.store.list({ kind: 'capability', request, person: who.id, valid: true });
            assert.equal(valid.length, 1, 'one answer in force for one person and request');
          } catch (e) {
            assert.ok(e instanceof GrantError, String(e));
          }
        } else if (step < 0.45) {
          const present = live.filter((g) => h.store.get(g.id) !== undefined);
          if (present.length === 0) continue;
          const g = pick(present);
          const by = person(pick(PEOPLE));
          const may = by.id === 'alice' || by.id === g.person?.id;
          try {
            h.store.revoke(g.id, by);
            assert.ok(may, `${by.id} revoked a grant of ${g.person?.id}`);
          } catch (e) {
            assert.ok(e instanceof GrantError && e.reason === 'forbidden' && !may, String(e));
          }
        } else {
          const id = pick([...PEOPLE, 'nobody']);
          const claim = r() < 0.2;
          const actor = id === 'nobody' ? (r() < 0.5 ? null : agent('loner')) : claim ? agent('stranger', person(id)) : r() < 0.5 ? person(id) : agent(`${id}Bot`, person(id));
          const operation = pick(OPS);
          const request = `r${Math.floor(r() * 3)}`;
          const res = h.store.authorizeOperation(op('transactions.read', { principal: actor, operation }));
          void request;
          if (!res.allowed) continue;
          const actingPerson = actor === null || id === 'nobody' || claim ? null : id;
          assert.ok(actingPerson !== null, 'work done for no person, or by an agent with an unbacked claim, used a personal grant');
          for (const a of h.store.chain(res.grant.id)) {
            assert.equal(a.person?.id, actingPerson, 'a grant of another person covered the call');
            assert.ok(a.operations === undefined || a.operations.includes(operation), `${a.id} does not name ${operation}`);
            assert.equal(h.store.validity(a.id).valid, true);
          }
          const key = `${actingPerson}|${res.grant.request}`;
          used.set(key, (used.get(key) ?? 0) + 1);
          assert.ok((used.get(key) as number) <= 3, 're-answering never resets the rate');
        }
        if (r() < 0.1) {
          h.advance('P1DT1H');
          used.clear();
        }
      }
      for (const id of PEOPLE) {
        const roles = h.store.roles(APP, agent(`${id}Bot`, person(id)), ['finance']);
        assert.deepEqual(roles, [], 'an agent holds no role it was not given');
      }
    });
  }
});
