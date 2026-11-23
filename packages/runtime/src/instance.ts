/**
 * One running app instance (core section 6.4): the tree of app nodes (root
 * and parts) with their bound capabilities, the values kept for the
 * instance and for each person, device and session, the serial queue, units
 * of work and their rule cascades, persistence, sourced entries, timers,
 * capability events and the sessions open on it.
 *
 * Who acts. Every unit of work runs at one place (`place.ts`) and carries
 * its acting principal from start to end, as the table of core section
 * 6.4.4 says: an invocation or a handler as the session's principal, a rule
 * as the app on behalf of the person of the place, a transition caused by
 * `send` as the sender. `user` in every expression and the principal of
 * every grant check come from the frame that carries it.
 *
 * Execution model. All work on an instance goes through one serial queue.
 * A unit runs its body in a transaction layer over a cascade layer. When the
 * body succeeds, the transaction is committed into the cascade: part inputs
 * are re-driven, flow bookkeeping is updated, the changes are computed and
 * the rules they trigger at the unit's place are queued in the cascade. Each
 * triggered rule then runs as its own transaction and commits into the same
 * cascade, one level deeper. When no rule is left, the cascade is flushed:
 * persisted values are saved (applying their conflict policy), committed
 * values are replaced in the slots of the unit's place, sessions are told
 * what they now see differently, and timers and sources are brought up to
 * date. A cascade deeper than 16 levels, or a rejected save, discards the
 * whole cascade, so the unit that started it fails and none of its writes
 * remain.
 *
 * Where triggers are tested. A `becomes` or `changes` trigger is tested where
 * a change happens, at the unit's place only, by comparing its value before
 * and after the commit with that place's values. A change made in one place
 * fires no rule in another: other people's sessions see the new state but no
 * rule fires on their behalf.
 */
import { setPath } from '@openappdefinition/expr';
import type { AppRef, AuditLog, GrantStore, Principal, PrincipalRef } from '@openappdefinition/grants';
import type { TypeRef } from '@openappdefinition/core';
import type { Auditor } from './audit.ts';
import type { Clock } from './clock.ts';
import { withTimeout } from './clock.ts';
import { exprDeps, valueDeps, affectedDerived } from './compile.ts';
import type { Dep, FlowModel, RuleModel } from './compile.ts';
import { resolveConflict } from './conflict.ts';
import { NotImplementedError, RuntimeError, notImplemented, toAppError } from './errors.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import { typeProblem } from './fields.ts';
import { afterElapsed, instanceKey, transitionFailed } from './flows.ts';
import { Gate } from './gate.ts';
import type { SeekGrant } from './gate.ts';
import type { AppNode } from './node.ts';
import { SHARED, appPrincipal, behalfOf, deviceSlot, emptySlot, placeOfRef, refKey, sessionSlot, slotKey, slotPlace, userSlot } from './place.ts';
import type { Place, Scope, Slot } from './place.ts';
import type { RandomSource } from './random.ts';
import { approvalFor, approves, issueAnswer, issueByUse, recordDecline, statusOf } from './requests.ts';
import type { RequestInfo } from './requests.ts';
import { buildScope, capabilitiesRoot, evalExpr, evalGuard, evalValue, personJson, principalJson } from './scope.ts';
import type { Session } from './session.ts';
import { Layer, View, changedEntries } from './state.ts';
import type { Committed, FlowMeta, RaisedEvent, SourceStatus, StateNode } from './state.ts';
import { execSteps, newUnit, recordable } from './steps.ts';
import { flowFieldsWhole } from './write.ts';
import type { Caller, Confirmer, Frame, Origin, Runtime, UnitState } from './steps.ts';
import type { StateStorage, StorageKey, StorageScope, StoredRecord } from './storage.ts';
import { addDuration, dateIn, msFromIso } from './time.ts';
import { Timers } from './timers.ts';
import type { ConfirmPrompt, SessionEndReason } from './types.ts';
import type { ApprovalRequest, Approver, CodeRunner, ConfirmRequest, EnvConfig, EventContext, FileRefPolicy, HostReferenceContext, Surface } from './types.ts';
import { EffectRecords } from './once.ts';
import { QuestionCache, questionsFor } from './questions.ts';
import type { Questions } from '@openappdefinition/expr';
import { deepEqual, deepFreeze, define, getAt, hasOwn, isObject, messageOf, own } from './util.ts';
import { SerialQueue } from './queue.ts';

export const MAX_CASCADE = 16;
const MAX_DIAGNOSTICS = 500;
/** Most composite states kept per node (one per place and reader). */
const MAX_COMPOSITES = 256;
/** Most records kept of values an update replaced, per owner. */
export const MAX_REPLACED = 100;

const DEFAULT_HOST = { name: 'oad-reference-runtime', version: '0.2.0' };

export interface InstanceOptions {
  app: AppRef;
  root: AppNode;
  owner: PrincipalRef;
  ownerName: string;
  requests: RequestInfo[];
  clock: Clock;
  random: RandomSource;
  grants: GrantStore;
  auditLog: AuditLog;
  auditor: Auditor;
  storage: StateStorage;
  codeRunner: CodeRunner | undefined;
  approver: Approver | undefined;
  /** The host's environment; the instance reads it when it makes the environment of work with no session. */
  hostEnv: EnvConfig;
  timeoutMs: number;
  minIntervalMs: number;
  maxSteps: number;
  maxWriteWork: number;
  confirmTimeoutMs: number;
  askTimeoutMs: number;
  maxSessions: number;
  /** Most sessions one person (or principal standing in) may have open on the instance. */
  maxSessionsPerPerson: number;
  maxPeople: number;
  /** Most listeners one session may register. */
  maxListeners: number;
  /** Most units of work sessions cause, waiting or running, per session, per person and per instance. */
  maxQueuedPerSession: number;
  maxQueuedPerPerson: number;
  maxQueued: number;
  isHostReference: (value: string, ctx: HostReferenceContext) => boolean;
  fileRefs?: FileRefPolicy | undefined;
  /** The records of effects that happen once, kept by the host across the instance's rebuilds. */
  effects: EffectRecords;
  /** The surfaces the host serves. */
  served: Surface[];
  /** The host's way of asking a person to confirm when no session of theirs can. */
  confirm?: ((request: ConfirmRequest) => Promise<boolean>) | undefined;
  /** Told once when the instance stops. */
  onDispose?: (instance: Instance) => void;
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

/** A read of a sourced entry to make after a flush. */
interface RefreshRequest {
  node: AppNode;
  name: string;
  place: Place;
  cause: string;
  /** Read only when the input of the person's read changed (another person's change reached their `with`). */
  ifChanged?: boolean;
}

/** Who reads: a principal and how expressions of each node see it. */
export interface Reader {
  readonly principal: Principal;
  /** Identifies the reader for caches: who it is and the roles it holds. */
  readonly key: string;
  user(node: AppNode): Record<string, unknown>;
}

/** One unit's cascade: the layer every transaction of the unit commits into, at one place. */
export class Cascade {
  readonly layer = new Layer();
  readonly view: View;
  readonly env: Record<string, unknown>;
  readonly place: Place;
  readonly session: Session | null;
  /** The app acting on behalf of the place's person, as rules see it. */
  readonly actor: Reader;
  readonly origin: Origin | null;
  readonly pending: Triggered[] = [];
  readonly commits: Map<AppNode, string[]>[] = [];
  readonly events: RaisedEvent[] = [];
  /** `path|entry` of values that came from storage and must not be saved back. */
  readonly synced = new Set<string>();
  /** Sourced entries to read after the flush. */
  readonly refresh = new Map<string, RefreshRequest>();
  readonly unit: UnitState = newUnit();
  overflow = false;

  constructor(view: View, env: Record<string, unknown>, place: Place, session: Session | null, actor: Reader, origin: Origin | null) {
    this.view = view;
    this.env = env;
    this.place = place;
    this.session = session;
    this.actor = actor;
    this.origin = origin;
  }
}

/** A pending or running read of a sourced entry for one person. */
interface RefreshState {
  again: boolean;
  started: boolean;
  cause: string;
  place: Place;
  ifChanged: boolean;
}

function pathKey(node: AppNode, name: string): string {
  return `${node.path.join('.')}|${name}`;
}

/** The node's state before derived values: stored and sourced values, flows, flow bookkeeping and source status. */
interface Stage {
  values: Readonly<Record<string, unknown>>;
  flows: Readonly<Record<string, string>>;
  flowMeta: Readonly<Record<string, Readonly<Record<string, FlowMeta>>>>;
  sources: Readonly<Record<string, SourceStatus>>;
}

interface CompositeEntry {
  gen: number;
  env: Record<string, unknown>;
  grants: string;
  stage: Stage;
  result: Committed;
}

/** Most units of one timer waiting in the queue at once. */
const TIMER_BACKLOG = 64;

/** What work is told whose saves were cut short because its instance stopped or was updated. */
const STOPPED_SAVING: AppError = Object.freeze({ code: 'action.failed', message: 'the app stopped or was updated while this work was being saved; it was not saved' });

const IDLE: SourceStatus = Object.freeze({ status: 'idle', error: null, updatedAt: null });

export class Instance implements Runtime {
  readonly app: AppRef;
  readonly root: AppNode;
  readonly nodes: AppNode[];
  readonly owner: PrincipalRef;
  readonly ownerName: string;
  /** The owner's place, with no session: where work on behalf of the owner with no session runs. */
  readonly ownerPlace: Place;
  readonly requests: RequestInfo[];
  readonly clock: Clock;
  readonly random: RandomSource;
  readonly grants: GrantStore;
  readonly auditLog: AuditLog;
  readonly auditor: Auditor;
  readonly storage: StateStorage;
  readonly codeRunner: CodeRunner | undefined;
  readonly approver: Approver | undefined;
  readonly timeoutMs: number;
  readonly maxSteps: number;
  readonly maxWriteWork: number;
  readonly confirmTimeoutMs: number;
  readonly askTimeoutMs: number;
  readonly maxSessions: number;
  readonly maxSessionsPerPerson: number;
  readonly maxListeners: number;
  readonly maxQueuedPerSession: number;
  readonly maxQueued: number;
  /** Units of work sessions caused, waiting or running on the instance. */
  pending = 0;
  /** As `pending`, per person: their sessions' and their agents' together (`shareOf`). */
  private readonly pendingByPerson = new Map<string, number>();
  readonly maxQueuedPerPerson: number;
  readonly maxPeople: number;
  readonly gate: Gate;
  readonly queue = new SerialQueue();
  readonly timers: Timers;
  readonly isHostReference: (value: string, ctx: HostReferenceContext) => boolean;
  readonly fileRefs: FileRefPolicy | undefined;
  /** Records of effects that happen once (core section 8.3). */
  readonly effects: EffectRecords;
  private readonly confirmHook: ((request: ConfirmRequest) => Promise<boolean>) | undefined;
  /** The surfaces the host serves. */
  readonly served: Surface[];
  readonly sessions = new Map<string, Session>();
  private readonly onDispose: ((instance: Instance) => void) | undefined;
  private readonly hostEnvConfig: EnvConfig;
  /** The environment of work with no session, and the one its triggers were last tested with. */
  hostEnv: Record<string, unknown>;
  private hostEnvSeen: Record<string, unknown>;
  private readonly diags: { d: RuntimeDiagnostic; placeKey: string | undefined; provider: boolean }[] = [];
  /** The place of the unit running now, which diagnostics are kept with. */
  private workPlace: Place | undefined;
  private readonly caps = new Map<AppNode, Record<string, unknown>>();
  private readonly unsubscribe: (() => void)[] = [];
  /** Storage subscriptions of each slot, by slot key. */
  private readonly slotWatches = new Map<string, (() => void)[]>();
  private readonly refreshing = new Map<string, RefreshState>();
  /** The input of the latest read of each sourced entry, per person (`path|entry|person`). */
  private readonly lastInput = new Map<string, unknown>();
  /** Bumped whenever committed values change anywhere. */
  private gen = 0;
  private readonly stages = new Map<AppNode, Map<string, { gen: number; stage: Stage }>>();
  private readonly composites = new Map<AppNode, Map<string, CompositeEntry>>();
  /** People (and principals standing in) whose values the instance keeps, by place key. */
  readonly people = new Map<string, { owner: PrincipalRef; name: string }>();
  /** Keys of the user slots loaded, by place key. */
  private readonly loadedPeople = new Set<string>();
  private readonly loadedDevices = new Set<string>();
  /**
   * Requests whose earlier answer was withdrawn because the request changed
   * (`replacedKey`: per person for a personal request), to the id of the
   * withdrawn grant. Kept in storage (`$replacing`) until they are answered.
   */
  readonly replaced = new Map<string, string>();
  private readonly uncoveredEvents = new Set<string>();
  /** Sessions ended because their principal lost access (most recent, bounded), so work queued for them says why. */
  private readonly lostSessions = new Set<string>();
  /** Aborted when the instance stops: every wait it holds ends. */
  readonly stopped = new AbortController();
  /** Requests being put to an approver now, by request and answerer, so one is never asked twice at once. */
  private readonly asking = new Map<string, Promise<boolean>>();
  /** The unit being flushed is a session's environment moving on, which its listeners hear. */
  private envTold = false;
  disposed = false;

  constructor(o: InstanceOptions) {
    this.app = o.app;
    this.root = o.root;
    this.nodes = o.root.all();
    this.owner = o.owner;
    this.ownerName = o.ownerName;
    this.ownerPlace = placeOfRef(o.owner, o.ownerName);
    this.requests = o.requests;
    this.clock = o.clock;
    this.random = o.random;
    this.grants = o.grants;
    this.auditLog = o.auditLog;
    this.auditor = o.auditor;
    this.storage = o.storage;
    this.codeRunner = o.codeRunner;
    this.approver = o.approver;
    this.timeoutMs = o.timeoutMs;
    this.maxSteps = o.maxSteps;
    this.maxWriteWork = o.maxWriteWork;
    this.confirmTimeoutMs = o.confirmTimeoutMs;
    this.askTimeoutMs = o.askTimeoutMs;
    this.maxSessions = o.maxSessions;
    this.maxSessionsPerPerson = o.maxSessionsPerPerson;
    this.maxListeners = o.maxListeners;
    this.maxQueuedPerSession = o.maxQueuedPerSession;
    this.maxQueued = o.maxQueued;
    this.maxQueuedPerPerson = o.maxQueuedPerPerson;
    this.maxPeople = o.maxPeople;
    this.isHostReference = o.isHostReference;
    this.fileRefs = o.fileRefs;
    this.confirmHook = o.confirm;
    this.served = [...o.served];
    this.effects = o.effects;
    this.effects.attach((m) => this.diag(undefined, m));
    this.onDispose = o.onDispose;
    this.hostEnvConfig = o.hostEnv;
    this.hostEnv = this.makeEnv(o.hostEnv);
    this.hostEnvSeen = this.hostEnv;
    this.gate = new Gate(this);
    this.timers = new Timers(o.clock, o.minIntervalMs);
    for (const n of this.nodes) n.slots.set(SHARED, emptySlot('shared', null));
  }

  // Services used by steps, flows and the gate

  capabilities(node: AppNode): Record<string, unknown> {
    let c = this.caps.get(node);
    if (c === undefined) {
      c = capabilitiesRoot(node);
      this.caps.set(node, c);
    }
    return c;
  }

  /**
   * Keeps a diagnostic with the place it arose at: the place of the unit
   * running (or the one given), or none for a problem of the definition or
   * of storage. `provider` marks one that may carry a provider's text and
   * arose at no place, which no session is shown.
   */
  diag(node: AppNode | undefined, message: string, code = 'action.failed', pointer?: string, at: { place?: Place | null; provider?: boolean } = {}): void {
    const d: RuntimeDiagnostic = { code, message, at: this.clock.now() };
    if (node !== undefined && node.path.length > 0) d.part = [...node.path];
    if (pointer !== undefined) d.pointer = pointer;
    const place = at.place === undefined ? this.workPlace : (at.place ?? undefined);
    this.diags.push({ d, placeKey: place?.key, provider: at.provider === true });
    if (this.diags.length > MAX_DIAGNOSTICS) this.diags.splice(0, this.diags.length - MAX_DIAGNOSTICS);
  }

