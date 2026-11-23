import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRegistry } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '../src/index.ts';
import type {
  App,
  ApprovalRequest,
  Approver,
  CallContext,
  CapabilityProvider,
  EventContext,
  ConnectContext,
  Decision,
  HostConfig,
  LoadOptions,
  Principal,
  ProviderInstance,
} from '../src/index.ts';

export const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, '../../..');

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function addDir(reg: MemoryRegistry, dir: string, suffixes: string[]): void {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names.sort()) {
    if (suffixes.some((s) => name.endsWith(s))) reg.tryAdd(readJson(join(dir, name)));
  }
}

/** Core catalogs plus the test catalogs and included definitions under test/fixtures. */
export function testRegistry(extra: unknown[] = []): MemoryRegistry {
  const reg = new MemoryRegistry();
  addDir(reg, join(repo, 'catalogs/core'), ['.oadcatalog.json', '.oaddesign.json']);
  addDir(reg, join(here, 'fixtures/catalogs'), ['.oadcatalog.json']);
  addDir(reg, join(here, 'fixtures'), ['.oad.json']);
  for (const d of extra) reg.tryAdd(d);
  return reg;
}

export const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
export const TEST = { id: 'org.openappdefinition.test', version: '^1.0.0' };

/** A definition with the boilerplate filled in. */
export function def(body: Record<string, unknown>, id = 'com.example.test'): Definition {
  return {
    oad: '0.2',
    id,
    version: '1.0.0',
    meta: { name: 'Test', description: 'A test app.' },
    uses: { catalogs: { core: CORE, t: TEST } },
    ...body,
  } as unknown as Definition;
}

export const alice: Principal = { id: 'alice', kind: 'person', name: 'Alice', roles: [], onBehalfOf: null };
export const bob: Principal = { id: 'bob', kind: 'person', name: 'Bob', roles: [], onBehalfOf: null };
export const carol: Principal = { id: 'carol', kind: 'person', name: 'Carol', roles: [], onBehalfOf: null };
export const agentFor = (p: Principal, id = 'agent-1'): Principal => ({ id, kind: 'agent', name: 'Helper', roles: [], onBehalfOf: p });

export type Handler = (input: Record<string, unknown>, ctx: CallContext) => unknown;

/** A scripted provider: each operation runs a handler; events are emitted by the test. */
export class FakeProvider implements CapabilityProvider {
  readonly id: string;
  readonly contract: string;
  readonly version: string;
  pricing?: { model: 'free' | 'paid' | 'metered'; terms?: string };
  handlers: Record<string, Handler>;
  readonly calls: { op: string; input: Record<string, unknown>; principal: Principal; person: { id: string; name: string } | null; signal: AbortSignal }[] = [];
  readonly listeners = new Map<string, Set<(p: unknown, about?: EventContext) => void>>();
  connects: unknown[] = [];
  /** The context of each connection, in order. */
  contexts: ConnectContext[] = [];
  disposed = 0;

  constructor(id: string, contract: string, handlers: Record<string, Handler> = {}, version = '1.2.0') {
    this.id = id;
    this.contract = contract;
    this.version = version;
    this.handlers = handlers;
  }

  connect(config: unknown, ctx?: ConnectContext): ProviderInstance {
    this.connects.push(config);
    if (ctx !== undefined) this.contexts.push(ctx);
    return {
      call: async (op, input, ctx) => {
        this.calls.push({ op, input: input as Record<string, unknown>, principal: ctx.principal, person: ctx.person, signal: ctx.signal });
        const h = this.handlers[op];
        if (h === undefined) throw new Error(`no handler for ${op}`);
        return h(input as Record<string, unknown>, ctx);
      },
      subscribe: (event, listener) => {
        let set = this.listeners.get(event);
        if (set === undefined) {
          set = new Set();
          this.listeners.set(event, set);
        }
        set.add(listener);
        return () => set.delete(listener);
      },
      dispose: () => {
        this.disposed++;
      },
    };
  }

  emit(event: string, payload: unknown, about?: EventContext): void {
    for (const l of [...(this.listeners.get(event) ?? [])]) l(payload, about);
  }

  count(op: string): number {
    return this.calls.filter((c) => c.op === op).length;
  }
}

/** Approves every request as asked. */
export const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

