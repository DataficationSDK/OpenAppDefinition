/**
 * The kernel of one running app instance for one session: the tree of app
 * nodes (root and parts), the serial queue, units of work and their rule
 * cascades, persistence, sourced entries, timers and lifecycle.
 *
 * Execution model. All work on an instance goes through one serial queue.
 * Each queued item is a unit: an action invocation, a visual handler, a
 * binding write, a timer, a capability event, a source result or a change
 * from another session. A unit runs its body in a transaction layer over a
 * cascade layer. When the body succeeds, the transaction is committed into
 * the cascade: part inputs are re-driven, flow bookkeeping is updated, the
 * changes are computed and the rules they trigger are queued in the cascade.
 * Each triggered rule then runs as its own transaction and commits into the
 * same cascade, one level deeper. When no rule is left, the cascade is
 * flushed: persisted entries are saved (applying their conflict policy),
 * committed state is replaced, subscribers and event listeners are told,
 * and timers and sources are brought up to date. A cascade deeper than 16
 * levels, or a rejected save, discards the whole cascade, so the unit that
 * started it fails and none of its writes remain.
 */
import { setPath } from '@openappdefinition/expr';
import type { AppRef, AuditLog, GrantStore, Principal } from '@openappdefinition/grants';
import type { Auditor } from './audit.ts';
import type { Clock } from './clock.ts';
import { exprDeps, valueDeps } from './compile.ts';
import type { Dep, FlowModel, RuleModel } from './compile.ts';
import { resolveConflict } from './conflict.ts';
import { toAppError } from './errors.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import { typeProblem } from './fields.ts';
import { afterElapsed, instanceKey } from './flows.ts';
import { Gate } from './gate.ts';
import type { AppNode } from './node.ts';
import type { RandomSource } from './random.ts';
import { buildScope, capabilitiesRoot, evalExpr, evalGuard, evalValue, principalJson } from './scope.ts';
import { Layer, View, changedEntries } from './state.ts';
import type { FlowMeta, RaisedEvent, SourceStatus, StateNode } from './state.ts';
import { execSteps, recordable } from './steps.ts';
import type { Runtime, UnitState, Frame, Caller } from './steps.ts';
import type { StateStorage, StorageKey, StoredRecord } from './storage.ts';
import { addDuration, dateIn } from './time.ts';
import { Timers } from './timers.ts';
import type { CodeRunner, EnvConfig, FileRefPolicy, HostReferenceContext, Surface } from './types.ts';
import type { TypeRef } from '@openappdefinition/core';
import { deepEqual, deepFreeze, define, getAt, hasOwn, isObject, messageOf, own } from './util.ts';
import { SerialQueue } from './queue.ts';

export const MAX_CASCADE = 16;
const MAX_DIAGNOSTICS = 500;

export interface KernelOptions {
  app: AppRef;
  root: AppNode;
  principal: Principal;
  clock: Clock;
  random: RandomSource;
  grants: GrantStore;
  auditLog: AuditLog;
  auditor: Auditor;
  storage: StateStorage;
  codeRunner: CodeRunner | undefined;
  env: EnvConfig;
  device: string;
  timeoutMs: number;
  minIntervalMs: number;
  maxSteps: number;
  confirmTimeoutMs: number;
  isHostReference: (value: string, ctx: HostReferenceContext) => boolean;
  fileRefs?: FileRefPolicy | undefined;
  /** Told once when the kernel is disposed. */
  onDispose?: (kernel: Kernel) => void;
}

export type UnitOutcome = { ok: true; output?: unknown } | { ok: false; error: AppError };

interface Triggered {
  node: AppNode;
  rule: RuleModel;
  event: unknown;
  hasEvent: boolean;
  depth: number;
  cause: string;
  trigger: string;
  /** The event payload may carry a sensitive value. */
  tainted?: boolean;
}

/** One unit's cascade: the layer every transaction of the unit commits into. */
export class Cascade {
  readonly layer = new Layer();
  readonly view: View;
  readonly env: Record<string, unknown>;
  readonly pending: Triggered[] = [];
  readonly commits: Map<AppNode, string[]>[] = [];
  readonly events: RaisedEvent[] = [];
  /** `path|entry` of values that came from storage and must not be saved back. */
  readonly synced = new Set<string>();
  /** Sourced entries to refresh after the flush, with the record that caused it. */
  readonly refresh = new Map<string, { node: AppNode; name: string; cause: string }>();
  readonly unit: UnitState = { steps: 0, confirmed: new Set(), navigations: null };
  overflow = false;
  /** Becomes-trigger memory before the cascade, to restore if it is discarded. */
  memoryBackup: Map<AppNode, Map<string, boolean>>;

  constructor(view: View, env: Record<string, unknown>, memory: Map<AppNode, Map<string, boolean>>) {
    this.view = view;
    this.env = env;
    this.memoryBackup = new Map([...memory].map(([n, m]) => [n, new Map(m)]));
  }
}

/** A pending or running read of a sourced entry. */
interface RefreshState {
  /** Another read is wanted after this one. */
  again: boolean;
  /** The read has evaluated its input; later requests need a read of their own. */
  started: boolean;
  cause: string;
}

function pathKey(node: AppNode, name: string): string {
  return `${node.path.join('.')}|${name}`;
}

export class Kernel implements Runtime {
  readonly app: AppRef;
  readonly root: AppNode;
  readonly nodes: AppNode[];
  readonly principal: Principal;
  readonly user: Record<string, unknown>;
  readonly appPrincipal: Principal;
  readonly appUser: Record<string, unknown>;
  readonly clock: Clock;
  readonly random: RandomSource;
  readonly grants: GrantStore;
  readonly auditLog: AuditLog;
  readonly auditor: Auditor;
  readonly storage: StateStorage;
  readonly codeRunner: CodeRunner | undefined;
  readonly timeoutMs: number;
  readonly maxSteps: number;
  readonly confirmTimeoutMs: number;
  readonly gate: Gate;
  readonly queue = new SerialQueue();
  readonly timers: Timers;
  readonly open = new Set<Surface>();
  readonly isHostReference: (value: string, ctx: HostReferenceContext) => boolean;
  readonly fileRefs: FileRefPolicy | undefined;
  private readonly onDispose: ((kernel: Kernel) => void) | undefined;
  env: Record<string, unknown>;
  private readonly envConfig: EnvConfig;
  private readonly device: string;
  private readonly diags: RuntimeDiagnostic[] = [];
  private readonly memory = new Map<AppNode, Map<string, boolean>>();
  private readonly caps = new Map<AppNode, Record<string, unknown>>();
  private readonly changeListeners = new Map<AppNode, Set<(c: { changed: string[] }) => void>>();
  private readonly eventListeners = new Map<AppNode, Set<(e: { name: string; payload: unknown }) => void>>();
  private readonly unsubscribe: (() => void)[] = [];
  private readonly refreshing = new Map<string, RefreshState>();
  /** The input of the latest read of each sourced entry (`path|entry`). */
  private readonly lastInput = new Map<string, unknown>();
  /** The environment derived values were last computed with. */
  private envSeen: Record<string, unknown>;
  private readonly snapshots = new Map<AppNode, { gen: number; snap: Record<string, unknown> }>();
  private snapshotGen = 0;
  disposed = false;
  loadRecord = '';

  constructor(o: KernelOptions) {
    this.app = o.app;
    this.root = o.root;
    this.nodes = o.root.all();
    this.principal = o.principal;
    this.user = principalJson(o.principal);
    this.appPrincipal = { id: o.app.instance, kind: 'app', name: o.root.model.definition.meta?.name ?? o.app.id, roles: [], onBehalfOf: o.principal };
    this.appUser = principalJson(this.appPrincipal);
    this.clock = o.clock;
    this.random = o.random;
    this.grants = o.grants;
    this.auditLog = o.auditLog;
    this.auditor = o.auditor;
    this.storage = o.storage;
    this.codeRunner = o.codeRunner;
    this.timeoutMs = o.timeoutMs;
    this.maxSteps = o.maxSteps;
    this.confirmTimeoutMs = o.confirmTimeoutMs;
    // A copy, so a change of the environment for this host never touches the host's configuration object.
    this.envConfig = { ...o.env };
    this.device = o.device;
    this.isHostReference = o.isHostReference;
    this.fileRefs = o.fileRefs;
    this.onDispose = o.onDispose;
    this.env = this.makeEnv();
    this.envSeen = this.env;
    this.gate = new Gate(this);
    this.timers = new Timers(o.clock, () => this.isActive(), o.minIntervalMs);
    for (const n of this.nodes) this.memory.set(n, new Map());
  }

  // Runtime services used by steps, flows and the gate

  anySurfaceOpen(): boolean {
    return this.open.size > 0;
  }

  capabilities(node: AppNode): Record<string, unknown> {
    let c = this.caps.get(node);
    if (c === undefined) {
      c = capabilitiesRoot(node);
      this.caps.set(node, c);
    }
    return c;
  }

  diag(node: AppNode | undefined, message: string, code = 'action.failed', pointer?: string): void {
    const d: RuntimeDiagnostic = { code, message, at: this.clock.now() };
    if (node !== undefined && node.path.length > 0) d.part = [...node.path];
    if (pointer !== undefined) d.pointer = pointer;
    this.diags.push(d);
    if (this.diags.length > MAX_DIAGNOSTICS) this.diags.splice(0, this.diags.length - MAX_DIAGNOSTICS);
  }