  /**
   * The diagnostics a session is shown: those that arose at its person's
   * place, and those of the definition and of storage that carry no
   * provider's text. An agent's session is shown none.
   */
  diagnosticsFor(session: Session): RuntimeDiagnostic[] {
    if (session.principal.kind === 'agent' || !this.check(session)) return [];
    return this.diags.filter((x) => (x.placeKey === undefined ? !x.provider : x.placeKey === session.place.key)).map((x) => ({ ...x.d }));
  }

  /** Every diagnostic, for the host's own inspection. */
  diagnostics(): RuntimeDiagnostic[] {
    return this.diags.map((x) => ({ ...x.d }));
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

  /** Whether the principal holds some valid access to the instance, or with `full` access to every action and resource. */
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

  /**
   * The one way an agent reaches the app (core section 12.1): what the root
   * definition's agent surface exposes, on a host that serves it, and what
   * the agent's access covers. A part's exported action, state entry or
   * event is reached as `part.name`, only when the surface names it in its
   * `include` list and the part exports it. Returns the node and the name in
   * it, or undefined for every refusal alike.
   */
  agentReach(principal: Principal, what: 'tool' | 'resource' | 'event', name: unknown): { node: AppNode; name: string } | undefined {
    if (typeof name !== 'string' || name === '' || name.length > 2048) return undefined;
    const surface = this.root.model.definition.surfaces?.agent;
    if (surface === undefined || !this.served.includes('agent')) return undefined;
    if (!this.holdsAccess(principal, false)) return undefined;
    const list = what === 'tool' ? surface.tools : what === 'resource' ? surface.resources : surface.events;
    const include = isObject(list) && Array.isArray(list.include) ? list.include : undefined;
    const exclude = isObject(list) && Array.isArray((list as { exclude?: unknown }).exclude) ? ((list as { exclude: unknown[] }).exclude) : [];
    if (exclude.includes(name)) return undefined;
    const dot = name.indexOf('.');
    // Events are named in `events.include` only; app events of a part are reached as `part.name` too.
    if (dot >= 0 && !name.startsWith('flow:')) {
      const child = this.root.children.get(name.slice(0, dot));
      const local = name.slice(dot + 1);
      if (child === undefined || include === undefined || !include.includes(name)) return undefined;
      if (what === 'tool' && (!child.model.exportedActions.has(local) || !child.model.actions.has(local))) return undefined;
      if (what === 'resource' && (!child.model.exportedState.includes(local) || !child.model.entries.has(local))) return undefined;
      if (what === 'event' && !child.model.exportedEvents.has(local)) return undefined;
      if (what !== 'event' && !this.accessCovers(principal, what === 'tool' ? 'action' : 'resource', name)) return undefined;
      return { node: child, name: local };
    }
    const model = this.root.model;
    if (what === 'tool') {
      const a = model.actions.get(name);
      if (a === undefined || a.internal === true) return undefined;
      if (include !== undefined && !include.includes(name)) return undefined;
      return this.accessCovers(principal, 'action', name) ? { node: this.root, name } : undefined;
    }
    if (what === 'resource') {
      const e = model.entries.get(name);
      if (e === undefined || own(own(model.definition.state, name), 'internal') === true) return undefined;
      if (include !== undefined ? !include.includes(name) : model.sensitiveClosure.has(name)) return undefined;
      return this.accessCovers(principal, 'resource', name) ? { node: this.root, name } : undefined;
    }
    // An action completion is never an agent's event; only what `events.include` names is.
    if (include === undefined || !include.includes(name) || name.startsWith('action:')) return undefined;
    return { node: this.root, name };
  }

  /**
   * Whose share of the instance a session counts against: its person, or,
   * for a principal acting for no person, the first person up the chain of
   * the access grant it uses: the member who gave it their access, so that
   * a member's agents count against the member. The owner's share, and the
   * owner's exemption from the instance-wide bounds, are for the owner's
   * person and the agents acting for the owner: a principal for no person
   * whose access comes from the owner (one the host admitted, by policy)
   * counts against a share of its own. Computed once per session.
   */
  shareOf(session: Session): string {
    session.share ??= this.shareOfPrincipal(session.principal);
    return session.share;
  }

  /** As `shareOf`, for a principal. */
  shareOfPrincipal(principal: Principal): string {
    const place = placeOfRef({ id: principal.id, kind: principal.kind === 'person' ? 'person' : 'agent' }, '');
    const own = personJson(principal);
    if (own !== null) return refKey({ id: own.id, kind: 'person' });
    let share = place.key;
    try {
      let g = this.grants.list({ kind: 'access', app: this.app, holder: principal.id, valid: true }).find((x) => x.holder.kind === principal.kind);
      // The principal for no person nearest the person the chain reaches.
      let last = place.key;
      for (let i = 0; g !== undefined && i < 32; i++) {
        if (g.holder.kind === 'person') {
          const person = refKey({ id: g.holder.id, kind: 'person' });
          share = person === refKey(this.owner) ? last : person;
          break;
        }
        last = placeOfRef({ id: g.holder.id, kind: 'agent' }, '').key;
        const parent = g.parent === undefined ? undefined : this.grants.get(g.parent);
        if (parent === undefined) {
          share = last;
          break;
        }
        g = parent;
      }
    } catch {
      // A store that fails leaves the principal counted on its own.
    }
    return share;
  }

  /**
   * Admits one unit of work a session causes (an invocation, a handler, a
   * binding write, a surface opening or closing, a change of its
   * environment) within the bounds on work waiting: per session, per person
   * (their agents included) and per instance. The owner is never shut out
   * by members: the owner's work is held only to the per-session and
   * per-person bounds. Returns the release, or undefined when refused.
   */
  admitWork(session: Session): (() => void) | undefined {
    const share = this.shareOf(session);
    const owner = share === refKey(this.owner);
    const mine = this.pendingByPerson.get(share) ?? 0;
    if (session.pending >= this.maxQueuedPerSession || mine >= this.maxQueuedPerPerson) return undefined;
    if (this.pending >= this.maxQueued && !owner) return undefined;
    session.pending++;
    this.pending++;
    this.pendingByPerson.set(share, mine + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      session.pending--;
      this.pending--;
      const n = (this.pendingByPerson.get(share) ?? 1) - 1;
      if (n <= 0) this.pendingByPerson.delete(share);
      else this.pendingByPerson.set(share, n);
    };
  }

  /** A `refresh` step: the person's value of a sourced entry is read again after the work that asked (core section 7.1). */
  refresh(node: AppNode, name: string, place: Place, cause: string): void {
    this.requestRefresh(node, name, place, cause);
  }

  /**
   * How the person of a calling principal is asked to confirm (core section
   * 8, "Confirmation"). A person's own invocation uses the callback their
   * surface gave. Otherwise, and always for an agent, which never confirms
   * for itself: a handler registered with `App.onConfirm` by a session of
   * that same person (an active one first), then the host's
   * `HostConfig.confirm`. A principal with no person has nobody to ask.
   */
  confirmer(caller: Caller): Confirmer | undefined {
    const person = personJson(caller.principal);
    if (person === null) return undefined;
    const own = caller.confirm;
    if (caller.principal.kind === 'person' && caller.principal.id === person.id && typeof own === 'function') return (prompt, signal) => own(prompt, signal);
    let chosen: { handler: Confirmer; session: Session } | undefined;
    for (const s of [...this.sessions.values()]) {
      if (s.principal.kind !== 'person' || s.principal.id !== person.id || s.confirmers.size === 0 || !this.check(s)) continue;
      const handler = [...s.confirmers].pop()!;
      if (s.isActive()) {
        chosen = { handler, session: s };
        break;
      }
      chosen ??= { handler, session: s };
    }
    if (chosen !== undefined) {
      const { handler, session } = chosen;
      // The wait ends when the session asked ends too; the handler's signal says so.
      return (prompt, signal) => {
        const c = new AbortController();
        const stop = (): void => c.abort(new RuntimeError('action.failed', 'the answer is no longer wanted'));
        const sources = [signal, session.ended.signal];
        for (const x of sources) {
          if (x.aborted) stop();
          else x.addEventListener('abort', stop, { once: true });
        }
        const gone = new Promise<boolean>((resolve) => {
          if (c.signal.aborted) resolve(false);
          else c.signal.addEventListener('abort', () => resolve(false), { once: true });
        });
        return Promise.race([Promise.resolve().then(() => handler(prompt, c.signal)), gone]).finally(() => {
          for (const x of sources) x.removeEventListener('abort', stop);
          stop();
        });
      };
    }
    const hook = this.confirmHook;
    if (hook === undefined) return undefined;
    return (prompt, signal) => hook({ app: { ...this.app }, person: { id: person.id, name: person.name }, prompt, signal });
  }

  /**
   * The answers to `can` and `canSend` for a reader at a place, against a
   * view (core section 8.4), kept in `cache` for one evaluation pass.
   */
  questions(view: View, node: AppNode, principal: Principal, env: Record<string, unknown>, unit: UnitState | undefined, cache: QuestionCache = new QuestionCache()): Questions {
    const reader = unit === undefined ? this.reader(principal) : undefined;
    return questionsFor({
      node,
      view,
      env,
      user: (n) => (unit === undefined ? reader!.user(n) : this.userOf(n, principal, unit)),
      grants: (n) => (unit === undefined ? this.grantsRoot(n, principal) : this.grantsOf(n, principal, unit)),
      capabilities: (n) => this.capabilities(n),
      patterns: unit?.patterns,
      cache,
    });
  }

  /** Bumped whenever committed values change anywhere: answers kept for a pass are good while it stays. */
  get generation(): number {
    return this.gen;
  }

  /** The roles a principal holds in a node's definition (core section 6.4.3). The app principal holds none. */
  rolesOf(node: AppNode, principal: Principal): string[] {
    if (principal.kind === 'app') return [];
    try {
      return this.grants.roles(this.app, principal, Object.keys(node.model.definition.roles ?? {}));
    } catch {
      return [];
    }
  }

  /** `user` as a node's expressions see a principal: the app principal takes the node's own definition id and name. */
  userJson(node: AppNode, principal: Principal): Record<string, unknown> {
    const def = node.model.definition;
    const as = principal.kind === 'app' ? { id: def.id, name: String(def.meta?.name ?? def.id) } : undefined;
    return principalJson(principal, this.rolesOf(node, principal), as);
  }

  userOf(node: AppNode, principal: Principal, unit: UnitState): Record<string, unknown> {
    const key = `${node.path.join('.')}|${principalKey(principal)}`;
    let u = unit.users.get(key);
    if (u === undefined) {
      u = this.userJson(node, principal);
      unit.users.set(key, u);
    }
    return u;
  }

  /** `grants.<name>` of a node for the principal acting: whether a grant is held, and whether a decline stands. */
  grantsRoot(node: AppNode, principal: Principal | null): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const info of this.requests) {
      if (info.node !== node) continue;
      let held = false;
      let declined = false;
      if (info.status === 'declinedByParent') declined = true;
      else if (info.status === 'declared') {
        try {
          const s = statusOf(this.grants, this.app, info, principal);
          held = s === 'held';
          declined = s === 'declined';
        } catch {
          held = false;
        }
      }
      define(out, info.name, { held, declined });
    }
    return deepFreeze(out);
  }

  grantsOf(node: AppNode, principal: Principal, unit: UnitState): Record<string, unknown> {
    const key = `${node.path.join('.')}|${principalKey(principal)}`;
    let g = unit.grants.get(key);
    if (g === undefined) {
      g = this.grantsRoot(node, principal);
      unit.grants.set(key, g);
    }
    return g;
  }

  /** A reader for a principal, which looks up `user` for each node once. */
  reader(principal: Principal): Reader {
    const users = new Map<AppNode, Record<string, unknown>>();
    const roles = this.rolesOf(this.root, principal);
    return {
      principal,
      key: `${principalKey(principal)}|${roles.join(',')}`,
      user: (node) => {
        let u = users.get(node);
        if (u === undefined) {
          u = this.userJson(node, principal);
          users.set(node, u);
        }
        return u;
      },
    };
  }

  /** The app principal acting on behalf of a place's person (or the principal standing in), and its reader. */
  appActor(place: Place, standingIn?: Principal): Reader {
    return this.reader(this.appPrincipalFor(place, standingIn));
  }

  appPrincipalFor(place: Place, standingIn?: Principal): Principal {
    return appPrincipal(this.app.id, String(this.root.model.definition.meta?.name ?? this.app.id), behalfOf(place, standingIn));
  }

  /** The principal standing in a session's place when it acts for no person. */
  private standingIn(place: Place): Principal | undefined {
    if (place.isPerson || place.session === null) return undefined;
    return this.sessions.get(place.session)?.principal;
  }

  makeEnv(cfg: EnvConfig, surface: Surface | null = null): Record<string, unknown> {
    const now = this.clock.now();
    const tz = cfg.timezone ?? 'UTC';
    return deepFreeze({
      now,
      today: dateIn(now, tz),
      timezone: tz,
      locale: cfg.locale ?? 'en-US',
      currency: cfg.currency === undefined ? null : cfg.currency,
      online: cfg.online ?? true,
      surface,
      invocation: null,
      host: cfg.host ?? DEFAULT_HOST,
    });
  }

  /** The environment of a place: its session's, or the host's own with no session. */
  envOf(place: Place): Record<string, unknown> {
    if (place.session !== null) {
      const s = this.sessions.get(place.session);
      if (s !== undefined) return s.env;
    }
    return this.hostEnv;
  }

  // Requests that replace an earlier answer

  async loadReplaced(): Promise<void> {
    const rec = await this.load(this.storageKey(this.root, '$replacing', 'shared', null));
    const list = own(rec?.value, 'entries');
    if (!Array.isArray(list)) return;
    for (const e of list) if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') this.replaced.set(e[0], e[1]);
  }

  async saveReplaced(): Promise<void> {
    const entries = [...this.replaced].slice(-1000);
    await this.saveInternal(this.storageKey(this.root, '$replacing', 'shared', null), () => ({ entries }));
  }

