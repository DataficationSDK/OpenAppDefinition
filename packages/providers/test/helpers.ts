import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { MemoryRegistry } from '@openappdefinition/core';
import type { AppRef, CapabilityProvider, EventContext, PersonRef, Principal, ProviderInstance } from '@openappdefinition/runtime';

export const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, '../../..');

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const alice: Principal = { id: 'alice', kind: 'person', name: 'Alice', roles: [], onBehalfOf: null };
export const bob: Principal = { id: 'bob', kind: 'person', name: 'Bob', roles: [], onBehalfOf: null };
export const carol: Principal = { id: 'carol', kind: 'person', name: 'Carol', roles: [], onBehalfOf: null };
export const agentFor = (p: Principal | null, id = 'agent-1'): Principal => ({ id, kind: 'agent', name: 'Helper', roles: [], onBehalfOf: p });
export const appFor = (p: Principal | null, id = 'app-1'): Principal => ({ id, kind: 'app', name: 'App', roles: [], onBehalfOf: p });

export const appA: AppRef = { id: 'com.example.a', instance: 'a-1' };
export const appB: AppRef = { id: 'com.example.b', instance: 'b-1' };

/** A counter id source: `id-1`, `id-2`, ... */
export function counter(prefix = 'id'): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

export interface Ctx {
  principal: Principal;
  person: PersonRef | null;
  signal: AbortSignal;
  once?: string;
  about: EventContext;
}

/** A call context whose `about` is replaced, also with one the runtime would never pass. */
export function withAbout(c: Ctx, about: unknown): Ctx {
  return { ...c, about: about as EventContext };
}

/** The person a principal is or acts for, as the runtime derives `CallContext.person`. */
export function personOfPrincipal(principal: Principal | null): PersonRef | null {
  let p: Principal | null = principal;
  for (let i = 0; p !== null && i < 16; i++) {
    if (p.kind === 'person') return { id: p.id, name: p.name ?? p.id };
    p = p.onBehalfOf;
  }
  return null;
}

/**
 * `CallContext.about` as the runtime builds it: the person the work belongs
 * to, or the principal standing in for no person, and the part path of the
 * definition whose steps made the call.
 */
export function aboutOf(principal: Principal, from: string[] = []): EventContext {
  const person = personOfPrincipal(principal);
  return person !== null
    ? { person: { id: person.id, name: person.name }, from: [...from] }
    : { standIn: { id: principal.id, kind: principal.kind, name: principal.name ?? principal.id }, from: [...from] };
}

/** A call context as the runtime builds it: the principal, its person, a signal and whom the work belongs to. */
export function ctx(principal: Principal = alice, signal: AbortSignal = new AbortController().signal, once?: string, from: string[] = []): Ctx {
  const c: Ctx = { principal, person: personOfPrincipal(principal), signal, about: aboutOf(principal, from) };
  if (once !== undefined) c.once = once;
  return c;
}

export function aborted(): AbortSignal {
  const c = new AbortController();
  c.abort(new Error('stop'));
  return c.signal;
}

export async function connect(provider: CapabilityProvider, config: unknown = {}, app: AppRef = appA, alias = 'cap'): Promise<ProviderInstance> {
  return provider.connect(config, { app, alias });
}

/** Asserts a promise rejects with an Error whose message matches. */
export async function refuses(p: Promise<unknown> | (() => unknown), pattern: RegExp): Promise<Error> {
  let error: unknown;
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    error = e;
  }
  assert.ok(error instanceof Error, `expected a rejection matching ${pattern}`);
  assert.match(error.message, pattern);
  return error;
}

/** Lets pending promise callbacks run. */
export async function ticks(n = 10): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
}

/** The example apps under examples/. */
export const EXAMPLES = ['component-gallery', 'expense-agent', 'five-in-a-row', 'grid-sketch', 'orrery', 'purchase-approval', 'rosette', 'site-inspection', 'slide', 'stackfall', 'support-dashboard', 'support-dashboard-premium', 'trip-planner', 'trip-savings', 'word-game'];

/** The core catalog and design, the example catalogs and every example definition. */
export function exampleRegistry(): MemoryRegistry {
  const reg = new MemoryRegistry();
  reg.tryAdd(readJson(join(repo, 'catalogs/core/core.oadcatalog.json')));
  reg.tryAdd(readJson(join(repo, 'catalogs/core/default.oaddesign.json')));
  for (const f of ['com.example.expenses', 'com.example.finance', 'com.example.premium-charts']) reg.tryAdd(readJson(join(repo, `examples/catalogs/${f}.oadcatalog.json`)));
  for (const name of EXAMPLES) reg.tryAdd(readJson(join(repo, `examples/${name}/${name}.oad.json`)));
  return reg;
}
