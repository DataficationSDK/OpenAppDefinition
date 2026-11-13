import { evaluate } from '@openappdefinition/expr';
import { AuditLog, GrantStore } from '../src/index.ts';
import type { AppRef, GrantRequest, IssueContext, Principal } from '../src/index.ts';

export const START = '2026-01-01T00:00:00Z';

export function plus(datetime: string, duration: string): string {
  return evaluate('addDuration(t, d)', { t: datetime, d: duration }) as string;
}

export function person(id: string): Principal {
  return { id, kind: 'person', roles: [], onBehalfOf: null };
}

export function agent(id: string, onBehalfOf: Principal | null = null): Principal {
  return { id, kind: 'agent', roles: [], onBehalfOf };
}

export const APP: AppRef = { id: 'com.example.savings', instance: 'inst1' };
export const OTHER_APP: AppRef = { id: 'com.example.savings', instance: 'inst2' };
export const CONTRACT = 'com.example.finance:accounts';
export const HTTP = 'org.openappdefinition.core:http';

export const alice = person('alice');
export const bob = person('bob');

export const READ_SAVINGS: GrantRequest = {
  capability: 'bank',
  scopes: ['transactions.read', 'balances.read'],
  reason: 'Read deposits into your savings account to track progress.',
  rate: { count: 24, per: 'P1D' },
  duration: 'P90D',
};

export const SCORING: GrantRequest = { code: 'scoreWord', reason: 'Runs a small scoring function.' };

export function ctx(extra: Partial<IssueContext> = {}): IssueContext {
  return { app: APP, request: 'readSavings', contract: CONTRACT, issuer: alice, ...extra };
}

export interface Harness {
  store: GrantStore;
  log: AuditLog;
  now(): string;
  set(t: string): void;
  advance(d: string): void;
}

/** A store and audit log on a manual clock, with sequential ids. */
export function harness(start = START, opts: { newId?: () => string; maxRecords?: number } = {}): Harness {
  let t = start;
  let n = 0;
  let m = 0;
  const log = new AuditLog({ now: () => t, newId: () => `a${++m}`, maxRecords: opts.maxRecords ?? 10_000 });
  const store = new GrantStore({ now: () => t, newId: opts.newId ?? (() => `g${++n}`), audit: log });
  return {
    store,
    log,
    now: () => t,
    set: (v) => {
      t = v;
    },
    advance: (d) => {
      t = plus(t, d);
    },
  };
}

/** Installs APP for alice and returns the harness. */
export function installed(start = START): Harness {
  const h = harness(start);
  h.store.grantAccess(APP, alice, { actions: '*', resources: '*' }, alice);
  return h;
}

export function op(scope = 'transactions.read', extra: Record<string, unknown> = {}) {
  return { app: APP, capability: 'bank', scope, input: {}, env: {}, ...extra };
}

/** A small deterministic pseudo-random generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