  /** Forgets the requests answered since they were withdrawn. */
  async pruneReplaced(): Promise<void> {
    let changed = false;
    for (const k of [...this.replaced.keys()]) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(k);
      } catch {
        parsed = undefined;
      }
      const [key, who] = Array.isArray(parsed) ? parsed : [];
      const info = this.requests.find((i) => i.key === key);
      let gone = info === undefined || info.status !== 'declared';
      if (!gone && info !== undefined) {
        const colon = typeof who === 'string' ? who.indexOf(':') : -1;
        const principal: Principal =
          typeof who === 'string' && colon > 0
            ? { id: who.slice(colon + 1), kind: who.slice(0, colon) as Principal['kind'], roles: [], onBehalfOf: null }
            : this.appPrincipalFor(this.ownerPlace);
        try {
          gone = statusOf(this.grants, this.app, info, principal) !== 'unanswered';
        } catch {
          gone = false;
        }
      }
      if (gone) {
        this.replaced.delete(k);
        changed = true;
      }
    }
    if (changed) await this.saveReplaced();
  }

  // Activity

  /**
   * Opens a session on the instance. Its principal must keep holding
   * access: whenever the session is used or counted, a principal whose
   * access was taken away or ran out ends it (core section 6.4).
   */
  attach(session: Session): void {
    session.allowed = () => !this.disposed && this.holdsAccess(session.principal, false);
    this.sessions.set(session.id, session);
    this.watchExpiry();
  }

  private expiryTimer: unknown = undefined;
  private expiryAt = Number.POSITIVE_INFINITY;

  /**
   * Ends sessions at the moment access runs out, not only when they are
   * next used: one timer at the earliest expiry among the instance's access
   * grants, set again whenever the store changes through the runtime and
   * when a session opens.
   */
  private watchExpiry(): void {
    if (this.disposed) return;
    let next = Number.POSITIVE_INFINITY;
    try {
      for (const g of this.grants.list({ kind: 'access', app: this.app, valid: true })) {
        if (g.expiresAt !== undefined) next = Math.min(next, msFromIso(g.expiresAt));
      }
    } catch {
      next = Number.POSITIVE_INFINITY;
    }
    if (next === this.expiryAt && this.expiryTimer !== undefined) return;
    if (this.expiryTimer !== undefined) this.clock.clearTimer(this.expiryTimer);
    this.expiryTimer = undefined;
    this.expiryAt = next;
    if (next === Number.POSITIVE_INFINITY || this.sessions.size === 0) return;
    const wait = next - msFromIso(this.clock.now());
    this.expiryTimer = this.clock.setTimer(
      () => {
        this.expiryTimer = undefined;
        this.expiryAt = Number.POSITIVE_INFINITY;
        this.grantsChanged();
      },
      wait > 0 ? wait : 1,
    );
  }

  /** Some session of a person (or of the principal standing in) is active. */
  personActive(placeKey: string): boolean {
    for (const s of this.sessions.values()) if (s.place.key === placeKey && s.isActive()) return true;
    return false;
  }

  /** The first active session of a person, when there is one. */
  activeSessionOf(placeKey: string): Session | undefined {
    for (const s of this.sessions.values()) if (s.place.key === placeKey && s.isActive()) return s;
    return undefined;
  }

  /** Some session is active: the app is active (core section 6.4). */
  anyActive(): boolean {
    for (const s of this.sessions.values()) if (s.isActive()) return true;
    return false;
  }

  /**
   * Whether a grant on a capability with the `background` trait is held
   * for the instance, which lets timed work run with no active session.
   */
  backgroundHeld(): boolean {
    const owner = this.appPrincipalFor(this.ownerPlace);
    for (const info of this.requests) {
      if (info.status !== 'declared' || info.kind !== 'capability' || info.alias === undefined) continue;
      const b = info.node.bindings.get(info.alias);
      if (b === undefined || !b.available || !b.traits.includes('background')) continue;
      try {
        if (statusOf(this.grants, this.app, info, owner) === 'held') return true;
      } catch {
        // A failing store counts as no grant.
      }
    }
    return false;
  }

  // Committed values

  /** The slot of a scope's values at a place, made when missing; undefined when the place has none (no session). */
  slotAt(node: AppNode, scope: Scope, place: Place): Slot | undefined {
    const key = slotKey(scope, place);
    if (key === null) return undefined;
    let s = node.slots.get(key);
    if (s === undefined) {
      s = emptySlot(scope, slotPlace(scope, place));
      node.slots.set(key, s);
    }
    return s;
  }

  /** The shared slot of a node. */
  sharedSlot(node: AppNode): Slot {
    return this.slotAt(node, 'shared', this.ownerPlace)!;
  }

  /** The initial value of a stored entry, as the instance evaluated it. */
  initialOf(node: AppNode, name: string): unknown {
    return node.initials.has(name) ? node.initials.get(name) : null;
  }

  private placeCacheKey(place: Place): string {
    return JSON.stringify([place.key, place.device, place.session]);
  }

  /** The node's stored and sourced values, flows, bookkeeping and source status at a place. */
  stage(node: AppNode, place: Place): Stage {
    let byPlace = this.stages.get(node);
    if (byPlace === undefined) {
      byPlace = new Map();
      this.stages.set(node, byPlace);
    }
    const key = this.placeCacheKey(place);
    const hit = byPlace.get(key);
    if (hit !== undefined && hit.gen === this.gen) return hit.stage;
    const values: Record<string, unknown> = {};
    const user = node.slots.get(userSlot(place.key));
    for (const e of node.model.entries.values()) {
      if (e.kind === 'derived') continue;
      if (e.kind === 'sourced') {
        define(values, e.name, user?.values.has(e.name) === true ? user.values.get(e.name) : null);
        continue;
      }
      const k = slotKey(e.scope, place);
      const s = k === null ? undefined : node.slots.get(k);
      define(values, e.name, s?.values.has(e.name) === true ? s.values.get(e.name) : this.initialOf(node, e.name));
    }
    const shared = node.slots.get(SHARED);
    const flows: Record<string, string> = {};
    const flowMeta: Record<string, Readonly<Record<string, FlowMeta>>> = {};
    for (const flow of node.model.flows.values()) {
      if (flow.collection === undefined) define(flows, flow.name, shared?.flows.get(flow.name) ?? flow.initial);
      const k = this.flowSlotKey(node, flow, place);
      const metas = k === null ? undefined : node.slots.get(k)?.flowMeta.get(flow.name);
      define(flowMeta, flow.name, metas ?? Object.freeze({}));
    }
    const sources: Record<string, SourceStatus> = {};
    for (const e of node.model.entries.values()) if (e.kind === 'sourced') define(sources, e.name, user?.sources.get(e.name) ?? IDLE);
    const stage: Stage = { values: Object.freeze(values), flows: Object.freeze(flows), flowMeta: Object.freeze(flowMeta), sources: Object.freeze(sources) };
    // Entries that did not change keep their identity, so derived values recompute only for what changed.
    const prev = hit?.stage;
    if (prev !== undefined && deepEqual(prev.flows, stage.flows)) (stage as { flows: Stage['flows'] }).flows = prev.flows;
    if (prev !== undefined && deepEqual(prev.sources, stage.sources)) (stage as { sources: Stage['sources'] }).sources = prev.sources;
    byPlace.set(key, { gen: this.gen, stage });
    if (byPlace.size > MAX_COMPOSITES) byPlace.delete(byPlace.keys().next().value!);
    return stage;
  }

  /** The slot key of a flow's bookkeeping at a place: the shared slot for a singleton, the collection's scope otherwise. */
  flowSlotKey(node: AppNode, flow: FlowModel, place: Place): string | null {
    return slotKey(this.flowScope(node, flow), place);
  }

  flowScope(node: AppNode, flow: FlowModel): Scope {
    if (flow.collection === undefined) return 'shared';
    return node.model.entries.get(flow.collection.entry)?.scope ?? 'session';
  }

  /** Whether a node's derived entries read `grants`, so that composite states depend on what is granted. */
  private readsGrants(node: AppNode): boolean {
    for (const e of node.model.entries.values()) if (e.kind === 'derived' && e.deps.has('grants')) return true;
    return false;
  }

  /**
   * A node's committed state at a place, for a reader: stored values from
   * the place's slots, sourced values of its person, and derived values
   * computed with `user` as the reader and `env` as the place's.
   */
  committed(node: AppNode, place: Place, reader: Reader, env: Record<string, unknown>): Committed {
    let byKey = this.composites.get(node);
    if (byKey === undefined) {
      byKey = new Map();
      this.composites.set(node, byKey);
    }
    const key = `${this.placeCacheKey(place)}#${reader.key}`;
    const hit = byKey.get(key);
    const grants = this.readsGrants(node) ? JSON.stringify(this.grantsRoot(node, reader.principal)) : '';
    if (hit !== undefined && hit.gen === this.gen && hit.env === env && hit.grants === grants) return hit.result;
    const stage = this.stage(node, place);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(stage.values)) define(out, k, stage.values[k]);
    const changed = new Set<Dep>();
    if (hit === undefined) changed.add('state.*');
    else {
      for (const k of Object.keys(stage.values)) if (stage.values[k] !== hit.stage.values[k]) changed.add(`state.${k}`);
      if (env !== hit.env) changed.add('env');
      if (grants !== hit.grants) changed.add('grants');
      if (stage.flows !== hit.stage.flows || stage.flowMeta !== hit.stage.flowMeta) changed.add('flows');
      if (stage.sources !== hit.stage.sources) changed.add('sources');
      // A part's values may have changed with anything that changed: what reads `parts` is computed again.
      if (node.children.size > 0 && hit.gen !== this.gen) changed.add('parts');
      for (const name of node.model.derivedOrder) define(out, name, hit.result.values[name]);
    }
    const derive = this.deriveFn(place, reader, env);
    const view = new View([], (n) => (n === node ? { ...stage, values: out } : this.committed(n as AppNode, place, reader, env)), derive);
    const names = changed.has('state.*') ? node.model.derivedOrder : affectedDerived(node.model, changed);
    for (const name of names) define(out, name, deepFreeze(derive(node, name, view, out)));
    const result: Committed = { values: Object.freeze(out), flows: stage.flows, flowMeta: stage.flowMeta, sources: stage.sources };
    byKey.set(key, { gen: this.gen, env, grants, stage, result });
    if (byKey.size > MAX_COMPOSITES) byKey.delete(byKey.keys().next().value!);
    return result;
  }

  /** Computes a derived entry for a reader at a place; a failure or a value of the wrong type yields null and a diagnostic. */
  private deriveFn(place: Place, reader: Reader, env: Record<string, unknown>) {
    // `env.surface` and `env.invocation` are null in `derive`.
    const denv = env['surface'] === null && env['invocation'] === null ? env : deepFreeze({ ...env, surface: null, invocation: null });
    return (sn: StateNode, name: string, view: View, state: Record<string, unknown>): unknown => {
      const node = sn as AppNode;
      const entry = node.model.entries.get(name);
      if (entry?.derive === undefined) return null;
      const scope = buildScope(view, node, { env: denv, user: reader.user(node), grants: this.grantsRoot(node, reader.principal), state }, this.capabilities(node));
      try {
        const v = evalExpr(node, entry.derive, scope);
        const problem = typeProblem(node.model.linked, entry.type, v);
        if (problem !== undefined) {
          this.diag(node, `derived state.${name} does not match its type (${problem}); it is null`, 'state.invalidValue', `/state/${name}/derive`, { place });
          return null;
        }
        return v;
      } catch (e) {
        this.diag(node, `derived state.${name} failed: ${messageOf(e)}`, 'expression.error', `/state/${name}/derive`, { place });
        return null;
      }
    };
  }

  /** A view of committed state at a place, for a reader, through `layers`. */
  view(place: Place, reader: Reader, env: Record<string, unknown>, layers: Layer[] = []): View {
    return new View(layers, (n) => this.committed(n as AppNode, place, reader, env), this.deriveFn(place, reader, env));
  }

  /** The scope of an expression read for a reader at a place. */
  baseScope(view: View, node: AppNode, reader: Reader, env: Record<string, unknown>, unit: UnitState | undefined, extra: Record<string, unknown> = {}): Record<string, unknown> {
    const grants = unit === undefined ? this.grantsRoot(node, reader.principal) : this.grantsOf(node, reader.principal, unit);
    const s = buildScope(view, node, { env, user: reader.user(node), grants }, this.capabilities(node));
    for (const k of Object.keys(extra)) define(s, k, extra[k]);
    return s;
  }

  // Storage

  storageKey(node: AppNode, entry: string, scope: StorageScope, place: Place | null): StorageKey {
    const person = scope === 'shared' || place === null ? '' : place.key;
    const device = scope === 'device' && place !== null ? (place.device ?? '') : '';
    return { app: this.app.id, instance: this.app.instance, scope, person, device, entry: node.storageEntry(entry) };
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

  /** Saves an internal record, retrying against a newer version a few times. Never throws. */
  async saveInternal(key: StorageKey, update: (current: unknown) => unknown): Promise<boolean> {
    for (let attempt = 0; attempt < 4 && !this.disposed; attempt++) {
      const rec = await this.load(key);
      try {
        const r = await this.storage.save(key, update(rec?.value), rec?.version ?? null);
        if (r.ok) return true;
      } catch (e) {
        this.diag(undefined, `storage could not be written (${key.entry}): ${messageOf(e)}`);
        return false;
      }
    }
    return false;
  }

  // Places

  /**
   * Makes sure the values of a place are loaded: the person's `user` values
   * and sourced values, and the device's values. A person new to the
   * instance is recorded; beyond `maxPeople` a new person is refused.
   */
  async ensurePlace(place: Place): Promise<void> {
    if (!this.loadedPeople.has(place.key)) {
      if (!this.people.has(place.key)) {
        if (this.people.size >= this.maxPeople) throw new RuntimeError('instance.forbidden', `this app instance keeps the values of at most ${this.maxPeople} people`);
        this.people.set(place.key, { owner: { ...place.owner }, name: place.name });
        await this.saveInternal(this.storageKey(this.root, '$people', 'shared', null), (cur) => {
          const list = Array.isArray(own(cur, 'people')) ? (own(cur, 'people') as unknown[]).filter(isObject) : [];
          if (!list.some((p) => p['key'] === place.key)) list.push({ key: place.key, id: place.owner.id, kind: place.owner.kind, name: place.name });
          return { people: list.slice(0, this.maxPeople) };
        });
      }
      for (const node of this.nodes) await this.loadSlot(node, 'user', place);
      this.loadedPeople.add(place.key);
    }
    if (place.device !== null) {
      const dk = JSON.stringify([place.key, place.device]);
      if (!this.loadedDevices.has(dk)) {
        for (const node of this.nodes) await this.loadSlot(node, 'device', place);
        this.loadedDevices.add(dk);
      }
    }
    this.driveAt(place);
  }

  /**
   * Brings the inputs parts' parents drive up to date at a place whose
   * values were just loaded, without firing anything: values loaded or
   * restored make no edge. The driven values are written to the place's
   * slots and saved with the next write.
   */
  driveAt(place: Place): void {
    if (!this.nodes.some((n) => n.driven.length > 0)) return;
    const actor = this.appActor(place, this.standingIn(place));
    const env = this.envOf(place);
    const layer = new Layer();
    const view = this.view(place, actor, env, [layer]);
    const c = new Cascade(view, env, place, null, actor, null);
    for (const node of this.nodes) for (const child of node.children.values()) this.drive(c, view, node, child);
    for (const [sn, d] of layer.deltas) {
      const node = sn as AppNode;
      for (const [name, value] of d.values) {
        const e = node.model.entries.get(name);
        if (e === undefined || e.kind !== 'stored') continue;
        this.slotAt(node, e.scope, place)?.values.set(name, value);
      }
    }
    if (layer.deltas.size > 0) this.gen++;
  }

  /** Reads the index of people from storage. */
  async loadPeople(): Promise<void> {
    const rec = await this.load(this.storageKey(this.root, '$people', 'shared', null));
    const list = own(rec?.value, 'people');
    if (!Array.isArray(list)) return;
    for (const p of list) {
      if (!isObject(p) || typeof p['key'] !== 'string' || typeof p['id'] !== 'string' || (p['kind'] !== 'person' && p['kind'] !== 'agent')) continue;
      if (this.people.size >= this.maxPeople) break;
      if (p['key'] !== refKey({ id: p['id'], kind: p['kind'] })) continue;
      this.people.set(p['key'], { owner: { id: p['id'], kind: p['kind'] }, name: typeof p['name'] === 'string' ? p['name'] : p['id'] });
    }
  }

  /** Loads the values of one scope at a place from storage into its slot, and watches them. */
  async loadSlot(node: AppNode, scope: 'shared' | 'user' | 'device', place: Place | null): Promise<void> {
    const key = slotKey(scope, place ?? this.ownerPlace);
    const slot = this.slotAt(node, scope, place ?? this.ownerPlace);
    if (key === null || slot === undefined) return;
    const watch: string[] = [];
    for (const e of node.model.entries.values()) {
      const kept = e.kind === 'stored' ? e.scope === scope : e.kind === 'sourced' && scope === 'user';
      if (!kept) continue;
      if (e.kind === 'sourced') {
        // The last value read for this person, kept from an earlier session, until the next read.
        const restored = await this.restoreSource(node, e.name, e.type, place!, slot);
        if (restored !== undefined) {
          slot.values.set(e.name, deepFreeze(restored.value));
          slot.sources.set(e.name, Object.freeze({ status: 'idle', error: null, updatedAt: restored.updatedAt }));
        }
        continue;
      }
      const rec = await this.load(this.storageKey(node, e.name, scope, place));
      slot.versions.set(e.name, rec?.version ?? null);
      slot.bases.set(e.name, rec?.value ?? this.initialOf(node, e.name));
      if (rec !== undefined) {
        const problem = typeProblem(node.model.linked, e.type, rec.value);
        if (problem === undefined) slot.values.set(e.name, deepFreeze(rec.value));
        else this.diag(node, `the stored value of state.${e.name} does not match its type and was replaced by its initial value (${problem})`, 'state.invalidValue');
      }
      watch.push(e.name);
    }
    for (const flow of node.model.flows.values()) {
      if (this.flowScope(node, flow) !== scope) continue;
      const entry = `$flow.${flow.name}`;
      const rec = await this.load(this.storageKey(node, entry, scope, place));
      slot.versions.set(entry, rec?.version ?? null);
      slot.bases.set(entry, stripClaim(rec?.value));
      const metas: Record<string, FlowMeta> = {};
      const storedMeta = own(rec?.value, 'meta');
      if (isObject(storedMeta)) {
        for (const k of Object.keys(storedMeta)) {
          const m = storedMeta[k];
          if (isObject(m) && typeof m['state'] === 'string' && typeof m['enteredAt'] === 'string' && hasOwn(flow.states, m['state'])) define(metas, k, Object.freeze(flowMetaOf(m['state'], m['enteredAt'], m['cause'])));
        }
      }
      if (flow.collection === undefined) {
        const st = own(rec?.value, 'state');
        const state = typeof st === 'string' && hasOwn(flow.states, st) ? st : flow.initial;
        slot.flows.set(flow.name, state);
        const m = own(metas, '') as FlowMeta | undefined;
        if (m === undefined || m.state !== state) define(metas, '', Object.freeze({ state, enteredAt: String(this.hostEnv['now']) }));
      }
      slot.flowMeta.set(flow.name, Object.freeze(metas));
      watch.push(entry);
    }
    this.reconcileSlot(node, slot, scope, place);
    this.gen++;
    this.watchSlot(node, key, scope, place, watch);
  }

  /** Brings the bookkeeping of collection flows kept in a freshly loaded slot in line with their collections. */
  private reconcileSlot(node: AppNode, slot: Slot, scope: Scope, place: Place | null): void {
    for (const flow of node.model.flows.values()) {
      if (flow.collection === undefined || this.flowScope(node, flow) !== scope) continue;
      const p = place ?? this.ownerPlace;
      const layer = new Layer();
      const view = this.view(p, this.appActor(p), this.hostEnv, [layer]);
      this.reconcileFlow(view, node, flow, String(this.hostEnv['now']));
      const d = layer.deltas.get(node);
      if (d === undefined) continue;
      slot.flowMeta.set(flow.name, Object.freeze(view.flowMetaAll(node, flow.name)));
      for (const [k, v] of d.values) slot.values.set(k, v);
    }
  }

  /** Watches a slot's persisted entries for saves made elsewhere (another host sharing the storage). */
  private watchSlot(node: AppNode, slotKeyName: string, scope: StorageScope, place: Place | null, entriesToWatch: string[]): void {
    const sub = this.storage.subscribe?.bind(this.storage);
    if (sub === undefined) return;
    const list = this.slotWatches.get(slotKeyName) ?? [];
    for (const name of entriesToWatch) {
      const key = this.storageKey(node, name, scope, place);
      try {
        list.push(sub(key, () => void this.applyRemote(node, slotKeyName, name, key)));
      } catch (e) {
        this.diag(node, `storage changes cannot be watched: ${messageOf(e)}`);
      }
    }
    this.slotWatches.set(slotKeyName, list);
  }

  /** Forgets the values of a slot (a session's, or a device's when its last session ends). */
  dropSlot(key: string, device?: { person: string; device: string }): void {
    for (const node of this.nodes) node.slots.delete(key);
    for (const off of this.slotWatches.get(key) ?? []) {
      try {
        off();
      } catch {
        // Ignore failures while tearing down.
      }
    }
    this.slotWatches.delete(key);
    if (device !== undefined) this.loadedDevices.delete(JSON.stringify([device.person, device.device]));
    this.gen++;
  }

  // Units

  /**
   * Queues a unit at a place: `body` runs inside a fresh cascade, then the
   * rules it triggers there, then the flush. A place whose session has ended
   * runs nothing.
   */
  serial(place: Place, body: (c: Cascade) => Promise<UnitOutcome>, o: { origin?: Origin | null; cause?: () => string } = {}): Promise<UnitOutcome> {
    return this.queue.run(async () => {
      if (this.disposed) return { ok: false, error: { code: 'action.failed', message: 'the app has been disposed' } };
      // Nothing runs for a session that ended, or on behalf of someone who no longer holds access.
      if (!this.placeLive(place)) return { ok: false, error: this.endedError(place) };
      try {
        await this.ensurePlace(place);
      } catch (e) {
        return { ok: false, error: toAppError(e) };
      }
      return this.cascade(place, body, o.origin ?? null, o.cause);
    });
  }

  /**
   * Whether work may run, or go on, at a place: its session still goes on,
   * or, with no session, the person (or the principal standing in) it is
   * done for still holds access.
   */
  placeLive(place: Place): boolean {
    if (this.disposed) return false;
    if (place.session !== null) {
      const s = this.sessions.get(place.session);
      return s !== undefined && this.check(s);
    }
    return this.holdsAccess(behalfOf(place), false);
  }

  /** Why work at a place cannot run: its session ended, or the principal it is for no longer holds access. */
  endedError(place: Place): AppError {
    const s = place.session === null ? undefined : this.sessions.get(place.session);
    const lost = place.session === null ? !this.disposed : s === undefined ? false : s.lostAccess;
    if (lost || (s === undefined && place.session !== null && this.lostSessions.has(place.session))) {
      return { code: 'grant.denied', message: 'this session has ended: its principal no longer holds access to the app' };
    }
    return { code: 'action.failed', message: 'the session has ended' };
  }

  workAlive(place: Place, origin: Origin | null): boolean {
    if (this.disposed) return false;
    if (origin !== null && !origin.session.live()) return false;
    return this.placeLive(place);
  }

  stopSignals(place: Place, origin: Origin | null): AbortSignal[] {
    const out = [this.stopped.signal];
    if (origin !== null) out.push(origin.session.ended.signal);
    const s = place.session === null ? undefined : this.sessions.get(place.session);
    if (s !== undefined) out.push(s.ended.signal);
    return out;
  }

  async cascade(place: Place, body: (c: Cascade) => Promise<UnitOutcome>, origin: Origin | null, cause?: () => string): Promise<UnitOutcome> {
    if (this.disposed) return { ok: false, error: { code: 'action.failed', message: 'the app has been disposed' } };
    const session = place.session === null ? null : (this.sessions.get(place.session) ?? null);
    // `env.now` is fixed for the duration of a unit.
    let env: Record<string, unknown>;
    if (session !== null) {
      session.env = this.makeEnv(session.envConfig);
      env = session.env;
    } else {
      this.hostEnv = this.makeEnv(this.hostEnvConfig);
      env = this.hostEnv;
    }
    const actor = this.appActor(place, this.standingIn(place));
    const c = new Cascade(this.view(place, actor, env), env, place, session, actor, origin);
    c.view.layers.push(c.layer);
    const outer = this.workPlace;
    this.workPlace = place;
    try {
      return await this.runCascade(c, body, actor, cause);
    } finally {
      this.workPlace = outer;
    }
  }

  private async runCascade(c: Cascade, body: (c: Cascade) => Promise<UnitOutcome>, actor: Reader, cause?: () => string): Promise<UnitOutcome> {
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
      const error = { code: 'rule.cascade', message: `rules triggered each other more than ${MAX_CASCADE} levels deep; every write of this work was discarded` };
      this.auditor.record({ kind: 'state', principal: actor.principal, cause: cause?.() ?? '', data: { discarded: true }, error });
      return { ok: false, error };
    }
    const flushed = await this.flush(c);
    if (!flushed.ok) {
      this.auditor.record({ kind: 'state', principal: actor.principal, cause: cause?.() ?? '', data: { discarded: true }, error: flushed.error });
      // Work that already failed reports its own failure; its writes are discarded either way.
      return out.ok ? { ok: false, error: flushed.error } : out;
    }
    return out;
  }

  /** A frame for steps the app runs on its own (rules, timers), acting for the place's person. */
  appFrame(c: Cascade, node: AppNode, view: View, cause: string, roots: Frame['roots']): Frame {
    return {
      rt: this,
      node,
      view,
      env: c.env,
      principal: c.actor.principal,
      place: c.place,
      origin: null,
      caller: null,
      surface: null,
      roots,
      locals: {},
      cause,
      unit: c.unit,
      taint: { on: false },
      handler: false,
      confirmed: false,
    };
  }

  /** A frame for a session's principal. */
  callerFrame(c: Cascade, node: AppNode, view: View, cause: string, caller: Caller, roots: Frame['roots'], handler: boolean): Frame {
    return {
      rt: this,
      node,
      view,
      env: deepFreeze({ ...c.env, surface: caller.surface }),
      principal: caller.principal,
      place: c.place,
      origin: c.origin,
      caller,
      surface: caller.surface,
      roots,
      locals: {},
      cause,
      unit: c.unit,
      taint: { on: false },
      handler,
      confirmed: false,
    };
  }

  // Commit

  /** The value of every `becomes` trigger at the cascade's place, as the app acting there sees it. */
  private becomesAt(view: View, c: Cascade, env: Record<string, unknown>): Map<AppNode, Map<string, boolean>> {
    const out = new Map<AppNode, Map<string, boolean>>();
    for (const n of this.nodes) {
      const m = new Map<string, boolean>();
      for (const r of n.model.rules) {
        if (r.kind !== 'becomes' || r.becomes === undefined) continue;
        m.set(r.name, evalGuard(n, r.becomes, this.baseScope(view, n, c.actor, env, c.unit), (msg) => this.diag(n, msg, 'expression.error', `/rules/${r.name}/when/becomes`), this.questions(view, n, c.actor.principal, env, c.unit)));
      }
      out.set(n, m);
    }
    return out;
  }

  /**
   * Commits a transaction layer into the cascade, then works out what
   * changed at the cascade's place and queues the rules it triggers there
   * one level deeper. Returns the id of the record of the commit (or
   * `cause` when nothing changed).
   */
  commit(
    c: Cascade,
    txn: Layer,
    depth: number,
    cause: string,
    opts: { fireRules?: boolean; before?: Map<AppNode, Readonly<Record<string, unknown>>>; becomes?: Map<AppNode, Map<string, boolean>>; quiet?: boolean } = {},
  ): string {
    const fire = opts.fireRules !== false;
    const before = new Map<AppNode, { state: Readonly<Record<string, unknown>>; flows: Readonly<Record<string, string>>; sources: Readonly<Record<string, SourceStatus>> }>();
    for (const n of this.nodes) before.set(n, { state: opts.before?.get(n) ?? c.view.state(n), flows: c.view.flows(n), sources: c.view.sources(n) });
    // A trigger is tested where the change happens: before and after, with the values of this place.
    const prevBecomes = opts.becomes ?? (txn.empty ? undefined : this.becomesAt(c.view, c, c.env));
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
    const recordOf = new Map<string, string>();
    if (changedByNode.size > 0 || events.length > 0) {
      if (opts.quiet !== true) record = this.recordChanges(c, changedByNode, writers, events, cause, recordOf);
      c.commits.push(changedByNode);
      c.events.push(...events);
    }
    const causeOf = (n: AppNode, key: string): string => recordOf.get(`${n.path.join('.')}|${key}`) ?? record;
    const nowBecomes = prevBecomes === undefined && changedByNode.size === 0 ? undefined : this.becomesAt(c.view, c, c.env);

    for (const n of this.nodes) {
      const keys = changedByNode.get(n);
      for (const r of n.model.rules) {
        if (fire && r.kind === 'becomes' && prevBecomes !== undefined && nowBecomes !== undefined) {
          const was = prevBecomes.get(n)?.get(r.name) === true;
          const is = nowBecomes.get(n)?.get(r.name) === true;
          if (is && !was) c.pending.push({ node: n, rule: r, event: null, hasEvent: false, depth: depth + 1, cause: record, trigger: 'becomes' });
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
      if (keys !== undefined) this.sourcesToRead(c, n, keys, record, causeOf);
    }
    if (fire) for (const ev of events) this.route(c, ev.node as AppNode, ev.name, ev.payload, depth + 1, record, ev.tainted === true);
    return record;
  }

  /**
   * The sourced entries whose `with` reads something a commit changed. The
   * place's person's value is read again. When what changed is kept for
   * the instance (a `shared` value, a singleton flow, a part's export), the
   * `with` of every other person with a session is evaluated too, and their
   * value is read when their input changed (core section 7.1, `change`).
   */
  private sourcesToRead(c: Cascade, n: AppNode, keys: string[], record: string, causeOf: (n: AppNode, key: string) => string): void {
    const deps = new Set<Dep>(keys.map((k) => (k.startsWith('state.') ? k : k.split('.')[0]!)));
    for (const e of n.model.entries.values()) {
      if (e.source === undefined || !e.source.onChange) continue;
      const hit = [...e.source.deps].find((d) => deps.has(d) || (d === 'state.*' && keys.some((k) => k.startsWith('state.'))));
      if (hit === undefined) continue;
      const cause = hit.startsWith('state.') && hit !== 'state.*' ? causeOf(n, hit) : record;
      c.refresh.set(`${pathKey(n, e.name)}|${c.place.key}`, { node: n, name: e.name, place: c.place, cause });
      const entry = hit.startsWith('state.') && hit !== 'state.*' ? n.model.entries.get(hit.slice(6)) : undefined;
      const instanceWide = entry === undefined ? hit === 'flows' || hit === 'parts' || hit === 'state.*' : entry.kind === 'stored' && entry.scope === 'shared';
      if (!instanceWide) continue;
      const others = new Map<string, Session>();
      for (const s of this.sessions.values()) if (s.live() && s.place.key !== c.place.key && !others.has(s.place.key)) others.set(s.place.key, s);
      for (const s of others.values()) {
        const k = `${pathKey(n, e.name)}|${s.place.key}`;
        // Another person's value is read at their place, with no session of theirs.
        if (!c.refresh.has(k)) c.refresh.set(k, { node: n, name: e.name, place: placeOfRef(s.place.owner, s.place.name), cause, ifChanged: true });
      }
    }
  }

  /**
   * Writes the state records of one commit. A change names as its cause the
   * record of the work whose step wrote it (a nested action, a part's
   * action, a flow transition), so a commit that holds writes of several
   * such works gives one record per work. Keys no step wrote go in the main
   * record. Returns the main record's id and fills `recordOf`.
   */
  private recordChanges(c: Cascade, changedByNode: Map<AppNode, string[]>, writers: Map<AppNode, Map<string, string>>, events: RaisedEvent[], cause: string, recordOf: Map<string, string>): string {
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
      const id = this.auditor.record({ kind: 'state', principal: c.actor.principal, cause: writer, data: { changes, events: isMain ? eventNames : [] } }) || writer;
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
    for (const node of this.nodes) for (const child of node.children.values()) this.drive(c, c.view, node, child);
    for (const node of this.nodes) {
      // Elements the transaction added (also ones removed and added again) start their state's bookkeeping anew.
      const added = c.layer.added.get(node);
      for (const flow of node.model.flows.values()) {
        if (flow.collection !== undefined) this.reconcileFlow(c.view, node, flow, String(c.env['now']), added?.get(flow.name));
      }
    }
    c.layer.added.clear();
  }

  /** Writes a part's driven inputs from the parent's `with`, evaluated as the app acting at the place. */
  drive(c: Cascade, view: View, parent: AppNode, child: AppNode): void {
    const withs = child.part?.with;
    if (!isObject(withs)) return;
    let scope: Record<string, unknown> | undefined;
    for (const [input, expr] of Object.entries(withs)) {
      const path = child.model.inputs.get(input);
      if (path === undefined || path.length === 0) continue;
      scope ??= this.baseScope(view, parent, c.actor, c.env, c.unit);
      let v: unknown;
      try {
        v = evalValue(parent, expr, scope, { questions: this.questions(view, parent, c.actor.principal, c.env, c.unit) });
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
      // A driven input never changes the state of a flow over a collection it holds.
      const fields = flowFieldsWhole(child, entry, raw, next);
      if ('problem' in fields) {
        this.diag(parent, `the input ${input} of part ${child.name} is not written: ${fields.problem}`, 'flow.fieldWrite', `/parts/${child.name}/with/${input}`);
        continue;
      }
      next = fields.value;
      const model = child.model.entries.get(entry);
      const problem = model === undefined ? 'no such entry' : typeProblem(child.model.linked, model.type, next, c.unit.patterns);
      if (problem !== undefined) {
        this.diag(parent, `the input ${input} of part ${child.name} does not match its type (${problem})`, 'state.invalidValue', `/parts/${child.name}/with/${input}`);
        continue;
      }
      view.write(child, entry, next, undefined, 'added' in fields ? fields.added : undefined);
    }
  }

  /** Fills the state field of new elements and records when each element entered its state. */
  reconcileFlow(view: View, node: AppNode, flow: FlowModel, now: string, restart?: ReadonlySet<string>): void {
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
      if (m === undefined || m.state !== st || (restart?.has(k) === true && m.enteredAt !== now)) view.setFlowMeta(node, flow.name, k, { state: st, enteredAt: now });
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
      const scope = this.baseScope(c.view, node, c.actor, c.env, c.unit, { event: roots.event ?? null });
      const ok = evalGuard(node, rule.rule.if, scope, (m) => this.diag(node, m, 'expression.error', `/rules/${rule.name}/if`), this.questions(c.view, node, c.actor.principal, c.env, c.unit));
      if (!ok) return;
    }
    // A rule whose guard holds at a depth past the bound would extend the cascade too far.
    if (t.depth > MAX_CASCADE) {
      c.overflow = true;
      return;
    }
    const fired = this.auditor.record({
      kind: 'rule',
      principal: c.actor.principal,
      cause: t.cause,
      data: { rule: rule.name, part: node.path, trigger: t.trigger, depth: t.depth, phase: 'fire' },
    });
    const txn = new Layer();
    const view = this.view(c.place, c.actor, c.env, [...c.view.layers, txn]);
    const frame = this.appFrame(c, node, view, fired, roots);
    // The rule firing is the outermost invocation of its steps.
    frame.env = deepFreeze({ ...c.env, invocation: fired === '' ? null : fired });
    frame.taint.on = t.tainted === true || (typeof rule.rule.if === 'string' && this.taints(node, rule.rule.if, true));
    try {
      await execSteps(frame, rule.rule.do);
      while (view.layers.length > c.view.layers.length + 1) view.pop();
      this.commit(c, txn, t.depth, fired);
      this.auditor.record({ kind: 'rule', principal: c.actor.principal, cause: fired, data: { rule: rule.name, part: node.path, phase: 'result' } });
    } catch (e) {
      const error = toAppError(e);
      this.diag(node, `rule ${rule.name} failed: ${error.code}: ${error.message}`, error.code, `/rules/${rule.name}`);
      this.auditor.record({ kind: 'rule', principal: c.actor.principal, cause: fired, data: { rule: rule.name, part: node.path, phase: 'result' }, error: recordable(error, frame.taint) });
    }
  }

  /** Runs every lifecycle rule of a kind across the tree in a session, as a unit of its own. */
  fireLifecycle(kind: 'install' | 'open' | 'close', session: Session, cause: string): Promise<UnitOutcome> {
    return this.serial(session.place, async (c) => {
      for (const node of this.nodes) {
        for (const r of node.model.rules) {
          if (r.kind === 'lifecycle' && r.lifecycle === kind) c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause, trigger: `lifecycle:${kind}` });
        }
      }
      return { ok: true };
    });
  }

  /** Fires, in a session that opens, every `becomes` rule marked `initial` whose condition holds there. */
  fireInitialBecomes(session: Session, cause: string): Promise<UnitOutcome> {
    return this.serial(session.place, async (c) => {
      for (const node of this.nodes) {
        for (const r of node.model.rules) {
          if (r.kind !== 'becomes' || !r.initial || r.becomes === undefined) continue;
          const holds = evalGuard(node, r.becomes, this.baseScope(c.view, node, c.actor, c.env, c.unit), (m) => this.diag(node, m, 'expression.error', `/rules/${r.name}/when/becomes`), this.questions(c.view, node, c.actor.principal, c.env, c.unit));
          if (holds) c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause, trigger: 'becomes' });
        }
      }
      return { ok: true };
    });
  }

  // Flush

  private async flush(c: Cascade): Promise<UnitOutcome> {
    // Work whose instance stopped, or whose session ended, while it ran saves nothing and changes nothing.
    if (!this.placeLive(c.place) || (c.origin !== null && !c.origin.session.live())) {
      return { ok: false, error: { code: 'action.failed', message: 'the work was stopped: its session ended or the app stopped while it ran' } };
    }
    type Write = { node: AppNode; name: string; value: unknown; slot: Slot | undefined; scope: Scope; persist: boolean };
    const writes: Write[] = [];
    for (const [sn, delta] of c.layer.deltas) {
      const node = sn as AppNode;
      for (const [name, value] of delta.values) {
        const e = node.model.entries.get(name);
        if (e === undefined || e.kind === 'derived') continue;
        if (e.kind === 'sourced') {
          writes.push({ node, name, value, slot: this.slotAt(node, 'user', c.place), scope: 'user', persist: false });
          continue;
        }
        // With no session, `session` and `device` values hold their initial values: the write is dropped.
        if (slotKey(e.scope, c.place) === null) continue;
        const persist = e.scope !== 'session' && !c.synced.has(pathKey(node, name));
        writes.push({ node, name, value, slot: this.slotAt(node, e.scope, c.place), scope: e.scope, persist });
      }
    }
    const saving = writes.filter((w) => w.persist);
    // Entries that may be rejected are saved first, so a rejection leaves nothing else saved.
    saving.sort((a, b) => Number(b.node.model.entries.get(b.name)!.conflict === 'reject') - Number(a.node.model.entries.get(a.name)!.conflict === 'reject'));
    const saved: { w: Write; key: StorageKey; previous: unknown }[] = [];
    for (const w of saving) {
      const key = this.storageKey(w.node, w.name, w.scope as StorageScope, c.place);
      const previous = w.slot!.bases.get(w.name) ?? null;
      const r = await this.persist(w.node, w.name, key, w.value, w.slot!);
      if (!r.ok) {
        // Saves already made are taken back, unless the instance stopped: what replaced it owns storage now.
        for (const s of this.disposed ? [] : saved.reverse()) {
          try {
            const back = await this.storage.save(s.key, s.previous, s.w.slot!.versions.get(s.w.name) ?? null);
            if (back.ok) {
              s.w.slot!.versions.set(s.w.name, back.version);
              s.w.slot!.bases.set(s.w.name, s.previous);
            }
          } catch {
            // Best effort: the entry keeps the newer value in storage.
          }
        }
        return r;
      }
      saved.push({ w, key, previous });
      if (!deepEqual(r.value, w.value)) w.value = deepFreeze(r.value);
    }
    for (const w of writes) w.slot!.values.set(w.name, w.value);
    // Flows, their bookkeeping and the status of sources.
    for (const [sn, delta] of c.layer.deltas) {
      const node = sn as AppNode;
      for (const [flow, st] of delta.flows) this.sharedSlot(node).flows.set(flow, st);
      for (const flowName of delta.flowMeta.keys()) {
        const flow = node.model.flows.get(flowName);
        if (flow === undefined) continue;
        this.slotAt(node, this.flowScope(node, flow), c.place)?.flowMeta.set(flowName, Object.freeze(c.view.flowMetaAll(node, flowName)));
      }
      for (const [name, status] of delta.sources) this.slotAt(node, 'user', c.place)!.sources.set(name, status);
    }
    await this.persistFlows(c);
    if (c.layer.deltas.size > 0) this.gen++;
    const env = this.envTold;
    this.envTold = false;
    this.notify(c, env);
    this.syncFlowTimers();
    for (const r of c.refresh.values()) this.requestRefresh(r.node, r.name, r.place, r.cause, r.ifChanged === true);
    return { ok: true };
  }

  private async persist(node: AppNode, name: string, key: StorageKey, value: unknown, slot: Slot): Promise<{ ok: true; value: unknown } | { ok: false; error: AppError }> {
    const e = node.model.entries.get(name)!;
    let expected = slot.versions.get(name) ?? null;
    let candidate = value;
    for (let attempt = 0; attempt < 8; attempt++) {
      // An instance that stopped, or was replaced by an update, while this work was saving saves nothing more.
      if (this.disposed) return { ok: false, error: { ...STOPPED_SAVING } };
      let r;
      try {
        r = await this.storage.save(key, candidate, expected);
      } catch (err) {
        return { ok: false, error: { code: 'action.failed', message: `state.${name} could not be saved: ${messageOf(err)}` } };
      }
      if (isObject(r) && r.ok === true && typeof r.version === 'string') {
        slot.versions.set(name, r.version);
        slot.bases.set(name, candidate);
        return { ok: true, value: candidate };
      }
      const current = isObject(r) ? (r as { current?: StoredRecord }).current : undefined;
      const policy = e.scope === 'device' ? 'lastWrite' : e.conflict;
      const outcome = resolveConflict({ policy, base: slot.bases.get(name) ?? null, ours: value, theirs: current?.value ?? null, ...(e.key === undefined ? {} : { key: e.key }) });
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
        if (scope === 'session') continue;
        const slot = this.slotAt(node, scope, c.place);
        if (slot === undefined) continue;
        const record: Record<string, unknown> = { meta: { ...(slot.flowMeta.get(name) ?? {}) } };
        if (flow.collection === undefined) record['state'] = slot.flows.get(name) ?? flow.initial;
        const entry = `$flow.${name}`;
        // Saving what storage already holds would echo changes between hosts forever.
        if (deepEqual(stripClaim(slot.bases.get(entry)), record)) continue;
        const key = this.storageKey(node, entry, scope, c.place);
        for (let attempt = 0; attempt < 4 && !this.disposed; attempt++) {
          try {
            const r = await this.storage.save(key, record, slot.versions.get(entry) ?? null);
            if (r.ok) {
              slot.versions.set(entry, r.version);
              slot.bases.set(entry, record);
              break;
            }
            slot.versions.set(entry, r.current?.version ?? null);
          } catch (e) {
            this.diag(node, `the state of flow ${name} could not be saved: ${messageOf(e)}`);
            break;
          }
        }
      }
    }
  }

  /**
   * Tells each session what it now sees differently, and delivers the app
   * events of the flushed work to the sessions of the person it was done
   * for. Listeners only ever see state that was flushed.
   */
  private notify(c: Cascade, env: boolean): void {
    this.tellSessions(env);
    if (c.events.length === 0) return;
    const at = String(c.env['now']);
    for (const s of [...this.sessions.values()]) {
      if (s.place.key !== c.place.key || !this.check(s)) continue;
      for (const ev of c.events) {
        const n = ev.node as AppNode;
        if (s.principal.kind === 'agent') {
          // An agent observes only the events the agent surface lists, on the root handle, by name and time:
          // an app event of the root, or a part's exported event as `part.name`; never a payload.
          const name = n === this.root ? ev.name : n.parent === this.root && n.model.exportedEvents.has(ev.name) ? `${n.name}.${ev.name}` : undefined;
          if (name !== undefined && this.agentReach(s.principal, 'event', name) !== undefined) this.deliver(s, this.root, name, null, at);
          continue;
        }
        this.deliver(s, n, ev.name, ev.payload);
        if (n.parent !== undefined && n.model.exportedEvents.has(ev.name)) this.deliver(s, n.parent, `${n.name}.${ev.name}`, ev.payload);
      }
    }
  }

  private deliver(session: Session, node: AppNode, name: string, payload: unknown, at?: string): void {
    for (const l of [...(session.eventListeners.get(node) ?? [])]) {
      try {
        l(at === undefined ? { name, payload } : { name, payload, at });
      } catch {
        // A listener that throws does not affect the app.
      }
    }
  }

  /** What is granted changed: timed work that needs a background grant may start or stop, and sessions may see it. */
  grantsChanged(): void {
    if (this.disposed) return;
    this.checkSessions();
    if (this.disposed) return;
    void this.pruneReplaced();
    this.releasePeople();
    this.timers.resync();
    this.tellSessions();
    this.watchExpiry();
  }

  /**
   * Compares what each subscribed session sees now with what it was last
   * told, and tells it what changed. With `env`, a session also hears that
   * its environment moved on (the minute refresh, or a change of a field);
   * the environment a unit of work fixes for itself is not news.
   */
  tellSessions(env = false): void {
    for (const s of [...this.sessions.values()]) {
      if (!this.check(s)) continue;
      for (const [node, listeners] of s.changeListeners) {
        if (listeners.size === 0) continue;
        const keys = s.principal.kind === 'agent' ? this.agentChanges(s, node, env) : this.changesFor(s, node, env);
        if (keys.length === 0) continue;
        for (const l of [...listeners]) {
          try {
            l({ changed: [...keys] });
          } catch {
            // A listener that throws does not affect the app.
          }
        }
      }
    }
  }

  /**
   * What an agent's session is told changed: only resources the agent may
   * read through the agent surface (a part's as `state.part.name`), with
   * their sources, and its environment; nothing of flows or of parts it
   * cannot read. Only on the root handle.
   */
  private agentChanges(session: Session, node: AppNode, env: boolean): string[] {
    if (node !== this.root) return [];
    const out: string[] = [];
    for (const k of this.changesFor(session, node, env)) {
      if (k.startsWith('env.')) out.push(k);
      else if ((k.startsWith('state.') || k.startsWith('sources.')) && this.agentReach(session.principal, 'resource', k.slice(k.indexOf('.') + 1)) !== undefined) out.push(k);
    }
    for (const [partName, child] of node.children) {
      for (const k of this.changesFor(session, child, false)) {
        if (!k.startsWith('state.')) continue;
        const name = `${partName}.${k.slice(6)}`;
        if (this.agentReach(session.principal, 'resource', name) !== undefined) out.push(`state.${name}`);
      }
    }
    return out;
  }

  /** What a session sees differently of a node since it was last told, and remembers the new state. */
  changesFor(session: Session, node: AppNode, env = false): string[] {
    const reader = this.reader(session.principal);
    const now = this.committed(node, session.place, reader, session.env);
    const last = session.seen.get(node);
    session.seen.set(node, { state: now, env: env || last === undefined ? session.env : last.env });
    if (last === undefined) return [];
    const keys = changedEntries(last.state.values, now.values).map((x) => `state.${x}`);
    for (const k of new Set([...Object.keys(last.state.flows), ...Object.keys(now.flows)])) if (own(last.state.flows, k) !== own(now.flows, k)) keys.push(`flows.${k}`);
    if (last.state.flowMeta !== now.flowMeta && !deepEqual(last.state.flowMeta, now.flowMeta)) for (const k of Object.keys(now.flowMeta)) if (!deepEqual(own(last.state.flowMeta, k), own(now.flowMeta, k)) && !keys.includes(`flows.${k}`)) keys.push(`flows.${k}`);
    for (const k of Object.keys(now.sources)) if (!deepEqual(own(last.state.sources, k), own(now.sources, k))) keys.push(`sources.${k}`);
    for (const [name, child] of node.children) {
      const before = last.state.values;
      void before;
      const exported = child.model.exportedState;
      if (exported.length === 0) continue;
      const childNow = this.committed(child, session.place, reader, session.env);
      const childSeen = session.seen.get(child);
      if (childSeen !== undefined && exported.some((e) => !deepEqual(own(childSeen.state.values, e), own(childNow.values, e)))) keys.push(`parts.${name}`);
    }
    if (env && last.env !== session.env) {
      if (last.env['now'] !== session.env['now']) keys.push('env.now');
      if (last.env['today'] !== session.env['today']) keys.push('env.today');
      if (last.env['online'] !== session.env['online']) keys.push('env.online');
      for (const f of ['timezone', 'locale', 'currency'] as const) if (last.env[f] !== session.env[f]) keys.push(`env.${f}`);
    }
    return keys;
  }

  // Sourced entries

  /**
   * Asks for a read of a sourced entry for one person (core section 7.1).
   * At most one read per entry and person is in flight. A request that
   * arrives before the pending read has evaluated its input is answered by
   * that read, so a schedule that fell due several times reads once. A
   * request that arrives while the read is in flight causes exactly one more
   * read after it. `cause` is the record that led to the request, or a
   * function that writes one; it is called only when the request leads to a
   * read. With `ifChanged`, the read happens only when the person's input
   * differs from the input of their last read.
   */
  requestRefresh(node: AppNode, name: string, place: Place, cause: string | (() => string), ifChanged = false): void {
    if (this.disposed) return;
    const key = `${pathKey(node, name)}|${place.key}`;
    const running = this.refreshing.get(key);
    if (running !== undefined) {
      if (!running.started) {
        if (!ifChanged) running.ifChanged = false;
        return;
      }
      if (!running.again) {
        running.again = true;
        running.ifChanged = ifChanged;
        running.place = place;
        running.cause = typeof cause === 'function' ? cause() : cause;
      } else {
        if (!ifChanged) running.ifChanged = false;
        if (typeof cause === 'string') running.cause = cause;
      }
      return;
    }
    const st: RefreshState = { again: false, started: false, cause: '', place, ifChanged };
    st.cause = typeof cause === 'function' ? cause() : cause;
    this.refreshing.set(key, st);
    const work = (async () => {
      try {
        do {
          st.again = false;
          st.started = false;
          await this.refreshOnce(node, name, st);
        } while (st.again && !this.disposed);
      } catch (e) {
        this.diag(node, `refreshing state.${name} failed unexpectedly: ${messageOf(e)}`, 'action.failed', undefined, { place, provider: true });
      } finally {
        this.refreshing.delete(key);
      }
    })();
    void this.queue.track(work);
  }

  /** A place to read at: the given one while its session lasts, otherwise the person with no session. */
  private livePlace(place: Place): Place {
    if (place.session === null || this.sessions.get(place.session)?.disposed === false) return place;
    return placeOfRef(place.owner, place.name);
  }

  private async refreshOnce(node: AppNode, name: string, st: RefreshState): Promise<void> {
    const entry = node.model.entries.get(name);
    const src = entry?.source;
    if (entry === undefined || src === undefined) return;
    let input: unknown;
    let previous: SourceStatus | undefined;
    let cause = st.cause;
    let skip = false;
    const place = this.livePlace(st.place);
    const lastKey = `${pathKey(node, name)}|${place.key}`;
    const prep = await this.serial(place, async (c) => {
      // From here on, a new request needs a read of its own.
      st.started = true;
      cause = st.cause;
      const txn = new Layer();
      const view = this.view(c.place, c.actor, c.env, [c.layer, txn]);
      previous = own(view.sources(node), name) as SourceStatus | undefined;
      try {
        if (src.when !== undefined) notImplemented('source.when');
        if (src.pages !== undefined && src.pages !== 1) notImplemented('source.pages');
        // `source.with` is evaluated as the app acting on behalf of the person whose value is read.
        input = src.with === undefined ? {} : evalValue(node, src.with, this.baseScope(view, node, c.actor, c.env, c.unit), { questions: this.questions(view, node, c.actor.principal, c.env, c.unit) });
        if (st.ifChanged && this.lastInput.has(lastKey) && deepEqual(this.lastInput.get(lastKey), input)) {
          skip = true;
          return { ok: true };
        }
        this.lastInput.set(lastKey, input);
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
    if (!prep.ok || skip || this.disposed) return;
    let output: unknown;
    let error: AppError | undefined;
    const principal = this.appPrincipalFor(place, this.standingIn(place));
    try {
      output = await this.gate.call(node, src.call, input, {
        principal,
        place,
        origin: null,
        surface: null,
        cause,
        env: this.envOf(place),
        redactInput: this.taints(node, src.with),
        redactOutput: entry.sensitive,
        source: name,
      });
    } catch (e) {
      error = toAppError(e, 'capability.failed');
    }
    await this.serial(this.livePlace(place), async (c) => {
      const txn = new Layer();
      const view = this.view(c.place, c.actor, c.env, [c.layer, txn]);
      if (error === undefined) {
        const problem = typeProblem(node.model.linked, entry.type, output, c.unit.patterns);
        if (problem !== undefined) error = { code: 'state.invalidValue', message: `the result for state.${name} does not match its type (${problem})` };
      }
      if (error === undefined) {
        view.write(node, name, output);
        view.setSource(node, name, { status: 'ready', error: null, updatedAt: String(c.env['now']) });
        await this.saveSource(node, name, output, String(c.env['now']), c.place);
      } else {
        this.diag(node, `state.${name} could not be read: ${error.code}: ${error.message}`, error.code, `/state/${name}/source`);
        view.setSource(node, name, { status: 'error', error, updatedAt: previous?.updatedAt ?? null });
      }
      this.commit(c, txn, 0, cause);
      return { ok: true };
    });
  }

  /**
   * Keeps the last value read for a sourced entry, for the person it was
   * read for, under the internal entry `$source.<name>` with `user` scope.
   * A failure to save is a diagnostic.
   */
  private async saveSource(node: AppNode, name: string, value: unknown, updatedAt: string, place: Place): Promise<void> {
    const entry = `$source.${name}`;
    const key = this.storageKey(node, entry, 'user', place);
    const slot = this.slotAt(node, 'user', place)!;
    let expected = slot.versions.get(entry) ?? null;
    for (let attempt = 0; attempt < 4 && !this.disposed; attempt++) {
      try {
        const r = await this.storage.save(key, { value, updatedAt }, expected);
        if (r.ok) {
          slot.versions.set(entry, r.version);
          return;
        }
        // Another host saved first for the same person; the newer read wins.
        expected = r.current?.version ?? null;
      } catch (e) {
        this.diag(node, `the last value of state.${name} could not be kept: ${messageOf(e)}`);
        return;
      }
    }
  }

  /** The last value read for a sourced entry, kept for a person, when it still matches the entry's type. */
  private async restoreSource(node: AppNode, name: string, type: TypeRef, place: Place, slot: Slot): Promise<{ value: unknown; updatedAt: string | null } | undefined> {
    const entry = `$source.${name}`;
    const rec = await this.load(this.storageKey(node, entry, 'user', place));
    slot.versions.set(entry, rec?.version ?? null);
    if (rec === undefined || !isObject(rec.value) || !hasOwn(rec.value, 'value')) return undefined;
    const value = rec.value['value'];
    if (typeProblem(node.model.linked, type, value) !== undefined) {
      this.diag(node, `the kept value of state.${name} does not match its type and was ignored`, 'state.invalidValue');
      return undefined;
    }
    const at = rec.value['updatedAt'];
    return { value, updatedAt: typeof at === 'string' ? at : null };
  }

  /** `open`: the sourced entries of the person whose session opens are read. */
  refreshOnOpen(session: Session, cause: string): void {
    for (const node of this.nodes) {
      for (const e of node.model.entries.values()) if (e.source?.onOpen === true) this.requestRefresh(node, e.name, session.place, cause);
    }
  }

  // Timers

  /** Starts the instance's own timers: background `every` rules, timed source reads and the environment of work with no session. */
  startTimers(): void {
    const unattended = (): boolean => !this.anyActive() && this.backgroundHeld();
    for (const node of this.nodes) {
      for (const r of node.model.rules) {
        // With no active session and a background grant held: once per interval for the instance, on behalf of the owner.
        // A trigger marked `foreground` runs only while a surface is active, whatever grant is held.
        if (r.kind !== 'every' || r.every === undefined || r.foreground) continue;
        this.timers.add({
          id: `instance:rule:${node.path.join('.')}:${r.name}`,
          every: r.every,
          gated: true,
          active: unattended,
          fire: () => {
            if (!unattended()) return;
            this.queueOnce(`instance:rule:${JSON.stringify([node.path, r.name])}`, () =>
              this.serial(this.ownerPlace, async (c) => {
                c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause: '', trigger: `every:${r.every}` });
                return { ok: true };
              }),
            );
          },
        });
      }
      for (const e of node.model.entries.values()) {
        const every = e.source?.every;
        if (every === undefined) continue;
        // A timed read names a record of its timer as its cause, written only when the timer leads to a read.
        const timer = (place: Place) => (): string =>
          this.auditor.record({ kind: 'timer', principal: this.appPrincipalFor(place, this.standingIn(place)), data: { source: e.name, part: node.path, every } });
        this.timers.add({
          id: `instance:source:${pathKey(node, e.name)}`,
          every,
          gated: true,
          active: () => this.anyActive() || this.backgroundHeld(),
          fire: () => {
            // The value of each person with an active session; with none and a background grant, the owner's.
            const people = new Map<string, Session>();
            for (const s of this.sessions.values()) if (s.isActive() && !people.has(s.place.key)) people.set(s.place.key, s);
            if (people.size === 0) {
              if (this.backgroundHeld()) this.requestRefresh(node, e.name, this.ownerPlace, timer(this.ownerPlace));
              return;
            }
            for (const s of people.values()) this.requestRefresh(node, e.name, s.place, timer(s.place));
          },
        });
      }
    }
    if (this.readsEnv()) {
      this.timers.add({ id: 'instance:env', every: 'PT1M', gated: true, active: unattended, fire: () => this.queueOnce('instance:env', () => this.queue.run(() => this.envTick(null))) });
    }
    this.syncFlowTimers();
  }

  /** Starts a session's own timers: its `every` rules and its environment refresh. */
  startSessionTimers(session: Session): void {
    for (const node of this.nodes) {
      for (const r of node.model.rules) {
        if (r.kind !== 'every' || r.every === undefined) continue;
        // Once per interval in each active session, on behalf of that session's person.
        this.timers.add({
          id: `session:${session.id}:rule:${node.path.join('.')}:${r.name}`,
          every: r.every,
          gated: true,
          active: () => session.isActive(),
          fire: () => {
            this.queueOnce(JSON.stringify(['session', session.id, 'rule', node.path, r.name]), () =>
              this.serial(session.place, async (c) => {
                c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause: '', trigger: `every:${r.every}` });
                return { ok: true };
              }),
            );
          },
        });
      }
    }
    // While any surface of the session is open (an agent's included), its environment moves on each minute.
    this.timers.add({ id: `session:${session.id}:env`, every: 'PT1M', gated: true, active: () => session.connected(), fire: () => this.queueOnce(JSON.stringify(['session', session.id, 'env']), () => this.queue.run(() => this.envTick(session))) });
  }

  /** Timer units waiting in the queue, by timer. */
  private readonly queuedTimers = new Map<string, number>();

  /**
   * Queues a timer's unit unless as many of the same timer as a timer may
   * hold are still waiting (`TIMER_BACKLOG`): a schedule that keeps falling
   * due while the queue is held adds no more, so each timer adds a bounded
   * number of units to the queue.
   */
  private queueOnce(id: string, run: () => Promise<unknown>): void {
    const n = this.queuedTimers.get(id) ?? 0;
    if (n >= TIMER_BACKLOG || this.disposed) return;
    this.queuedTimers.set(id, n + 1);
    void run().finally(() => {
      const left = (this.queuedTimers.get(id) ?? 1) - 1;
      if (left <= 0) this.queuedTimers.delete(id);
      else this.queuedTimers.set(id, left);
    });
  }

  /** Whether anything reads `env` outside a unit's own evaluation: a derived entry, a `becomes` or a source's `with`. */
  readsEnv(): boolean {
    return this.nodes.some(
      (n) =>
        [...n.model.entries.values()].some((e) => e.deps.has('env') || e.source?.deps.has('env') === true) ||
        n.model.rules.some((r) => r.becomes !== undefined && exprDeps(r.becomes, n.model.compiler).has('env')),
    );
  }

  /** The host's environment changed: work with no session sees it, and so does every session for what it did not set itself. */
  setHostEnvironment(patch: { online?: boolean }): void {
    if (this.disposed) return;
    void this.queue.run(async () => {
      if (typeof patch.online === 'boolean') {
        this.hostEnvConfig.online = patch.online;
        for (const s of this.sessions.values()) if (!s.ownEnv.has('online')) s.envConfig.online = patch.online;
      }
      for (const s of [...this.sessions.values()]) if (!s.disposed) await this.envTick(s);
      return this.envTick(null);
    });
  }

  /**
   * A session's environment changed. Changes coalesce: a session has at
   * most one environment unit waiting, and a later change is merged into
   * it. That unit counts against the bounds on work waiting; a change made
   * when they are reached is refused.
   */
  setSessionEnvironment(session: Session, patch: Record<string, unknown>): void {
    if (this.disposed || session.disposed) return;
    const merged: Record<string, unknown> = session.envPatch ?? {};
    for (const f of ['online', 'timezone', 'locale', 'currency'] as const) {
      if (!hasOwn(patch, f)) continue;
      const v = patch[f];
      if (f === 'online' && typeof v !== 'boolean') continue;
      if ((f === 'timezone' || f === 'locale') && typeof v !== 'string') continue;
      if (f === 'currency' && v !== null && typeof v !== 'string') continue;
      merged[f] = v;
    }
    if (session.envPatch !== undefined) return;
    const release = this.admitWork(session);
    if (release === undefined) return;
    session.envPatch = merged;
    void this.queue.run(async () => {
      try {
        const p = session.envPatch ?? {};
        session.envPatch = undefined;
        if (session.disposed) return { ok: true };
        for (const f of Object.keys(p)) {
          (session.envConfig as Record<string, unknown>)[f] = p[f];
          session.ownEnv.add(f as keyof EnvConfig);
        }
        return await this.envTick(session);
      } finally {
        release();
      }
    });
  }

  /**
   * The environment of a session (or, with `null`, of work with no session)
   * moves on. Derived values, bindings and what reads `env` follow at once.
   * It sets work off only where the text says (core section 6.4.4): in a
   * session while it is active, on behalf of its person; with no session,
   * only while no session is active and a background grant is held, on
   * behalf of the owner. A routine refresh is not recorded in the audit
   * log; only when it sets off a rule or a read is a record written for
   * them to name as their cause.
   */
  private async envTick(session: Session | null): Promise<UnitOutcome> {
    if (this.disposed || session?.disposed === true) return { ok: true };
    const place = session === null ? this.ownerPlace : session.place;
    const fire = session === null ? !this.anyActive() && this.backgroundHeld() : session.isActive();
    const previous = session === null ? this.hostEnvSeen : session.envSeen;
    if (!fire) {
      if (session !== null) {
        session.env = this.makeEnv(session.envConfig);
        session.envSeen = session.env;
      } else {
        this.hostEnv = this.makeEnv(this.hostEnvConfig);
        this.hostEnvSeen = this.hostEnv;
      }
      this.tellSessions(session !== null);
      return { ok: true };
    }
    try {
      await this.ensurePlace(place);
    } catch {
      return { ok: true };
    }
    return this.cascade(
      place,
      async (c) => {
        if (session !== null) session.envSeen = c.env;
        else this.hostEnvSeen = c.env;
        const moved = envChanges(previous, c.env);
        this.envTold = session !== null;
        if (moved.length === 0) return { ok: true };
        const old = this.view(c.place, c.actor, previous, [c.layer]);
        const before = new Map<AppNode, Readonly<Record<string, unknown>>>();
        for (const n of this.nodes) before.set(n, old.state(n));
        const becomes = this.becomesAt(old, c, previous);
        this.commit(c, new Layer(), 0, '', { before, becomes, quiet: true });
        // A source whose `with` reads env is read again when the value of its `with` changes for this person.
        for (const n of this.nodes) {
          for (const e of n.model.entries.values()) {
            if (e.source === undefined || !e.source.onChange || !e.source.deps.has('env')) continue;
            const key = `${pathKey(n, e.name)}|${c.place.key}`;
            if (c.refresh.has(key)) continue;
            let input: unknown;
            try {
              input = e.source.with === undefined ? {} : evalValue(n, e.source.with, this.baseScope(c.view, n, c.actor, c.env, c.unit));
            } catch {
              // The read itself reports a `with` that cannot be evaluated.
              input = undefined;
            }
            if (input !== undefined && this.lastInput.has(key) && deepEqual(this.lastInput.get(key), input)) continue;
            c.refresh.set(key, { node: n, name: e.name, place: c.place, cause: '' });
          }
        }
        const unattributed = c.pending.some((t) => t.cause === '') || [...c.refresh.values()].some((r) => r.cause === '');
        if (unattributed) {
          const record = this.auditor.record({ kind: 'lifecycle', principal: c.actor.principal, data: { event: 'env', changed: moved } });
          for (const t of c.pending) if (t.cause === '') t.cause = record;
          for (const r of c.refresh.values()) if (r.cause === '') r.cause = record;
        }
        return { ok: true };
      },
      null,
    );
  }

  /** Brings `after` timers in line with where each flow instance is and since when, at every place whose values are loaded. */
  syncFlowTimers(): void {
    if (this.disposed) return;
    const wanted = new Set<string>();
    for (const node of this.nodes) {
      for (const flow of node.model.flows.values()) {
        const scope = this.flowScope(node, flow);
        for (const [key, slot] of node.slots) {
          const place = this.placeOfSlot(slot, scope);
          if (place === undefined) continue;
          const instances: { key: unknown; state: string; enteredAt: string; cause: string }[] = [];
          const metas = (slot.flowMeta.get(flow.name) ?? {}) as Record<string, FlowMeta>;
          if (flow.collection === undefined) {
            const st = slot.flows.get(flow.name) ?? flow.initial;
            const meta = own(metas, '') as FlowMeta | undefined;
            instances.push({ key: undefined, state: st, enteredAt: meta?.enteredAt ?? String(this.hostEnv['now']), cause: meta?.state === st ? (meta.cause ?? '') : '' });
          } else {
            for (const k of Object.keys(metas)) {
              let elKey: unknown;
              try {
                elKey = JSON.parse(k);
              } catch {
                continue;
              }
              instances.push({ key: elKey, state: metas[k]!.state, enteredAt: metas[k]!.enteredAt, cause: metas[k]!.cause ?? '' });
            }
          }
          // A singleton flow, or one over a shared collection, runs while the app is active; one over a
          // person's collection while that person has an active session; either with a background grant.
          const active = scope === 'shared' ? () => this.anyActive() || this.backgroundHeld() : () => this.personActive(place.key) || this.backgroundHeld();
          for (const inst of instances) {
            const after = own(own(flow.states, inst.state), 'after');
            if (!isObject(after)) continue;
            for (const duration of Object.keys(after)) {
              const id = `after:${key}:${node.path.join('.')}:${flow.name}:${instanceKey(inst.key)}:${inst.state}:${inst.enteredAt}:${duration}`;
              wanted.add(id);
              if (this.timers.has(id)) continue;
              const at = addDuration(inst.enteredAt, duration);
              if (at === undefined) continue;
              this.timers.add({
                id,
                at,
                gated: true,
                active,
                fire: () => void this.serial(place, (c) => this.afterTimer(c, node, flow, scope, inst.key, inst.state, inst.enteredAt, duration, inst.cause)),
              });
            }
          }
        }
      }
    }
    for (const id of this.timers.ids()) if (id.startsWith('after:') && !wanted.has(id)) this.timers.remove(id);
  }

  /** The place whose work a slot's flow timers run at: the owner for shared values, the person (on the device, or in the session) otherwise. */
  private placeOfSlot(slot: Slot, scope: Scope): Place | undefined {
    if (slot.scope !== scope) return undefined;
    if (scope === 'shared') return this.ownerPlace;
    if (slot.place === null) return undefined;
    if (scope === 'session') {
      const s = slot.place.session === null ? undefined : this.sessions.get(slot.place.session);
      return s?.live() === true ? s.place : undefined;
    }
    return slot.place;
  }

  /**
   * Hosts sharing one storage share persisted flows, so each would fire the
   * same `after` timer. The first to record a claim in storage (a save based
   * on the version it read) takes the transition; the others stand down.
   */
  private async claimTimer(node: AppNode, flow: FlowModel, scope: StorageScope, place: Place, key: unknown, state: string, enteredAt: string, duration: string): Promise<boolean> {
    const entry = `$flow.${flow.name}`;
    const skey = this.storageKey(node, entry, scope, place);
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
    define(value, 'claim', { instance: k, state, enteredAt, after: duration });
    try {
      const r = await this.storage.save(skey, value, rec?.version ?? null);
      if (!r.ok) return false;
      this.slotAt(node, scope, place)?.versions.set(entry, r.version);
      return true;
    } catch (e) {
      this.diag(node, `the ${duration} timer of flow ${flow.name} could not be claimed: ${messageOf(e)}`);
      return false;
    }
  }

  /**
   * An `after` timer of a flow instance fell due. It acts as the app on
   * behalf of the owner (a singleton or a shared collection) or of the
   * person whose collection holds the element. `cause` is the record of the
   * transition that put the instance in the state it leaves.
   */
  private async afterTimer(c: Cascade, node: AppNode, flow: FlowModel, scope: Scope, key: unknown, state: string, enteredAt: string, duration: string, cause: string): Promise<UnitOutcome> {
    if (scope !== 'session' && !(await this.claimTimer(node, flow, scope, c.place, key, state, enteredAt, duration))) return { ok: true };
    // The timer firing is recorded; the transition it takes names, as its cause, the transition that entered the state.
    const fired = this.auditor.record({ kind: 'timer', principal: c.actor.principal, cause, data: { flow: flow.name, part: node.path, after: duration } });
    const timer = cause;
    const txn = new Layer();
    const view = this.view(c.place, c.actor, c.env, [c.layer, txn]);
    const frame = this.appFrame(c, node, view, timer, { event: null });
    // The timer is the outermost invocation of the transition it takes.
    frame.env = deepFreeze({ ...c.env, invocation: fired === '' ? null : fired });
    try {
      const took = await afterElapsed(frame, flow, key, state, enteredAt, duration);
      if (took) this.commit(c, txn, 0, timer);
      return { ok: true };
    } catch (e) {
      const error = toAppError(e);
      this.diag(node, `the ${duration} timer of flow ${flow.name} failed: ${error.code}: ${error.message}`, error.code, `/flows/${flow.name}`);
      // A transition that failed in its steps has recorded its failure already.
      if (!transitionFailed(e)) this.auditor.record({ kind: 'flow', principal: c.actor.principal, cause: timer, data: { flow: flow.name, part: node.path, from: state, key: frame.taint.on ? '[redacted]' : (key ?? null), after: duration }, error: recordable(error, frame.taint) });
      return { ok: false, error };
    }
  }

  // Changes saved elsewhere

  /** Applies a change another host saved to a loaded slot, without saving it again or firing rules for it. */
  async applyRemote(node: AppNode, slotName: string, name: string, key: StorageKey): Promise<void> {
    await this.queue.run(async () => {
      const slot = node.slots.get(slotName);
      if (slot === undefined || this.disposed) return;
      const rec = await this.load(key);
      if (rec === undefined || rec.version === slot.versions.get(name)) return;
      if (name.startsWith('$flow.')) {
        const flow = node.model.flows.get(name.slice(6));
        slot.versions.set(name, rec.version);
        slot.bases.set(name, stripClaim(rec.value));
        if (flow === undefined || !isObject(rec.value)) return;
        // A collection value refused because this bookkeeping had not arrived yet is looked at again.
        const c = flow.collection;
        if (c !== undefined) {
          const retry = this.rejectedRemote.get(JSON.stringify([slotName, c.entry]));
          if (retry !== undefined) {
            this.rejectedRemote.delete(JSON.stringify([slotName, c.entry]));
            queueMicrotask(() => void this.applyRemote(retry.node, retry.slotName, retry.name, retry.key));
          }
        }
        const st = own(rec.value, 'state');
        if (flow.collection === undefined && typeof st === 'string' && hasOwn(flow.states, st)) slot.flows.set(flow.name, st);
        const meta = own(rec.value, 'meta');
        if (isObject(meta)) {
          const metas: Record<string, FlowMeta> = {};
          for (const k of Object.keys(meta)) {
            const m = meta[k];
            if (isObject(m) && typeof m['state'] === 'string' && typeof m['enteredAt'] === 'string' && hasOwn(flow.states, m['state'])) define(metas, k, flowMetaOf(m['state'], m['enteredAt'], m['cause']));
          }
          slot.flowMeta.set(flow.name, Object.freeze(metas));
        }
      } else {
        const entry = node.model.entries.get(name);
        if (entry === undefined) return;
        const problem = typeProblem(node.model.linked, entry.type, rec.value);
        if (problem !== undefined) {
          slot.versions.set(name, rec.version);
          this.diag(node, `a stored value of state.${name} does not match its type and was ignored (${problem})`, 'state.invalidValue');
          return;
        }
        // The state field of a collection flow changes only by the flow: another host's value is taken
        // only where the flow's bookkeeping it saved records the new state.
        const fields = await this.remoteFlowFields(node, slot, name, rec.value);
        const pendingKey = JSON.stringify([slotName, name]);
        if ('problem' in fields) {
          this.rejectedRemote.set(pendingKey, { node, slotName, name, key });
          this.diag(node, `a stored value of state.${name} saved elsewhere was ignored: ${fields.problem}`, 'flow.fieldWrite');
          return;
        }
        this.rejectedRemote.delete(pendingKey);
        slot.versions.set(name, rec.version);
        slot.bases.set(name, rec.value);
        slot.values.set(name, deepFreeze(fields.value));
      }
      this.gen++;
      this.tellSessions();
      this.syncFlowTimers();
    });
  }

  /** Collection values another host saved and this one refused, until that host's flow bookkeeping arrives (bounded). */
  private readonly rejectedRemote = new Map<string, { node: AppNode; slotName: string; name: string; key: StorageKey }>();

  /**
   * Checks a value another host saved against the flows over the entry: a
   * changed or added element's state is taken only where the `$flow`
   * bookkeeping saved in storage records that state for the element.
   */
  private async remoteFlowFields(node: AppNode, slot: Slot, name: string, value: unknown): Promise<{ value: unknown } | { problem: string }> {
    const flows = [...node.model.flows.values()].filter((f) => f.collection?.entry === name);
    if (flows.length === 0) return { value };
    const metas = new Map<string, unknown>();
    for (const f of flows) {
      const scope = this.flowScope(node, f);
      if (scope === 'session') continue;
      const rec = await this.load(this.storageKey(node, `$flow.${f.name}`, scope, slot.place));
      metas.set(f.name, own(rec?.value, 'meta'));
    }
    if (this.rejectedRemote.size > 256) this.rejectedRemote.clear();
    return flowFieldsWhole(node, name, slot.values.has(name) ? slot.values.get(name) : this.initialOf(node, name), value, (flow, key, state) => own(own(metas.get(flow), key), 'state') === state);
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
          const off = b.instance.subscribe(event, (payload, about) => {
            if (!this.disposed) this.capabilityEvent(node, alias, event, payload, about);
          });
          if (typeof off === 'function') this.unsubscribe.push(off);
        } catch (e) {
          this.diag(node, `${ref} cannot be subscribed to: ${messageOf(e)}`, 'capability.failed', undefined, { place: null, provider: true });
        }
      }
    }
  }

  /**
   * Delivers a capability event (core section 6.4.4). An event of a
   * personal capability, or one the provider says belongs to a person, runs
   * once on behalf of that person: in one of their active sessions, or,
   * with none and a background grant held, with no session. Any other event
   * runs once in each active session, or, with none and a background grant,
   * once on behalf of the owner. An event that reaches nobody is not
   * delivered.
   */
  capabilityEvent(node: AppNode, alias: string, event: string, payload: unknown, about: EventContext | undefined): void {
    const b = node.bindings.get(alias);
    if (b === undefined) return;
    const personal = b.traits.includes('personal');
    const named = own(own(about, 'person'), 'id');
    const subscription = `${node.path.join('.')}|${alias}.${event}`;
    const places: Place[] = [];
    if (typeof named === 'string' && named !== '') {
      const ref: PrincipalRef = { id: named, kind: 'person' };
      const asPrincipal: Principal = { id: named, kind: 'person', roles: [], onBehalfOf: null };
      // A person who holds no access to the instance is reached by nothing.
      if (!this.holdsAccess(asPrincipal, false)) return;
      const active = this.activeSessionOf(refKey(ref));
      if (active !== undefined) places.push(active.place);
      else if (this.backgroundHeld()) places.push(placeOfRef(ref, this.people.get(refKey(ref))?.name ?? named));
    } else if (personal) {
      // An event of a personal capability concerns one person; without one it reaches nobody.
      if (!this.uncoveredEvents.has(subscription)) {
        this.uncoveredEvents.add(subscription);
        this.auditor.record({ kind: 'event', data: { capability: alias, event, part: node.path }, error: { code: 'grant.denied', message: `${alias}.${event} events must name the person they concern` } });
      }
      return;
    } else {
      const seen = new Set<string>();
      for (const s of this.sessions.values()) if (s.isActive() && !seen.has(s.id)) {
        seen.add(s.id);
        places.push(s.place);
      }
      if (places.length === 0 && this.backgroundHeld()) places.push(this.ownerPlace);
    }
    for (const place of places) {
      void this.serial(place, async (c) => {
        const deliveredFor = personal ? { id: place.owner.id, kind: 'person' as const, roles: [], onBehalfOf: null } : c.actor.principal;
        const admitted = this.gate.admitEvent(node, alias, event, payload, deliveredFor, c.env, c.unit.patterns);
        if (admitted === undefined) return { ok: true };
        const name = `${alias}.${event}`;
        this.route(c, node, name, admitted.payload, 1, admitted.record);
        for (const e of node.model.entries.values()) {
          if (e.source?.events.includes(name) === true) c.refresh.set(`${pathKey(node, e.name)}|${c.place.key}`, { node, name: e.name, place: c.place, cause: admitted.record });
        }
        return { ok: true };
      });
    }
  }

  // Asking

  /**
   * A call was refused for want of a grant (core section 6, "When a request
   * is asked"). A request given by use that would cover it is issued and the
   * call tried again. An unanswered request that would cover it is asked of
   * the person entitled to answer, while the call waits, only when that
   * person started the work from a surface of theirs that is still active;
   * for every other work nobody is asked. A request whose decline stands is
   * never asked.
   */
  async seekGrant(seek: SeekGrant): Promise<boolean> {
    const { node, alias, operation, scope, principal, origin, cause, stop } = seek;
    const candidates = this.requests.filter(
      (i) =>
        i.status === 'declared' &&
        i.node === node &&
        i.kind === 'capability' &&
        i.alias === alias &&
        (i.request?.scopes ?? []).includes(scope) &&
        (i.operations === undefined || i.operations.includes(operation)),
    );
    for (const info of candidates) {
      let status;
      try {
        status = statusOf(this.grants, this.app, info, principal);
      } catch {
        continue;
      }
      if (status !== 'unanswered') continue;
      if (info.byUse) {
        const issuer = this.answererFor(info, principal);
        if (issuer !== undefined && issueByUse(this.grants, this.app, info, issuer, cause) !== undefined) return true;
        continue;
      }
      // Only the person's own work from an active surface of theirs may wait for their answer.
      if (origin === null || !origin.session.live() || !origin.session.isActive()) continue;
      if (principal.kind !== 'person' || origin.session.principal.kind !== 'person' || origin.session.principal.id !== principal.id) continue;
      const entitled = info.personal ? true : principal.id === this.owner.id && this.owner.kind === 'person';
      if (!entitled) continue;
      const granted = await this.askOne(info, principal, cause, origin, stop);
      if (granted) return true;
    }
    return false;
  }

  /** Who issues a grant given by use: the owner for a request of the instance, the acting person for a personal one. */
  private answererFor(info: RequestInfo, principal: Principal): Principal | undefined {
    if (!info.personal) return { id: this.owner.id, kind: this.owner.kind, name: this.ownerName, roles: [], onBehalfOf: null };
    let person;
    try {
      person = principalJson(principal)['person'] as { id: string; name: string } | null;
    } catch {
      return undefined;
    }
    if (person === null || person === undefined) return undefined;
    return { id: person.id, kind: 'person', name: person.name, roles: [], onBehalfOf: null };
  }

  /** Asks one request of the person entitled, with a bounded wait. True when a grant was issued. */
  private async askOne(info: RequestInfo, person: Principal, cause: string, origin: Origin, stop?: AbortSignal): Promise<boolean> {
    // One question per request and answerer at a time: a call that needs the same answer waits for it.
    const key = JSON.stringify([info.key, person.kind, person.id]);
    const pending = this.asking.get(key);
    const asked = pending === undefined ? this.askNow(info, person, cause) : pending.then(() => this.heldFor(info, person));
    if (pending === undefined) {
      this.asking.set(key, asked);
      void asked.finally(() => {
        if (this.asking.get(key) === asked) this.asking.delete(key);
      });
    }
    // The wait ends when the session that started the work ends or the instance stops.
    const ended = new Promise<boolean>((resolve) => {
      const signals = [this.stopped.signal, origin.session.ended.signal, ...(stop === undefined ? [] : [stop])];
      if (signals.some((s) => s.aborted)) resolve(false);
      for (const s of signals) s.addEventListener('abort', () => resolve(false), { once: true });
    });
    return Promise.race([asked, ended]);
  }

  private heldFor(info: RequestInfo, principal: Principal): boolean {
    try {
      return statusOf(this.grants, this.app, info, principal) === 'held';
    } catch {
      return false;
    }
  }

  /** Whether a request is being put to an approver now for an answerer. */
  isAsking(info: RequestInfo, answerer: Principal): boolean {
    return this.asking.has(JSON.stringify([info.key, answerer.kind, answerer.id]));
  }

  /** Records a question being put to an approver for an answerer until it is answered. */
  markAsking(info: RequestInfo, answerer: Principal, answered: Promise<unknown>): void {
    const key = JSON.stringify([info.key, answerer.kind, answerer.id]);
    const p = answered.then(
      () => this.heldFor(info, answerer),
      () => false,
    );
    this.asking.set(key, p);
    void p.finally(() => {
      if (this.asking.get(key) === p) this.asking.delete(key);
    });
  }

  private async askNow(info: RequestInfo, person: Principal, cause: string): Promise<boolean> {
    const approver = this.approver;
    if (approver === undefined) return false;
    const askedOf = { id: person.id, kind: 'person' as const, ...(typeof person.name === 'string' ? { name: person.name } : {}) };
    const request: ApprovalRequest = approvalFor(this.grants, this.app, info, askedOf, this.replaced);
    let decisions: unknown;
    try {
      const meta = { name: String(this.root.model.definition.meta?.name ?? ''), description: String(this.root.model.definition.meta?.description ?? '') };
      const answer = Promise.resolve().then(() => approver.decide([request], { app: { ...this.app }, principal: person, meta, moment: 'call' }));
      decisions = await withTimeout(this.clock, this.askTimeoutMs, answer, () => new Error('no answer in time'));
    } catch {
      // No answer in time, or the approver failed: the request stays unanswered.
      return false;
    }
    const decision = own(decisions, info.key);
    if (decision === false) {
      recordDecline(this.grants, this.app, info, person, true, cause);
      return false;
    }
    if (!approves(decision)) return false;
    const r = issueAnswer(this.grants, this.app, info, decision, person, undefined, cause);
    return 'grant' in r;
  }

  // Snapshots

  private readonly snapshots = new WeakMap<Session, Map<AppNode, { gen: number; env: Record<string, unknown>; grants: string; snap: Record<string, unknown> }>>();

  /**
   * A session's snapshot of a node: what its principal sees with its
   * values. Frozen; parts that did not change keep their identity.
   */
  snapshot(node: AppNode, session: Session): Record<string, unknown> {
    let byNode = this.snapshots.get(session);
    if (byNode === undefined) {
      byNode = new Map();
      this.snapshots.set(session, byNode);
    }
    const grantsRoot = this.grantsRoot(node, session.principal);
    const grantsKey = JSON.stringify(grantsRoot);
    const hit = byNode.get(node);
    if (hit !== undefined && hit.gen === this.gen && hit.env === session.env && hit.grants === grantsKey) return hit.snap;
    const reader = this.reader(session.principal);
    const state = this.committed(node, session.place, reader, session.env);
    const flows: Record<string, unknown> = {};
    for (const [name, f] of node.model.flows) {
      if (f.collection === undefined) define(flows, name, { state: own(state.flows, name) ?? f.initial });
      else define(flows, name, { instances: own(state.flowMeta, name) ?? {} });
    }
    const capabilities: Record<string, unknown> = {};
    for (const [alias, b] of node.bindings) define(capabilities, alias, { available: b.available, provider: b.provider?.id ?? null });
    const view = this.view(session.place, reader, session.env);
    const prev = hit?.snap;
    const keep = <T>(key: string, value: T): T => (prev !== undefined && deepEqual(prev[key], value) ? (prev[key] as T) : value);
    const snap = deepFreeze({
      state: state.values,
      sources: state.sources,
      flows: keep('flows', flows),
      capabilities: keep('capabilities', capabilities),
      grants: keep('grants', grantsRoot),
      parts: keep('parts', view.parts(node)),
      env: session.env,
    });
    byNode.set(node, { gen: this.gen, env: session.env, grants: grantsKey, snap });
    return snap;
  }

  // Lifecycle

  /** Ends a session: its timers, its values and its listeners. The instance stops with its last session. */
  async endSession(session: Session): Promise<void> {
    if (session.disposed) return;
    this.closeSession(session, 'disposed');
    if (this.sessions.size === 0) await this.dispose();
  }

  /**
   * Ends a session at once: no more of its work runs, its waits end, its
   * listeners hear nothing more, and its `session` values (and its device's,
   * when it was the person's last session there) are dropped.
   */
  private closeSession(session: Session, reason: SessionEndReason): void {
    if (session.disposed) return;
    session.disposed = true;
    try {
      session.stopWaits.abort(new RuntimeError('action.failed', 'the session has ended'));
    } catch {
      // A listener that throws while aborting does not stop the ending.
    }
    if (session.lostAccess) {
      this.lostSessions.add(session.id);
      if (this.lostSessions.size > 1024) this.lostSessions.delete(this.lostSessions.values().next().value!);
    }
    try {
      session.ended.abort(new RuntimeError('action.failed', 'the session has ended'));
    } catch {
      // A listener that throws while aborting does not stop the ending.
    }
    this.sessions.delete(session.id);
    this.timers.removeAll(`session:${session.id}:`);
    this.timers.resync();
    this.dropSlot(sessionSlot(session.id));
    const sameDevice = [...this.sessions.values()].some((s) => s.place.key === session.place.key && s.device === session.device);
    if (!sameDevice) this.dropSlot(deviceSlot(session.place.key, session.device), { person: session.place.key, device: session.device });
    session.changeListeners.clear();
    session.eventListeners.clear();
    session.confirmers.clear();
    session.seen.clear();
    session.listeners = 0;
    session.markEnded(reason);
  }

  /**
   * A session whose principal no longer holds access (taken away, or run
   * out) ends at once, and nothing more is shown to it, asked of it or run
   * for it (core section 6.4). Returns whether the session goes on.
   */
  check(session: Session): boolean {
    if (session.disposed) return false;
    if (session.allowed()) return true;
    session.lostAccess = true;
    this.closeSession(session, this.endingAs ?? 'access');
    this.timers.resync();
    if (this.sessions.size === 0) void this.dispose();
    return false;
  }

  /**
   * Releases the place in the table of people of each person who no longer
   * holds access and has no session: their slots are dropped and they leave
   * `$people`, so they count against `maxPeople` no more. What storage keeps
   * of their values stays there, and comes back if they are admitted again.
   */
  releasePeople(): void {
    const gone: string[] = [];
    for (const [key, p] of this.people) {
      if (p.owner.id === this.owner.id && p.owner.kind === this.owner.kind) continue;
      if ([...this.sessions.values()].some((s) => s.place.key === key)) continue;
      if (this.holdsAccess({ id: p.owner.id, kind: p.owner.kind, roles: [], onBehalfOf: null }, false)) continue;
      gone.push(key);
    }
    if (gone.length === 0) return;
    for (const key of gone) {
      this.people.delete(key);
      this.loadedPeople.delete(key);
      for (const node of this.nodes) {
        for (const [k, slot] of [...node.slots]) {
          if (slot.place?.key === key && slot.scope !== 'shared') node.slots.delete(k);
        }
      }
      for (const [k] of [...this.slotWatches]) {
        if (k === userSlot(key) || k.startsWith(JSON.stringify(['device', key]).slice(0, -1))) {
          for (const off of this.slotWatches.get(k) ?? []) {
            try {
              off();
            } catch {
              // Ignore failures while tearing down.
            }
          }
          this.slotWatches.delete(k);
        }
      }
      for (const d of [...this.loadedDevices]) if (d.startsWith(JSON.stringify([key]).slice(0, -1) + ',')) this.loadedDevices.delete(d);
    }
    this.gen++;
    const keys = new Set(gone);
    void this.saveInternal(this.storageKey(this.root, '$people', 'shared', null), (cur) => {
      const list = Array.isArray(own(cur, 'people')) ? (own(cur, 'people') as unknown[]).filter(isObject) : [];
      return { people: list.filter((p) => !keys.has(String(p['key']))) };
    });
  }

  /** Ends every session whose principal no longer holds access. */
  checkSessions(): void {
    for (const s of [...this.sessions.values()]) this.check(s);
  }

  /** While set, why a session that loses access ends (`dismissed` while `Host.dismiss` takes access away). */
  private endingAs: SessionEndReason | undefined = undefined;

  /** Runs a change of the grant store made by dismissing someone: the sessions it ends, end as dismissed. */
  dismissing(change: () => void): void {
    const before = this.endingAs;
    this.endingAs = 'dismissed';
    try {
      change();
      this.checkSessions();
    } finally {
      this.endingAs = before;
    }
  }

  /** Stops the instance: every session still on it ends, for `reason` (`updated` when an update replaces it). */
  async dispose(reason: SessionEndReason = 'stopped'): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.expiryTimer !== undefined) this.clock.clearTimer(this.expiryTimer);
    this.expiryTimer = undefined;
    try {
      this.stopped.abort(new RuntimeError('action.failed', 'the app stopped'));
    } catch {
      // A listener that throws while aborting does not stop the stopping.
    }
    for (const s of this.sessions.values()) {
      try {
        s.ended.abort(new RuntimeError('action.failed', 'the app stopped'));
      } catch {
        // Ignore failures while tearing down.
      }
    }
    for (const s of this.sessions.values()) {
      s.disposed = true;
      s.changeListeners.clear();
      s.eventListeners.clear();
      s.confirmers.clear();
      s.markEnded(reason);
    }
    this.sessions.clear();
    try {
      this.onDispose?.(this);
    } catch {
      // Ignore failures while tearing down.
    }
    this.timers.dispose();
    this.gate.abortAll('the app was disposed');
    // Records of effects that happen once whose save failed are saved again.
    void this.effects.flush();
    for (const off of this.unsubscribe.splice(0)) {
      try {
        off();
      } catch {
        // Ignore failures while tearing down.
      }
    }
    for (const list of this.slotWatches.values()) {
      for (const off of list) {
        try {
          off();
        } catch {
          // Ignore failures while tearing down.
        }
      }
    }
    this.slotWatches.clear();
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
  }

  // Initial state

  /**
   * Sets up the instance's values: the initial value of each stored entry
   * (evaluated once for the instance, with `env` of the session that
   * creates it), then the shared values and flows from storage.
   */
  async initState(env: Record<string, unknown>): Promise<void> {
    for (const node of this.nodes) await this.initInitials(node, env);
    await this.loadPeople();
    for (const node of this.nodes) await this.loadSlot(node, 'shared', null);
    this.driveAt(this.ownerPlace);
    // Every person's bookkeeping of flows over their collections, so that their `after` timers run.
    if (this.nodes.some((n) => [...n.model.flows.values()].some((f) => this.flowScope(n, f) === 'user' && hasAfter(f)))) {
      for (const p of this.people.values()) {
        const place = placeOfRef(p.owner, p.name);
        for (const node of this.nodes) await this.loadSlot(node, 'user', place);
        this.loadedPeople.add(place.key);
      }
    }
  }

  /**
   * The `initial` of each stored entry. A dynamic one (any expression in it)
   * is evaluated once for the instance and the result kept under the
   * internal entry `$initial.<name>` with `shared` scope, so every later
   * load, and every value of the entry that starts later (a new person's
   * `user` value, a new session's `session` value), starts from it. An entry
   * an update adds is evaluated at that update. A constant `initial` is the
   * same every time and is not stored.
   */
  private async initInitials(node: AppNode, env: Record<string, unknown>): Promise<void> {
    for (const e of node.model.entries.values()) {
      if (e.kind !== 'stored') continue;
      if (e.initial === undefined) {
        node.initials.set(e.name, null);
        continue;
      }
      node.initials.set(e.name, deepFreeze(await this.initialValue(node, e.name, e.type, e.initial, env)));
    }
  }

  private async initialValue(node: AppNode, name: string, type: TypeRef, initial: unknown, env: Record<string, unknown>): Promise<unknown> {
    const dynamic = isDynamic(initial);
    const key = this.storageKey(node, `$initial.${name}`, 'shared', null);
    const stored = dynamic ? await this.load(key) : undefined;
    if (stored !== undefined && typeProblem(node.model.linked, type, stored.value) === undefined) return stored.value;
    let value: unknown;
    try {
      value = evalValue(node, initial, { env });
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
      // Another host stored the instance's initial value first; that one holds.
      if (!r.ok && r.current !== undefined && typeProblem(node.model.linked, type, r.current.value) === undefined) return r.current.value;
    } catch (err) {
      this.diag(node, `the initial value of state.${name} could not be kept: ${messageOf(err)}`);
    }
    return value;
  }
}

