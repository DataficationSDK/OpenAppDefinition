import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, GrantStore } from '../src/index.ts';
import type { DeclaredRequest, IssuedGrant, Principal } from '../src/index.ts';
import { APP, CONTRACT, OTHER_APP, READ_SAVINGS, START, agent, alice, bob, carol, ctx, declared, op, person, plus, rng } from './helpers.ts';

/**
 * After random sequences of every state-changing call the store has, at
 * its limits as well, the store's own snapshot restores, and the restored
 * store gives the same answers as the original to a sample of checks.
 */
describe('property: every snapshot the store writes restores to the same answers', () => {
  const PEOPLE = [alice, bob, carol];
  const many = (n: number) => Array.from({ length: n }, (_, i) => `input.k != ${i}`);

  let reached = 0;
  let leftByRevocation = 0;
  let issuedByUse = 0;
  for (let seed = 1; seed <= 25; seed++) {
    it(`random history ${seed}`, () => {
      const r = rng(7000 + seed);
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
      let now = START;
      let n = 0;
      const store = new GrantStore({ now: () => now, newId: () => `g${++n}`, maxPerInstance: 60, maxDelegations: 20, maxActs: 40 });
      store.install(APP, alice);
      store.install(OTHER_APP, carol);
      let basis = 'b1';
      let requests: DeclaredRequest[] = declared(basis);
      store.declareRequests(APP, requests, { by: alice });
      store.declareRequests(OTHER_APP, requests, { by: carol });
      const authorities: { grant: IssuedGrant; holder: Principal }[] = [];
      /** A live authority, most often the deepest, so that chains reach the depth limit. */
      const liveAuthority = (): { grant: IssuedGrant; holder: Principal } | undefined => {
        const live = authorities.filter((a) => store.get(a.grant.id) !== undefined);
        if (live.length === 0) return undefined;
        if (r() < 0.1) return pick(live);
        return live.reduce((a, b) => (store.chain(b.grant.id).length > store.chain(a.grant.id).length ? b : a));
      };
      let deepest = 0;
      const agents: Principal[] = [];
      /** Revocations of capability and code grants, to find the declines they left in snapshots. */
      const revocations = new Set<string>();
      const attempt = (f: () => unknown): void => {
        try {
          f();
        } catch (e) {
          assert.ok(e instanceof GrantError, String(e));
        }
      };
      for (let step = 0; step < 200; step++) {
        const x = r();
        const who = pick(PEOPLE);
        if (x < 0.06) {
          // Declare: unchanged, or an update by the owner, or a change refused to a member.
          if (r() < 0.5) basis = `b${step}`;
          const next = declared(basis).map((d) => (r() < 0.2 ? { ...d, basis: `${basis}x` } : d));
          attempt(() => store.declareRequests(APP, next, { by: r() < 0.8 ? alice : bob }));
          if (store.instance(APP)?.requests?.[0]?.basis !== requests[0]?.basis) requests = next;
        } else if (x < 0.2) {
          const request = pick(['readSavings', 'other', 'mine', 'mineToo', 'r0']);
          const narrowing = r() < 0.3 ? { rate: { count: 1 + Math.floor(r() * 3), per: 'P1D' } } : {};
          const byUse = r() < 0.25 ? { byUse: true as const } : {};
          attempt(() => {
            store.issue({ ...READ_SAVINGS, rate: { count: 5, per: 'P1D' }, ...(r() < 0.2 ? { where: 'input.k != 1' } : {}) }, narrowing, ctx({ request, issuer: who, ...byUse }));
            if ('byUse' in byUse) issuedByUse++;
          });
        } else if (x < 0.28) {
          const request = pick(['readSavings', 'other', 'mine', 'gone']);
          attempt(() => store.decline(READ_SAVINGS, { ...ctx({ request, issuer: who }), answered: r() < 0.6 }));
        } else if (x < 0.34) {
          attempt(() => store.grantAccess(APP, pick([bob, carol, person(`p${step}`)]), { actions: r() < 0.5 ? '*' : ['a'], resources: [], roles: r() < 0.5 ? ['finance'] : [] }, alice));
        } else if (x < 0.42) {
          // Delegate access to an agent, from a person or from an agent below them.
          const holders = store.list({ kind: 'access', app: APP, valid: true });
          if (holders.length === 0) continue;
          const g = pick(holders);
          const chainPerson = [...store.chain(g.id)].reverse().find((a) => a.holder.kind === 'person')?.holder.id as string;
          const by = g.holder.kind === 'person' ? person(g.holder.id) : agent(g.holder.id, person(chainPerson));
          const to = agent(`ag${step}`, person(chainPerson));
          attempt(() => store.delegate(g.id, to, { actions: [] , ...(r() < 0.3 ? { duration: 'PT6H' } : {}) }, by));
          agents.push(to);
        } else if (x < 0.5) {
          const giver = pick(PEOPLE);
          const holder = agent(`au${step}`, giver);
          attempt(() => authorities.push({ grant: store.grantAuthority(holder, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'], ...(r() < 0.3 ? { where: many(Math.floor(r() * 33)) } : {}) }, giver), holder }));
        } else if (x < 0.66) {
          // Deepen an authority chain, up to and past the depth limit.
          const from = liveAuthority();
          if (from === undefined) continue;
          const root = store.chain(from.grant.id)[0] as IssuedGrant;
          const to = agent(`ad${step}`, person(root.issuer.id));
          attempt(() => authorities.push({ grant: store.delegate(from.grant.id, to, r() < 0.3 ? { where: many(Math.floor(r() * 33)) } : {}, from.holder), holder: to }));
        } else if (x < 0.72) {
          // Answer under authority, at whatever depth.
          const a = liveAuthority();
          if (a === undefined) continue;
          deepest = Math.max(deepest, store.chain(a.grant.id).length);
          attempt(() => store.issue({ ...READ_SAVINGS, rate: { count: 5, per: 'P1D' } }, {}, ctx({ request: pick(['readSavings', 'mine', 'other']), issuer: a.holder, authority: a.grant.id })));
        } else if (x < 0.76) {
          const all = store.list({ app: APP });
          if (all.length === 0) continue;
          const g = pick(all);
          const by = pick([alice, bob, carol, g.holder.kind === 'person' ? person(g.holder.id) : alice]);
          attempt(() => {
            store.revoke(g.id, by);
            if (g.kind === 'capability' || g.kind === 'code') {
              // A principal's revocation leaves the request declined, by the revoker, until someone entitled allows it.
              const d = store.snapshot().declines.find((x) => x.request === g.request && JSON.stringify(x.part) === JSON.stringify(g.part) && JSON.stringify(x.person) === JSON.stringify(g.person));
              assert.deepEqual(d && { by: d.by.id, at: d.at }, { by: by.id, at: now }, `seed ${seed} step ${step}: the revocation left no decline`);
              revocations.add(`${by.id}|${now}|${g.request}`);
            }
          });
        } else if (x < 0.9) {
          for (let k = 0; k < 3; k++) store.authorizeOperation(op('transactions.read', { principal: pick([...PEOPLE, ...agents.slice(-3), null]), input: { k: Math.floor(r() * 3) } }));
        } else {
          // Clock steps, backwards too.
          now = plus(now, pick(['PT1H', 'PT7H', 'P1D', 'P2D']));
          if (r() < 0.15) now = plus(START, `PT${Math.floor(r() * 10)}H`) > now ? now : plus(START, `PT${Math.floor(r() * 10)}H`);
        }

        if (step % 25 === 24) {
          const snap = JSON.parse(JSON.stringify(store.snapshot()));
          leftByRevocation += (snap.declines as { by: { id: string }; at: string; request: string }[]).filter((d) => revocations.has(`${d.by.id}|${d.at}|${d.request}`)).length;
          let m = 0;
          const copy = new GrantStore({ now: () => now, newId: () => `copy${++m}`, maxPerInstance: 60, maxDelegations: 20, maxActs: 40 });
          copy.restore(snap);
          assert.deepEqual(copy.snapshot(), snap, 'the restored store writes the same snapshot');
          const sample = [...PEOPLE, ...agents.slice(-4), agent('stranger', bob), null];
          for (const p of sample) {
            void deepest;
            const q = (s: GrantStore) => ({
              held: ['readSavings', 'mine', 'other'].map((request) => s.held({ app: APP, request, principal: p })),
              declined: ['readSavings', 'other', 'mine', 'mineToo', 'gone'].map((request) => s.declined({ app: APP, request, principal: p })),
              ...(p === null ? {} : { roles: s.roles(APP, p, ['finance']), access: s.effectiveAccess(APP, p), reader: s.auditReader(APP, p, ['a']) }),
              operation: (() => {
                const res = s.authorizeOperation(op('transactions.read', { principal: p, input: { k: 2 } }));
                return res.allowed ? res.grant.id : res.code;
              })(),
            });
            assert.deepEqual(q(copy), q(store), `seed ${seed} step ${step}: answers differ for ${p === null ? 'no principal' : p.id}`);
          }
        }
      }
      reached = Math.max(reached, deepest);
    });
  }

  it('reached the depth limit in some history', () => {
    assert.ok(reached >= 17, `the deepest authority answered under was ${reached} grants long`);
  });

  it('carried declines left by revocation, and issued requests given by use, in some history', () => {
    assert.ok(leftByRevocation > 0, 'no snapshot held a decline left by a revocation');
    assert.ok(issuedByUse > 0, 'no request was issued as given by use');
  });
});