  diagnostics(): RuntimeDiagnostic[] {
    return this.diags.map((d) => ({ ...d }));
  }

  private readonly taintCache = new Map<AppNode, { exprs: Map<string, boolean>; strings: Map<string, boolean>; objects: WeakMap<object, boolean> }>();

  /**
   * Whether a dynamic value (or an expression) may read a sensitive value of
   * the node: a sensitive entry, a derived entry computed from one, the whole
   * state, or the exported state of a part that exports one. Conservative.
   */
  taints(node: AppNode, value: unknown, expression = false): boolean {
    if (value === undefined || value === null) return false;
    const closure = node.model.sensitiveClosure;
    const partsSensitive = [...node.children.values()].some((c) => c.model.exportedState.some((e) => c.model.sensitiveClosure.has(e)));
    if (closure.size === 0 && !partsSensitive) return false;
    let cache = this.taintCache.get(node);
    if (cache === undefined) {
      cache = { exprs: new Map(), strings: new Map(), objects: new WeakMap() };
      this.taintCache.set(node, cache);
    }
    // Objects are remembered weakly so values a caller builds on the fly are not kept alive.
    const obj = !expression && typeof value === 'object' ? (value as object) : undefined;
    const map = expression ? cache.exprs : cache.strings;
    const key = String(value);
    const hit = obj !== undefined ? cache.objects.get(obj) : map.get(key);
    if (hit !== undefined) return hit;
    const deps = expression ? exprDeps(String(value), node.model.compiler) : valueDeps(value, node.model.compiler);
    const result =
      (deps.has('state.*') && closure.size > 0) ||
      [...deps].some((d) => d.startsWith('state.') && closure.has(d.slice(6))) ||
      (deps.has('parts') && partsSensitive);
    if (obj !== undefined) cache.objects.set(obj, result);
    else {
      if (map.size > 10_000) map.clear();
      map.set(key, result);
    }
    return result;
  }