/** A stable key for a principal: who it is and whom it acts for. */
export function principalKey(p: Principal): string {
  const chain: string[] = [];
  let cur: Principal | null | undefined = p;
  for (let i = 0; cur !== null && cur !== undefined && i < 17; i++) {
    chain.push(`${cur.kind}:${cur.id}`);
    cur = cur.onBehalfOf;
  }
  return JSON.stringify(chain);
}

/** `env.now`, `env.today` when the date moved and the other fields that changed, between two environments. */
function envChanges(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const f of ['now', 'today', 'online', 'timezone', 'locale', 'currency']) if (before[f] !== after[f]) out.push(`env.${f}`);
  return out;
}

function hasAfter(flow: FlowModel): boolean {
  return Object.values(flow.states).some((s) => isObject(own(s, 'after')));
}

/** Whether a dynamic value holds an expression anywhere inside it. */
export function isDynamic(value: unknown): boolean {
  if (typeof value === 'string') return value.startsWith('=') && !value.startsWith('==');
  if (Array.isArray(value)) return value.some(isDynamic);
  if (isObject(value)) return Object.keys(value).some((k) => isDynamic(value[k]));
  return false;
}

/** Flow bookkeeping read back from storage; a cause that is not a string is dropped. */
export function flowMetaOf(state: string, enteredAt: string, cause: unknown): FlowMeta {
  return typeof cause === 'string' && cause !== '' ? { state, enteredAt, cause } : { state, enteredAt };
}

/** A stored flow record without the timer claim, for comparing contents. */
export function stripClaim(value: unknown): unknown {
  if (!isObject(value)) return value ?? null;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value)) if (k !== 'claim') define(out, k, value[k]);
  return out;
}

export { NotImplementedError };
