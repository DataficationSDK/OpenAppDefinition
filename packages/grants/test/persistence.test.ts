import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError } from '../src/index.ts';
import type { GrantSnapshot } from '../src/index.ts';
import { APP, CONTRACT, READ_SAVINGS, agent, alice, bob, ctx, harness, installed, op } from './helpers.ts';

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
    assert.deepEqual(Object.keys(snap.usage), [h.store.list({ kind: 'capability' })[0]?.id]);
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
      s.grants.push({ id: 'x', kind: 'access', app: APP, actions: '*', resources: '*', where: [], holder: { id: 'mallory', kind: 'person' }, issuer: { id: 'alice', kind: 'person' }, issuedAt: '2026-01-01T00:00:00Z' });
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
      s.version = 2;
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
    h.store.grantAccess(APP, alice, { actions: '*', resources: '*' }, alice);
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    const h2 = harness();
    h2.store.restore(snap);
    assert.equal(h2.store.get('__proto__')?.holder.id, 'alice');
    const evil = JSON.parse('{"format":"oad-grants","version":1,"grants":[],"usage":{"__proto__":["2026-01-01T00:00:00Z"]}}');
    assert.throws(() => h2.store.restore(evil), GrantError);
  });
});
