import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuditError, AuditLog, GrantError, GrantStore, MAX_ENTRIES, RateWindow } from '../src/index.ts';
import type { AuditReader, Principal } from '../src/index.ts';
import { APP, CONTRACT, OTHER_APP, READ_SAVINGS, START, agent, alice, bob, ctx, declared, harness, installed, op, person, personalCtx, plus, rng } from './helpers.ts';

describe('an audit reader is bound to one instance', () => {
  it('readFor and whyFor refuse a reader made for another instance', () => {
    const h = harness();
    h.store.install(APP, bob);
    h.store.install(OTHER_APP, alice);
    const secret = h.log.append({ app: OTHER_APP, kind: 'action', principal: alice, surface: 'visual', data: { action: 'pay', input: { iban: 'DE-ALICE-SECRET' } }, outcome: 'ok' });
    assert.equal(h.store.auditReader(OTHER_APP, bob, ['pay']), null);
    const reader = h.store.auditReader(APP, bob, ['pay']) as AuditReader;
    assert.deepEqual(reader.app, APP);
    assert.throws(() => h.log.readFor(OTHER_APP, reader), AuditError);
    assert.throws(() => h.log.whyFor(OTHER_APP, secret.id, reader), AuditError);
    assert.deepEqual(h.log.whyFor(APP, secret.id, reader), []);
    assert.ok(!JSON.stringify(h.log.readFor(APP, reader)).includes('DE-ALICE-SECRET'));
  });

  it('an empty list of declared actions never gives full access', () => {
    const h = installed();
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: [], resources: [] }, alice);
    assert.equal(h.store.auditReader(APP, bot, [])?.fullAccess, false);
    assert.equal(h.store.auditReader(APP, alice, [])?.fullAccess, false);
    assert.equal(h.store.auditReader(APP, alice, ['a'])?.fullAccess, true);
  });
});

describe('records kept for life never coalesce', () => {
  it('a decided decline is never folded into an ordinary record, nor two grant records into one', () => {
    const log = new AuditLog({ now: () => START, newId: (() => { let n = 0; return () => `r${++n}`; })(), maxRecords: 3 });
    const key = { coalesce: { key: 'k', within: 'PT1M' } };
    const first = log.append({ app: APP, kind: 'grant.deny', principal: alice, data: { request: 'r', decision: 'declined', answered: false }, outcome: 'ok' }, key);
    const decided = log.append({ app: APP, kind: 'grant.deny', principal: alice, data: { request: 'r', decision: 'declined' }, outcome: 'ok' }, key);
    assert.notEqual(decided.id, first.id);
    assert.equal(decided.count, undefined);
    assert.deepEqual((log.get(first.id) as { data: unknown }).data, { request: 'r', decision: 'declined', answered: false });
    for (let i = 0; i < 5; i++) log.append({ app: APP, kind: 'action', principal: alice, data: { action: 'x' }, outcome: 'ok' });
    assert.ok(log.get(decided.id), 'the decided decline is kept');
    const i1 = log.append({ app: APP, kind: 'grant.issue', principal: alice, data: { grant: { id: 'g1' } }, outcome: 'ok' }, { coalesce: { key: 'i', within: 'PT1M' } });
    const i2 = log.append({ app: APP, kind: 'grant.issue', principal: alice, data: { grant: { id: 'g2' } }, outcome: 'ok' }, { coalesce: { key: 'i', within: 'PT1M' } });
    assert.notEqual(i1.id, i2.id);
    assert.deepEqual(log.query({ kind: 'grant.issue' }).map((r) => r.data), [{ grant: { id: 'g1' } }, { grant: { id: 'g2' } }]);
    // An ordinary record is not folded into a kept one under the same key either.
    const o = log.append({ app: APP, kind: 'grant.deny', principal: alice, data: { request: 'r', decision: 'declined', answered: false }, outcome: 'ok' }, { coalesce: { key: 'i', within: 'PT1M' } });
    assert.notEqual(o.id, i2.id);
  });
});