/** Approves with per-key decisions; unlisted keys are approved as asked. */
export function approver(decisions: Record<string, Decision>, seen?: ApprovalRequest[][]): Approver {
  return {
    async decide(requests) {
      seen?.push(requests);
      const out: Record<string, Decision> = {};
      for (const r of requests) {
        const key = [...r.part, r.name].join('.');
        out[key] = Object.hasOwn(decisions, key) ? decisions[key]! : {};
      }
      return out;
    },
  };
}

export interface TestHost {
  host: Host;
  clock: ManualClock;
  storage: MemoryStorage;
}

export function makeHost(config: Partial<HostConfig> = {}, start = '2026-03-02T09:00:00Z'): TestHost {
  const clock = (config.clock as ManualClock | undefined) ?? new ManualClock(start);
  const storage = (config.storage as MemoryStorage | undefined) ?? new MemoryStorage();
  const host = new Host({
    registry: testRegistry(),
    approver: approveAll,
    random: new SeededRandom(7),
    ...config,
    clock,
    storage,
  });
  return { host, clock, storage };
}

export async function loadOk(host: Host, definition: unknown, principal: Principal = alice, instance?: string, options: Partial<LoadOptions> = {}): Promise<App> {
  const r = await host.load(definition, { principal, ...(instance === undefined ? {} : { instance }), ...options });
  if (!r.ok) {
    throw new Error(`load failed: ${r.error.message}\n${JSON.stringify(r.diagnostics, null, 1)}\n${JSON.stringify(r.report.items.filter((i) => i.status !== 'satisfied'), null, 1)}`);
  }
  await r.app.settled();
  return r.app;
}

/**
 * Opens another session on the instance of `app` for a principal: a person
 * the owner admits by host policy first when they hold no access, or an
 * agent whose person delegates to it (`delegate`: the access and roles it
 * gets; default every action and resource the person holds).
 */
export async function openSession(host: Host, app: App, principal: Principal, options: Partial<LoadOptions> & { admit?: Parameters<Host['admit']>[2]; via?: App } = {}): Promise<App> {
  const { admit, via, ...load } = options;
  if (principal.kind === 'person' && principal.id !== app.session.principal.id) {
    try {
      host.admit(app.ref, principal, admit ?? {});
    } catch {
      // Already admitted, or the owner.
    }
  }
  if (principal.kind === 'agent' && via !== undefined) {
    const r = via.delegate(principal, admit === undefined ? {} : { ...(admit.actions === undefined ? {} : { actions: admit.actions }), ...(admit.resources === undefined ? {} : { resources: admit.resources }), ...(admit.roles === undefined ? {} : { roles: admit.roles }) });
    if (!r.ok) throw new Error(`delegation failed: ${r.error.message}`);
  }
  return loadOk(host, app.definition, principal, app.ref.instance, load);
}

/** Lets pending promise callbacks run without involving any timer. */
export async function ticks(n = 20): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
}

/** Moves the clock and waits for the work it caused. */
export async function advance(clock: ManualClock, app: App, ms: number): Promise<void> {
  clock.advance(ms);
  await app.settled();
}

export function state(app: App): Record<string, unknown> {
  return app.snapshot().state;
}

/** Strings and numbers of length 4 or more inside a value. */
function needles(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string' && value.length >= 4) out.add(value);
  else if (typeof value === 'number' && String(value).length >= 4) out.add(String(value));
  else if (Array.isArray(value)) for (const v of value) needles(v, out);
  else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) needles(v, out);
  return out;
}

/**
 * Fails when any current value of a sensitive entry of the app or its parts
 * appears anywhere in the audit log. Strings and numbers shorter than four
 * characters, and constants written in the definition itself (such as a
 * filter value the author chose), are not user data and are skipped.
 */
export function assertNoSensitiveInAudit(host: Host, app: App): void {
  const log = JSON.stringify(host.audit.snapshot());
  const visit = (a: App): void => {
    const entries = (a.definition.state ?? {}) as Record<string, { sensitive?: boolean }>;
    const authored = JSON.stringify(a.definition);
    for (const [name, e] of Object.entries(entries)) {
      if (e.sensitive !== true) continue;
      for (const n of needles(a.snapshot().state[name])) {
        if (authored.includes(JSON.stringify(n))) continue;
        if (log.includes(JSON.stringify(n).slice(1, -1)) || log.includes(n)) throw new Error(`the sensitive value ${JSON.stringify(n)} of ${[...a.path, name].join('.')} appears in the audit log`);
      }
    }
    for (const p of Object.values(a.parts)) visit(p);
  };
  visit(app);
}
