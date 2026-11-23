import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Principal, RateAllowance } from '../src/index.ts';
import { APP, CONTRACT, READ_SAVINGS, START, agent, alice, backed, bob, carol, ctx, installed, op, personalCtx, plus, rng } from './helpers.ts';
import type { Harness } from './helpers.ts';

/** The instant one millisecond before `at`. */
function justBefore(at: string): string {
  return new Date(Date.parse(at) - 1).toISOString();
}

function later(r: RateAllowance, at: string): void {
  assert.equal(r.when, 'later', JSON.stringify(r));
  if (r.when === 'later') assert.equal(Date.parse(r.at), Date.parse(at), `${r.at} is not ${at}`);
}

/**
 * The counting check agrees with the answer: one millisecond before `at`
 * the use is refused for its rate, and at `at` it is allowed (and counted).
 */
function agrees(h: Harness, check: Record<string, unknown>, at: string): void {
  h.set(justBefore(at));
  const before = h.store.authorizeOperation(check as never);
  assert.equal(before.allowed, false, `allowed one millisecond before ${at}`);
  if (!before.allowed) assert.equal(before.code, 'grant.rateLimited');
  h.set(at);
  const then = h.store.authorizeOperation(check as never);
  assert.equal(then.allowed, true, then.allowed ? '' : `refused at ${at}: ${then.reason}`);
}

function use(h: Harness, check: Record<string, unknown> = op()): void {
  const r = h.store.authorizeOperation(check as never);
  assert.equal(r.allowed, true, r.allowed ? '' : r.reason);
}