describe('principals are read once', () => {
  /** A principal whose id answers `first` on the first read and `later` after. */
  function flipping(first: string, later: string): { principal: Principal; reads: () => number } {
    let reads = 0;
    const target = { id: first, kind: 'person', roles: [], onBehalfOf: null };
    const principal = new Proxy(target, {
      getOwnPropertyDescriptor(t, k) {
        const d = Reflect.getOwnPropertyDescriptor(t, k) as PropertyDescriptor;
        if (k === 'id') {
          reads++;
          return { ...d, value: reads === 1 ? first : later };
        }
        return d;
      },
    }) as unknown as Principal;
    return { principal, reads: () => reads };
  }

  it('every entry point copies the principal once and decides on the copy', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: ['a'], resources: [] }, alice);
    h.store.issue({ ...READ_SAVINGS, rate: undefined }, {}, personalCtx(bob));
    const calls: [string, (p: Principal) => unknown][] = [
      ['auditReader', (p) => h.store.auditReader(APP, p, ['a', 'b'])],
      ['roles', (p) => h.store.roles(APP, p, ['finance'])],
      ['effectiveAccess', (p) => h.store.effectiveAccess(APP, p)],
      ['authorizeAction', (p) => h.store.authorizeAction({ app: APP, principal: p, action: 'b' })],
      ['authorizeOperation', (p) => h.store.authorizeOperation(op('transactions.read', { principal: p }))],
      ['held', (p) => h.store.held({ app: APP, request: 'mine', principal: p })],
      ['declined', (p) => h.store.declined({ app: APP, request: 'mine', principal: p })],
    ];
    for (const [name, call] of calls) {
      const f = flipping('bob', 'alice');
      const out = call(f.principal);
      assert.equal(f.reads(), 1, `${name} read the id ${f.reads()} times`);
      const asBob = call(person('bob'));
      assert.deepEqual(JSON.parse(JSON.stringify(out ?? null)), JSON.parse(JSON.stringify(asBob ?? null)), `${name} decided as bob`);
    }
  });

  it('issue, delegate, grantAccess and revoke copy their principals once too', () => {
    const h = installed();
    const f1 = flipping('alice', 'bob');
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, f1.principal);
    assert.equal(f1.reads(), 1);
    const f2 = flipping('bob', 'alice');
    const g = h.store.issue(READ_SAVINGS, {}, personalCtx(f2.principal));
    assert.equal(f2.reads(), 1);
    assert.deepEqual(g.person, { id: 'bob', kind: 'person' });
    const f3 = flipping('bob', 'alice');
    h.store.revoke(g.id, f3.principal);
    assert.equal(f3.reads(), 1);
  });
});

describe('bounded time and memory', () => {
  it('checks at the limits take time that does not grow with dead or unrelated grants', () => {
    let n = 0;
    let now = START;
    const store = new GrantStore({ now: () => now, newId: () => `g${++n}`, maxDelegations: 100 });
    for (const app of [APP, OTHER_APP]) {
      store.install(app, alice);
      store.declareRequests(app, declared(), { by: alice });
    }
    // A deep chain at the depth limit.
    const member = store.grantAccess(APP, bob, { actions: '*', resources: '*', roles: ['finance'] }, alice);
    let id = member.id;
    let holder: Principal = bob;
    for (let i = 0; i < 15; i++) {
      const next = agent(`deep${i}`, holder);
      id = store.delegate(id, next, { roles: ['finance'] }, holder).id;
      holder = next;
    }
    const deepest = holder;
    // Many unrelated live grants: members of this instance and of another.
    for (let i = 0; i < 2000; i++) store.grantAccess(i % 2 === 0 ? APP : OTHER_APP, person(`m${i}`), { actions: ['x'], resources: [] }, alice);
    // Many dead grants: delegated, then left to expire.
    for (let i = 0; i < 1500; i++) store.grantAccess(OTHER_APP, person(`gone${i}`), { actions: ['x'], resources: [], expiresAt: plus(START, 'PT1M') }, alice);
    store.issue(READ_SAVINGS, {}, personalCtx(bob));
    now = plus(START, 'PT1H');
    const timed = (f: () => unknown): number => {
      const t = Date.now();
      for (let i = 0; i < 200; i++) f();
      return Date.now() - t;
    };
    const budgets: [string, () => unknown][] = [
      ['roles', () => store.roles(APP, deepest, ['finance'])],
      ['effectiveAccess', () => store.effectiveAccess(APP, deepest)],
      ['auditReader', () => store.auditReader(APP, deepest, ['x'])],
      ['authorizeAction', () => store.authorizeAction({ app: APP, principal: deepest, action: 'x' })],
      ['authorizeOperation', () => store.authorizeOperation(op('transactions.read', { principal: deepest }))],
      ['held', () => store.held({ app: APP, request: 'mine', principal: deepest })],
      ['authorizeCode', () => store.authorizeCode({ app: APP, module: 'scoreWord', digest: 'sha256-RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o' })],
    ];
    assert.deepEqual(store.roles(APP, deepest, ['finance']), ['finance']);
    assert.equal(store.authorizeOperation(op('transactions.read', { principal: deepest })).allowed, true);
    for (const [name, f] of budgets) {
      const ms = timed(f);
      assert.ok(ms < 1500, `${name}: 200 calls took ${ms} ms`);
    }
  });

  it('a delegation chain is at most 16 below its root', () => {
    const h = installed();
    let id = 'g1';
    let holder: Principal = alice;
    for (let i = 0; i < 16; i++) {
      const next = agent(`a${i}`, alice);
      id = h.store.delegate(id, next, {}, holder).id;
      holder = next;
    }
    assert.throws(() => h.store.delegate(id, agent('a16', alice), {}, holder), /16 steps/);
  });
});

