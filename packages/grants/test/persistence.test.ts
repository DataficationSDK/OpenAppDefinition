import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError } from '../src/index.ts';
import type { GrantSnapshot, Principal } from '../src/index.ts';
import { APP, CONTRACT, DIGEST, OTHER_APP, OTHER_DIGEST, READ_SAVINGS, SCORING, agent, alice, bob, carol, codeCtx, ctx, harness, installed, op, personalCtx } from './helpers.ts';

interface Tamperable {
  grants: Record<string, unknown>[];
  usage: Record<string, string[]>;
  [key: string]: unknown;
}

function tamperedBy(snap: GrantSnapshot, edit: (s: Tamperable) => void): void {
  const copy = JSON.parse(JSON.stringify(snap));
  edit(copy);
  const h = harness();
  assert.throws(() => h.store.restore(copy), (e: unknown) => e instanceof GrantError && e.reason === 'tampered');
  assert.deepEqual(h.store.list(), [], 'a refused restore leaves the store unchanged');
}

function sample() {
  const h = installed();
  const bot = agent('bot', alice);
  const auth = h.store.grantAuthority(bot, { contract: CONTRACT, scopes: ['transactions.read', 'balances.read'] }, alice);
  const cap = h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot, authority: auth.id }));
  const acc = h.store.delegate('g1', bob, { actions: ['setGoal'], resources: ['goal'], duration: 'P1D' }, alice);
  const sub = h.store.delegate(acc.id, agent('helper'), { actions: [] }, bob);
  h.store.authorizeOperation(op());
  return { h, snap: h.store.snapshot(), auth, cap, acc, sub };
}

describe('snapshot and restore', () => {
  it('round-trips through JSON', () => {
    const { h, snap } = sample();
    const text = JSON.stringify(snap);
    const h2 = harness();
    h2.store.restore(JSON.parse(text));
    assert.deepEqual(h2.store.list(), h.store.list());
    assert.deepEqual(h2.store.snapshot(), snap);
    assert.deepEqual(Object.keys(snap.usage), []);
    assert.deepEqual(snap.slots.map((x) => [x.request, x.uses.length]), [['readSavings', 1]]);
  });

  it('restores validity, chains and descendants', () => {
    const { snap, acc, sub } = sample();
    const h2 = harness();
    h2.store.restore(snap);
    assert.deepEqual(h2.store.chain(sub.id).map((g) => g.id), ['g1', acc.id, sub.id]);
    assert.deepEqual(h2.store.descendants('g1').map((g) => g.id), [acc.id, sub.id]);
    h2.store.revoke(acc.id, alice);
    assert.equal(h2.store.validity(sub.id).valid, false);
  });

  it('refuses a widened child', () => {
    const { snap, acc, sub } = sample();
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === sub.id) as Record<string, unknown>;
      g.actions = ['setGoal', 'logDeposit'];
    });
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === sub.id) as Record<string, unknown>;
      g.resources = '*';
    });
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === sub.id) as Record<string, unknown>;
      delete g.expiresAt;
    });
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === sub.id) as Record<string, unknown>;
      g.expiresAt = '2030-01-01T00:00:00Z';
    });
    void acc;
  });

  it('refuses a capability grant wider than its authority', () => {
    const { snap, cap } = sample();
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === cap?.id) as Record<string, unknown>;
      g.scopes = ['transactions.read', 'balances.read', 'transfers.create'];
    });
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === cap?.id) as Record<string, unknown>;
      g.contract = 'com.example.finance:cards';
    });
  });

  it('refuses a missing or later parent, a cycle and a self parent', () => {
    const { snap, acc, sub } = sample();
    tamperedBy(snap, (s) => {
      s.grants = s.grants.filter((x) => x.id !== acc.id);
    });
    tamperedBy(snap, (s) => {
      s.grants.reverse();
    });
    tamperedBy(snap, (s) => {
      const a = s.grants.find((x) => x.id === acc.id) as Record<string, unknown>;
      a.parent = sub.id;
    });
    tamperedBy(snap, (s) => {
      const a = s.grants.find((x) => x.id === acc.id) as Record<string, unknown>;
      a.parent = acc.id;
    });
  });

  it('refuses forged issuers and holders', () => {
    const { snap, acc, cap } = sample();
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === acc.id) as Record<string, unknown>;
      g.issuer = { id: 'mallory', kind: 'person' };
    });
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === cap?.id) as Record<string, unknown>;
      delete g.parent;
    });
    tamperedBy(snap, (s) => {
      const g = s.grants.find((x) => x.id === cap?.id) as Record<string, unknown>;
      g.holder = { id: 'bot', kind: 'agent' };
    });
    tamperedBy(snap, (s) => {
      s.grants.push({ id: 'x', kind: 'access', app: APP, actions: '*', resources: '*', roles: '*', where: [], holder: { id: 'mallory', kind: 'person' }, issuer: { id: 'alice', kind: 'person' }, issuedAt: '2026-01-01T00:00:00Z' });
    });
  });

  it('refuses duplicate ids, unknown keys, bad times and bad conditions', () => {
    const { snap } = sample();
    tamperedBy(snap, (s) => {
      s.grants.push(s.grants[0] as Record<string, unknown>);
    });
    tamperedBy(snap, (s) => {
      (s.grants[0] as Record<string, unknown>).superuser = true;
    });
    tamperedBy(snap, (s) => {
      (s.grants[0] as Record<string, unknown>).issuedAt = '2026-01-01';
    });
    tamperedBy(snap, (s) => {
      (s.grants[0] as Record<string, unknown>).issuedAt = '2026-01-01T01:00:00+01:00';
    });
    tamperedBy(snap, (s) => {
      (s.grants[0] as Record<string, unknown>).where = ['state.secret'];
    });
    tamperedBy(snap, (s) => {
      (s.grants[0] as Record<string, unknown>).where = 'true';
    });
    tamperedBy(snap, (s) => {
      (s.grants[0] as Record<string, unknown>).kind = 'root';
    });
    tamperedBy(snap, (s) => {
      s.version = 3;
    });
    tamperedBy(snap, (s) => {
      s.extra = 1;
    });
  });

  it('refuses usage for unknown or unlimited grants and bad times', () => {
    const { snap } = sample();
    tamperedBy(snap, (s) => {
      s.usage.nope = ['2026-01-01T00:00:00Z'];
    });
    tamperedBy(snap, (s) => {
      s.usage.g1 = ['2026-01-01T00:00:00Z'];
    });
    tamperedBy(snap, (s) => {
      const key = Object.keys(s.usage)[0] as string;
      s.usage[key] = ['soon'];
    });
  });

  it('treats __proto__ ids as ordinary data', () => {
    const h = harness(undefined, { newId: () => '__proto__' });
    h.store.install(APP, alice);
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    const h2 = harness();
    h2.store.restore(snap);
    assert.equal(h2.store.get('__proto__')?.holder.id, 'alice');
    const evil = JSON.parse('{"format":"oad-grants","version":2,"instances":[],"grants":[],"usage":{"__proto__":["2026-01-01T00:00:00Z"]},"declines":[]}');
    assert.throws(() => h2.store.restore(evil), GrantError);
  });
});

