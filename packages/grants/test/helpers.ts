import { evaluate } from '@openappdefinition/expr';
import { AuditLog, GrantStore } from '../src/index.ts';
import type { AppRef, DeclaredRequest, GrantRequest, IssueContext, Principal } from '../src/index.ts';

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
export const carol = person('carol');

/** The basis a host would compute for a request; opaque to the store. */
export const BASIS = 'b1';
/** Digests of two module texts. */
export const DIGEST = 'sha256-RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o';
export const OTHER_DIGEST = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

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

/** The context of the personal request `mine` on the bank capability, answered by `who`. */
export function personalCtx(who: Principal, extra: Partial<IssueContext> = {}): IssueContext {
  return ctx({ request: 'mine', issuer: who, ...extra });
}

/** The context of the code request SCORING. */
export function codeCtx(extra: Partial<IssueContext> = {}): IssueContext {
  return { app: APP, request: 'scoring', digest: DIGEST, issuer: alice, ...extra };
}

const INSTANCE_REQUESTS = ['readSavings', 'tiles', 'web', 'lookUpManagers', 'search', 'other', 'x', 'kept', 'changed', 'removed', 'later', 'shared'];
const PERSONAL_REQUESTS = ['mine', 'mineToo', 'gone', ...Array.from({ length: 40 }, (_, i) => `r${i}`)];
const PARTS: string[][] = [[], ['budget'], ['a'], ['map'], ['budget', 'savings'], ['game'], ['a', 'b']];

/** The requests the test instances declare: every name the tests use, at every part path they use. */
export function declared(basis = BASIS): DeclaredRequest[] {
  const out: DeclaredRequest[] = [];
  for (const part of PARTS) {
    const at = part.length === 0 ? {} : { part };
    for (const request of INSTANCE_REQUESTS) out.push({ request, ...at, kind: 'capability', basis, personal: false });
    for (const request of PERSONAL_REQUESTS) out.push({ request, ...at, kind: 'capability', basis, personal: true });
    out.push({ request: 'scoring', ...at, kind: 'code', basis, personal: false });
  }
  return out;
}

/** Declares `declared()` for `app`, by its owner alice. */
export function declare(h: Harness, app: AppRef = APP, requests: DeclaredRequest[] = declared()): void {
  h.store.declareRequests(app, requests, { by: alice });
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

/** Installs APP with alice as its owner and returns the harness. */
export function installed(start = START): Harness {
  const h = harness(start);
  h.store.install(APP, alice);
  declare(h);
  return h;
}

/** Gives `bot`, an agent acting for `who`, access `who` delegates from the access they hold, so that its claim counts. */
export function backed(h: Harness, who: Principal, bot: Principal, actions: string[] | '*' = []): void {
  const g = h.store.list({ kind: 'access', holder: who.id, valid: true })[0];
  if (g === undefined) throw new Error(`${who.id} holds no access`);
  h.store.delegate(g.id, bot, { actions, resources: [] }, who);
}

/** The operation of the bank contract under each scope used in tests. */
export const OPERATION: Record<string, string> = {
  'transactions.read': 'listTransactions',
  'balances.read': 'getBalance',
  'transfers.create': 'transfer',
};

/** An operation check on the bank capability, done by alice unless `extra` says otherwise. */
export function op(scope = 'transactions.read', extra: Record<string, unknown> = {}) {
  return { app: APP, principal: alice, capability: 'bank', operation: OPERATION[scope] ?? 'listTransactions', scope, contract: CONTRACT, input: {}, env: {}, ...extra };
}

/** A code check for SCORING with the digest it was approved with. */
export function codeCheck(extra: Record<string, unknown> = {}) {
  return { app: APP, module: 'scoreWord', digest: DIGEST, ...extra };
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