describe('rate windows', () => {
  it('never allow more than count uses in a window, with the clock going back and forth', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = rng(9000 + seed);
      for (const count of [3, 50, MAX_ENTRIES + 5, 1_000_000]) {
        const w = new RateWindow('PT1H', count);
        // The reference counts a use until a check sees it leave the window; a use that has left
        // does not come back when the clock later goes back.
        let exact: number[] = [];
        let t = Date.parse(START);
        for (let i = 0; i < 400; i++) {
          t += Math.floor((r() - 0.2) * 600_000);
          const iso = new Date(t).toISOString().replace('.000Z', 'Z');
          exact = exact.filter((u) => u + 3_600_000 > t);
          const live = exact.length;
          const counted = w.inWindow(t);
          assert.ok(counted >= live, `seed ${seed} count ${count}: counted ${counted} < true ${live}`);
          if (counted < count) {
            w.add(iso, t);
            exact.push(t);
          }
        }
      }
    }
  });

  it('keep at most MAX_ENTRIES entries and constant work per use, however large the count', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: Number.MAX_SAFE_INTEGER, per: 'P100Y' } }, {}, ctx());
    let now = START;
    const t0 = Date.now();
    for (let i = 0; i < 40_000; i++) {
      if (i % 1000 === 0) h.set((now = plus(now, 'PT1M')));
      h.store.authorizeOperation(op());
    }
    const firstMs = Date.now() - t0;
    const t1 = Date.now();
    for (let i = 0; i < 40_000; i++) {
      if (i % 1000 === 0) h.set((now = plus(now, 'P1D')));
      h.store.authorizeOperation(op());
    }
    const secondMs = Date.now() - t1;
    assert.ok(secondMs < firstMs * 3 + 500, `the second 40000 uses took ${secondMs} ms against ${firstMs} ms`);
    const entries = Object.values(h.store.snapshot().usage).reduce((s, l) => s + l.length, 0);
    assert.ok(entries <= MAX_ENTRIES, `${entries} entries`);
    const exactWindow = new RateWindow('P1D', MAX_ENTRIES);
    for (let i = 0; i < MAX_ENTRIES * 2; i++) exactWindow.add(START, 0);
    assert.ok(exactWindow.dump(0).length <= MAX_ENTRIES);
  });

  it('round-trip through a snapshot, and a refused restore of an overlong or malformed usage', () => {
    const h = installed();
    const g = h.store.issue({ ...READ_SAVINGS, rate: { count: 2, per: 'P1D' } }, {}, ctx());
    h.store.authorizeOperation(op());
    h.store.authorizeOperation(op());
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    assert.deepEqual(snap.slots, [{ app: APP, request: 'readSavings', rate: { count: 2, per: 'P1D' }, uses: [[START, 1], [START, 1]] }]);
    assert.equal(snap.usage[g.id], undefined);
    const h2 = harness();
    h2.store.restore(snap);
    assert.equal(h2.store.authorizeOperation(op()).allowed, false);
    for (const uses of [[[START, 2]], [['soon', 1]], [[START]], [[START, 0]], [], Array.from({ length: MAX_ENTRIES + 1 }, () => [START, 1])]) {
      const copy = JSON.parse(JSON.stringify(snap));
      copy.slots[0].uses = uses;
      assert.throws(() => harness().store.restore(copy), /use/);
    }
    const onGrant = JSON.parse(JSON.stringify(snap));
    onGrant.usage[g.id] = [[START, 1]];
    assert.throws(() => harness().store.restore(onGrant), /usage/);
  });

  it('an answer that replaces another carries its uses even across a change of rate', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 5, per: 'P1D' } }, {}, ctx());
    for (let i = 0; i < 4; i++) h.store.authorizeOperation(op());
    h.store.issue({ ...READ_SAVINGS, rate: { count: 5, per: 'P1D' } }, { rate: { count: 3, per: 'P1D' } }, ctx());
    assert.equal(h.store.authorizeOperation(op()).allowed, false, 'four uses already count against a narrower answer of three');
    void CONTRACT;
  });
});