  /**
   * What the principal's valid access grants cover, by the grant store's one
   * definition (validity, chains and the `onBehalfOf` rule included). Rates
   * are not consulted.
   */
  access(principal: Principal): { actions: string[] | '*'; resources: string[] | '*' } {
    try {
      const a = this.grants.effectiveAccess(this.app, principal);
      const list = (v: unknown): string[] | '*' => (v === '*' ? '*' : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
      return { actions: list(own(a, 'actions')), resources: list(own(a, 'resources')) };
    } catch {
      return { actions: [], resources: [] };
    }
  }

  /** Whether the principal holds some valid access to the app, or with `full` access to every action and resource. */
  holdsAccess(principal: Principal, full: boolean): boolean {
    const a = this.access(principal);
    if (full) return a.actions === '*' && a.resources === '*';
    return a.actions === '*' || a.actions.length > 0 || a.resources === '*' || a.resources.length > 0;
  }

  /** Whether the principal's valid access covers an action or a resource. */
  accessCovers(principal: Principal, what: 'action' | 'resource', name: string): boolean {
    const a = this.access(principal);
    const list = what === 'action' ? a.actions : a.resources;
    return list === '*' || list.includes(name);
  }

  makeEnv(surface: Surface | null = null): Record<string, unknown> {
    const now = this.clock.now();
    const tz = this.envConfig.timezone ?? 'UTC';
    return deepFreeze({
      now,
      today: dateIn(now, tz),
      timezone: tz,
      locale: this.envConfig.locale ?? 'en-US',
      currency: this.envConfig.currency === undefined ? null : this.envConfig.currency,
      online: this.envConfig.online ?? true,
      surface,
      host: this.envConfig.host ?? { name: 'oad-reference-runtime', version: '0.1.0' },
    });
  }

  /** Computes a derived entry; a failure or a value of the wrong type yields null and a diagnostic. */
  readonly derive = (sn: StateNode, name: string, view: View, state: Record<string, unknown>): unknown => {
    const node = sn as AppNode;
    const entry = node.model.entries.get(name);
    if (entry?.derive === undefined) return null;
    const scope = buildScope(view, node, { env: this.env, user: this.user, state }, this.capabilities(node));
    try {
      const v = evalExpr(node, entry.derive, scope);
      const problem = typeProblem(node.model.linked, entry.type, v);
      if (problem !== undefined) {
        this.diag(node, `derived state.${name} does not match its type (${problem}); it is null`, 'state.invalidValue', `/state/${name}/derive`);
        return null;
      }
      return v;
    } catch (e) {
      this.diag(node, `derived state.${name} failed: ${messageOf(e)}`, 'expression.error', `/state/${name}/derive`);
      return null;
    }
  };

  view(layers: Layer[] = []): View {
    return new View(layers, this.derive);
  }

  baseScope(view: View, node: AppNode, extra: Record<string, unknown> = {}): Record<string, unknown> {
    const s = buildScope(view, node, { env: this.env, user: this.user }, this.capabilities(node));
    for (const k of Object.keys(extra)) define(s, k, extra[k]);
    return s;
  }

  /** Whether a person has a surface open (visual or voice). An agent's connection is not a person. */
  personSurfaceOpen(): boolean {
    return this.open.has('visual') || this.open.has('voice');
  }

  /**
   * Whether timed work (`every` rules, flow `after` timers, timed source
   * refreshes) may run: a person has a surface open, or the app holds a
   * valid grant on a capability with the `background` trait. An open agent
   * surface alone does not count; an agent's own calls run regardless.
   */
  isActive(): boolean {
    if (this.personSurfaceOpen()) return true;
    for (const node of this.nodes) {
      for (const b of node.bindings.values()) {
        if (!b.available || !b.traits.includes('background')) continue;
        try {
          if (this.grants.list({ kind: 'capability', app: this.app, capability: b.alias, part: node.path, valid: true }).some((g) => g.contract === b.contractId)) return true;
        } catch {
          // A failing store counts as no grant.
        }
      }
    }
    return false;
  }

  // Storage

  storageKey(node: AppNode, entry: string, scope: 'device' | 'user' | 'shared'): StorageKey {
    const owner = scope === 'user' ? this.principal.id : scope === 'device' ? this.device : '';
    return { app: this.app.id, instance: this.app.instance, scope, owner, entry: node.storageEntry(entry) };
  }

  /** The storage scope of a flow's bookkeeping, or undefined when it lives only in the session. */
  flowScope(node: AppNode, flow: FlowModel): 'device' | 'user' | 'shared' | undefined {
    if (flow.collection === undefined) return 'shared';
    const s = node.model.entries.get(flow.collection.entry)?.scope;
    return s === 'session' || s === undefined ? undefined : s;
  }

  async load(key: StorageKey): Promise<StoredRecord | undefined> {
    try {
      const r = await this.storage.load(key);
      return isObject(r) && typeof r.version === 'string' ? r : undefined;
    } catch (e) {
      this.diag(undefined, `storage could not be read (${key.entry}): ${messageOf(e)}`, 'action.failed');
      return undefined;
    }
  }

  // Units

  /** Queues a unit: `body` runs inside a fresh cascade, then rules, then the flush. */
  serial(body: (c: Cascade) => Promise<UnitOutcome>, origin?: () => string): Promise<UnitOutcome> {
    return this.queue.run(() => this.cascade(body, origin));
  }

  async cascade(body: (c: Cascade) => Promise<UnitOutcome>, origin?: () => string): Promise<UnitOutcome> {
    if (this.disposed) return { ok: false, error: { code: 'action.failed', message: 'the app has been disposed' } };
    this.env = this.makeEnv();
    const c = new Cascade(this.view([]), this.env, this.memory);
    c.view.layers.push(c.layer);
    let out: UnitOutcome;
    try {
      out = await body(c);
    } catch (e) {
      out = { ok: false, error: toAppError(e) };
    }
    try {
      await this.drain(c);
    } catch (e) {
      this.diag(undefined, `rules failed unexpectedly: ${messageOf(e)}`);
    }
    if (c.overflow) {
      this.restoreMemory(c);
      const error = { code: 'rule.cascade', message: `rules triggered each other more than ${MAX_CASCADE} levels deep; every write of this work was discarded` };
      this.auditor.record({ kind: 'state', principal: this.appPrincipal, cause: origin?.() ?? '', data: { discarded: true }, error });
      return { ok: false, error };
    }
    const flushed = await this.flush(c);
    if (!flushed.ok) {
      this.restoreMemory(c);
      this.auditor.record({ kind: 'state', principal: this.appPrincipal, cause: origin?.() ?? '', data: { discarded: true }, error: flushed.error });
      return { ok: false, error: flushed.error };
    }
    return out;
  }

  private restoreMemory(c: Cascade): void {
    for (const [n, m] of c.memoryBackup) this.memory.set(n, new Map(m));
  }

  /** A frame for steps the app runs on its own (rules, timers), acting for the session user. */
  appFrame(c: Cascade, node: AppNode, view: View, cause: string, roots: Frame['roots']): Frame {
    return {
      rt: this,
      node,
      view,
      env: c.env,
      principal: this.appPrincipal,
      user: this.appUser,
      caller: null,
      surface: null,
      roots,
      locals: {},
      cause,
      unit: c.unit,
      taint: { on: false },
      handler: false,
    };
  }

  /** A frame for an external caller. */
  callerFrame(c: Cascade, node: AppNode, view: View, cause: string, caller: Caller, roots: Frame['roots'], handler: boolean): Frame {
    return {
      rt: this,
      node,
      view,
      env: { ...c.env, surface: caller.surface },
      principal: caller.principal,
      user: principalJson(caller.principal),
      caller,
      surface: caller.surface,
      roots,
      locals: {},
      cause,
      unit: c.unit,
      taint: { on: false },
      handler,
    };
  }

  // Commit

  /**
   * Commits a transaction layer into the cascade, then works out what changed
   * and queues the rules it triggers one level deeper. Returns the id of the
   * record of the commit (or `cause` when nothing changed).
   */
  commit(c: Cascade, txn: Layer, depth: number, cause: string, opts: { fireRules?: boolean; before?: Map<AppNode, Readonly<Record<string, unknown>>>; quiet?: boolean } = {}): string {
    const fire = opts.fireRules !== false;
    const before = new Map<AppNode, { state: Readonly<Record<string, unknown>>; flows: Readonly<Record<string, string>>; sources: Readonly<Record<string, SourceStatus>> }>();
    for (const n of this.nodes) before.set(n, { state: opts.before?.get(n) ?? c.view.state(n), flows: c.view.flows(n), sources: c.view.sources(n) });
    const events = [...txn.events];
    const writers = new Map<AppNode, Map<string, string>>();
    for (const [n, m] of txn.writers) writers.set(n as AppNode, new Map(m));
    txn.mergeInto(c.layer);
    c.view.touch();
    this.normalize(c);

    const changedByNode = new Map<AppNode, string[]>();
    const entryChanges = new Map<AppNode, string[]>();
    for (const n of this.nodes) {
      const b = before.get(n)!;
      const after = c.view.state(n);
      const names = changedEntries(b.state, after);
      entryChanges.set(n, names);
      const keys = names.map((x) => `state.${x}`);
      const flowsAfter = c.view.flows(n);
      for (const k of new Set([...Object.keys(b.flows), ...Object.keys(flowsAfter)])) if (own(b.flows, k) !== own(flowsAfter, k)) keys.push(`flows.${k}`);
      const srcAfter = c.view.sources(n);
      for (const k of Object.keys(srcAfter)) if (!deepEqual(own(b.sources, k), own(srcAfter, k))) keys.push(`sources.${k}`);
      if (keys.length > 0) changedByNode.set(n, keys);
    }
    for (const n of this.nodes) {
      if (n.parent === undefined) continue;
      const names = entryChanges.get(n) ?? [];
      if (names.some((x) => n.model.exportedState.includes(x))) {
        const list = changedByNode.get(n.parent) ?? [];
        list.push(`parts.${n.name}`);
        changedByNode.set(n.parent, list);
      }
    }
    let record = cause;
    /** The record of the change of each `path|key`, for rules and reads it triggers. */
    const recordOf = new Map<string, string>();
    if (changedByNode.size > 0 || events.length > 0) {
      if (opts.quiet !== true) {
        record = this.recordChanges(changedByNode, writers, events, cause, recordOf);
      }
      c.commits.push(changedByNode);
      c.events.push(...events);
    }
    const causeOf = (n: AppNode, key: string): string => recordOf.get(`${n.path.join('.')}|${key}`) ?? record;

    for (const n of this.nodes) {
      const keys = changedByNode.get(n);
      const mem = this.memory.get(n)!;
      for (const r of n.model.rules) {
        if (r.kind === 'becomes' && r.becomes !== undefined && (keys !== undefined || opts.before !== undefined)) {
          const now = evalGuard(n, r.becomes, this.baseScope(c.view, n), (m) => this.diag(n, m, 'expression.error', `/rules/${r.name}/when/becomes`));
          const prev = mem.get(r.name) === true;
          mem.set(r.name, now);
          if (fire && now && !prev) c.pending.push({ node: n, rule: r, event: null, hasEvent: false, depth: depth + 1, cause: record, trigger: 'becomes' });
        }
        if (fire && r.kind === 'changes' && r.changes !== undefined && keys !== undefined) {
          const entry = r.changes[1];
          if (entry === undefined || !(entryChanges.get(n) ?? []).includes(entry)) continue;
          const rest = r.changes.slice(2);
          const prev = getAt(own(before.get(n)!.state, entry), rest) ?? null;
          const cur = getAt(own(c.view.state(n), entry), rest) ?? null;
          if (!deepEqual(prev, cur)) {
            c.pending.push({ node: n, rule: r, event: { previous: prev, current: cur }, hasEvent: true, depth: depth + 1, cause: causeOf(n, `state.${entry}`), trigger: 'changes', tainted: n.model.sensitiveClosure.has(entry) });
          }
        }
      }
      if (keys !== undefined) {
        const deps = new Set<Dep>(keys.map((k) => (k.startsWith('state.') ? k : k.split('.')[0]!)));
        for (const e of n.model.entries.values()) {
          if (e.source === undefined || !e.source.onChange) continue;
          const hit = [...e.source.deps].find((d) => deps.has(d) || (d === 'state.*' && keys.some((k) => k.startsWith('state.'))));
          if (hit !== undefined) {
            c.refresh.set(pathKey(n, e.name), { node: n, name: e.name, cause: hit.startsWith('state.') && hit !== 'state.*' ? causeOf(n, hit) : record });
          }
        }
      }
    }
    if (fire) for (const ev of events) this.route(c, ev.node as AppNode, ev.name, ev.payload, depth + 1, record, ev.tainted === true);
    return record;
  }

  /**
   * Writes the state records of one commit. A change names as its cause the
   * record of the work whose step wrote it (a nested action, a part's
   * action, a flow transition), so a commit that holds writes of several
   * such works gives one record per work. Keys no step wrote (derived
   * values, part exports, flow bookkeeping, source status) and the events
   * raised go in the main record: the record of the only writer when there
   * is one, otherwise the record of the unit's own work (`cause`). Returns
   * the main record's id and fills `recordOf` with each key's record.
   */
  private recordChanges(changedByNode: Map<AppNode, string[]>, writers: Map<AppNode, Map<string, string>>, events: RaisedEvent[], cause: string, recordOf: Map<string, string>): string {
    const writerOf = (n: AppNode, key: string): string | undefined => writers.get(n)?.get(key);
    const distinct = new Set<string>();
    for (const [n, keys] of changedByNode) for (const k of keys) {
      const w = writerOf(n, k);
      if (w !== undefined) distinct.add(w);
    }
    const main = distinct.size === 1 ? [...distinct][0]! : cause;
    const groups = new Map<string, Map<AppNode, string[]>>([[main, new Map()]]);
    for (const [n, keys] of changedByNode) {
      for (const k of keys) {
        const w = writerOf(n, k) ?? main;
        let g = groups.get(w);
        if (g === undefined) {
          g = new Map();
          groups.set(w, g);
        }
        const list = g.get(n) ?? [];
        list.push(k);
        g.set(n, list);
      }
    }
    const eventNames = events.map((e) => ((e.node as AppNode).path.length === 0 ? e.name : `${(e.node as AppNode).path.join('.')}:${e.name}`));
    let mainRecord: string | undefined;
    for (const [writer, g] of groups) {
      const isMain = writer === main;
      if (g.size === 0 && !(isMain && events.length > 0)) continue;
      const changes: Record<string, unknown> = {};
      for (const [n, keys] of g) define(changes, n.path.join('.'), keys);
      const id = this.auditor.record({ kind: 'state', principal: this.appPrincipal, cause: writer, data: { changes, events: isMain ? eventNames : [] } }) || writer;
      for (const [n, keys] of g) for (const k of keys) recordOf.set(`${n.path.join('.')}|${k}`, id);
      if (isMain || mainRecord === undefined) mainRecord = id;
    }
    return mainRecord ?? cause;
  }

  /** Queues the rules an app event triggers: the node's own, and the parent's for an exported event. */
  route(c: Cascade, node: AppNode, name: string, payload: unknown, depth: number, cause: string, tainted = false): void {
    for (const r of node.model.eventRules.get(name) ?? []) c.pending.push({ node, rule: r, event: payload, hasEvent: true, depth, cause, trigger: name, tainted });
    if (node.parent !== undefined && node.model.exportedEvents.has(name)) {
      const qualified = `${node.name}.${name}`;
      for (const r of node.parent.model.eventRules.get(qualified) ?? []) c.pending.push({ node: node.parent, rule: r, event: payload, hasEvent: true, depth, cause, trigger: qualified, tainted });
    }
  }

  /** Re-drives part inputs and keeps collection flow bookkeeping in step with the collections. */
  private normalize(c: Cascade): void {
    for (const node of this.nodes) {
      for (const child of node.children.values()) this.drive(c.view, node, child);
    }
    for (const node of this.nodes) {
      for (const flow of node.model.flows.values()) {
        if (flow.collection !== undefined) this.reconcileFlow(c.view, node, flow, String(c.env['now']));
      }
    }
  }

  /** Writes a part's driven inputs from the parent's `with`. */
  drive(view: View, parent: AppNode, child: AppNode): void {
    const withs = child.part?.with;
    if (!isObject(withs)) return;
    let scope: Record<string, unknown> | undefined;
    for (const [input, expr] of Object.entries(withs)) {
      const path = child.model.inputs.get(input);
      if (path === undefined || path.length === 0) continue;
      scope ??= this.baseScope(view, parent);
      let v: unknown;
      try {
        v = evalValue(parent, expr, scope);
      } catch (e) {
        this.diag(parent, `the input ${input} of part ${child.name} could not be evaluated: ${messageOf(e)}`, 'expression.error', `/parts/${child.name}/with/${input}`);
        continue;
      }
      const entry = path[0]!;
      const raw = view.raw(child, entry);
      const current = path.length === 1 ? raw : getAt(raw, path.slice(1));
      if (deepEqual(current ?? null, v)) continue;
      let next: unknown;
      try {
        next = path.length === 1 ? v : setPath(raw, path.slice(1), v);
      } catch (e) {
        this.diag(parent, `the input ${input} of part ${child.name} cannot be written: ${messageOf(e)}`, 'state.invalidValue');
        continue;
      }
      const model = child.model.entries.get(entry);
      const problem = model === undefined ? 'no such entry' : typeProblem(child.model.linked, model.type, next);
      if (problem !== undefined) {
        this.diag(parent, `the input ${input} of part ${child.name} does not match its type (${problem})`, 'state.invalidValue', `/parts/${child.name}/with/${input}`);
        continue;
      }
      view.write(child, entry, next);
    }
  }

  /** Fills the state field of new elements and records when each element entered its state. */
  reconcileFlow(view: View, node: AppNode, flow: FlowModel, now: string): void {
    const col = flow.collection!;
    const entryValue = view.state(node)[col.entry];
    const list = col.path.length === 0 ? entryValue : getAt(entryValue, col.path);
    if (!Array.isArray(list)) return;
    const metas = view.flowMetaAll(node, flow.name);
    const seen = new Set<string>();
    let fill = false;
    for (const el of list) {
      if (!isObject(el)) continue;
      const k = instanceKey(own(el, col.key) ?? null);
      seen.add(k);
      const raw = own(el, col.field);
      if (!hasOwn(el, col.field)) fill = true;
      const st = typeof raw === 'string' ? raw : flow.initial;
      const m = own(metas, k) as FlowMeta | undefined;
      if (m === undefined || m.state !== st) view.setFlowMeta(node, flow.name, k, { state: st, enteredAt: now });
    }
    for (const k of Object.keys(metas)) if (!seen.has(k)) view.setFlowMeta(node, flow.name, k, null);
    if (!fill) return;
    const filled = list.map((el) => {
      if (!isObject(el) || hasOwn(el, col.field)) return el;
      const copy: Record<string, unknown> = {};
      for (const key of Object.keys(el)) define(copy, key, el[key]);
      define(copy, col.field, flow.initial);
      return copy;
    });
    let next: unknown;
    try {
      next = col.path.length === 0 ? filled : setPath(view.raw(node, col.entry), col.path, filled);
    } catch {
      return;
    }
    const model = node.model.entries.get(col.entry);
    if (model !== undefined && typeProblem(node.model.linked, model.type, next) === undefined) view.write(node, col.entry, next);
  }

  // Rules

  private async drain(c: Cascade): Promise<void> {
    while (c.pending.length > 0) {
      const t = c.pending.shift()!;
      await this.runRule(c, t);
      if (c.overflow) {
        c.pending.length = 0;
        return;
      }
    }
  }

  private async runRule(c: Cascade, t: Triggered): Promise<void> {
    const { node, rule } = t;
    const roots: Frame['roots'] = t.hasEvent ? { event: t.event } : { event: null };
    if (typeof rule.rule.if === 'string') {
      const scope = this.baseScope(c.view, node, { event: roots.event ?? null });
      const ok = evalGuard(node, rule.rule.if, scope, (m) => this.diag(node, m, 'expression.error', `/rules/${rule.name}/if`));
      if (!ok) return;
    }
    // A rule whose guard holds at a depth past the bound would extend the cascade too far.
    if (t.depth > MAX_CASCADE) {
      c.overflow = true;
      return;
    }
    const fired = this.auditor.record({
      kind: 'rule',
      principal: this.appPrincipal,
      cause: t.cause,
      data: { rule: rule.name, part: node.path, trigger: t.trigger, depth: t.depth, phase: 'fire' },
    });
    const txn = new Layer();
    const view = this.view([c.layer, txn]);
    const frame = this.appFrame(c, node, view, fired, roots);
    frame.taint.on = t.tainted === true || (typeof rule.rule.if === 'string' && this.taints(node, rule.rule.if, true));
    try {
      await execSteps(frame, rule.rule.do);
      while (view.layers.length > 2) view.pop();
      this.commit(c, txn, t.depth, fired);
      this.auditor.record({ kind: 'rule', principal: this.appPrincipal, cause: fired, data: { rule: rule.name, part: node.path, phase: 'result' } });
    } catch (e) {
      const error = toAppError(e);
      this.diag(node, `rule ${rule.name} failed: ${error.code}: ${error.message}`, error.code, `/rules/${rule.name}`);
      this.auditor.record({ kind: 'rule', principal: this.appPrincipal, cause: fired, data: { rule: rule.name, part: node.path, phase: 'result' }, error: recordable(error, frame.taint) });
    }
  }

  /** Queues every rule of a kind across the tree, as a unit of its own. */
  fireLifecycle(kind: 'install' | 'open' | 'close', cause: string): Promise<UnitOutcome> {
    return this.serial(async (c) => {
      for (const node of this.nodes) {
        for (const r of node.model.rules) {
          if (r.kind === 'lifecycle' && r.lifecycle === kind) c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause, trigger: `lifecycle:${kind}` });
        }
      }
      return { ok: true };
    });
  }

  /** Fires, once, every `becomes` rule marked `initial` whose condition holds at load. */
  fireInitialBecomes(cause: string): Promise<UnitOutcome> {
    return this.serial(async (c) => {
      for (const node of this.nodes) {
        const mem = this.memory.get(node)!;
        for (const r of node.model.rules) {
          if (r.kind === 'becomes' && r.initial && mem.get(r.name) === true) {
            c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause, trigger: 'becomes' });
          }
        }
      }
      return { ok: true };
    });
  }

  // Flush

  private async flush(c: Cascade): Promise<UnitOutcome> {
    const saved: { node: AppNode; name: string; key: StorageKey; previousVersion: string | null; previous: unknown }[] = [];
    const ordered: { node: AppNode; name: string; value: unknown }[] = [];
    for (const [sn, delta] of c.layer.deltas) {
      const node = sn as AppNode;
      for (const [name, value] of delta.values) {
        const e = node.model.entries.get(name);
        if (e === undefined || e.kind !== 'stored' || e.scope === 'session' || c.synced.has(pathKey(node, name))) continue;
        ordered.push({ node, name, value });
      }
    }
    // Entries that may be rejected are saved first, so a rejection leaves nothing else saved.
    ordered.sort((a, b) => Number(b.node.model.entries.get(b.name)!.conflict === 'reject') - Number(a.node.model.entries.get(a.name)!.conflict === 'reject'));
    for (const w of ordered) {
      const e = w.node.model.entries.get(w.name)!;
      const key = this.storageKey(w.node, w.name, e.scope as 'device' | 'user' | 'shared');
      const previousVersion = w.node.versions.get(w.name) ?? null;
      const previous = w.node.bases.get(w.name) ?? null;
      const r = await this.persist(w.node, w.name, key, w.value);
      if (!r.ok) {
        for (const s of saved.reverse()) {
          try {
            const back = await this.storage.save(s.key, s.previous, s.node.versions.get(s.name) ?? null);
            if (back.ok) {
              s.node.versions.set(s.name, back.version);
              s.node.bases.set(s.name, s.previous);
            }
          } catch {
            // Best effort: the entry keeps the newer value in storage.
          }
        }
        return r;
      }
      saved.push({ node: w.node, name: w.name, key, previousVersion, previous });
      if (!deepEqual(r.value, w.value)) {
        c.layer.delta(w.node).values.set(w.name, deepFreeze(r.value));
        c.view.touch();
      }
    }
    await this.persistFlows(c);
    // Compute every node's new state before replacing any committed state.
    const next = new Map<AppNode, AppNode['committed']>();
    for (const n of this.nodes) {
      if (!this.touched(c, n)) continue;
      const flowMeta: Record<string, Record<string, FlowMeta>> = {};
      for (const k of Object.keys(n.committed.flowMeta)) define(flowMeta, k, n.committed.flowMeta[k]);
      for (const f of n.model.flows.keys()) define(flowMeta, f, Object.freeze(c.view.flowMetaAll(n, f)));
      next.set(n, { values: c.view.state(n), flows: c.view.flows(n), flowMeta: Object.freeze(flowMeta), sources: c.view.sources(n) });
    }
    for (const [n, v] of next) n.committed = v;
    if (next.size > 0) this.snapshotGen++;
    this.notify(c);
    this.syncFlowTimers();
    for (const r of c.refresh.values()) this.requestRefresh(r.node, r.name, r.cause);
    return { ok: true };
  }

  private touched(c: Cascade, n: AppNode): boolean {
    if (c.layer.deltas.has(n)) return true;
    for (const child of n.children.values()) if (this.touched(c, child)) return true;
    return false;
  }

  private async persist(node: AppNode, name: string, key: StorageKey, value: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: AppError }> {
    const e = node.model.entries.get(name)!;
    let expected = node.versions.get(name) ?? null;
    let candidate = value;
    for (let attempt = 0; attempt < 8; attempt++) {
      let r;
      try {
        r = await this.storage.save(key, candidate, expected);
      } catch (err) {
        return { ok: false, error: { code: 'action.failed', message: `state.${name} could not be saved: ${messageOf(err)}` } };
      }
      if (isObject(r) && r.ok === true && typeof r.version === 'string') {
        node.versions.set(name, r.version);
        node.bases.set(name, candidate);
        return { ok: true, value: candidate };
      }
      const current = isObject(r) ? (r as { current?: StoredRecord }).current : undefined;
      const policy = e.scope === 'device' ? 'lastWrite' : e.conflict;
      const outcome = resolveConflict({ policy, base: node.bases.get(name) ?? null, ours: value, theirs: current?.value ?? null, ...(e.key === undefined ? {} : { key: e.key }) });
      if (!outcome.ok) return { ok: false, error: { code: 'state.conflict', message: `state.${name}: ${outcome.message}` } };
      if (typeProblem(node.model.linked, e.type, outcome.value) !== undefined) {
        return { ok: false, error: { code: 'state.conflict', message: `state.${name}: the merged value does not match the entry's type` } };
      }
      candidate = outcome.value;
      expected = current?.version ?? null;
    }
    return { ok: false, error: { code: 'state.conflict', message: `state.${name} kept changing while it was being saved` } };
  }

  private async persistFlows(c: Cascade): Promise<void> {
    for (const [sn, delta] of c.layer.deltas) {
      const node = sn as AppNode;
      const names = new Set([...delta.flows.keys(), ...delta.flowMeta.keys()]);
      for (const name of names) {
        const flow = node.model.flows.get(name);
        if (flow === undefined) continue;
        const scope = this.flowScope(node, flow);
        if (scope === undefined) continue;
        const record: Record<string, unknown> = { meta: c.view.flowMetaAll(node, name) };
        if (flow.collection === undefined) record['state'] = c.view.flowState(node, name) ?? flow.initial;
        const entry = `$flow.${name}`;
        // Saving what storage already holds would echo changes between sessions forever.
        if (deepEqual(stripClaim(node.bases.get(entry)), record)) continue;
        const key = this.storageKey(node, entry, scope);
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            const r = await this.storage.save(key, record, node.versions.get(entry) ?? null);
            if (r.ok) {
              node.versions.set(entry, r.version);
              node.bases.set(entry, record);
              break;
            }
            node.versions.set(entry, r.current?.version ?? null);
          } catch (e) {
            this.diag(node, `the state of flow ${name} could not be saved: ${messageOf(e)}`);
            break;
          }
        }
      }
    }
  }

  private notify(c: Cascade): void {
    for (const changes of c.commits) {
      for (const [node, keys] of changes) this.tell(node, keys);
    }
    // Every app event (emit, action:<name>, flow:<name>, and a part's exported events for its parent) is
    // told to listeners as rules saw it, only once the work that raised it is flushed.
    for (const ev of c.events) {
      const n = ev.node as AppNode;
      this.deliver(n, ev.name, ev.payload);
      if (n.parent !== undefined && n.model.exportedEvents.has(ev.name)) this.deliver(n.parent, `${n.name}.${ev.name}`, ev.payload);
    }
  }

  private deliver(node: AppNode, name: string, payload: unknown): void {
    for (const l of [...(this.eventListeners.get(node) ?? [])]) {
      try {
        l({ name, payload });
      } catch {
        // A listener that throws does not affect the app.
      }
    }
  }

  onChange(node: AppNode, listener: (c: { changed: string[] }) => void): () => void {
    let set = this.changeListeners.get(node);
    if (set === undefined) {
      set = new Set();
      this.changeListeners.set(node, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  onEvent(node: AppNode, listener: (e: { name: string; payload: unknown }) => void): () => void {
    let set = this.eventListeners.get(node);
    if (set === undefined) {
      set = new Set();
      this.eventListeners.set(node, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  // Sourced entries

  /**
   * Asks for a read of a sourced entry. At most one read per entry is in
   * flight. A request that arrives before the pending read has evaluated its
   * input is already answered by that read, which sees the same state, so it
   * is dropped: a schedule that fell due several times before its read could
   * start reads once. A request that arrives while the read is in flight
   * causes exactly one more read after it. `cause` is the record that led to
   * the request, or a function that writes one; it is called only when the
   * request leads to a read.
   */
  requestRefresh(node: AppNode, name: string, cause: string | (() => string)): void {
    if (this.disposed) return;
    const key = pathKey(node, name);
    const running = this.refreshing.get(key);
    if (running !== undefined) {
      if (!running.started) return;
      if (!running.again) {
        running.again = true;
        running.cause = typeof cause === 'function' ? cause() : cause;
      } else if (typeof cause === 'string') {
        running.cause = cause;
      }
      return;
    }
    const st: RefreshState = { again: false, started: false, cause: typeof cause === 'function' ? cause() : cause };
    this.refreshing.set(key, st);
    const work = (async () => {
      try {
        do {
          st.again = false;
          st.started = false;
          await this.refreshOnce(node, name, st);
        } while (st.again && !this.disposed);
      } catch (e) {
        this.diag(node, `refreshing state.${name} failed unexpectedly: ${messageOf(e)}`);
      } finally {
        this.refreshing.delete(key);
      }
    })();
    void this.queue.track(work);
  }

  private async refreshOnce(node: AppNode, name: string, st: RefreshState): Promise<void> {
    const entry = node.model.entries.get(name);
    const src = entry?.source;
    if (entry === undefined || src === undefined) return;
    let input: unknown;
    let previous: SourceStatus | undefined;
    let cause = st.cause;
    const prep = await this.serial(async (c) => {
      // From here on, a new request needs a read of its own.
      st.started = true;
      cause = st.cause;
      const txn = new Layer();
      const view = this.view([c.layer, txn]);
      previous = own(view.sources(node), name) as SourceStatus | undefined;
      try {
        input = src.with === undefined ? {} : evalValue(node, src.with, this.baseScope(view, node));
        this.lastInput.set(pathKey(node, name), input);
      } catch (e) {
        const error = toAppError(e);
        view.setSource(node, name, { status: 'error', error, updatedAt: previous?.updatedAt ?? null });
        this.commit(c, txn, 0, cause);
        return { ok: false, error };
      }
      view.setSource(node, name, { status: 'loading', error: null, updatedAt: previous?.updatedAt ?? null });
      this.commit(c, txn, 0, cause);
      return { ok: true };
    });
    if (!prep.ok || this.disposed) return;
    let output: unknown;
    let error: AppError | undefined;
    try {
      output = await this.gate.call(node, src.call, input, {
        principal: this.appPrincipal,
        surface: null,
        cause,
        env: this.env,
        redactInput: this.taints(node, src.with),
        redactOutput: entry.sensitive,
        source: name,
      });
    } catch (e) {
      error = toAppError(e, 'capability.failed');
    }
    await this.serial(async (c) => {
      const txn = new Layer();
      const view = this.view([c.layer, txn]);
      if (error === undefined) {
        const problem = typeProblem(node.model.linked, entry.type, output);
        if (problem !== undefined) error = { code: 'state.invalidValue', message: `the result for state.${name} does not match its type (${problem})` };
      }
      if (error === undefined) {
        view.write(node, name, output);
        view.setSource(node, name, { status: 'ready', error: null, updatedAt: String(c.env['now']) });
        await this.saveSource(node, name, output, String(c.env['now']));
      } else {
        this.diag(node, `state.${name} could not be read: ${error.code}: ${error.message}`, error.code, `/state/${name}/source`);
        view.setSource(node, name, { status: 'error', error, updatedAt: previous?.updatedAt ?? null });
      }
      this.commit(c, txn, 0, cause);
      return { ok: true };
    });
  }

  /**
   * Keeps the last value read for a sourced entry with the instance, for the
   * person it was read for, so the next load starts from it while it reads
   * again. Through the ordinary storage, under the internal entry
   * `$source.<name>` with `user` scope. A failure to save is a diagnostic.
   */
  private async saveSource(node: AppNode, name: string, value: unknown, updatedAt: string): Promise<void> {
    const entry = `$source.${name}`;
    const key = this.storageKey(node, entry, 'user');
    let expected = node.versions.get(entry) ?? null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const r = await this.storage.save(key, { value, updatedAt }, expected);
        if (r.ok) {
          node.versions.set(entry, r.version);
          return;
        }
        // Another session of the same person saved first; the newer read wins.
        expected = r.current?.version ?? null;
      } catch (e) {
        this.diag(node, `the last value of state.${name} could not be kept: ${messageOf(e)}`);
        return;
      }
    }
  }

  refreshOnOpen(cause: string): void {
    for (const node of this.nodes) {
      for (const e of node.model.entries.values()) if (e.source?.onOpen === true) this.requestRefresh(node, e.name, cause);
    }
  }

  // Timers

  startTimers(): void {
    for (const node of this.nodes) {
      for (const r of node.model.rules) {
        if (r.kind !== 'every' || r.every === undefined) continue;
        this.timers.add({
          id: `rule:${node.path.join('.')}:${r.name}`,
          every: r.every,
          gated: true,
          fire: () => {
            void this.serial(async (c) => {
              c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause: '', trigger: `every:${r.every}` });
              return { ok: true };
            });
          },
        });
      }
      for (const e of node.model.entries.values()) {
        const every = e.source?.every;
        if (every === undefined) continue;
        // A timed read names a record of its timer as its cause, written only when the timer leads to a read.
        const timer = (): string => this.auditor.record({ kind: 'lifecycle', principal: this.appPrincipal, data: { event: 'timer', source: e.name, part: node.path, every } });
        this.timers.add({ id: `source:${pathKey(node, e.name)}`, every, gated: true, fire: () => this.requestRefresh(node, e.name, timer) });
      }
    }
    if (this.readsEnv()) {
      // Derived values and data an agent reads stay current while anyone is connected, an agent
      // included; what the refresh sets off is not timed work.
      this.timers.add({
        id: 'env',
        every: 'PT1M',
        gated: true,
        active: () => this.open.size > 0 || this.isActive(),
        fire: () => {
          void this.queue.run(() => this.envTick());
        },
      });
    } else {
      // Views may read env.now, so while a surface is open it moves on each minute even when nothing
      // else reads env; nothing is recomputed and no rule runs.
      this.timers.add({
        id: 'env',
        every: 'PT1M',
        gated: true,
        active: () => this.open.size > 0,
        fire: () => {
          void this.queue.run(async () => this.viewEnvTick());
        },
      });
    }
    this.syncFlowTimers();
  }

  /** Whether anything reads `env` outside a unit's own evaluation: a derived entry, a `becomes` or a source's `with`. */
  private readsEnv(): boolean {
    return this.nodes.some(
      (n) =>
        [...n.model.entries.values()].some((e) => e.deps.has('env') || e.source?.deps.has('env') === true) ||
        n.model.rules.some((r) => r.becomes !== undefined && exprDeps(r.becomes, n.model.compiler).has('env')),
    );
  }

  /**
   * Changes the host's environment (for now, whether it is online) and
   * refreshes what reads it at once. Rules and reads it sets off happen only
   * while the app is active; otherwise only derived values and the
   * triggers' memory follow it.
   */
  setEnvironment(patch: { online?: boolean }): void {
    if (this.disposed) return;
    const online = patch.online;
    // Applied in turn with other work, so two changes in a row are each seen.
    void this.queue.run(() => {
      if (typeof online === 'boolean') this.envConfig.online = online;
      return this.envTick();
    });
  }

  /**
   * Called when the app becomes active (a person opens a surface): brings
   * what reads `env` up to date without firing anything, so the memory of
   * each `becomes` trigger is what holds at that moment and an edge that
   * passed while the app was not active does not fire late.
   */
  settleEnv(): void {
    if (this.disposed || !this.readsEnv()) return;
    void this.queue.run(() => this.envTick(true));
  }

  /** Moves `env` on for open views and tells every node's subscribers. */
  private viewEnvTick(): UnitOutcome {
    if (this.disposed || this.open.size === 0) return { ok: true };
    const before = this.envSeen;
    this.env = this.makeEnv();
    this.envSeen = this.env;
    const changed = this.envChanges(before, this.env);
    if (changed.length === 0) return { ok: true };
    for (const node of this.nodes) this.tell(node, changed);
    return { ok: true };
  }

  /** `env.now`, `env.today` when the date moved and `env.online` when connectivity changed, between two environments. */
  private envChanges(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
    const out: string[] = [];
    if (before['now'] !== after['now']) out.push('env.now');
    if (before['today'] !== after['today']) out.push('env.today');
    if (before['online'] !== after['online']) out.push('env.online');
    return out;
  }

  private tell(node: AppNode, keys: string[]): void {
    for (const l of [...(this.changeListeners.get(node) ?? [])]) {
      try {
        l({ changed: [...keys] });
      } catch {
        // A listener that throws does not affect the app.
      }
    }
  }

  /**
   * Recomputes everything that reads `env` (derived values, `becomes`
   * triggers, and the input of sources whose `with` reads it), then fires
   * what that changes. A routine refresh is not recorded in the audit log;
   * only when it sets off a rule or a read is a record of the change written,
   * for them to name as their cause.
   *
   * A change of the environment sets work off only while the app is active
   * (a person has a surface open, or a background grant is held). Otherwise,
   * or with `settle`, derived values still follow it and the memory of each
   * `becomes` trigger is set to what holds now, but no rule fires, no source
   * is read and nothing is recorded, so an edge that passed while nobody was
   * there never fires later.
   */
  private async envTick(settle = false): Promise<UnitOutcome> {
    return this.cascade(async (c) => {
      const fire = !settle && this.isActive();
      const previous = this.envSeen;
      this.envSeen = c.env;
      const moved = this.envChanges(previous, c.env);
      const before = new Map<AppNode, Readonly<Record<string, unknown>>>();
      for (const n of this.nodes) before.set(n, n.committed.values);
      const reversed = [...this.nodes].reverse();
      for (const n of reversed) {
        const forced = new Set<Dep>(['env']);
        if ([...n.children.values()].some((ch) => ch.committed.values !== before.get(ch))) forced.add('parts');
        n.committed = { ...n.committed, values: recompute(this, n, forced) };
      }
      this.snapshotGen++;
      this.commit(c, new Layer(), 0, '', { before, quiet: true, fireRules: fire });
      if (!fire) {
        // The commit above set the triggers' memory; nothing it would set off happens.
        c.refresh.clear();
        if (this.open.size > 0 && moved.length > 0) c.commits.push(new Map(this.nodes.map((n) => [n, moved])));
        return { ok: true };
      }
      // A source whose `with` reads env is read again when the value of its `with` changes.
      for (const n of this.nodes) {
        for (const e of n.model.entries.values()) {
          if (e.source === undefined || !e.source.onChange || !e.source.deps.has('env')) continue;
          const key = pathKey(n, e.name);
          if (c.refresh.has(key)) continue;
          let input: unknown;
          try {
            input = e.source.with === undefined ? {} : evalValue(n, e.source.with, this.baseScope(c.view, n));
          } catch {
            // The read itself reports a `with` that cannot be evaluated.
            input = undefined;
          }
          if (input !== undefined && this.lastInput.has(key) && deepEqual(this.lastInput.get(key), input)) continue;
          c.refresh.set(key, { node: n, name: e.name, cause: '' });
        }
      }
      const unattributed = c.pending.some((t) => t.cause === '') || [...c.refresh.values()].some((r) => r.cause === '');
      if (unattributed) {
        const record = this.auditor.record({ kind: 'lifecycle', principal: this.appPrincipal, data: { event: 'env', changed: moved } });
        for (const t of c.pending) if (t.cause === '') t.cause = record;
        for (const r of c.refresh.values()) if (r.cause === '') r.cause = record;
      }
      // Open views may show env itself; they hear it with the flush of this tick.
      if (this.open.size > 0 && moved.length > 0) c.commits.push(new Map(this.nodes.map((n) => [n, moved])));
      return { ok: true };
    });
  }

  /** Brings `after` timers in line with where each flow instance is and since when. */
  syncFlowTimers(): void {
    if (this.disposed) return;
    const wanted = new Set<string>();
    for (const node of this.nodes) {
      for (const flow of node.model.flows.values()) {
        const instances: { key: unknown; state: string; enteredAt: string; cause: string }[] = [];
        if (flow.collection === undefined) {
          const st = (own(node.committed.flows, flow.name) as string | undefined) ?? flow.initial;
          const meta = own(own(node.committed.flowMeta, flow.name), '') as FlowMeta | undefined;
          instances.push({ key: undefined, state: st, enteredAt: meta?.enteredAt ?? String(this.env['now']), cause: meta?.state === st ? (meta.cause ?? '') : '' });
        } else {
          const metas = (own(node.committed.flowMeta, flow.name) ?? {}) as Record<string, FlowMeta>;
          for (const k of Object.keys(metas)) {
            let key: unknown;
            try {
              key = JSON.parse(k);
            } catch {
              continue;
            }
            instances.push({ key, state: metas[k]!.state, enteredAt: metas[k]!.enteredAt, cause: metas[k]!.cause ?? '' });
          }
        }
        for (const inst of instances) {
          const after = own(own(flow.states, inst.state), 'after');
          if (!isObject(after)) continue;
          for (const duration of Object.keys(after)) {
            const id = `after:${node.path.join('.')}:${flow.name}:${instanceKey(inst.key)}:${inst.state}:${inst.enteredAt}:${duration}`;
            wanted.add(id);
            if (this.timers.has(id)) continue;
            const at = addDuration(inst.enteredAt, duration);
            if (at === undefined) continue;
            this.timers.add({ id, at, gated: true, fire: () => void this.serial((c) => this.afterTimer(c, node, flow, inst.key, inst.state, inst.enteredAt, duration, inst.cause)) });
          }
        }
      }
    }
    for (const id of this.timers.ids()) if (id.startsWith('after:') && !wanted.has(id)) this.timers.remove(id);
  }

  /**
   * Sessions of one instance share persisted flows, so each would fire the
   * same `after` timer. The first to record a claim in storage (a save based
   * on the version it read) takes the transition; the others stand down.
   */
  private async claimTimer(node: AppNode, flow: FlowModel, scope: 'device' | 'user' | 'shared', key: unknown, state: string, enteredAt: string, duration: string): Promise<boolean> {
    const entry = `$flow.${flow.name}`;
    const skey = this.storageKey(node, entry, scope);
    const rec = await this.load(skey);
    const k = instanceKey(key);
    if (rec !== undefined) {
      const meta = own(own(rec.value, 'meta'), k);
      if (!isObject(meta) || meta['state'] !== state || meta['enteredAt'] !== enteredAt) return false;
      const claim = own(rec.value, 'claim');
      if (isObject(claim) && claim['instance'] === k && claim['enteredAt'] === enteredAt && claim['after'] === duration) return false;
    }
    const value: Record<string, unknown> = {};
    if (isObject(rec?.value)) for (const f of Object.keys(rec.value)) define(value, f, rec.value[f]);
    define(value, 'claim', { instance: k, state, enteredAt, after: duration, by: this.principal.id });
    try {
      const r = await this.storage.save(skey, value, rec?.version ?? null);
      if (!r.ok) return false;
      node.versions.set(entry, r.version);
      return true;
    } catch (e) {
      this.diag(node, `the ${duration} timer of flow ${flow.name} could not be claimed: ${messageOf(e)}`);
      return false;
    }
  }

  /**
   * An `after` timer of a flow instance fell due. `cause` is the record of
   * the transition that put the instance in the state it leaves, so the
   * timed transition can be traced back to what started it.
   */
  private async afterTimer(c: Cascade, node: AppNode, flow: FlowModel, key: unknown, state: string, enteredAt: string, duration: string, cause: string): Promise<UnitOutcome> {
    const scope = this.flowScope(node, flow);
    if (scope !== undefined && !(await this.claimTimer(node, flow, scope, key, state, enteredAt, duration))) return { ok: true };
    const txn = new Layer();
    const view = this.view([c.layer, txn]);
    const frame = this.appFrame(c, node, view, cause, { event: null });
    try {
      const took = await afterElapsed(frame, flow, key, state, enteredAt, duration);
      if (took) this.commit(c, txn, 0, cause);
      return { ok: true };
    } catch (e) {
      const error = toAppError(e);
      this.diag(node, `the ${duration} timer of flow ${flow.name} failed: ${error.code}: ${error.message}`, error.code, `/flows/${flow.name}`);
      this.auditor.record({ kind: 'flow', principal: this.appPrincipal, cause, data: { flow: flow.name, part: node.path, from: state, key: frame.taint.on ? '[redacted]' : (key ?? null), after: duration }, error: recordable(error, frame.taint) });
      return { ok: false, error };
    }
  }

  // Remote changes

  /** Applies a change another session saved, without saving it again or firing rules for it. */
  async applyRemote(node: AppNode, name: string, key: StorageKey): Promise<void> {
    await this.serial(async (c) => {
      const rec = await this.load(key);
      if (rec === undefined || rec.version === node.versions.get(name)) return { ok: true };
      const txn = new Layer();
      const view = this.view([c.layer, txn]);
      if (name.startsWith('$flow.')) {
        const flow = node.model.flows.get(name.slice(6));
        node.versions.set(name, rec.version);
        node.bases.set(name, stripClaim(rec.value));
        if (flow === undefined || !isObject(rec.value)) return { ok: true };
        const st = own(rec.value, 'state');
        if (flow.collection === undefined && typeof st === 'string' && hasOwn(flow.states, st)) view.setFlow(node, flow.name, st);
        const meta = own(rec.value, 'meta');
        if (isObject(meta)) {
          for (const k of Object.keys(meta)) {
            const m = meta[k];
            if (isObject(m) && typeof m['state'] === 'string' && typeof m['enteredAt'] === 'string') view.setFlowMeta(node, flow.name, k, flowMetaOf(m['state'], m['enteredAt'], m['cause']));
          }
        }
      } else {
        const entry = node.model.entries.get(name);
        if (entry === undefined) return { ok: true };
        const problem = typeProblem(node.model.linked, entry.type, rec.value);
        node.versions.set(name, rec.version);
        if (problem !== undefined) {
          this.diag(node, `a stored value of state.${name} does not match its type and was ignored (${problem})`, 'state.invalidValue');
          return { ok: true };
        }
        node.bases.set(name, rec.value);
        view.write(node, name, rec.value);
        c.synced.add(pathKey(node, name));
      }
      this.commit(c, txn, 0, '', { fireRules: false });
      return { ok: true };
    });
  }

  subscribeStorage(): void {
    const sub = this.storage.subscribe?.bind(this.storage);
    if (sub === undefined) return;
    for (const node of this.nodes) {
      const watch = (name: string, scope: 'device' | 'user' | 'shared'): void => {
        const key = this.storageKey(node, name, scope);
        try {
          this.unsubscribe.push(sub(key, () => void this.applyRemote(node, name, key)));
        } catch (e) {
          this.diag(node, `storage changes cannot be watched: ${messageOf(e)}`);
        }
      };
      for (const e of node.model.entries.values()) if (e.kind === 'stored' && e.scope !== 'session') watch(e.name, e.scope as 'device' | 'user' | 'shared');
      for (const f of node.model.flows.values()) {
        const scope = this.flowScope(node, f);
        if (scope !== undefined) watch(`$flow.${f.name}`, scope);
      }
    }
  }

  // Capability events

  subscribeProviders(): void {
    for (const node of this.nodes) {
      for (const ref of node.model.usedCapabilityEvents) {
        const [alias = '', event = ''] = ref.split('.');
        const b = node.bindings.get(alias);
        if (b === undefined || !b.available || b.instance?.subscribe === undefined) continue;
        if (node.children.has(alias)) continue;
        try {
          const off = b.instance.subscribe(event, (payload) => {
            if (!this.disposed) void this.capabilityEvent(node, alias, event, payload);
          });
          if (typeof off === 'function') this.unsubscribe.push(off);
        } catch (e) {
          this.diag(node, `${ref} cannot be subscribed to: ${messageOf(e)}`, 'capability.failed');
        }
      }
    }
  }

  private capabilityEvent(node: AppNode, alias: string, event: string, payload: unknown): Promise<UnitOutcome> {
    return this.serial(async (c) => {
      const admitted = this.gate.admitEvent(node, alias, event, payload, this.appPrincipal, c.env);
      if (admitted === undefined) return { ok: true };
      const name = `${alias}.${event}`;
      this.route(c, node, name, admitted.payload, 1, admitted.record);
      for (const e of node.model.entries.values()) {
        if (e.source?.events.includes(name) === true) c.refresh.set(pathKey(node, e.name), { node, name: e.name, cause: admitted.record });
      }
      return { ok: true };
    });
  }

  // Snapshots

  snapshot(node: AppNode): unknown {
    const hit = this.snapshots.get(node);
    if (hit !== undefined && hit.gen === this.snapshotGen && hit.snap['env'] === this.env) return hit.snap;
    const view = this.view([]);
    const flows: Record<string, unknown> = {};
    for (const [name, f] of node.model.flows) {
      if (f.collection === undefined) define(flows, name, { state: (own(node.committed.flows, name) as string | undefined) ?? f.initial });
      else define(flows, name, { instances: own(node.committed.flowMeta, name) ?? {} });
    }
    const capabilities: Record<string, unknown> = {};
    for (const [alias, b] of node.bindings) define(capabilities, alias, { available: b.available, provider: b.provider?.id ?? null });
    const prev = hit?.snap;
    const keep = <T>(key: string, value: T): T => (prev !== undefined && deepEqual(prev[key], value) ? (prev[key] as T) : value);
    const snap = deepFreeze({
      state: node.committed.values,
      sources: node.committed.sources,
      flows: keep('flows', flows),
      capabilities: keep('capabilities', capabilities),
      parts: keep('parts', view.parts(node)),
      env: keep('env', this.env),
    });
    this.snapshots.set(node, { gen: this.snapshotGen, snap });
    return snap;
  }

  // Lifecycle

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.onDispose?.(this);
    } catch {
      // Ignore failures while tearing down.
    }
    this.timers.dispose();
    this.gate.abortAll('the app was disposed');
    for (const off of this.unsubscribe.splice(0)) {
      try {
        off();
      } catch {
        // Ignore failures while tearing down.
      }
    }
    for (const node of this.nodes) {
      for (const b of node.bindings.values()) {
        if (!b.owned) continue;
        try {
          b.instance?.dispose?.();
        } catch {
          // Ignore failures while tearing down.
        }
      }
    }
    this.changeListeners.clear();
    this.eventListeners.clear();
  }

  // Initial state

  /** Loads or seeds every node's state, then computes derived entries and drives part inputs. */
  async initState(): Promise<void> {
    for (const node of this.nodes) await this.initNode(node);
    for (const node of [...this.nodes].reverse()) node.committed = { ...node.committed, values: recompute(this, node, new Set(['state.*'])) };
    for (const node of this.nodes) {
      if (node.children.size === 0) continue;
      for (const child of node.children.values()) {
        const layer = new Layer();
        const view = this.view([layer]);
        this.drive(view, node, child);
        const d = layer.deltas.get(child);
        if (d !== undefined && d.values.size > 0) {
          const vals: Record<string, unknown> = {};
          for (const k of Object.keys(child.committed.values)) define(vals, k, child.committed.values[k]);
          for (const [k, v] of d.values) define(vals, k, v);
          child.committed = { ...child.committed, values: Object.freeze(vals) };
        }
      }
    }
    for (const node of [...this.nodes].reverse()) node.committed = { ...node.committed, values: recompute(this, node, new Set(['state.*', 'parts'])) };
    for (const node of this.nodes) {
      for (const flow of node.model.flows.values()) {
        if (flow.collection === undefined) continue;
        const layer = new Layer();
        const view = this.view([layer]);
        this.reconcileFlow(view, node, flow, String(this.env['now']));
        const d = layer.deltas.get(node);
        if (d === undefined) continue;
        const metas: Record<string, FlowMeta> = {};
        for (const [k, v] of Object.entries(view.flowMetaAll(node, flow.name))) define(metas, k, v);
        const flowMeta: Record<string, unknown> = {};
        for (const k of Object.keys(node.committed.flowMeta)) define(flowMeta, k, node.committed.flowMeta[k]);
        define(flowMeta, flow.name, Object.freeze(metas));
        const vals: Record<string, unknown> = {};
        for (const k of Object.keys(node.committed.values)) define(vals, k, node.committed.values[k]);
        for (const [k, v] of d.values) define(vals, k, v);
        node.committed = { ...node.committed, values: Object.freeze(vals), flowMeta: Object.freeze(flowMeta) as AppNode['committed']['flowMeta'] };
        if (d.values.size > 0) node.committed = { ...node.committed, values: recompute(this, node, new Set(['state.*'])) };
      }
    }
    for (const node of this.nodes) {
      const mem = this.memory.get(node)!;
      const view = this.view([]);
      for (const r of node.model.rules) {
        if (r.kind !== 'becomes' || r.becomes === undefined) continue;
        mem.set(r.name, evalGuard(node, r.becomes, this.baseScope(view, node), (m) => this.diag(node, m, 'expression.error', `/rules/${r.name}/when/becomes`)));
      }
    }
  }

  private async initNode(node: AppNode): Promise<void> {
    const values: Record<string, unknown> = {};
    const sources: Record<string, SourceStatus> = {};
    const envScope = { env: this.env };
    for (const e of node.model.entries.values()) {
      if (e.kind === 'derived') {
        define(values, e.name, null);
        continue;
      }
      if (e.kind === 'sourced') {
        // The last value read for this person, kept from an earlier session, until the first read of this one.
        const restored = await this.restoreSource(node, e.name, e.type);
        define(values, e.name, deepFreeze(restored?.value ?? null));
        define(sources, e.name, Object.freeze({ status: 'idle', error: null, updatedAt: restored?.updatedAt ?? null }));
        continue;
      }
      const initial = e.initial === undefined ? null : await this.initialValue(node, e.name, e.type, e.initial, envScope);
      let value = initial;
      if (e.scope !== 'session') {
        const rec = await this.load(this.storageKey(node, e.name, e.scope));
        node.versions.set(e.name, rec?.version ?? null);
        if (rec !== undefined) {
          const problem = typeProblem(node.model.linked, e.type, rec.value);
          if (problem === undefined) value = rec.value;
          else this.diag(node, `the stored value of state.${e.name} does not match its type and was replaced by its initial value (${problem})`, 'state.invalidValue');
        }
        node.bases.set(e.name, rec !== undefined ? rec.value : initial);
      }
      define(values, e.name, deepFreeze(value));
    }
    const flows: Record<string, string> = {};
    const flowMeta: Record<string, Record<string, FlowMeta>> = {};
    for (const flow of node.model.flows.values()) {
      const scope = this.flowScope(node, flow);
      const rec = scope === undefined ? undefined : await this.load(this.storageKey(node, `$flow.${flow.name}`, scope));
      if (scope !== undefined) {
        node.versions.set(`$flow.${flow.name}`, rec?.version ?? null);
        node.bases.set(`$flow.${flow.name}`, stripClaim(rec?.value));
      }
      const metas: Record<string, FlowMeta> = {};
      const storedMeta = own(rec?.value, 'meta');
      if (isObject(storedMeta)) {
        for (const k of Object.keys(storedMeta)) {
          const m = storedMeta[k];
          if (isObject(m) && typeof m['state'] === 'string' && typeof m['enteredAt'] === 'string' && hasOwn(flow.states, m['state'])) {
            define(metas, k, Object.freeze(flowMetaOf(m['state'], m['enteredAt'], m['cause'])));
          }
        }
      }
      if (flow.collection === undefined) {
        const st = own(rec?.value, 'state');
        const state = typeof st === 'string' && hasOwn(flow.states, st) ? st : flow.initial;
        define(flows, flow.name, state);
        const m = own(metas, '') as FlowMeta | undefined;
        if (m === undefined || m.state !== state) define(metas, '', Object.freeze({ state, enteredAt: String(this.env['now']) }));
      }
      define(flowMeta, flow.name, Object.freeze(metas));
    }
    node.committed = { values: Object.freeze(values), flows: Object.freeze(flows), flowMeta: Object.freeze(flowMeta), sources: Object.freeze(sources) };
  }

  /**
   * The `initial` of a stored entry. A dynamic one (any expression in it) is
   * evaluated once for the instance and the result kept in storage, under
   * the internal entry `$initial.<name>` with `shared` scope: every later
   * load, and every value of the entry that starts later (a new person's
   * `user` value, a new session's `session` value), starts from that same
   * result, so `=env.today` stays the day the app was installed. An entry a
   * later version of the definition adds is evaluated the first time that
   * version loads. A constant `initial` is the same every time and is not
   * stored.
   */
  private async initialValue(node: AppNode, name: string, type: TypeRef, initial: unknown, envScope: Record<string, unknown>): Promise<unknown> {
    const dynamic = isDynamic(initial);
    const key = this.storageKey(node, `$initial.${name}`, 'shared');
    const stored = dynamic ? await this.load(key) : undefined;
    if (stored !== undefined && typeProblem(node.model.linked, type, stored.value) === undefined) return stored.value;
    let value: unknown;
    try {
      value = evalValue(node, initial, envScope);
      const problem = typeProblem(node.model.linked, type, value);
      if (problem !== undefined) {
        this.diag(node, `the initial value of state.${name} does not match its type (${problem}); it starts as null`, 'state.invalidValue', `/state/${name}/initial`);
        return null;
      }
    } catch (err) {
      this.diag(node, `the initial value of state.${name} failed: ${messageOf(err)}`, 'expression.error', `/state/${name}/initial`);
      return null;
    }
    if (!dynamic) return value;
    try {
      const r = await this.storage.save(key, value, stored?.version ?? null);
      // Another session stored the instance's initial value first; that one holds.
      if (!r.ok && r.current !== undefined && typeProblem(node.model.linked, type, r.current.value) === undefined) return r.current.value;
    } catch (err) {
      this.diag(node, `the initial value of state.${name} could not be kept: ${messageOf(err)}`);
    }
    return value;
  }

  /** The last value read for a sourced entry, kept for this session's person, when it still matches the entry's type. */
  private async restoreSource(node: AppNode, name: string, type: TypeRef): Promise<{ value: unknown; updatedAt: string | null } | undefined> {
    const entry = `$source.${name}`;
    const rec = await this.load(this.storageKey(node, entry, 'user'));
    node.versions.set(entry, rec?.version ?? null);
    if (rec === undefined || !isObject(rec.value) || !hasOwn(rec.value, 'value')) return undefined;
    const value = rec.value['value'];
    if (typeProblem(node.model.linked, type, value) !== undefined) {
      this.diag(node, `the kept value of state.${name} does not match its type and was ignored`, 'state.invalidValue');
      return undefined;
    }
    const at = rec.value['updatedAt'];
    return { value, updatedAt: typeof at === 'string' ? at : null };
  }

  /** Whether the instance was installed before; marks it installed. */
  async firstInstall(): Promise<boolean> {
    const key = this.storageKey(this.root, '$installed', 'shared');
    const rec = await this.load(key);
    if (rec !== undefined) return false;
    try {
      const r = await this.storage.save(key, { at: this.env['now'] }, null);
      return r.ok;
    } catch (e) {
      this.diag(undefined, `the install could not be recorded: ${messageOf(e)}`);
      return true;
    }
  }
}