describe('when a rate allows the next use', () => {
  it('is now while the rate has room, and the moment the oldest use leaves once it has none', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 2, per: 'PT1H' } }, {}, ctx());
    assert.deepEqual(h.store.rateAllowsAt(op()), { when: 'now', at: START });
    use(h);
    h.advance('PT10M');
    assert.deepEqual(h.store.rateAllowsAt(op()), { when: 'now', at: plus(START, 'PT10M') });
    use(h);
    h.advance('PT10M');
    later(h.store.rateAllowsAt(op()), plus(START, 'PT1H'));
    agrees(h, op(), plus(START, 'PT1H'));
    // The use at 00:10 is the next to leave.
    later(h.store.rateAllowsAt(op()), plus(START, 'PT1H10M'));
    agrees(h, op(), plus(START, 'PT1H10M'));
  });

  it('counts, changes and records nothing', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    use(h);
    const snapshot = JSON.stringify(h.store.snapshot());
    const records = h.log.query({}).length;
    for (let i = 0; i < 5; i++) later(h.store.rateAllowsAt(op()), plus(START, 'PT1H'));
    h.store.rateAllowsAt({ ...op(), operation: 'nothing' } as never);
    h.store.rateAllowsAt(null as never);
    assert.equal(JSON.stringify(h.store.snapshot()), snapshot);
    assert.equal(h.log.query({}).length, records);
  });

  it('waits for the window of every grant in the chain, so the later one decides', () => {
    const h = installed();
    const bot = agent('bot', alice);
    const root = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read'], rate: { count: 3, per: 'P1D' } }, alice);
    h.store.issue({ ...READ_SAVINGS, scopes: ['transactions.read'], rate: { count: 2, per: 'PT1H' } }, {}, ctx({ issuer: bot, authority: root.id }));
    use(h);
    h.advance('PT10M');
    use(h);
    // The answer's own window is full until 01:00; the authority's still has room.
    later(h.store.rateAllowsAt(op()), plus(START, 'PT1H'));
    agrees(h, op(), plus(START, 'PT1H'));
    // Three uses in a day: the authority's window decides, long after the answer's has room again.
    later(h.store.rateAllowsAt(op()), plus(START, 'P1D'));
    agrees(h, op(), plus(START, 'P1D'));
  });

  it('frees several uses counted in one window at the moments each leaves', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 3, per: 'PT1H' } }, {}, ctx());
    use(h);
    h.advance('PT5M');
    use(h);
    h.advance('PT15M');
    use(h);
    h.advance('PT10M');
    later(h.store.rateAllowsAt(op()), plus(START, 'PT1H'));
    agrees(h, op(), plus(START, 'PT1H'));
    later(h.store.rateAllowsAt(op()), plus(START, 'PT1H5M'));
    agrees(h, op(), plus(START, 'PT1H5M'));
    later(h.store.rateAllowsAt(op()), plus(START, 'PT1H20M'));

    // A new answer with a stricter rate takes over the counted uses: every one of them must leave first.
    const h2 = installed();
    h2.store.issue({ ...READ_SAVINGS, rate: { count: 3, per: 'PT1H' } }, {}, ctx());
    use(h2);
    h2.advance('PT5M');
    use(h2);
    h2.advance('PT15M');
    use(h2);
    h2.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    later(h2.store.rateAllowsAt(op()), plus(START, 'PT1H20M'));
    agrees(h2, op(), plus(START, 'PT1H20M'));
  });

  it('gives the soonest moment any grant that covers the use allows it', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT2H' }, duration: undefined }, {}, ctx({ request: 'other' }));
    use(h);
    h.advance('PT1M');
    use(h);
    h.advance('PT1M');
    later(h.store.rateAllowsAt(op()), plus(START, 'PT1H'));
    agrees(h, op(), plus(START, 'PT1H'));
  });

  it('counts a personal grant per person and an instance grant per instance', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    h.store.grantAccess(APP, carol, { actions: '*', resources: '*' }, alice);
    const bobBot = agent('bobBot', bob);
    backed(h, bob, bobBot);
    const limited = { ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } };
    h.store.issue(limited, {}, personalCtx(bob));
    h.store.issue(limited, {}, personalCtx(carol));
    const mine = (p: Principal) => op('transactions.read', { principal: p });
    use(h, mine(bob));
    h.advance('PT10M');
    later(h.store.rateAllowsAt(mine(bob)), plus(START, 'PT1H'));
    later(h.store.rateAllowsAt(mine(bobBot)), plus(START, 'PT1H'));
    assert.deepEqual(h.store.rateAllowsAt(mine(carol)), { when: 'now', at: plus(START, 'PT10M') });
    agrees(h, mine(bobBot), plus(START, 'PT1H'));

    const h2 = installed();
    h2.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    h2.store.grantAccess(APP, carol, { actions: '*', resources: '*' }, alice);
    h2.store.issue(limited, {}, ctx());
    use(h2, mine(bob));
    later(h2.store.rateAllowsAt(mine(carol)), plus(START, 'PT1H'));
    agrees(h2, mine(carol), plus(START, 'PT1H'));
  });

  it('is never when the grant expires first, is revoked, or does not cover the use', () => {
    const h = installed();
    const g = h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'P1D' }, duration: 'PT2H' }, {}, ctx());
    use(h);
    const expiring = h.store.rateAllowsAt(op());
    assert.equal(expiring.when, 'never');
    if (expiring.when === 'never') {
      assert.equal(expiring.code, 'grant.expired');
      assert.equal(expiring.grantId, g.id);
      assert.ok(!expiring.reason.includes(g.id), 'the reason never names a grant');
    }
    // The counting check agrees: refused until the grant expires, and after it.
    for (const at of [plus(START, 'PT2H'), justBefore(plus(START, 'PT2H')), plus(START, 'P1D')]) {
      h.set(at);
      assert.equal(h.store.authorizeOperation(op()).allowed, false);
    }

    const h2 = installed();
    h2.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    assert.equal(h2.store.rateAllowsAt(op('transfers.create')).when, 'never');
    assert.equal(h2.store.rateAllowsAt(op('transactions.read', { capability: 'other' })).when, 'never');
    assert.equal(h2.store.rateAllowsAt({ ...op(), app: 'not an app' } as never).when, 'never');
    use(h2);
    const g2 = h2.store.list({ kind: 'capability' })[0];
    h2.store.revoke(g2?.id as string, alice);
    const revoked = h2.store.rateAllowsAt(op());
    assert.equal(revoked.when, 'never');
    if (revoked.when === 'never') assert.equal(revoked.code, 'grant.denied');
  });

  it('is never when an agent\'s access ends before the rate allows the use', () => {
    const h = installed();
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: [], resources: [], duration: 'PT30M' }, alice);
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    use(h, op('transactions.read', { principal: bot }));
    const r = h.store.rateAllowsAt(op('transactions.read', { principal: bot }));
    assert.equal(r.when, 'never');
    if (r.when === 'never') assert.match(r.reason, /agent/);
    later(h.store.rateAllowsAt(op()), plus(START, 'PT1H'));
  });

  it('counts no rate for a repeated effect', () => {
    const h = installed();
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    use(h);
    assert.deepEqual(h.store.rateAllowsAt(op('transactions.read', { repeated: true })), { when: 'now', at: START });
  });

  it('waits for an agent\'s access not valid yet because the clock went back, as for the owner', () => {
    const h = installed();
    const bot = agent('bot', alice);
    backed(h, alice, bot);
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    h.set('2025-12-31T23:50:00Z');
    const check = op('transactions.read', { principal: bot });
    later(h.store.rateAllowsAt(check), START);
    later(h.store.rateAllowsAt(op()), START);
    h.set(justBefore(START));
    assert.equal(h.store.authorizeOperation(check).allowed, false);
    h.set(START);
    use(h, check);
  });

  it('is never when an agent\'s access, not valid yet because the clock went back, ends before the rate allows the use', () => {
    const h = installed();
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: [], resources: [], duration: 'PT30M' }, alice);
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    const check = op('transactions.read', { principal: bot });
    h.set(plus(START, 'PT5M'));
    use(h, check);
    h.set('2025-12-31T23:50:00Z');
    const r = h.store.rateAllowsAt(check);
    assert.equal(r.when, 'never', JSON.stringify(r));
    if (r.when === 'never') assert.match(r.reason, /agent/);
    for (const at of [plus(START, 'PT5M'), plus(START, 'PT1H5M'), plus(START, 'P1D')]) {
      h.set(at);
      assert.equal(h.store.authorizeOperation(check).allowed, false);
    }
  });

  it('waits for the next access an agent may act under when the one it has ends first', () => {
    const h = installed();
    const bot = agent('bot', alice);
    // Access issued at 02:00, then the clock goes back and a shorter one is issued at 00:00.
    h.set(plus(START, 'PT2H'));
    h.store.delegate('g1', bot, { actions: [], resources: [] }, alice);
    h.set(START);
    h.store.delegate('g1', bot, { actions: [], resources: [], duration: 'PT30M' }, alice);
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'PT1H' } }, {}, ctx());
    const check = op('transactions.read', { principal: bot });
    h.set(plus(START, 'PT10M'));
    use(h, check);
    // The rate has room at 01:10, when the first access has ended and the second is not valid yet.
    later(h.store.rateAllowsAt(check), plus(START, 'PT2H'));
    h.set(justBefore(plus(START, 'PT2H')));
    assert.equal(h.store.authorizeOperation(check).allowed, false);
    h.set(plus(START, 'PT2H'));
    use(h, check);
  });

  it('agrees with the counting check over generated histories', () => {
    // Seeds 114, 219, 252, 375 and 383 once gave `never` for an agent whose access the clock had put in the future.
    const seeds = [...Array.from({ length: 160 }, (_, i) => i + 1), 219, 252, 375, 383];
    const counts = { now: 0, later: 0, never: 0 };
    for (const seed of seeds) {
      const { h, who } = history(seed);
      const check = op('transactions.read', { principal: who });
      const snapshot = JSON.stringify(h.store.snapshot());
      const records = h.log.query({}).length;
      const t0 = Date.parse(h.now());
      const r = h.store.rateAllowsAt(check);
      counts[r.when]++;
      assert.equal(JSON.stringify(h.store.snapshot()), snapshot, `seed ${seed} changed the store`);
      assert.equal(h.log.query({}).length, records, `seed ${seed} wrote to the audit log`);
      /** Whether the use is allowed at `ms` in a fresh replay of the same history. */
      const allowedAt = (ms: number): boolean => {
        const replay = history(seed).h;
        replay.set(new Date(ms).toISOString());
        return replay.store.authorizeOperation(check).allowed;
      };
      const what = `seed ${seed}, ${who.id}: ${JSON.stringify(r)}`;
      if (r.when === 'now') assert.equal(allowedAt(t0), true, what);
      else if (r.when === 'later') {
        const T = Date.parse(r.at);
        assert.equal(allowedAt(T), true, what);
        assert.equal(allowedAt(T - 1), false, what);
        const mid = t0 + Math.floor((T - t0) / 2);
        if (mid < T) assert.equal(allowedAt(mid), false, what);
      } else {
        for (const m of [0, 1, 1000, 600_000, 1_800_000, 3_600_000, 7_200_000, 86_400_000, 172_800_000]) assert.equal(allowedAt(t0 + m), false, `${what} allowed at +${m}ms`);
      }
    }
    // Every kind of answer occurs.
    assert.ok(counts.now > 0 && counts.later > 0 && counts.never > 0, JSON.stringify(counts));
  });
});