describe('one rule on depth for every kind of grant', () => {
  function authorityChain(h: ReturnType<typeof installed>, below: number) {
    const holders = [agent('botA', alice), agent('botB', alice)];
    let auth = h.store.grantAuthority(holders[0] as Principal, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
    let holder = holders[0] as Principal;
    for (let i = 0; i < below; i++) {
      const to = holder === holders[0] ? (holders[1] as Principal) : (holders[0] as Principal);
      auth = h.store.delegate(auth.id, to, {}, holder);
      holder = to;
    }
    return { auth, holder };
  }

  it('answering under an authority already 16 below its root is refused, so every snapshot restores', () => {
    const h = installed();
    const deep = authorityChain(h, 16);
    assert.equal(h.store.chain(deep.auth.id).length, 17);
    assert.throws(() => h.store.issue(READ_SAVINGS, {}, ctx({ issuer: deep.holder, authority: deep.auth.id })), (e: unknown) => (e as { reason?: string }).reason === 'limit');
    const h2 = installed();
    const ok = authorityChain(h2, 15);
    const g = h2.store.issue(READ_SAVINGS, {}, ctx({ issuer: ok.holder, authority: ok.auth.id }));
    assert.equal(h2.store.chain(g.id).length, 17);
    const fresh = harness();
    fresh.store.restore(JSON.parse(JSON.stringify(h2.store.snapshot())));
    assert.equal(fresh.store.authorizeAction({ app: APP, principal: alice, action: 'x' }).allowed, true);
    assert.equal(fresh.store.get(g.id)?.id, g.id);
  });
});

describe('conditions are bounded', () => {
  const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `input.k != ${from + i}`);

  it('at most 32 on a grant, its ancestors\' included, wherever a list is read', () => {
    const h = installed();
    const a = agent('botA', alice);
    const b = agent('botB', alice);
    const limit = (e: unknown) => e instanceof GrantError && e.reason === 'limit';
    assert.throws(() => h.store.grantAuthority(a, { contract: CONTRACT, scopes: ['transactions.read'], where: many(33) }, alice), limit);
    const auth = h.store.grantAuthority(a, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'], where: many(31) }, alice);
    assert.throws(() => h.store.delegate(auth.id, b, { where: many(2, 100) }, a), limit);
    assert.throws(() => h.store.delegate(auth.id, b, { where: many(5000) }, a), limit);
    const d = h.store.delegate(auth.id, b, { where: many(1, 100) }, a);
    assert.equal(d.where.length, 32);
    // Duplicates are dropped, not counted twice; a list longer than the bound is refused before it is parsed.
    assert.equal(h.store.delegate(auth.id, b, { where: [...many(16), ...many(16)] }, a).where.length, 31);
    assert.throws(() => h.store.issue({ ...READ_SAVINGS, where: 'input.z == 1' }, {}, ctx({ issuer: b, authority: d.id })), limit);
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    snap.grants.find((g: { id: string }) => g.id === d.id).where = many(33);
    assert.throws(() => harness().store.restore(snap), (e: unknown) => e instanceof GrantError && e.reason === 'tampered');
  });

  it('a condition is at most 10000 characters', () => {
    const h = installed();
    const long = `input.s == '${'x'.repeat(10_000)}'`;
    assert.throws(() => h.store.issue({ ...READ_SAVINGS, where: long }, {}, ctx()), (e: unknown) => e instanceof GrantError && e.reason === 'invalid' && /10000/.test(e.message));
  });

  it('checks through a chain of 17 grants each at the cap stay fast', () => {
    const h = installed();
    const a = agent('botA', alice);
    const b = agent('botB', alice);
    let auth = h.store.grantAuthority(a, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'], where: many(32) }, alice);
    let holder: Principal = a;
    for (let i = 0; i < 15; i++) {
      const to = holder === a ? b : a;
      auth = h.store.delegate(auth.id, to, { where: many(32) }, holder);
      holder = to;
    }
    const g = h.store.issue({ ...READ_SAVINGS, rate: undefined }, {}, ctx({ issuer: holder, authority: auth.id }));
    assert.equal(h.store.chain(g.id).length, 17);
    assert.ok(h.store.chain(g.id).every((x) => x.where.length === 32));
    const t = Date.now();
    for (let i = 0; i < 200; i++) assert.equal(h.store.authorizeOperation(op('transactions.read', { input: { k: -1 } })).allowed, true);
    const ms = Date.now() - t;
    assert.ok(ms < 3000, `200 checks took ${ms} ms`);
  });
});

describe('large declared lists', () => {
  it('roles() and auditReader() with 20000 declared names take linear time', () => {
    const h = installed();
    const names = Array.from({ length: 20_000 }, (_, i) => `r${i}`);
    let t = Date.now();
    assert.equal(h.store.roles(APP, alice, names).length, 20_000);
    const rolesMs = Date.now() - t;
    t = Date.now();
    assert.equal(h.store.auditReader(APP, alice, names)?.fullAccess, true);
    const readerMs = Date.now() - t;
    assert.ok(rolesMs < 150 && readerMs < 150, `roles ${rolesMs} ms, auditReader ${readerMs} ms`);
    assert.deepEqual(h.store.roles(APP, alice, [...names, 'r0']), [], 'a repeated name is still refused');
  });
});