/** Whether a dynamic value holds an expression anywhere inside it. */
function isDynamic(value: unknown): boolean {
  if (typeof value === 'string') return value.startsWith('=') && !value.startsWith('==');
  if (Array.isArray(value)) return value.some(isDynamic);
  if (isObject(value)) return Object.keys(value).some((k) => isDynamic(value[k]));
  return false;
}

/** Flow bookkeeping read back from storage; a cause that is not a string is dropped. */
function flowMetaOf(state: string, enteredAt: string, cause: unknown): FlowMeta {
  return typeof cause === 'string' && cause !== '' ? { state, enteredAt, cause } : { state, enteredAt };
}

/** A stored flow record without the timer claim, for comparing contents. */
function stripClaim(value: unknown): unknown {
  if (!isObject(value)) return value ?? null;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value)) if (k !== 'claim') define(out, k, value[k]);
  return out;
}

/** Recomputes a node's derived entries affected by `forced`, from its committed values. */
export function recompute(k: Kernel, node: AppNode, forced: Set<Dep>): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node.committed.values)) define(out, key, node.committed.values[key]);
  const view = k.view([]);
  const all = forced.has('state.*');
  for (const name of node.model.derivedOrder) {
    const e = node.model.entries.get(name)!;
    let hit = all;
    if (!hit) for (const d of e.deps) if (forced.has(d)) hit = true;
    if (!hit) {
      for (const d of e.deps) {
        if (d.startsWith('state.') && node.model.entries.get(d.slice(6))?.kind === 'derived' && out[d.slice(6)] !== node.committed.values[d.slice(6)]) hit = true;
      }
    }
    if (hit) define(out, name, deepFreeze(k.derive(node, name, view, out)));
  }
  return Object.freeze(out);
}