/**
 * A history drawn from `seed`: people and agents, grants with and without
 * rates, durations, authority and delegation, then uses, revocations and a
 * clock that goes back now and then. Returns the store and who asks next.
 */
function history(seed: number): { h: Harness; who: Principal } {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const shift = (h: Harness, ms: number): void => h.set(new Date(Date.parse(h.now()) + ms).toISOString());
  const h = installed();
  h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
  const bot = agent('bot', alice);
  const botFor = pick([undefined, 'PT20M', 'PT3H']);
  h.store.delegate('g1', bot, { actions: [], resources: [], ...(botFor === undefined ? {} : { duration: botFor }) }, alice);
  const bobBot = agent('bobBot', bob);
  backed(h, bob, bobBot);
  const who = [alice, bob, bot, bobBot];
  const rate = () => ({ count: 1 + Math.floor(r() * 3), per: pick(['PT10M', 'PT30M', 'PT1H', 'P1D', 'PT0.5S']) });
  const grants: string[] = [];
  const n = 1 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const kind = pick(['plain', 'plain', 'personal', 'authority', 'delegated']);
    const withRate = r() < 0.85 ? rate() : undefined;
    const duration = pick([undefined, undefined, 'PT45M', 'PT2H', 'PT90M']);
    const request = { capability: READ_SAVINGS.capability, scopes: READ_SAVINGS.scopes, reason: READ_SAVINGS.reason, ...(withRate === undefined ? {} : { rate: withRate }), ...(duration === undefined ? {} : { duration }) };
    try {
      if (kind === 'plain') grants.push(h.store.issue(request, {}, ctx({ request: pick(['readSavings', 'other', 'x']) })).id);
      else if (kind === 'personal') grants.push(h.store.issue(request, {}, personalCtx(pick([alice, bob]), { request: pick(['mine', 'mineToo']) })).id);
      else {
        const holder = agent(`auth${i}`, alice);
        const expires = r() < 0.5 ? { expiresAt: plus(START, pick(['PT50M', 'PT2H', 'P2D'])) } : {};
        const root = h.store.grantAuthority(holder, { contract: CONTRACT, scopes: ['transactions.read'], ...(r() < 0.8 ? { rate: rate() } : {}), ...expires }, alice);
        grants.push(root.id);
        let authority = root;
        let issuer = holder;
        if (kind === 'delegated') {
          const sub = agent(`sub${i}`, alice);
          try {
            authority = h.store.delegate(root.id, sub, { ...(r() < 0.7 ? { rate: { count: 1, per: pick(['PT10M', 'PT1H']) } } : {}), ...(r() < 0.4 ? { duration: 'PT70M' } : {}) }, holder);
            issuer = sub;
            grants.push(authority.id);
          } catch {
            // A refused delegation leaves the authority with its holder.
          }
        }
        grants.push(h.store.issue({ ...request, scopes: ['transactions.read'] }, {}, ctx({ issuer, authority: authority.id, request: pick(['readSavings', 'other', 'x']) })).id);
      }
    } catch {
      // A refused issue is part of the history.
    }
  }
  const uses = Math.floor(r() * 10);
  for (let i = 0; i < uses; i++) {
    const x = r();
    if (x < 0.1 && grants.length > 0) {
      try {
        h.store.revoke(pick(grants), alice);
      } catch {
        // Revoking a grant already gone is refused.
      }
    } else if (x < 0.18) shift(h, -Math.floor(r() * 3_600_000));
    else {
      shift(h, Math.floor(r() * 1_800_000) + Math.floor(r() * 1000));
      h.store.authorizeOperation(op('transactions.read', { principal: pick(who) }) as never);
    }
  }
  shift(h, Math.floor(r() * 600_000));
  return { h, who: pick(who) };
}
