/** Test helpers: hosts on a manual clock, scripted providers and small definitions. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRegistry } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { App, ApprovalRequest, Approver, CapabilityProvider, Decision, HostConfig, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { createSession } from '../src/index.ts';
import type { LocalSession, ResolvedSurface, SessionOptions, ShownView, ViewNode, ViewTransport } from '../src/index.ts';

export const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, '../../..');

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function addDir(reg: MemoryRegistry, dir: string, suffixes: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) if (suffixes.some((s) => name.endsWith(s))) reg.tryAdd(readJson(join(dir, name)));
}

/** The core catalog and design, the example catalogs, the example definitions and the test catalog. */
export function testRegistry(extra: unknown[] = []): MemoryRegistry {
  const reg = new MemoryRegistry();
  addDir(reg, join(repo, 'catalogs/core'), ['.oadcatalog.json', '.oaddesign.json']);
  addDir(reg, join(repo, 'examples/catalogs'), ['.oadcatalog.json', '.oaddesign.json']);
  addDir(reg, join(here, 'fixtures'), ['.oadcatalog.json', '.oaddesign.json', '.oad.json']);
  for (const d of extra) reg.tryAdd(d);
  return reg;
}

export const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

export function def(body: Record<string, unknown>, id = 'com.example.test'): Definition {
  return {
    oad: '0.2',
    id,
    version: '1.0.0',
    meta: { name: 'Test', description: 'A test app.' },
    uses: { catalogs: { core: CORE } },
    ...body,
  } as unknown as Definition;
}

/** A definition with one visual view whose body is `body`. */
export function viewDef(body: unknown, rest: Record<string, unknown> = {}, views: Record<string, unknown> = {}): Definition {
  const { surfaces, ...others } = rest as { surfaces?: Record<string, unknown> };
  return def({ ...others, surfaces: { ...(surfaces ?? {}), visual: { start: 'home', views: { home: { title: 'Home', body }, ...views } } } });
}

export const alice: Principal = { id: 'alice', kind: 'person', name: 'Alice', roles: [], onBehalfOf: null };
export const bob: Principal = { id: 'bob', kind: 'person', name: 'Bob', roles: [], onBehalfOf: null };

export type Handler = (input: Record<string, unknown>) => unknown;

export class FakeProvider implements CapabilityProvider {
  readonly id: string;
  readonly contract: string;
  readonly version: string;
  handlers: Record<string, Handler>;
  readonly calls: { op: string; input: Record<string, unknown> }[] = [];

  constructor(id: string, contract: string, handlers: Record<string, Handler> = {}, version = '0.2.0') {
    this.id = id;
    this.contract = contract;
    this.version = version;
    this.handlers = handlers;
  }

  connect(): ProviderInstance {
    return {
      call: async (op, input) => {
        this.calls.push({ op, input: input as Record<string, unknown> });
        const h = this.handlers[op];
        if (h === undefined) throw new Error(`no handler for ${op}`);
        return h(input as Record<string, unknown>);
      },
      subscribe: () => () => {},
    };
  }
}

export const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

export interface TestHost {
  host: Host;
  clock: ManualClock;
}

export function makeHost(config: Partial<HostConfig> = {}): TestHost {
  const clock = (config.clock as ManualClock | undefined) ?? new ManualClock('2026-03-02T09:00:00Z');
  const host = new Host({ registry: testRegistry(), approver: approveAll, random: new SeededRandom(7), storage: new MemoryStorage(), ...config, clock });
  return { host, clock };
}

export async function loadOk(host: Host, definition: unknown, principal: Principal = alice, instance?: string): Promise<App> {
  const r = await host.load(definition, { principal, ...(instance === undefined ? {} : { instance }) });
  if (!r.ok) throw new Error(`load failed: ${r.error.message}\n${JSON.stringify(r.diagnostics, null, 1)}`);
  await r.app.settled();
  return r.app;
}

/** Runs scheduled resolves only when the test flushes them. */
export class ManualScheduler {
  private queue: (() => void)[] = [];
  readonly schedule = (run: () => void): void => {
    this.queue.push(run);
  };
  get size(): number {
    return this.queue.length;
  }
  flush(): void {
    const q = this.queue;
    this.queue = [];
    for (const r of q) r();
  }
}

/** Loads a definition, opens its visual surface and starts a session. */
export async function open(definition: unknown, options: Partial<SessionOptions> = {}, config: Partial<HostConfig> = {}): Promise<{ app: App; host: Host; clock: ManualClock; session: LocalSession }> {
  const { host, clock } = makeHost(config);
  const app = await loadOk(host, definition);
  await app.open('visual');
  await app.settled();
  const session = createSession(app, options);
  await session.settled();
  return { app, host, clock, session };
}

/** The view at the top of the navigation stack, as shown. */
export function top(surface: ResolvedSurface): ShownView {
  const v = surface.views[surface.views.length - 1];
  if (v === undefined) throw new Error('no view is shown');
  return v;
}

/** The name of the view at the top of the stack, or null. */
export function viewName(surface: ResolvedSurface): string | null {
  return surface.views[surface.views.length - 1]?.view ?? null;
}

/** Every node of every shown view (or of one node), depth first, slots before children. */
export function nodes(view: ResolvedSurface | ShownView | ViewNode | null): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    out.push(n);
    for (const instances of Object.values(n.slots)) for (const i of instances) for (const c of i.nodes) visit(c);
    for (const c of n.children) visit(c);
  };
  if (view === null) return out;
  if ('revision' in view) {
    for (const v of view.views) if (v.root !== null) visit(v.root);
  } else if ('visit' in view) {
    if (view.root !== null) visit(view.root);
  } else visit(view);
  return out;
}

/** The first node whose author id, label or control name matches. */
export function find(view: ResolvedSurface | ShownView, match: string | ((n: ViewNode) => boolean)): ViewNode {
  const test = typeof match === 'function' ? match : (n: ViewNode) => n.id === match || n.accessibility.label === match;
  const found = nodes(view).find(test);
  if (found === undefined) throw new Error(`no node matches ${String(match)}`);
  return found;
}

export function findAll(view: ResolvedSurface | ShownView, test: (n: ViewNode) => boolean): ViewNode[] {
  return nodes(view).filter(test);
}

export function state(app: App): Record<string, unknown> {
  return app.snapshot().state;
}

export const code = (r: { ok: boolean; error?: { code: string } }): string => (r.ok ? 'ok' : r.error!.code);

/** Two connected transports that deliver each message on a later microtask, as a wire would. */
export function loopback(): { server: ViewTransport; client: ViewTransport; sent: { toClient: string[]; toServer: string[] } } {
  const handlers: [Set<(t: string) => void>, Set<(t: string) => void>] = [new Set(), new Set()];
  const sent = { toClient: [] as string[], toServer: [] as string[] };
  const end = (me: 0 | 1): ViewTransport => ({
    send: (text) => {
      (me === 0 ? sent.toClient : sent.toServer).push(text);
      queueMicrotask(() => {
        for (const h of [...handlers[me === 0 ? 1 : 0]]) h(text);
      });
    },
    listen: (h) => {
      handlers[me].add(h);
      return () => handlers[me].delete(h);
    },
  });
  return { server: end(0), client: end(1), sent };
}

/** Lets queued messages and promise callbacks run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
}