describe('snapshots of an earlier version', () => {
  it('are refused with a message that says which version this store reads', () => {
    const h = harness();
    const old = { format: 'oad-grants', version: 1, grants: [], usage: {} };
    assert.throws(
      () => h.store.restore(old),
      (e: unknown) => e instanceof GrantError && e.reason === 'tampered' && /version 1/.test(e.message) && /reads version 2 only/.test(e.message),
    );
  });
});

describe('snapshot and restore of instances, people, operations, roles, digests and declines', () => {
  function rich() {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: ['setGoal'], resources: [], roles: ['finance'] }, alice);
    const personal = h.store.issue({ ...READ_SAVINGS, operations: ['listTransactions', 'getBalance'] }, { operations: ['listTransactions'] }, personalCtx(bob, { request: 'mine' }));
    const code = h.store.issue(SCORING, {}, codeCtx());
    const helper = h.store.delegate(h.store.list({ kind: 'access', holder: 'bob' })[0]!.id, agent('helper', bob), { actions: ['setGoal'], roles: ['finance'] }, bob);
    h.store.decline(READ_SAVINGS, { ...ctx({ request: 'later' }), answered: true });
    h.store.decline(READ_SAVINGS, { ...personalCtx(bob, { request: 'mineToo' }), answered: true });
    h.store.authorizeOperation(op('transactions.read', { principal: bob }));
    return { h, snap: h.store.snapshot(), personal, code, helper };
  }

  it('round-trips every new field exactly', () => {
    const { h, snap, personal, code, helper } = rich();
    const copy = JSON.parse(JSON.stringify(snap));
    const h2 = harness();
    h2.store.restore(copy);
    assert.deepEqual(h2.store.snapshot(), snap);
    assert.deepEqual(h2.store.get(personal.id)?.person, { id: 'bob', kind: 'person' });
    assert.deepEqual(h2.store.get(personal.id)?.operations, ['listTransactions']);
    assert.equal(h2.store.get(code.id)?.digest, DIGEST);
    assert.deepEqual(h2.store.get(helper.id)?.roles, ['finance']);
    assert.deepEqual(h2.store.owner(APP), { id: 'alice', kind: 'person' });
    assert.equal(snap.declines.length, 2);
    assert.ok(h2.store.declined({ app: APP, request: 'later', basis: 'b1', principal: carol }));
    assert.ok(h2.store.declined({ app: APP, request: 'mineToo', basis: 'b1', principal: bob }));
    assert.equal(h2.store.declined({ app: APP, request: 'mineToo', basis: 'b1', principal: carol }), null);
    assert.equal(h2.store.held({ app: APP, request: 'mine', principal: bob }), true);
    assert.equal(h2.store.held({ app: APP, request: 'mine', principal: alice }), false);
    assert.deepEqual(h2.store.roles(APP, agent('helper', bob), ['finance', 'director']), ['finance']);
    assert.equal(h2.store.authorizeCode({ app: APP, module: 'scoreWord', digest: DIGEST }).allowed, true);
    assert.equal(h2.store.authorizeCode({ app: APP, module: 'scoreWord', digest: OTHER_DIGEST }).allowed, false);
    void h;
  });

  it('refuses any edit that widens a person, an operation list, a role or a digest', () => {
    const { snap, personal, code, helper } = rich();
    const grant = (s: Tamperable, id: string) => s.grants.find((x) => x.id === id) as Record<string, unknown>;
    // A personal grant moved to another person, made an instance grant, or answered by someone else.
    tamperedBy(snap, (s) => (grant(s, personal.id).person = { id: 'carol', kind: 'person' }));
    tamperedBy(snap, (s) => delete grant(s, personal.id).person);
    tamperedBy(snap, (s) => (grant(s, personal.id).person = { id: 'bob', kind: 'agent' }));
    tamperedBy(snap, (s) => (grant(s, personal.id).issuer = { id: 'carol', kind: 'person' }));
    // An instance grant answered by someone other than the owner.
    tamperedBy(snap, (s) => (grant(s, code.id).issuer = { id: 'bob', kind: 'person' }));
    // A malformed or missing digest, an operation list that is empty or not names.
    tamperedBy(snap, (s) => (grant(s, code.id).digest = 'sha256-x'));
    tamperedBy(snap, (s) => delete grant(s, code.id).digest);
    tamperedBy(snap, (s) => (grant(s, personal.id).operations = []));
    tamperedBy(snap, (s) => (grant(s, personal.id).operations = ['List']));
    tamperedBy(snap, (s) => delete grant(s, personal.id).basis);
    // A delegated role the giver does not hold, roles missing, every role.
    tamperedBy(snap, (s) => (grant(s, helper.id).roles = ['finance', 'director']));
    tamperedBy(snap, (s) => (grant(s, helper.id).roles = '*'));
    tamperedBy(snap, (s) => delete grant(s, helper.id).roles);
    // An owner who is not a person, a missing instance, or an instance given to someone else.
    tamperedBy(snap, (s) => ((s.instances as Record<string, unknown>[])[0]!.owner = { id: 'alice', kind: 'agent' }));
    tamperedBy(snap, (s) => (s.instances = []));
    tamperedBy(snap, (s) => ((s.instances as Record<string, unknown>[])[0]!.owner = { id: 'bob', kind: 'person' }));
    tamperedBy(snap, (s) => (s.instances as unknown[]).push((s.instances as unknown[])[0]));
    // A person given access by someone other than the owner.
    tamperedBy(snap, (s) => {
      s.grants.push({ id: 'z', kind: 'access', app: APP, actions: [], resources: [], roles: [], where: [], holder: { id: 'carol', kind: 'person' }, issuer: { id: 'helper', kind: 'agent' }, parent: helper.id, issuedAt: '2026-01-01T00:00:00Z' });
    });
    // Declines for an instance not installed, repeated, or by an app principal.
    tamperedBy(snap, (s) => ((s.declines as Record<string, unknown>[])[0]!.app = OTHER_APP));
    tamperedBy(snap, (s) => (s.declines as unknown[]).push((s.declines as unknown[])[0]));
    tamperedBy(snap, (s) => ((s.declines as Record<string, unknown>[])[0]!.by = { id: 'inst1', kind: 'app' }));
    tamperedBy(snap, (s) => ((s.declines as Record<string, unknown>[])[0]!.basis = 'not a basis'));
    tamperedBy(snap, (s) => delete s.declines);
  });

  it('refuses a capability or code grant derived from another one, and a chain deeper than 16', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    const parent = h.store.issue({ ...READ_SAVINGS, operations: ['listTransactions', 'getBalance'] }, {}, personalCtx(bob));
    const code = h.store.issue(SCORING, {}, codeCtx());
    let id = 'g1';
    let holder: Principal = alice;
    for (let i = 0; i < 16; i++) {
      const next = agent(`d${i}`, alice);
      id = h.store.delegate(id, next, {}, holder).id;
      holder = next;
    }
    const snap = h.store.snapshot();
    const app = { id: APP.instance, kind: 'app' };
    const child = (of: string, extra: Record<string, unknown>) => (s: Tamperable) => {
      const p = s.grants.find((x) => x.id === of) as Record<string, unknown>;
      s.grants.push({ ...p, id: `${of}-child`, parent: of, issuer: app, ...extra });
    };
    tamperedBy(snap, child(parent.id, { operations: ['listTransactions'], request: 'other', person: undefined }));
    tamperedBy(snap, child(code.id, { request: 'scoring', part: ['game'] }));
    tamperedBy(snap, (s) => {
      const p = s.grants.find((x) => x.id === id) as Record<string, unknown>;
      s.grants.push({ ...p, id: 'too-deep', parent: id, holder: { id: 'd16', kind: 'agent' }, issuer: p.holder });
    });
  });
});
