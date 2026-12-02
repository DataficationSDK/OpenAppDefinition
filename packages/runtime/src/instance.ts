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
 * Work never holds it while waiting on a person (core section 8.2): work a
 * person or an agent started that reaches such a wait before it changed
 * anything is suspended (`serial` with `suspends`, `suspendWork`): its unit
 * ends with nothing to commit, and the work continues in a new unit once
 * the wait ended. A unit runs its body in a transaction layer over a
 * cascade layer. When the
 * body succeeds, the transaction is committed into the cascade: part inputs
 * are re-driven, flow bookkeeping is updated, the changes are computed and
 * the rules they trigger at the unit's place are queued in the cascade. Each
 * triggered rule then runs as its own transaction and commits into the same
 * cascade, one level deeper. When no rule is left, the cascade is flushed:
 * persisted values are saved (applying their conflict policy), committed
 * values are replaced in the slots of the unit's place, sessions are told
 * what they now see differently, and timers and sources are brought up to
 * date. A rule (or a read) more than 16 levels below the work that started
 * the cascade does not run, and the rest goes on. A rejected save discards
 * the whole cascade, so the unit that started it fails and none of its
 * writes remain.
 *
 * Where triggers are tested. A `becomes` or `changes` trigger is tested where
 * a change happens, at the unit's place only, by comparing its value before
 * and after the commit with that place's values. A change made in one place
 * fires no rule in another: other people's sessions see the new state but no
 * rule fires on their behalf.
 */
import { setPath } from '@openappdefinition/expr';
import type { AppRef, AuditLog, AuditReader, GrantStore, IssuedGrant, Principal, PrincipalRef } from '@openappdefinition/grants';
import type { Definition, TypeRef } from '@openappdefinition/core';
import type { Auditor } from './audit.ts';
import type { Clock } from './clock.ts';
import { withTimeout } from './clock.ts';
import { exprDeps, valueDeps, affectedDerived, intervalMs } from './compile.ts';
import type { Dep, FlowModel, RuleModel } from './compile.ts';
import { resolveConflict } from './conflict.ts';
import { RatePutOff, RuntimeError, toAppError } from './errors.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import { typeProblem } from './fields.ts';
import { afterElapsed, instanceKey, transitionFailed } from './flows.ts';
import { Gate, WORK_ENDED } from './gate.ts';
import type { SeekGrant } from './gate.ts';
import type { AppNode, Binding } from './node.ts';
import { SHARED, appPrincipal, behalfOf, deviceSlot, emptySlot, placeOfRef, refKey, sessionSlot, slotKey, slotPlace, userSlot } from './place.ts';
import type { Place, Scope, Slot } from './place.ts';
import type { RandomSource } from './random.ts';
import { approvalFor, approverMeta, approves, issueAnswer, issueUnasked, readTerms, recordDecline, replacedKey, statusOf, termChanges, unasked } from './requests.ts';
import type { RequestInfo, RequestTerms } from './requests.ts';
import { buildScope, capabilitiesRoot, envOf, evalExpr, evalGuard, evalValue, personJson, principalJson } from './scope.ts';
import type { Session } from './session.ts';
import { Layer, View, changedEntries } from './state.ts';
import type { Committed, FlowMeta, RaisedEvent, SourceStatus, StateNode } from './state.ts';
import { execSteps, newUnit, recordable } from './steps.ts';
import { CLEAN_ENV, CLEAN_FIELDS, entryLabel, fieldLabel, fieldsOf, fieldsOfValue, isClean, labelOfValue, readableLabel } from './labels.ts';
import type { Fields, Label } from './labels.ts';
import { REDACTED } from './audit.ts';
import { flowFieldsWhole } from './write.ts';
import type { Caller, Confirmer, DoneWords, Frame, Origin, Runtime, UnitState } from './steps.ts';
import type { StateStorage, StorageKey, StorageScope, StoredRecord } from './storage.ts';
import { addDuration, dateIn, msFromIso } from './time.ts';
import { Timers } from './timers.ts';
import { SCHEDULE_WRITE_MS, ScheduleBook } from './schedules.ts';
import { CORE_CATALOG } from './filerefs.ts';
import type { ConfirmPrompt, SessionEndReason } from './types.ts';
import type { ApprovalRequest, Approver, CodeRunner, ConfirmRequest, EnvConfig, EventContext, FileRefPolicy, HostReferenceContext, Surface } from './types.ts';
import { EffectRecords } from './once.ts';
import { carryPerson, envChangeKeys, isLocalized, languageFields, personLanguagesOf, personOfConfig, personOfEnv, placeText } from './language.ts';
import type { PersonLanguages } from './language.ts';
import { QuestionCache, questionsFor } from './questions.ts';
import type { Questions } from '@openappdefinition/expr';
import { deepEqual, deepFreeze, define, getAt, hasOwn, isObject, messageOf, own } from './util.ts';
import { SerialQueue } from './queue.ts';

export const MAX_CASCADE = 16;
const MAX_DIAGNOSTICS = 500;
/** Most units of one capability event subscription that wait at one place, as for a timer. */
export const EVENT_BACKLOG = 64;
const HOUR_MS = 3_600_000;
/** Most composite states kept per node (one per place and reader). */
const MAX_COMPOSITES = 256;
/** Most records kept of values an update replaced, per owner. */
export const MAX_REPLACED = 100;

const DEFAULT_HOST = { name: 'oad-reference-runtime', version: '0.2.0' };

/**
 * The environment at `now` for a configuration. Every environment the
 * runtime makes comes from here: while an app is set up, in a session, for
 * work with nobody present. `today` is the calendar date in `timezone`
 * (an unknown zone falls back to UTC).
 */
export function makeEnvironment(now: string, cfg: EnvConfig, surface: Surface | null = null, shown?: { root: Definition; localized: boolean }): Record<string, unknown> {
  const tz = cfg.timezone ?? 'UTC';
  const lang = languageFields(cfg, shown?.root, shown?.localized === true);
  const env: Record<string, unknown> = {
    now,
    today: dateIn(now, tz),
    timezone: tz,
    locale: lang.locale,
    currency: cfg.currency === undefined ? null : cfg.currency,
    online: cfg.online ?? true,
    surface,
    invocation: null,
    host: cfg.host ?? DEFAULT_HOST,
    language: lang.language,
    direction: lang.direction,
  };
  carryPerson(env, lang.person);
  return deepFreeze(env);
}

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
  /** The time limit of a call of an interactive operation. */
  interactiveTimeoutMs: number;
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
  /** Most acts that write records kept for the life of the instance, per person, in any hour. */
  maxGrantChangesPerPerson: number;
  /** When each person's acts counted against `maxGrantChangesPerPerson` happened, by person; kept by the host across the instance's rebuilds. */
  grantChanges: Map<string, number[]>;
  /** What the runtime records of access grants beside the store (`$defaultAccess`): given as the default member access, or delegated whole. */
  accessMarks: AccessMarks;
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
  /** Whether the host has room for one more instance running with no session (`HostConfig.maxUnattended`). */
  unattendedRoom?: (instance: Instance) => boolean;
}

/** How a unit ended; `label` is what its output was computed from that is sensitive. */
export type UnitOutcome = { ok: true; output?: unknown; label?: Label; done?: DoneWords } | { ok: false; error: AppError };

interface Triggered {
  node: AppNode;
  rule: RuleModel;
  event: unknown;
  hasEvent: boolean;
  depth: number;
  cause: string;
  trigger: string;
  /** What the event payload's fields were computed from that is sensitive. */
  labels?: Fields;
}

/** A read of a sourced entry to make after a flush. */
interface RefreshRequest {
  node: AppNode;
  name: string;
  place: Place;
  cause: string;
  /** How the occasion decides whether to read (`RefreshMode`); `always` when not given. */
  mode?: RefreshMode;
  /** Where the read stands in the cascade of the work that asked for it (`Chain`). */
  chain: Chain;
}

/**
 * Where a read stands in a cascade (core section 7.1): a read caused by what
 * another read returned is a level of the cascade of the work that started
 * it, as a rule is. `level` is how many levels below that work the read is
 * made; `root` the record of that work, which a read past the limit is
 * recorded against.
 */
interface Chain {
  level: number;
  root: string;
}

/** What a cascade did not run, or did not read, because it was past the limit: the first such, recorded once. */
interface Skipped {
  rule?: string;
  source?: string;
  part: string[];
  depth: number;
}

/**
 * How an occasion decides whether to read a sourced entry: `always` (open,
 * `refresh.every`, a capability event, a `refresh` step); `changed`, only
 * when the person's `when` or `with` differs from their last evaluation (the
 * `change` occasion); `when`, only when the person's `when` became true (an
 * entry whose `on` leaves out `change`). Whatever the mode, a `when` that is
 * not true reads nothing and leaves the status `idle`.
 */
type RefreshMode = 'always' | 'changed' | 'when';
const MODE_RANK: Record<RefreshMode, number> = { when: 0, changed: 1, always: 2 };

/** A read put off part way, to go on where it stopped. */
interface PutOff {
  input: Record<string, unknown>;
  previous: SourceStatus | undefined;
  items: unknown[];
  made: number;
  cursor: string | undefined;
}

/** Who reads: a principal and how expressions of each node see it. */
export interface Reader {
  readonly principal: Principal;
  /** Identifies the reader for caches: who it is and the roles it holds. */
  readonly key: string;
  user(node: AppNode): Record<string, unknown>;
}

/** One unit's cascade: the layer every transaction of the unit commits into, at one place. */
/**
 * What the fields of a source's input were computed from that is sensitive.
 * A later page's cursor was given by the output of the earlier call, which
 * is computed from the whole input.
 */
function sourceInputLabels(node: AppNode, w: unknown, cursor: string | undefined): Fields {
  const f = fieldsOfValue(node, w, CLEAN_ENV);
  const all = fieldLabel(f, undefined);
  if (cursor === undefined || isClean(all)) return f;
  return { whole: f.whole, fields: { ...f.fields, [cursor]: all } };
}

/** What the runtime records of access grants beside the grant store. */
export interface AccessMarks {
  /** Given as the default member access. */
  isDefault(grantId: string): boolean;
  /** Delegated of all of the access it comes from, with no list of its own. */
  isWhole(grantId: string): boolean;
  markWhole(grantId: string): void;
}

export class Cascade {
  readonly layer = new Layer();
  readonly view: View;
  /** The unit's environment: made again when suspended work continues in a new unit. */
  env: Record<string, unknown>;
  readonly place: Place;
  readonly session: Session | null;
  /** The app acting on behalf of the place's person, as rules see it. */
  actor: Reader;
  readonly origin: Origin | null;
  readonly pending: Triggered[] = [];
  readonly commits: Map<AppNode, string[]>[] = [];
  readonly events: RaisedEvent[] = [];
  /** `path|entry` of values that came from storage and must not be saved back. */
  readonly synced = new Set<string>();
  /** Sourced entries to read after the flush. */
  readonly refresh = new Map<string, RefreshRequest>();
  readonly unit: UnitState = newUnit();
  /** The first rule or read past the cascade limit, which did not run. */
  skipped: Skipped | undefined = undefined;
  /** For the unit of a read (its start or its result), where the read stands in its cascade. */
  chain: Chain | undefined = undefined;
  /** The record of the work that started this cascade, when the unit's own record says so. */
  rootCause: (() => string) | undefined = undefined;
  /** The cause of the first rule the cascade considered, the root of a unit that has no record of its own (a timer, an event). */
  firstCause: string | undefined = undefined;
  /**
   * Set for the work of an `every` firing under one minute apart: the rule
   * records and `state` records it writes coalesce, per minute, with those
   * of the schedule's earlier firings (`coalesced`).
   */
  coalesce: string | undefined = undefined;

  /**
   * The views of the work's own steps (`Instance.workView`), which read with
   * the unit's environment and reader of the moment; `epoch` counts the
   * units the work continued in after a wait on a person.
   */
  readonly views: View[] = [];
  epoch = 0;
  /** The work's body, once it started: suspended work goes on running it in the unit it continues in. */
  running: Promise<UnitOutcome> | undefined = undefined;
  /** While the body runs in a unit that may end before it: told when the work suspends (`Instance.suspendWork`). */
  park: ((p: Parked) => void) | undefined = undefined;

  /** The coalescing of one kind of record of this work, when it is a fast schedule's. */
  coalesced(...what: unknown[]): { coalesce: { key: string; within: string } } | Record<string, never> {
    return this.coalesce === undefined ? {} : { coalesce: { key: JSON.stringify([this.coalesce, ...what]), within: 'PT1M' } };
  }

  constructor(view: View | ((c: Cascade) => View), env: Record<string, unknown>, place: Place, session: Session | null, actor: Reader, origin: Origin | null) {
    this.env = env;
    this.place = place;
    this.session = session;
    this.actor = actor;
    this.origin = origin;
    this.view = typeof view === 'function' ? view(this) : view;
  }
}

/**
 * Work suspended at a wait on a person: its unit ended with nothing to
 * commit. `answered` settles once the wait ended, whatever its outcome; the
 * unit the work continues in calls `resume`, or `cancel` when the work may
 * not go on (the instance stopped, its session ended).
 */
interface Parked {
  readonly parked: true;
  readonly cascade: Cascade;
  readonly answered: Promise<void>;
  resume(): void;
  cancel(error: RuntimeError): void;
}

function isParked(x: UnitOutcome | Parked): x is Parked {
  return (x as Partial<Parked>).parked === true;
}

/** A pending or running read of a sourced entry for one person. */
interface RefreshState {
  again: boolean;
  started: boolean;
  cause: string;
  place: Place;
  mode: RefreshMode;
  /** Where the read stands in its cascade. */
  chain: Chain;
  /** Where the one more read asked for while this one runs stands. */
  next?: Chain;
  /** A read the rate put off, waiting for its timer. */
  putOff?: PutOff;
}

/**
 * Whether an event belongs to a person by its contract (core section
 * 6.4.4). Contracts have no field that says so; the text names one such
 * event, the core catalog's scheduler `wake` (contracts.md section 9).
 */
function belongsToPerson(contractId: string, event: string): boolean {
  return contractId === `${CORE_CATALOG}:scheduler` && event === 'wake';
}

/** The id of a schedule in `$schedules`: an `every` rule, or a sourced entry's `refresh.every`. */
function scheduleId(kind: 'rule' | 'source', node: AppNode, name: string): string {
  return JSON.stringify([kind, node.path, name]);
}

/** The id of a session's timer for an `every` rule. */
function sessionRuleTimer(session: Session, node: AppNode, rule: string): string {
  return `session:${session.id}:rule:${node.path.join('.')}:${rule}`;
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

/** What work is told whose saves were cut short because its instance stopped or was updated. */
const STOPPED_SAVING: AppError = Object.freeze({ code: 'action.failed', message: 'the app stopped or was updated while this work was being saved; it was not saved' });

/** Most units of one timer queued while no other work runs, by a clock that moved several intervals at once. */
const TIMER_BURST = 64;

const IDLE: SourceStatus = Object.freeze({ status: 'idle', error: null, updatedAt: null, partial: false });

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
  readonly interactiveTimeoutMs: number;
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
  readonly maxGrantChangesPerPerson: number;
  readonly accessMarks: AccessMarks;
  /** When each person's acts that write records kept for life happened, within the last hour (`takeGrantChange`); the host's, so it outlives the instance. */
  private readonly grantChanges: Map<string, number[]>;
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
  private readonly unattendedRoom: (instance: Instance) => boolean;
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
  /** For each entry of `replaced`, what the withdrawn answer was given for, when known: to say what changed. */
  readonly replacedTerms = new Map<string, RequestTerms>();
  /**
   * Requests whose grant ran out (`replacedKey`), remembered when the
   * instance sees it, since the store lets a grant that ended go, to what
   * the answer that ran out was given for (`null` when not known). Kept in
   * storage with `replaced` until they are answered or no longer declared.
   */
  readonly ranOut = new Map<string, RequestTerms | null>();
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
    this.interactiveTimeoutMs = o.interactiveTimeoutMs;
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
    this.maxGrantChangesPerPerson = o.maxGrantChangesPerPerson;
    this.grantChanges = o.grantChanges;
    this.accessMarks = o.accessMarks;
    this.maxPeople = o.maxPeople;
    this.isHostReference = o.isHostReference;
    this.fileRefs = o.fileRefs;
    this.confirmHook = o.confirm;
    this.served = [...o.served];
    this.effects = o.effects;
    this.effects.attach((m) => this.diag(undefined, m));
    this.onDispose = o.onDispose;
    this.unattendedRoom = o.unattendedRoom ?? (() => false);
    this.hostEnvConfig = o.hostEnv;
    this.hostEnv = this.makeEnv(o.hostEnv);
    this.hostEnvSeen = this.hostEnv;
    this.gate = new Gate(this);
    // Held until the load or resume that builds the instance ends: nothing fires while it is being set up.
    this.timers = new Timers(o.clock, o.minIntervalMs, { track: (done) => void this.queue.track(done) });
    this.timers.hold();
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

  /**
   * Whether a principal holds full access (core section 6.1): access that
   * says every action. A list never does, even one that names each action
   * the definition has today. Every rule that depends on full access (who
   * reads the audit log, the resolution report) asks it here.
   */
  fullAccess(principal: Principal): boolean {
    if (principal.kind === 'app') return false;
    if (principal.kind === 'person' && this.owner.kind === 'person' && principal.id === this.owner.id) return true;
    try {
      const held = this.grants.list({ kind: 'access', app: this.app, holder: principal.id, valid: true }).filter((g) => g.holder.kind === principal.kind);
      return held.some((g) => this.fullGrant(g));
    } catch {
      return false;
    }
  }

  /**
   * Whether one access grant says every action: the default member access
   * as the runtime records it (`$defaultAccess`), whatever list the store
   * holds for it; access that says every action (`*`) and comes from no
   * access or from full access; a delegation given of all of the access it
   * comes from, with no list of its own, when that access is full. A list
   * the host's policy gave, or a person delegated, never is, whatever it
   * names.
   */
  private fullGrant(grant: IssuedGrant): boolean {
    let g: IssuedGrant | undefined = grant;
    for (let depth = 0; g !== undefined && depth < 64; depth++) {
      if (this.accessMarks.isDefault(g.id)) return true;
      if (!(g.actions === '*' || this.accessMarks.isWhole(g.id))) return false;
      if (g.parent === undefined) return g.actions === '*';
      const parent: IssuedGrant | undefined = this.grants.get(g.parent);
      if (parent === undefined || parent.kind !== 'access') return false;
      g = parent;
    }
    return false;
  }

  /**
   * Who a principal is as a reader of the instance's audit log (core
   * section 15, "Who reads the audit log"), as the grant store decides it,
   * with this instance's answer to whether it holds full access. Null for
   * a principal that holds no access, which reads nothing.
   */
  auditReader(principal: Principal): AuditReader | null {
    return this.grants.auditReader(this.app, principal, this.fullAccess(principal));
  }

  /** Whether the principal holds some valid access to the instance, or with `full`, full access. */
  holdsAccess(principal: Principal, full: boolean): boolean {
    if (full) return this.fullAccess(principal);
    const a = this.access(principal);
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
   * Counts one act of a session's principal that writes records the log
   * keeps for the life of the instance (giving or taking back a delegation,
   * answering, declining or revoking a request), against the bound on such
   * acts per person in any hour (`maxGrantChangesPerPerson`, the owner
   * included). The person is the one the principal acts for, as for the
   * bounds on work. False, counting nothing, when the bound is reached.
   */
  takeGrantChange(session: Session): boolean {
    const share = this.shareOf(session);
    const now = msFromIso(this.clock.now());
    // Acts older than an hour stop counting; after the clock went back, the acts it placed later still count.
    const kept = (this.grantChanges.get(share) ?? []).filter((at) => at > now - HOUR_MS);
    if (kept.length >= this.maxGrantChangesPerPerson) {
      this.grantChanges.set(share, kept);
      return false;
    }
    kept.push(now);
    this.grantChanges.set(share, kept);
    return true;
  }

  /** Gives back an act `takeGrantChange` counted that wrote nothing. */
  returnGrantChange(session: Session): void {
    const kept = this.grantChanges.get(this.shareOf(session));
    kept?.pop();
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
  refresh(node: AppNode, name: string, place: Place, cause: string, unit: UnitState): void {
    // The read is one level below the steps that ask for it, in their cascade.
    const c = this.workCascade !== undefined && this.workCascade.unit === unit ? this.workCascade : undefined;
    const level = unit.depth + 1;
    if (level > MAX_CASCADE) {
      if (c !== undefined) c.skipped ??= { source: name, part: [...node.path], depth: level };
      return;
    }
    this.requestRefresh(node, name, place, cause, 'always', { level, root: c === undefined ? cause : this.rootOf(c, cause) });
  }

  /** Where a call made by a unit's steps stands in its cascade: the unit's level, and the record of the work that started the cascade. */
  callChain(unit: UnitState, cause: string): { level: number; root: string } {
    const c = this.workCascade !== undefined && this.workCascade.unit === unit ? this.workCascade : undefined;
    return { level: unit.depth, root: c === undefined ? cause : this.rootOf(c, cause) };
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
    // The app principal's `user.name` is the same on every machine: the default language.
    const as = principal.kind === 'app' ? { id: def.id, name: String(placeText(def, def.meta?.name ?? def.id, null)) } : undefined;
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
    const def = this.root.model.definition;
    // The name of the app's own principal is the same on every machine: the default language.
    return appPrincipal(this.app.id, String(placeText(def, def.meta?.name ?? this.app.id, null)), behalfOf(place, standingIn));
  }

  /** The principal standing in a session's place when it acts for no person. */
  private standingIn(place: Place): Principal | undefined {
    if (place.isPerson || place.session === null) return undefined;
    return this.sessions.get(place.session)?.principal;
  }

  makeEnv(cfg: EnvConfig, surface: Surface | null = null): Record<string, unknown> {
    return makeEnvironment(this.clock.now(), cfg, surface, this.shown);
  }

  /** The root definition and whether any definition of the tree carries `localization`: what an environment needs to say the language. */
  private shownCache: { root: Definition; localized: boolean } | undefined;

  get shown(): { root: Definition; localized: boolean } {
    return (this.shownCache ??= { root: this.root.model.definition, localized: this.nodes.some((n) => isLocalized(n.model.definition)) });
  }

  /**
   * An agent's session reads with the present environment: when the clock
   * moved since its environment was made, it is made again (what was last
   * tested for triggers, `envSeen`, stays). Returns the environment.
   */
  presentEnv(session: Session): Record<string, unknown> {
    if (!this.disposed && !session.disposed && session.env['now'] !== this.clock.now()) session.env = this.makeEnv(session.envConfig);
    return session.env;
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
    const out = own(rec?.value, 'ranOut');
    if (Array.isArray(out)) {
      for (const e of out.slice(0, 1000)) {
        if (typeof e === 'string') this.ranOut.set(e, null);
        else if (Array.isArray(e) && typeof e[0] === 'string') this.ranOut.set(e[0], readTerms(e[1]) ?? null);
      }
    }
    const list = own(rec?.value, 'entries');
    if (!Array.isArray(list)) return;
    for (const e of list) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || typeof e[1] !== 'string') continue;
      this.replaced.set(e[0], e[1]);
      const terms = readTerms(e[2]);
      if (terms !== undefined) this.replacedTerms.set(e[0], terms);
    }
  }

  async saveReplaced(): Promise<void> {
    const entries = [...this.replaced].slice(-1000).map(([k, id]) => {
      const terms = this.replacedTerms.get(k);
      return terms === undefined ? [k, id] : [k, id, terms];
    });
    const ranOut = [...this.ranOut].slice(-1000).map(([k, terms]) => (terms === null ? [k] : [k, terms]));
    await this.saveInternal(this.storageKey(this.root, '$replacing', 'shared', null), () => ({ entries, ...(ranOut.length === 0 ? {} : { ranOut }) }));
  }

  /**
   * Remembers each declared request whose grant ran out and that nothing
   * answers now, for its person (or the instance): asked again, it says it
   * replaces an answer that expired. The store lets a grant that ended go,
   * so the grants it still holds are looked at, and with `fromLog` also the
   * `grant.issue` records of the audit log (which keeps them for the life
   * of the instance): the latest answer of the request as it is declared
   * now, for that person, ran out.
   */
  async noteRanOut(fromLog = false): Promise<void> {
    const now = msFromIso(this.clock.now());
    const found = new Map<string, { info: RequestInfo; person: string | null }>();
    const consider = (info: RequestInfo, g: unknown): void => {
      if (!isObject(g) || g['basis'] !== info.basis || g['revokedAt'] !== undefined || typeof g['expiresAt'] !== 'string') return;
      if (!(msFromIso(g['expiresAt']) <= now)) return;
      const who = own(g, 'person');
      const person = info.personal ? (isObject(who) && typeof who['id'] === 'string' ? who['id'] : null) : null;
      if (info.personal && person === null) return;
      found.set(replacedKey(info, person === null ? null : { id: person, kind: 'person' }), { info, person });
    };
    const declared = this.requests.filter((i) => i.status === 'declared' && i.request !== undefined);
    for (const info of declared) {
      try {
        for (const g of this.grants.list({ app: this.app, request: info.name, part: info.part, valid: false })) if (g.kind === info.kind) consider(info, g);
      } catch {
        // A store that cannot list says nothing ran out.
      }
    }
    if (fromLog && declared.length > 0) {
      // The latest answer recorded for each request and person, of the request as declared now.
      const latest = new Map<string, { info: RequestInfo; grant: unknown }>();
      let records: readonly { data?: unknown }[] = [];
      try {
        records = this.auditLog.query({ app: this.app, kind: 'grant.issue' });
      } catch {
        records = [];
      }
      for (const r of records) {
        const d = r.data;
        if (!isObject(d) || d['check'] !== 'issue' || typeof d['request'] !== 'string') continue;
        const part = Array.isArray(d['part']) ? d['part'].join('.') : '';
        const info = declared.find((i) => i.name === d['request'] && i.part.join('.') === part);
        const g = own(d, 'grant');
        if (info === undefined || !isObject(g) || g['basis'] !== info.basis) continue;
        const who = own(g, 'person');
        latest.set(JSON.stringify([info.key, info.personal && isObject(who) ? who['id'] : null]), { info, grant: g });
      }
      for (const { info, grant } of latest.values()) consider(info, grant);
    }
    let changed = false;
    for (const [key, { info, person }] of found) {
      if (this.replaced.has(key)) continue;
      // The answer found was given for the request as declared now.
      const terms = info.terms ?? null;
      const known = this.ranOut.get(key);
      if (known !== undefined && (known === null ? terms === null : terms !== null && termChanges(known, terms).length === 0)) continue;
      const principal: Principal = person === null ? this.appPrincipalFor(this.ownerPlace) : { id: person, kind: 'person', roles: [], onBehalfOf: null };
      if (this.statusFor(info, principal) !== 'unanswered') continue;
      this.ranOut.set(key, terms);
      changed = true;
    }
    if (changed) await this.saveReplaced();
  }

  /**
   * What each declared request was computed from at its last declaration,
   * by request key (`$terms`): when a declaration withdraws a grant, these
   * say what the withdrawn answer was given for.
   */
  async loadTerms(): Promise<Map<string, RequestTerms>> {
    const rec = await this.load(this.storageKey(this.root, '$terms', 'shared', null));
    const out = new Map<string, RequestTerms>();
    for (const [key, t] of Object.entries(isObject(rec?.value) ? rec.value : {})) {
      const terms = readTerms(t);
      if (terms !== undefined) out.set(key, terms);
    }
    return out;
  }

  /** Keeps the terms of the requests declared now, and nothing older. */
  async saveTerms(): Promise<void> {
    const value: Record<string, RequestTerms> = {};
    for (const i of this.requests) if (i.status === 'declared' && i.terms !== undefined) Object.defineProperty(value, i.key, { value: i.terms, enumerable: true, writable: true, configurable: true });
    await this.saveInternal(this.storageKey(this.root, '$terms', 'shared', null), () => value);
  }

  /** Whether the request a `replacedKey` names is no longer declared, or is answered (held or declined) now. */
  private answeredSince(k: string): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(k);
    } catch {
      parsed = undefined;
    }
    const [key, who] = Array.isArray(parsed) ? parsed : [];
    const info = this.requests.find((i) => i.key === key);
    if (info === undefined || info.status !== 'declared') return true;
    const colon = typeof who === 'string' ? who.indexOf(':') : -1;
    const principal: Principal =
      typeof who === 'string' && colon > 0
        ? { id: who.slice(colon + 1), kind: who.slice(0, colon) as Principal['kind'], roles: [], onBehalfOf: null }
        : this.appPrincipalFor(this.ownerPlace);
    try {
      return statusOf(this.grants, this.app, info, principal) !== 'unanswered';
    } catch {
      return false;
    }
  }

  /** Forgets the requests answered since they were withdrawn or ran out. */
  async pruneReplaced(): Promise<void> {
    let changed = false;
    for (const k of [...this.replaced.keys()]) {
      if (this.answeredSince(k)) {
        this.replaced.delete(k);
        this.replacedTerms.delete(k);
        changed = true;
      }
    }
    for (const k of [...this.ranOut.keys()]) {
      if (this.answeredSince(k)) {
        this.ranOut.delete(k);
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
    this.running = true;
    this.watchExpiry();
  }

  /**
   * Whether the instance is under way: a session was opened on it, or the
   * host resumed it. Before then it is being built by a load and stops only
   * when that load says so.
   */
  running = false;

  private expiryTimer: unknown = undefined;
  private expiryAt = Number.POSITIVE_INFINITY;

  /**
   * Ends sessions at the moment access runs out, not only when they are
   * next used, and stops an instance running with no session at the moment
   * its `background` grant runs out: one timer at the earliest expiry among
   * the instance's grants, set again whenever the store changes through
   * the runtime and when a session opens.
   */
  watchExpiry(): void {
    if (this.disposed) return;
    let next = Number.POSITIVE_INFINITY;
    try {
      for (const g of this.grants.list({ app: this.app, valid: true })) {
        if (g.expiresAt !== undefined) next = Math.min(next, msFromIso(g.expiresAt));
      }
    } catch {
      next = Number.POSITIVE_INFINITY;
    }
    if (next === this.expiryAt && this.expiryTimer !== undefined) return;
    if (this.expiryTimer !== undefined) this.clock.clearTimer(this.expiryTimer);
    this.expiryTimer = undefined;
    this.expiryAt = next;
    if (next === Number.POSITIVE_INFINITY) return;
    // Set by work that runs: never sooner than the minimum interval from now.
    const wait = Math.max(next - msFromIso(this.clock.now()), this.timers.minInterval, 1);
    this.expiryTimer = this.clock.setTimer(
      () => {
        this.expiryTimer = undefined;
        this.expiryAt = Number.POSITIVE_INFINITY;
        // Something ran out: what answered a request is remembered, from the log too, should the store have let it go.
        void this.noteRanOut(true);
        this.grantsChanged();
      },
      wait,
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
          slot.sources.set(e.name, Object.freeze({ status: 'idle', error: null, updatedAt: restored.updatedAt, partial: restored.partial }));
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
   *
   * Work on an instance is serial: one unit at a time, in the order they
   * were queued. With `suspends` (work a person or an agent started: an
   * invocation, a visual handler), the work never holds the instance while
   * it waits on a person: at such a wait, reached while the work has changed
   * nothing, its unit ends with nothing to commit, the wait happens outside
   * the queue, and the work continues in a new unit queued once the wait
   * ended (`suspendWork`). The returned promise spans every unit of the work.
   */
  serial(place: Place, body: (c: Cascade) => Promise<UnitOutcome>, o: { origin?: Origin | null; starter?: Origin | null; cause?: () => string; suspends?: boolean } = {}): Promise<UnitOutcome> {
    const first = this.queue.run(async (): Promise<UnitOutcome | Parked> => {
      if (this.disposed) return { ok: false, error: { code: 'action.failed', message: 'the app has been disposed' } };
      // Nothing runs for a session that ended, or on behalf of someone who no longer holds access.
      if (!this.placeLive(place)) return { ok: false, error: this.endedError(place) };
      try {
        await this.ensurePlace(place);
      } catch (e) {
        return { ok: false, error: toAppError(e) };
      }
      return this.startUnit(place, body, o.origin ?? null, o.cause, o.starter ?? o.origin ?? null, o.suspends === true);
    });
    // Work that cannot suspend never ends its unit parked.
    if (o.suspends !== true) return first as Promise<UnitOutcome>;
    return first.then((out) => this.continued(out));
  }

  /** The outcome of suspendable work: each time it parked, it continues in a unit queued as soon as its wait ended. */
  private async continued(out: UnitOutcome | Parked): Promise<UnitOutcome> {
    while (isParked(out)) {
      const parked = out;
      // Queued in the same step that sees the wait end, so that nothing finds the queue idle in between.
      out = await this.queue.track(parked.answered.then(() => this.queue.run(() => this.continueWork(parked))));
    }
    return out;
  }

  /**
   * Called by suspendable work at a wait on a person, while it holds the
   * queue and has changed nothing (`mayWait`): ends its unit with nothing
   * to commit, makes the wait (`take`) outside the queue, and returns once
   * the work continues in a new unit, with what `take` gave. There, the
   * checks of every action the work is inside are made again first; a
   * failure ends the work (`EndsWork`).
   */
  private async suspendWork<T>(c: Cascade, take: () => Promise<T>): Promise<T> {
    const park = c.park;
    if (park === undefined) throw new RuntimeError('action.failed', 'the work cannot wait here');
    c.park = undefined;
    let got: { ok: true; value: T } | { ok: false; error: unknown } = { ok: false, error: new RuntimeError('action.failed', WORK_ENDED) };
    const answered = Promise.resolve()
      .then(take)
      .then(
        (value) => {
          got = { ok: true, value };
        },
        (error: unknown) => {
          got = { ok: false, error };
        },
      );
    // The wait is work in flight from its start: `settled()` waits for it, and for the unit it continues in.
    void this.queue.track(answered);
    await new Promise<void>((resume, cancel) => park({ parked: true, cascade: c, answered, resume, cancel }));
    // Here the work continues, in the unit that now holds the queue: the actions it is inside are checked again.
    for (const check of [...c.unit.inside]) check();
    const r = got as { ok: true; value: T } | { ok: false; error: unknown };
    if (!r.ok) throw r.error;
    return r.value;
  }

  /**
   * Continues suspended work in the unit that now holds the queue: with the
   * environment of now and the state as it is now, unless the instance
   * stopped or the work's session ended meanwhile, which ends the work with
   * nothing written.
   */
  private async continueWork(p: Parked): Promise<UnitOutcome | Parked> {
    const c = p.cascade;
    const running = c.running!;
    let alive = this.workAlive(c.place, c.origin) && c.unit.stop?.aborted !== true;
    if (alive) {
      try {
        await this.ensurePlace(c.place);
      } catch {
        alive = false;
      }
    }
    if (!alive) {
      p.cancel(new RuntimeError('action.failed', WORK_ENDED));
      const out = await running;
      // Nothing of the work is flushed: it ends with nothing written.
      return out.ok ? { ok: false, error: { code: 'action.failed', message: WORK_ENDED } } : out;
    }
    c.env = this.unitEnv(c.session);
    c.actor = this.appActor(c.place, this.standingIn(c.place));
    c.epoch++;
    const u = c.unit;
    u.env = c.env;
    u.envs = new WeakMap();
    u.users.clear();
    u.grants.clear();
    delete u.questions;
    for (const v of c.views) v.touch();
    return this.inUnit(c, () => this.settle(c, () => p.resume()));
  }

  /** The environment of a unit at a place: made now, so that `env.now` is fixed for the unit. */
  private unitEnv(session: Session | null): Record<string, unknown> {
    if (session !== null) {
      session.env = this.makeEnv(session.envConfig);
      return session.env;
    }
    this.hostEnv = this.makeEnv(this.hostEnvConfig);
    return this.hostEnv;
  }

  /** Runs `work` as the unit of `c`: diagnostics are kept with its place, and a `refresh` step knows where it stands. */
  private async inUnit<T>(c: Cascade, work: () => Promise<T>): Promise<T> {
    const outer = this.workPlace;
    const outerCascade = this.workCascade;
    this.workPlace = c.place;
    this.workCascade = c;
    try {
      return await work();
    } finally {
      this.workPlace = outer;
      this.workCascade = outerCascade;
    }
  }

  /**
   * A view for the steps of a unit's work, at the unit's place, for a
   * principal (null: the app acting there). It reads with the unit's
   * environment and the principal's roles as they are in the unit that runs
   * now, so that work continuing after a wait on a person sees the state and
   * the time of continuing.
   */
  workView(c: Cascade, principal: Principal | null, layers: Layer[]): View {
    let epoch = -1;
    let reader: Reader = c.actor;
    let derive: ReturnType<Instance['deriveFn']> | undefined;
    const fresh = (): void => {
      if (epoch === c.epoch) return;
      epoch = c.epoch;
      reader = principal === null ? c.actor : this.reader(principal);
      derive = this.deriveFn(c.place, reader, c.env);
    };
    const v = new View(
      layers,
      (n) => {
        fresh();
        return this.committed(n as AppNode, c.place, reader, c.env);
      },
      (sn, name, view, state) => {
        fresh();
        return derive!(sn, name, view, state);
      },
    );
    c.views.push(v);
    return v;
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

  async cascade(place: Place, body: (c: Cascade) => Promise<UnitOutcome>, origin: Origin | null, cause?: () => string, starter: Origin | null = origin): Promise<UnitOutcome> {
    const out = await this.startUnit(place, body, origin, cause, starter, false);
    return isParked(out) ? { ok: false, error: { code: 'action.failed', message: 'the work cannot wait here' } } : out;
  }

  /** Starts the unit of a piece of work in the queue's current task; suspendable work may end its unit parked. */
  private async startUnit(place: Place, body: (c: Cascade) => Promise<UnitOutcome>, origin: Origin | null, cause: (() => string) | undefined, starter: Origin | null, suspends: boolean): Promise<UnitOutcome | Parked> {
    if (this.disposed) return { ok: false, error: { code: 'action.failed', message: 'the app has been disposed' } };
    const session = place.session === null ? null : (this.sessions.get(place.session) ?? null);
    // `env.now` is fixed for the duration of a unit.
    const env = this.unitEnv(session);
    const actor = this.appActor(place, this.standingIn(place));
    const c = new Cascade((cc) => this.workView(cc, null, []), env, place, session, actor, origin);
    if (starter !== null) c.unit.starter = starter;
    c.view.layers.push(c.layer);
    if (suspends) c.unit.suspend = (take) => this.suspendWork(c, take);
    c.rootCause = cause;
    return this.inUnit(c, () =>
      this.settle(c, () => {
        c.running = this.runBody(c, body);
      }),
    );
  }

  /** The body's outcome; a body that throws fails. */
  private async runBody(c: Cascade, body: (c: Cascade) => Promise<UnitOutcome>): Promise<UnitOutcome> {
    try {
      return await body(c);
    } catch (e) {
      return { ok: false, error: toAppError(e) };
    }
  }

  /** The cascade whose unit runs now, so that a `refresh` step knows where it stands. */
  private workCascade: Cascade | undefined;

  /**
   * The record of the work that started a cascade: the one a read carries,
   * the unit's own record, or the cause of the first rule it considered;
   * `fallback` when none is known yet.
   */
  private rootOf(c: Cascade, fallback: string): string {
    if (c.chain !== undefined) return c.chain.root;
    if (c.rootCause !== undefined) {
      const r = c.rootCause();
      if (r !== '') return r;
    }
    return c.firstCause ?? fallback;
  }

  /**
   * Waits, in the unit that holds the queue, for the work's body to end or
   * to suspend. Suspended, the unit ends with nothing to commit: the body
   * changed nothing, and its layers wait for the unit it continues in.
   * Ended, the rules it triggered run and the cascade is flushed.
   */
  private async settle(c: Cascade, go: () => void): Promise<UnitOutcome | Parked> {
    let parked: Promise<Parked> | undefined;
    if (c.unit.suspend !== undefined) parked = new Promise<Parked>((resolve) => (c.park = resolve));
    // The body starts, or goes on, only once the unit can tell that it suspends.
    go();
    const running = c.running!;
    const first = parked === undefined ? await running : await Promise.race([running, parked]);
    if (isParked(first)) return first;
    c.park = undefined;
    // The work's own steps ended: what runs from here on (its rules) never waits on a person.
    delete c.unit.suspend;
    return this.runCascade(c, first);
  }

  private async runCascade(c: Cascade, body: UnitOutcome): Promise<UnitOutcome> {
    const actor = c.actor;
    const cause = c.rootCause;
    const out = body;
    try {
      await this.drain(c);
    } catch (e) {
      this.diag(undefined, `rules failed unexpectedly: ${messageOf(e)}`);
    }
    if (c.skipped !== undefined) {
      // What would run, or be read, past the limit did not; the work keeps its result and its writes (core sections 7.1 and 9).
      const s = c.skipped;
      const what = s.rule !== undefined ? `rule ${s.rule} would have run` : `state.${s.source ?? ''} would have been read`;
      const error = { code: 'rule.cascade', message: `${what} more than ${MAX_CASCADE} levels below the work that started it, so it did not` };
      this.auditor.record({ kind: 'rule', principal: actor.principal, cause: this.rootOf(c, ''), data: { ...s, phase: 'skipped' }, error, ...c.coalesced('cascade') });
    }
    const flushed = await this.flush(c);
    if (!flushed.ok) {
      // A write that cannot be saved is discarded, and recorded; one made offline says so (core section 7.2).
      this.auditor.record({ kind: 'state', principal: actor.principal, cause: cause?.() ?? '', data: { discarded: true, ...(c.env['online'] === false ? { offline: true } : {}) }, error: flushed.error, ...c.coalesced('discarded') });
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
      labels: CLEAN_ENV,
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
      // View state and the event are not followed from write to write: read in a handler, they count as computed from everything sensitive the definition can read.
      labels: handler ? { ...CLEAN_ENV, view: fieldsOf(readableLabel(node)), event: fieldsOf(readableLabel(node)) } : CLEAN_ENV,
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
            c.pending.push({ node: n, rule: r, event: { previous: prev, current: cur }, hasEvent: true, depth: depth + 1, cause: causeOf(n, `state.${entry}`), trigger: 'changes', labels: fieldsOf(entryLabel(n, entry)) });
          }
        }
      }
      if (keys !== undefined) this.sourcesToRead(c, n, keys, record, causeOf, depth);
    }
    if (fire) for (const ev of events) this.route(c, ev.node as AppNode, ev.name, ev.payload, depth + 1, record, ev.labels);
    return record;
  }

  /**
   * The sourced entries whose `with` or `when` reads something a commit
   * changed (core section 7.1, `change`). The place's person's value is read
   * when their `when` or `with` changed. When what changed is kept for the
   * instance (a `shared` value, a singleton flow, a part's export), the
   * `with` and `when` of every other person with a session are evaluated
   * too, and their value is read when theirs changed. An entry whose `on`
   * leaves out `change` is read only when its `when` became true.
   *
   * A read asked for by a commit at `depth` is one level below it in the
   * cascade (core section 7.1); one past the limit is not asked for.
   */
  private sourcesToRead(c: Cascade, n: AppNode, keys: string[], record: string, causeOf: (n: AppNode, key: string) => string, depth: number): void {
    const deps = new Set<Dep>(keys.map((k) => (k.startsWith('state.') ? k : k.split('.')[0]!)));
    const hits = (from: Set<Dep>): Dep | undefined => [...from].find((d) => deps.has(d) || (d === 'state.*' && keys.some((k) => k.startsWith('state.'))));
    for (const e of n.model.entries.values()) {
      if (e.source === undefined) continue;
      const hit = e.source.onChange ? hits(e.source.deps) : hits(e.source.whenDeps);
      if (hit === undefined) continue;
      if (depth + 1 > MAX_CASCADE) {
        // The entry keeps its value and status; the cascade records once that it stopped here.
        c.skipped ??= { source: e.name, part: [...n.path], depth: depth + 1 };
        continue;
      }
      const chain: Chain = { level: depth + 1, root: this.rootOf(c, record) };
      const mode: RefreshMode = e.source.onChange ? 'changed' : 'when';
      const cause = hit.startsWith('state.') && hit !== 'state.*' ? causeOf(n, hit) : record;
      addRefresh(c.refresh, `${pathKey(n, e.name)}|${c.place.key}`, { node: n, name: e.name, place: c.place, cause, mode, chain });
      const entry = hit.startsWith('state.') && hit !== 'state.*' ? n.model.entries.get(hit.slice(6)) : undefined;
      const instanceWide = entry === undefined ? hit === 'flows' || hit === 'parts' || hit === 'state.*' : entry.kind === 'stored' && entry.scope === 'shared';
      if (!instanceWide) continue;
      const others = new Map<string, Session>();
      for (const s of this.sessions.values()) if (s.live() && s.place.key !== c.place.key && !others.has(s.place.key)) others.set(s.place.key, s);
      for (const s of others.values()) {
        // Another person's value is read at their place, with no session of theirs.
        addRefresh(c.refresh, `${pathKey(n, e.name)}|${s.place.key}`, { node: n, name: e.name, place: placeOfRef(s.place.owner, s.place.name), cause, mode, chain });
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
      const id = this.auditor.record({ kind: 'state', principal: c.actor.principal, cause: writer, data: { changes, events: isMain ? eventNames : [] }, ...c.coalesced('state', writer) }) || writer;
      for (const [n, keys] of g) for (const k of keys) recordOf.set(`${n.path.join('.')}|${k}`, id);
      if (isMain || mainRecord === undefined) mainRecord = id;
    }
    return mainRecord ?? cause;
  }

  /** Queues the rules an app event triggers: the node's own, and the parent's for an exported event. */
  route(c: Cascade, node: AppNode, name: string, payload: unknown, depth: number, cause: string, labels: Fields = CLEAN_FIELDS): void {
    for (const r of node.model.eventRules.get(name) ?? []) c.pending.push({ node, rule: r, event: payload, hasEvent: true, depth, cause, trigger: name, labels });
    if (node.parent !== undefined && node.model.exportedEvents.has(name)) {
      const qualified = `${node.name}.${name}`;
      for (const r of node.parent.model.eventRules.get(qualified) ?? []) c.pending.push({ node: node.parent, rule: r, event: payload, hasEvent: true, depth, cause, trigger: qualified, labels });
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
      c.firstCause ??= t.cause;
      await this.runRule(c, t);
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
    // A rule whose guard holds at a depth past the bound does not run; the rest of the cascade goes on.
    if (t.depth > MAX_CASCADE) {
      c.skipped ??= { rule: rule.name, part: [...node.path], depth: t.depth };
      return;
    }
    const fired = this.auditor.record({
      kind: 'rule',
      principal: c.actor.principal,
      cause: t.cause,
      data: { rule: rule.name, part: node.path, trigger: t.trigger, depth: t.depth, phase: 'fire' },
      ...c.coalesced('rule', node.path, rule.name, t.depth, 'fire'),
    });
    const txn = new Layer();
    const view = this.view(c.place, c.actor, c.env, [...c.view.layers, txn]);
    const frame = this.appFrame(c, node, view, fired, roots);
    // The rule firing is the outermost invocation of its steps.
    frame.env = deepFreeze({ ...c.env, invocation: fired === '' ? null : fired });
    // `event` carries what its fields were computed from; the rule's `if` is a condition and makes nothing sensitive.
    frame.labels = { ...CLEAN_ENV, event: t.labels ?? CLEAN_FIELDS };
    const outerDepth = c.unit.depth;
    c.unit.depth = t.depth;
    try {
      await execSteps(frame, rule.rule.do);
      while (view.layers.length > c.view.layers.length + 1) view.pop();
      this.commit(c, txn, t.depth, fired);
      this.auditor.record({ kind: 'rule', principal: c.actor.principal, cause: fired, data: { rule: rule.name, part: node.path, phase: 'result' }, ...c.coalesced('rule', node.path, rule.name, t.depth, 'result') });
    } catch (e) {
      const error = toAppError(e);
      this.diag(node, `rule ${rule.name} failed: ${error.code}: ${error.message}`, error.code, `/rules/${rule.name}`);
      // A failure coalesces only with failures of the same error, never into a success.
      this.auditor.record({ kind: 'rule', principal: c.actor.principal, cause: fired, data: { rule: rule.name, part: node.path, phase: 'result' }, error: recordable(error), ...c.coalesced('rule', node.path, rule.name, t.depth, 'result') });
    } finally {
      c.unit.depth = outerDepth;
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
    for (const r of c.refresh.values()) this.requestRefresh(r.node, r.name, r.place, r.cause, r.mode ?? 'always', r.chain);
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
    // What ran out is remembered before the store lets it go; what was answered is forgotten.
    const noted = this.noteRanOut();
    this.checkSessions();
    if (this.disposed) return;
    void noted.then(() => this.pruneReplaced());
    this.releasePeople();
    this.timers.resync();
    this.tellSessions();
    this.watchExpiry();
    void this.stopIfIdle();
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
    if (env && last.env !== session.env) keys.push(...envChangeKeys(last.env, session.env));
    return keys;
  }

  // Sourced entries

  /**
   * Asks for a read of a sourced entry for one person (core section 7.1).
   * At most one read per entry and person is in flight. A request that
   * arrives before the pending read has evaluated its input is answered by
   * that read, so a schedule that fell due several times reads once. A
   * request that arrives while the read is in flight, or while the rate puts
   * it off, causes exactly one more read after it. `cause` is the record
   * that led to the request, or a function that writes one; it is called
   * only when the request leads to a read. `mode` says whether the occasion
   * reads whatever the input (`RefreshMode`). `chain` says where the read
   * stands in the cascade of the work that asked for it; an occasion that
   * is not a read's result starts at level 1, with its cause as the root.
   */
  requestRefresh(node: AppNode, name: string, place: Place, cause: string | (() => string), mode: RefreshMode = 'always', chain?: Chain): void {
    if (this.disposed) return;
    const key = `${pathKey(node, name)}|${place.key}`;
    const running = this.refreshing.get(key);
    if (running !== undefined) {
      if (!running.started) {
        if (MODE_RANK[mode] > MODE_RANK[running.mode]) running.mode = mode;
        if (chain !== undefined) mergeChain(running, chain);
        else if (running.chain.level > 1) running.chain = { level: 1, root: typeof cause === 'string' ? cause : running.cause };
        return;
      }
      if (!running.again) {
        const why = typeof cause === 'function' ? cause() : cause;
        running.again = true;
        running.mode = mode;
        running.place = place;
        running.cause = why;
        running.next = chain ?? { level: 1, root: why };
      } else {
        if (MODE_RANK[mode] > MODE_RANK[running.mode]) running.mode = mode;
        if (typeof cause === 'string') running.cause = cause;
        const at = chain ?? { level: 1, root: running.cause };
        if (running.next === undefined || at.level < running.next.level) running.next = at;
      }
      return;
    }
    const why = typeof cause === 'function' ? cause() : cause;
    const st: RefreshState = { again: false, started: false, cause: why, place, mode, chain: chain ?? { level: 1, root: why } };
    this.refreshing.set(key, st);
    this.runRefresh(node, name, key, st, false);
  }

  /**
   * Runs the reads of one entry and person until no further one was asked
   * for. A read the rate puts off ends the run with the state kept: one
   * timer, at the moment the rate allows, goes on with it.
   */
  /** When the last read of each sourced entry and person began, in ms, by `requestRefresh` key: at most one per entry and person. */
  private readonly readStarted = new Map<string, number>();

  /** Whether a read of a sourced entry for a person began at or after a moment, so that a timed read for that moment would read again what was just read. */
  private readSince(node: AppNode, name: string, place: Place, moment: number | undefined): boolean {
    if (moment === undefined) return false;
    const at = this.readStarted.get(`${pathKey(node, name)}|${place.key}`);
    return at !== undefined && at >= moment;
  }

  private runRefresh(node: AppNode, name: string, key: string, st: RefreshState, resuming: boolean): void {
    const work = (async () => {
      let held = false;
      try {
        let first = resuming;
        do {
          if (!first) {
            st.again = false;
            st.started = false;
            if (st.next !== undefined) st.chain = st.next;
            st.next = undefined;
          }
          first = false;
          const at = await this.refreshOnce(node, name, key, st);
          if (at !== undefined && !this.disposed) {
            held = true;
            // The read goes on as every other read with nobody at the controls: while the person has an active session,
            // or a background grant is held.
            this.timers.add({ id: `source:rate:${key}`, at, gated: true, active: () => this.personActive(st.place.key) || this.backgroundHeld(), fire: () => this.runRefresh(node, name, key, st, true) });
            return;
          }
        } while (st.again && !this.disposed);
      } catch (e) {
        this.diag(node, `refreshing state.${name} failed unexpectedly: ${messageOf(e)}`, 'action.failed', undefined, { place: st.place, provider: true });
      } finally {
        if (!held) this.refreshing.delete(key);
      }
    })();
    void this.queue.track(work);
  }

  /** A place to read at: the given one while its session lasts, otherwise the person with no session. */
  private livePlace(place: Place): Place {
    if (place.session === null || this.sessions.get(place.session)?.disposed === false) return place;
    return placeOfRef(place.owner, place.name);
  }

  /**
   * One read of a sourced entry for one person: `when` and `with` are
   * evaluated as the app acting on behalf of that person; a `when` that is
   * not true leaves the status `idle` and the value as it is. The operation
   * is called once, or page after page (`pages`, the operation's `paging`),
   * and the result is written, or the failure recorded in the status with
   * the previous value kept. Returns the moment to go on at when the rate
   * put a call off.
   */
  private async refreshOnce(node: AppNode, name: string, key: string, st: RefreshState): Promise<string | undefined> {
    const entry = node.model.entries.get(name);
    const src = entry?.source;
    if (entry === undefined || src === undefined) return undefined;
    let cause = st.cause;
    const place = this.livePlace(st.place);
    let job = st.putOff;
    st.putOff = undefined;
    {
      let input: Record<string, unknown> = {};
      let previous: SourceStatus | undefined;
      let read = false;
      // A read the rate put off goes on only while `when` holds and the input is the same; otherwise it is dropped.
      const putOff = job;
      job = undefined;
      const prep = await this.serial(place, async (c) => {
        // From here on, a new request needs a read of its own.
        st.started = true;
        this.readStarted.set(key, msFromIso(this.clock.now()));
        cause = st.cause;
        c.chain = st.chain;
        const txn = new Layer();
        const view = this.view(c.place, c.actor, c.env, [c.layer, txn]);
        previous = own(view.sources(node), name) as SourceStatus | undefined;
        const kept = { updatedAt: previous?.updatedAt ?? null, partial: previous?.partial ?? false };
        let when = true;
        try {
          // `source.when` and `source.with` are evaluated as the app acting on behalf of the person whose value is read.
          const scope = this.baseScope(view, node, c.actor, c.env, c.unit);
          const questions = { questions: this.questions(view, node, c.actor.principal, c.env, c.unit) };
          if (src.when !== undefined) when = evalExpr(node, src.when, scope, questions) === true;
          if (when) {
            const w = src.with === undefined ? {} : evalValue(node, src.with, scope, questions);
            input = w as Record<string, unknown>;
          }
        } catch (e) {
          // A failing `with` or `when` is a failed read with `expression.error`.
          const error = toAppError(e);
          this.lastInput.delete(key);
          view.setSource(node, name, { status: 'error', error: { code: error.code, message: error.message }, ...kept });
          this.commit(c, txn, st.chain.level, cause);
          return { ok: false, error };
        }
        if (putOff !== undefined && when && deepEqual(putOff.input, input)) {
          // Nothing it depends on changed while it waited: it goes on where it stopped.
          job = putOff;
          return { ok: true };
        }
        const probe = { when, input: when ? input : null };
        const last = this.lastInput.get(key) as { when: boolean; input: unknown } | undefined;
        this.lastInput.set(key, probe);
        if (!when) {
          if (previous?.status !== 'idle') {
            view.setSource(node, name, { status: 'idle', error: null, ...kept });
            this.commit(c, txn, st.chain.level, cause);
          }
          return { ok: true };
        }
        if (putOff !== undefined) {
          // The input changed while the read waited: the read of the new input, which the change asked for, is made now.
          st.again = false;
          if (st.next !== undefined) st.chain = st.next;
          st.next = undefined;
          c.chain = st.chain;
        } else {
          if (st.mode === 'changed' && last !== undefined && deepEqual(last, probe)) return { ok: true };
          if (st.mode === 'when' && last !== undefined && last.when) return { ok: true };
        }
        read = true;
        view.setSource(node, name, { status: 'loading', error: null, ...kept });
        this.commit(c, txn, st.chain.level, cause);
        return { ok: true };
      });
      if (!prep.ok || this.disposed) return undefined;
      if (job === undefined) {
        if (!read) return undefined;
        job = { input, previous, items: [], made: 0, cursor: undefined };
      }
    }
    const going: PutOff = job;
    let output: unknown;
    let error: AppError | undefined;
    let partial = false;
    const principal = this.appPrincipalFor(place, this.standingIn(place));
    const paging = src.pages > 1 ? src.paging : undefined;
    try {
      for (;;) {
        const callInput = paging === undefined || going.cursor === undefined ? going.input : { ...going.input, [paging.cursor]: going.cursor };
        let page: unknown;
        try {
          page = await this.gate.call(node, src.call, callInput, {
            principal,
            place,
            origin: null,
            surface: null,
            cause,
            env: this.envOf(place),
            inputLabels: sourceInputLabels(node, src.with, paging === undefined || going.cursor === undefined ? undefined : paging.cursor),
            redactOutput: entry.sensitive,
            source: name,
            putOffRate: true,
            chain: { level: st.chain.level, root: st.chain.root === '' ? cause : st.chain.root },
          });
        } catch (e) {
          if (e instanceof RatePutOff) {
            // Put off, not failed: the status stays `loading`, and the read goes on where it stopped.
            st.putOff = going;
            st.cause = cause;
            return e.at;
          }
          throw e;
        }
        going.made++;
        if (paging === undefined) {
          output = page;
          break;
        }
        const items = own(page, paging.items);
        if (Array.isArray(items)) going.items.push(...items);
        const next = own(page, paging.next);
        if (next === undefined || next === null || typeof next !== 'string') {
          output = { ...(page as Record<string, unknown>), [paging.items]: going.items };
          break;
        }
        if (going.made >= src.pages) {
          output = { ...(page as Record<string, unknown>), [paging.items]: going.items };
          partial = true;
          break;
        }
        going.cursor = next;
      }
    } catch (e) {
      error = toAppError(e, 'capability.failed');
    }
    const previous = going.previous;
    await this.serial(this.livePlace(place), async (c) => {
      // The result is committed at the read's level: rules it fires and reads it causes are one level deeper.
      c.chain = st.chain;
      const txn = new Layer();
      const view = this.view(c.place, c.actor, c.env, [c.layer, txn]);
      if (error === undefined) {
        const problem = typeProblem(node.model.linked, entry.type, output, c.unit.patterns);
        if (problem !== undefined) error = { code: 'state.invalidValue', message: `the result for state.${name} does not match its type (${problem})` };
      }
      if (error === undefined) {
        view.write(node, name, output);
        view.setSource(node, name, { status: 'ready', error: null, updatedAt: String(c.env['now']), partial });
        await this.saveSource(node, name, output, String(c.env['now']), partial, c.place);
      } else {
        this.diag(node, `state.${name} could not be read: ${error.code}: ${error.message}`, error.code, `/state/${name}/source`);
        view.setSource(node, name, { status: 'error', error: { code: error.code, message: error.message }, updatedAt: previous?.updatedAt ?? null, partial: previous?.partial ?? false });
      }
      this.commit(c, txn, st.chain.level, cause);
      return { ok: true };
    });
    return undefined;
  }

  /**
   * Keeps the last value read for a sourced entry, for the person it was
   * read for, under the internal entry `$source.<name>` with `user` scope.
   * A failure to save is a diagnostic.
   */
  private async saveSource(node: AppNode, name: string, value: unknown, updatedAt: string, partial: boolean, place: Place): Promise<void> {
    const entry = `$source.${name}`;
    const key = this.storageKey(node, entry, 'user', place);
    const slot = this.slotAt(node, 'user', place)!;
    let expected = slot.versions.get(entry) ?? null;
    for (let attempt = 0; attempt < 4 && !this.disposed; attempt++) {
      try {
        const r = await this.storage.save(key, { value, updatedAt, partial }, expected);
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
  private async restoreSource(node: AppNode, name: string, type: TypeRef, place: Place, slot: Slot): Promise<{ value: unknown; updatedAt: string | null; partial: boolean } | undefined> {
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
    return { value, updatedAt: typeof at === 'string' ? at : null, partial: rec.value['partial'] === true };
  }

  /** `open`: the sourced entries of the person whose session opens are read. */
  refreshOnOpen(session: Session, cause: string): void {
    for (const node of this.nodes) {
      for (const e of node.model.entries.values()) if (e.source?.onOpen === true) this.requestRefresh(node, e.name, session.place, cause);
    }
  }

  // Timers

  /** Lets the instance's timers fire: called once the load or resume that built it ended. */
  releaseTimers(): void {
    if (!this.disposed) this.timers.release();
  }

  /**
   * Starts the instance's own timers: background `every` rules, timed
   * source reads and the environment of work with no session. Each
   * schedule starts from the moment kept for it (`$schedules`): one that
   * fell due while the app was not running fires once, at once.
   */
  async startTimers(): Promise<void> {
    const book = this.instanceBook();
    await book.load();
    if (this.disposed) return;
    const unattended = (): boolean => !this.anyActive() && this.backgroundHeld();
    for (const node of this.nodes) {
      for (const r of node.model.rules) {
        // With no active session and a background grant held: once per interval for the instance, on behalf of the owner.
        // A trigger marked `foreground` runs only while a surface is active, whatever grant is held.
        if (r.kind !== 'every' || r.every === undefined || r.foreground) continue;
        const id = scheduleId('rule', node, r.name);
        const timerId = `instance:rule:${node.path.join('.')}:${r.name}`;
        const ms = intervalMs(r.every, this.clock.now(), this.timers.minInterval);
        const stored = book.dueOf(id);
        this.timers.add({
          id: timerId,
          every: r.every,
          gated: true,
          active: unattended,
          ...(stored === undefined ? {} : { due: stored }),
          armed: (due, fired) => {
            if (!fired || ms < SCHEDULE_WRITE_MS) this.keep(book.arm(id, due, ms));
          },
          fire: (firedFor) => {
            if (!unattended()) return;
            this.claimThen(book, id, timerId, ms, firedFor, () => {
              this.ownerJoins(node, r, id, timerId, ms);
              this.queueOnce(`instance:rule:${JSON.stringify([node.path, r.name])}`, (start) =>
                this.serial(this.ownerPlace, async (c) => {
                  c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause: this.everyRecord(c, node, r, 'instance', start()), trigger: `every:${r.every}` });
                  return { ok: true };
                }),
              );
            });
          },
        });
      }
      for (const e of node.model.entries.values()) {
        const every = e.source?.every;
        if (every === undefined) continue;
        // A timed read names a record of its timer as its cause, written only when the timer leads to a read.
        const timer = (place: Place) => (): string =>
          this.auditor.record({ kind: 'timer', principal: this.appPrincipalFor(place, this.standingIn(place)), data: { source: e.name, part: node.path, every } });
        const id = scheduleId('source', node, e.name);
        const timerId = `instance:source:${pathKey(node, e.name)}`;
        const ms = intervalMs(every, this.clock.now(), this.timers.minInterval);
        const stored = book.dueOf(id);
        this.timers.add({
          id: timerId,
          every,
          gated: true,
          catchUp: true,
          active: () => this.anyActive() || this.backgroundHeld(),
          ...(stored === undefined ? {} : { due: stored }),
          armed: (due, fired) => {
            if (!fired || ms < SCHEDULE_WRITE_MS) this.keep(book.arm(id, due, ms));
          },
          fire: (firedFor, late) => {
            const since = late ?? firedFor;
            // The value of each person with an active session; with none and a background grant, the owner's.
            const people = new Map<string, Session>();
            for (const s of this.sessions.values()) if (s.isActive() && !people.has(s.place.key)) people.set(s.place.key, s);
            // A value read since the moment the timer fell due (a read when a page opened, at the same start) is not read again for it.
            if (people.size === 0) {
              if (this.backgroundHeld()) this.claimThen(book, id, timerId, ms, firedFor, () => {
                if (!this.readSince(node, e.name, this.ownerPlace, since)) this.requestRefresh(node, e.name, this.ownerPlace, timer(this.ownerPlace));
              });
              return;
            }
            // Sessions are this host's own: each host reads for the people active on it, and only keeps the moment.
            const next = this.timers.dueOf(timerId);
            if (next !== undefined && ms >= SCHEDULE_WRITE_MS) this.keep(book.arm(id, next, ms));
            for (const s of people.values()) if (!this.readSince(node, e.name, s.place, since)) this.requestRefresh(node, e.name, s.place, timer(s.place));
          },
        });
      }
    }
    if (this.readsEnv()) {
      this.timers.add({ id: 'instance:env', every: 'PT1M', gated: true, active: unattended, fire: () => this.queueOnce('instance:env', (start) => this.queue.run(() => {
        start();
        return this.envTick(null);
      })) });
    }
    this.syncFlowTimers();
  }

  /**
   * Starts a session's own timers: its `every` rules and its environment
   * refresh. Each rule starts from the moment kept for the session's person
   * (`$schedules` in their values): one that fell due since they were last
   * active fires once when the session becomes active, one not yet due
   * waits for that moment rather than a whole interval. For the owner, a
   * rule that fired for the instance on their behalf while nobody was
   * present has the instance's next moment kept (`ownerJoins`), so the
   * owner's session takes up the instance's schedule instead of firing once
   * more for a moment that already fired for them.
   */
  async startSessionTimers(session: Session): Promise<void> {
    const book = await this.personBook(session.place.key);
    if (this.disposed || session.disposed) return;
    for (const node of this.nodes) {
      for (const r of node.model.rules) {
        if (r.kind !== 'every' || r.every === undefined) continue;
        const id = scheduleId('rule', node, r.name);
        const ms = intervalMs(r.every, this.clock.now(), this.timers.minInterval);
        const stored = book.dueOf(id);
        // Once per interval in each active session, on behalf of that session's person.
        this.timers.add({
          id: sessionRuleTimer(session, node, r.name),
          every: r.every,
          gated: true,
          catchUp: true,
          ...(stored === undefined ? {} : { due: stored }),
          armed: (due) => this.keep(book.arm(id, due, ms)),
          active: () => session.isActive(),
          fire: () => {
            this.queueOnce(JSON.stringify(['session', session.id, 'rule', node.path, r.name]), (start) =>
              this.serial(session.place, async (c) => {
                c.pending.push({ node, rule: r, event: null, hasEvent: false, depth: 1, cause: this.everyRecord(c, node, r, session.id, start()), trigger: `every:${r.every}` });
                return { ok: true };
              }),
            );
          },
        });
      }
    }
    // While any surface of the session is open, and for an agent's session while it lasts (its connection is the session), its environment moves on each minute.
    this.timers.add({ id: `session:${session.id}:env`, every: 'PT1M', gated: true, active: () => session.connected() || (session.principal.kind === 'agent' && session.live()), fire: () => this.queueOnce(JSON.stringify(['session', session.id, 'env']), (start) => this.queue.run(() => {
        start();
        return this.envTick(session);
      })) });
  }

  /**
   * An `every` rule fired for the instance, on behalf of the owner: the
   * owner's schedule for the rule ran, so the instance's next moment becomes
   * the owner's kept moment, in their `$schedules` and in each of their
   * sessions that is not active. When the owner comes back their session
   * fires next at that moment, not at once for a moment that already fired.
   * Nothing changes for anyone else: what fired for the owner did not run on
   * their behalf.
   */
  private ownerJoins(node: AppNode, r: RuleModel, id: string, timerId: string, ms: number): void {
    const next = this.timers.dueOf(timerId);
    if (next === undefined) return;
    const owner = this.ownerPlace.key;
    for (const s of this.sessions.values()) {
      if (s.place.key === owner && !s.isActive()) this.timers.moveTo(sessionRuleTimer(s, node, r.name), next);
    }
    this.keep(this.personBook(owner).then((book) => (this.disposed ? undefined : book.arm(id, next, ms))));
  }

  /**
   * The `timer` record of an `every` trigger firing, which the rule's record
   * names as its cause. Firings under one minute apart are one record per
   * minute, with a count (core section 15). `due`, when more than one, is how
   * many times the trigger fell due while its firing waited for other work:
   * it fires once for all of them.
   */
  private everyRecord(c: Cascade, node: AppNode, r: RuleModel, where: string, due = 1): string {
    const sub = r.every !== undefined && intervalMs(r.every, this.clock.now(), this.timers.minInterval) < 60_000;
    // What the firing causes coalesces with what the schedule's earlier firings in the minute caused.
    if (sub) c.coalesce = JSON.stringify(['every', where, node.path, r.name]);
    return this.auditor.record({
      kind: 'timer',
      principal: c.actor.principal,
      data: { rule: r.name, part: node.path, every: r.every ?? null, ...(due > 1 ? { due } : {}) },
      ...(sub ? { coalesce: { key: JSON.stringify(['every', where, node.path, r.name]), within: 'PT1M' } } : {}),
    });
  }

  /** The book of the schedules that run for the instance. */
  private sharedBook: ScheduleBook | undefined;
  /** The books of the schedules that run in each person's sessions, by place key. */
  private readonly personBooks = new Map<string, ScheduleBook>();

  private bookAt(person: string, known: ReadonlySet<string>): ScheduleBook {
    const scope: StorageScope = person === '' ? 'shared' : 'user';
    return new ScheduleBook({
      storage: this.storage,
      key: { app: this.app.id, instance: this.app.instance, scope, person, device: '', entry: this.root.storageEntry('$schedules') },
      clock: this.clock,
      known,
      alive: () => !this.disposed,
      problem: (m) => this.diag(undefined, m, 'action.failed'),
    });
  }

  private instanceBook(): ScheduleBook {
    if (this.sharedBook === undefined) {
      const known = new Set<string>();
      for (const node of this.nodes) {
        for (const r of node.model.rules) if (r.kind === 'every' && r.every !== undefined && !r.foreground) known.add(scheduleId('rule', node, r.name));
        for (const e of node.model.entries.values()) if (e.source?.every !== undefined) known.add(scheduleId('source', node, e.name));
      }
      this.sharedBook = this.bookAt('', known);
    }
    return this.sharedBook;
  }

  private personSchedules(): ReadonlySet<string> {
    const known = new Set<string>();
    for (const node of this.nodes) for (const r of node.model.rules) if (r.kind === 'every' && r.every !== undefined) known.add(scheduleId('rule', node, r.name));
    return known;
  }

  /** The book of a person's schedules, read once while the instance runs. */
  private async personBook(person: string): Promise<ScheduleBook> {
    let book = this.personBooks.get(person);
    if (book === undefined) {
      book = this.bookAt(person, this.personSchedules());
      this.personBooks.set(person, book);
      await book.load();
    } else {
      await book.settled();
    }
    return book;
  }

  /**
   * After an update: the kept moments of every person in the table of
   * people hold only the schedules the definition has now.
   */
  async pruneSchedules(): Promise<void> {
    const known = this.personSchedules();
    for (const key of [...this.people.keys()]) {
      if (this.disposed) return;
      if (!this.personBooks.has(key)) await this.bookAt(key, known).load();
    }
  }

  /** Background work that `settled()` waits for. */
  private keep(work: Promise<unknown>): void {
    void this.queue.track(work);
  }

  /**
   * Runs a firing of a schedule that runs for the instance with nobody
   * present once it is claimed in storage (`ScheduleBook.claim`), so that
   * of two hosts on one storage only one fires for the moment; the other
   * takes the moment kept. A schedule faster than `SCHEDULE_WRITE_MS` is
   * not claimed.
   */
  private claimThen(book: ScheduleBook, id: string, timerId: string, ms: number, firedFor: number | undefined, run: () => void): void {
    if (firedFor === undefined || ms < SCHEDULE_WRITE_MS) {
      run();
      return;
    }
    const next = this.timers.dueOf(timerId) ?? firedFor + ms;
    this.keep(
      book.claim(id, firedFor, next).then((c) => {
        if (this.disposed) return;
        if (c.mine) run();
        else this.timers.moveTo(timerId, c.due);
      }),
    );
  }

  /** The latest unit of each timer that waits in the queue and has not started, with how many times the timer fell due for it, and how many such units wait. */
  private readonly queuedTimers = new Map<string, { latest: { due: number }; waiting: number }>();

  /**
   * Queues a timer's unit. A schedule that fell due more than once while
   * other work ran fires once (core section 9): while another unit runs, a
   * timer whose unit already waits adds no unit, and that unit counts the
   * times it fell due. `run` calls `start` as its unit starts, which gives
   * that count. With no other work running, a unit starts at once; only a
   * clock that moves several intervals in one step without letting work run
   * queues more than one, and no more than `TIMER_BURST`.
   */
  private queueOnce(id: string, run: (start: () => number) => Promise<unknown>): void {
    if (this.disposed) return;
    const t = this.queuedTimers.get(id);
    if (t !== undefined && (this.queue.busy || t.waiting >= TIMER_BURST)) {
      t.latest.due++;
      return;
    }
    const mine = { due: 1 };
    const entry = t ?? { latest: mine, waiting: 0 };
    entry.latest = mine;
    entry.waiting++;
    this.queuedTimers.set(id, entry);
    let started = false;
    const start = (): number => {
      if (started) return mine.due;
      started = true;
      entry.waiting--;
      // Units of one timer start in the order they were queued: once the latest started, none of them waits.
      if (entry.waiting <= 0 && this.queuedTimers.get(id) === entry) this.queuedTimers.delete(id);
      return mine.due;
    };
    void run(start).finally(start);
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
    const languages = personLanguagesOf(own(patch, 'languages'));
    if (languages !== undefined) merged['languages'] = languages;
    if (hasOwn(patch, 'language') && (patch['language'] === null || typeof patch['language'] === 'string')) merged['language'] = patch['language'];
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
        // A source whose `with` or `when` reads env is read again when their value changes for this person.
        for (const n of this.nodes) {
          for (const e of n.model.entries.values()) {
            const src = e.source;
            if (src === undefined || !(src.onChange ? src.deps : src.whenDeps).has('env')) continue;
            const key = `${pathKey(n, e.name)}|${c.place.key}`;
            if (c.refresh.has(key)) continue;
            const last = this.lastInput.get(key) as { when: boolean; input: unknown } | undefined;
            let probe: { when: boolean; input: unknown } | undefined;
            try {
              const scope = this.baseScope(c.view, n, c.actor, c.env, c.unit);
              const when = src.when === undefined ? true : evalExpr(n, src.when, scope) === true;
              probe = { when, input: when ? (src.with === undefined ? {} : evalValue(n, src.with, scope)) : null };
            } catch {
              // The read itself reports a `with` or `when` that cannot be evaluated.
              probe = undefined;
            }
            if (probe !== undefined && last !== undefined && (src.onChange ? deepEqual(last, probe) : last.when === probe.when)) continue;
            c.refresh.set(key, { node: n, name: e.name, place: c.place, cause: '', mode: src.onChange ? 'changed' : 'when', chain: { level: 1, root: '' } });
          }
        }
        const unattributed = c.pending.some((t) => t.cause === '') || [...c.refresh.values()].some((r) => r.cause === '');
        if (unattributed) {
          const record = this.auditor.record({ kind: 'lifecycle', principal: c.actor.principal, data: { event: 'env', changed: moved } });
          for (const t of c.pending) if (t.cause === '') t.cause = record;
          for (const r of c.refresh.values()) if (r.cause === '') {
            r.cause = record;
            if (r.chain.root === '') r.chain = { level: r.chain.level, root: record };
          }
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
      if (!transitionFailed(e)) this.auditor.record({ kind: 'flow', principal: c.actor.principal, cause: timer, data: { flow: flow.name, part: node.path, from: state, key: isClean(entryLabel(node, flow.collection?.entry)) ? (key ?? null) : REDACTED, after: duration }, error: recordable(error) });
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
        // The inputs of parts that follow the entry are driven from it, as at load: nothing fires.
        if (node.children.size > 0) {
          // What is read through the slots changed: values cached before it are not used.
          this.gen++;
          const places = new Map<string, Place>();
          for (const s of this.sessions.values()) if (s.live()) places.set(s.place.session ?? s.place.key, s.place);
          if (places.size === 0) places.set('', slot.place ?? this.ownerPlace);
          for (const p of places.values()) this.driveAt(p);
        }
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
   * personal capability, or one its contract says belongs to a person (in
   * the core catalog, a scheduler `wake`), runs once on behalf of the
   * person `about` names: in one of their active sessions, or, with none
   * and a background grant held, with no session. Any other event runs once
   * in each active session, or, with none and a background grant, once on
   * behalf of the owner, whatever person `about` names: that says where the
   * call it follows from came from, not that the event is that person's
   * alone. An event that reaches nobody is not delivered. At most
   * `EVENT_BACKLOG` units of one subscription wait at one place; a further
   * event there is dropped, and the drops of a minute are one record.
   */
  capabilityEvent(node: AppNode, alias: string, event: string, payload: unknown, about: EventContext | undefined): void {
    const b = node.bindings.get(alias);
    if (b === undefined) return;
    const personal = b.traits.includes('personal');
    const belongs = personal || belongsToPerson(b.contractId, event);
    // An event its contract says belongs to the work that made the call (a scheduler `wake`) reaches only the
    // definition whose steps made it (`about.from`). Any other event tells every subscriber what the call changed: it
    // reaches every definition subscribed to it, here and in other instances, and `about` then gives only its level.
    const from = own(about, 'from');
    if (belongsToPerson(b.contractId, event) && from !== undefined && !(Array.isArray(from) && from.length === node.path.length && from.every((x, i) => x === node.path[i]))) return;
    const named = belongs ? own(own(about, 'person'), 'id') : undefined;
    const standIn = belongs ? own(about, 'standIn') : undefined;
    const subscription = `${node.path.join('.')}|${alias}.${event}`;
    const follows = this.eventLevel(b, event, payload, about);
    const places: Place[] = [];
    if ((typeof named !== 'string' || named === '') && isObject(standIn) && typeof standIn['id'] === 'string' && standIn['id'] !== '') {
      // The call was made for a principal acting for no person: the event runs for it, at its place, with no session of
      // its own being active. It holds no personal grant, and once its access ended it is reached by nothing.
      const kind = standIn['kind'];
      if (personal || kind !== 'agent') return;
      const ref: PrincipalRef = { id: standIn['id'], kind };
      const asPrincipal: Principal = { id: ref.id, kind, roles: [], onBehalfOf: null };
      if (!this.holdsAccess(asPrincipal, false)) return;
      if (this.backgroundHeld()) places.push(placeOfRef(ref, this.people.get(refKey(ref))?.name ?? (typeof standIn['name'] === 'string' ? standIn['name'] : ref.id)));
    } else if (typeof named === 'string' && named !== '') {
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
      const waiting = JSON.stringify([subscription, place.key]);
      const n = this.queuedEvents.get(waiting) ?? 0;
      if (n >= EVENT_BACKLOG) {
        // Dropped: the first drop of a minute is recorded, and the later ones are counted into it.
        this.auditor.record({
          kind: 'event',
          principal: this.appPrincipalFor(place, this.standingIn(place)),
          data: { capability: alias, event, part: node.path, dropped: true },
          error: { code: 'action.failed', message: `more ${alias}.${event} events arrived while ${EVENT_BACKLOG} were waiting to be handled; the later ones were dropped` },
          coalesce: { key: JSON.stringify(['events dropped', waiting]), within: 'PT1M' },
        });
        continue;
      }
      this.queuedEvents.set(waiting, n + 1);
      void this.serial(place, async (c) => {
        const deliveredFor = personal ? { id: place.owner.id, kind: 'person' as const, roles: [], onBehalfOf: null } : c.actor.principal;
        const admitted = this.gate.admitEvent(node, alias, event, payload, deliveredFor, c.env, c.unit.patterns);
        if (admitted === undefined) return { ok: true };
        const name = `${alias}.${event}`;
        // The work that started the cascade, when this instance's log holds it; otherwise the event's own record.
        const root = follows.root !== undefined && this.auditor.holds(follows.root) ? follows.root : admitted.record;
        c.chain = { level: follows.level, root };
        // Its rules run, and the reads it causes are made, at its level; past the limit they do not, and the cascade records it once.
        this.route(c, node, name, admitted.payload, follows.level, admitted.record);
        for (const e of node.model.entries.values()) {
          if (e.source?.events.includes(name) !== true) continue;
          if (follows.level > MAX_CASCADE) {
            c.skipped ??= { source: e.name, part: [...node.path], depth: follows.level };
            continue;
          }
          c.refresh.set(`${pathKey(node, e.name)}|${c.place.key}`, { node, name: e.name, place: c.place, cause: admitted.record, chain: { level: follows.level, root } });
        }
        return { ok: true };
      }).finally(() => {
        const left = (this.queuedEvents.get(waiting) ?? 1) - 1;
        if (left <= 0) this.queuedEvents.delete(waiting);
        else this.queuedEvents.set(waiting, left);
      });
    }
  }

  /**
   * The level of the cascade a capability event is delivered at (core
   * section 9), and the record of the work that started that cascade. An
   * event that comes back with the `about` of a call is one level below the
   * call; a scheduler `wake` whose time lay after the call that scheduled it
   * starts new work, because time caused it. An event with no `about` of a
   * call that the provider delivers while calls on the same connection are
   * in flight is taken to follow from them, one level below the deepest. Any
   * other event happened outside and starts new work, at level 1.
   */
  private eventLevel(b: Binding, event: string, payload: unknown, about: EventContext | undefined): { level: number; root?: string } {
    const cascade = own(about, 'cascade');
    const level = own(cascade, 'level');
    const root = own(cascade, 'root');
    const at = own(cascade, 'at');
    if (typeof level === 'number' && Number.isInteger(level) && level >= 0 && typeof root === 'string' && typeof at === 'string') {
      if (belongsToPerson(b.contractId, event)) {
        const due = own(payload, 'at');
        if (typeof due === 'string' && msFromIso(due) > msFromIso(at)) return { level: 1 };
      }
      return { level: Math.min(level, MAX_CASCADE) + 1, root };
    }
    const deepest = b.instance === undefined ? undefined : this.gate.deepestCall(b.instance);
    if (deepest !== undefined) return { level: Math.min(deepest.level, MAX_CASCADE) + 1, root: deepest.root };
    return { level: 1 };
  }

  /** Capability event units waiting or running, by subscription and place. */
  private readonly queuedEvents = new Map<string, number>();

  // Asking

  /**
   * A call was refused for want of a grant (core section 6, "When a request
   * is asked"). A request given by use or contained that would cover it is
   * issued and the call tried again. An unanswered request that would cover it is asked of
   * the person entitled to answer, while the call waits, only when that
   * person's own act started the cascade the call runs in, from a surface of
   * theirs that is still active: whatever step makes the call (an action, a
   * rule, a flow transition), at any depth. Work that time or a capability
   * event started asks nobody. A request whose decline stands is never asked.
   * The questions put for one call share one limit, `askTimeoutMs` from the
   * moment the first is put: once it passed, the call goes on without, and
   * no further question is put for it.
   *
   * Work never holds the instance while it waits on a person. With
   * `suspend`, each question is put while the work holds nothing, and the
   * work continues with the answer. With `holdMs` (work that holds the
   * instance), the call waits for answers no longer than that from the
   * first question, and goes on without; the question stays open until its
   * own limit, and its answer serves the next try.
   */
  async seekGrant(seek: SeekGrant): Promise<boolean> {
    const { node, alias, operation, scope, principal, starter, cause, stop, suspend, holdMs } = seek;
    const candidates = this.requests.filter(
      (i) =>
        i.status === 'declared' &&
        i.node === node &&
        i.kind === 'capability' &&
        i.alias === alias &&
        (i.request?.scopes ?? []).includes(scope) &&
        (i.operations === undefined || i.operations.includes(operation)),
    );
    /** When this call stops waiting for answers, in ms: set when its first question is put. */
    let deadline: number | undefined;
    /** When work that holds the instance stops waiting for answers, in ms: set with `deadline`. */
    let held: number | undefined;
    for (const info of candidates) {
      let status;
      try {
        status = statusOf(this.grants, this.app, info, principal);
      } catch {
        continue;
      }
      if (status !== 'unanswered') continue;
      if (unasked(info)) {
        const issuer = this.answererFor(info, principal);
        if (issuer !== undefined && issueUnasked(this.grants, this.app, info, issuer, cause) !== undefined) {
          this.grantsChanged();
          return true;
        }
        continue;
      }
      const now = msFromIso(this.clock.now());
      // The call's limit passed: no further question is put for it.
      if (deadline !== undefined && !(deadline - now > 0)) break;
      const asked = this.askerOf(info, principal, starter);
      if (asked === undefined) continue;
      deadline ??= now + this.askTimeoutMs;
      if (holdMs !== undefined) {
        held ??= now + holdMs;
        if (!(held - now > 0)) break;
      }
      const unanswered = asked.agent ? () => this.unansweredForAgents.add(JSON.stringify([info.key, asked.person.id])) : undefined;
      const ends = [...asked.ends, ...(stop === undefined ? [] : [stop])];
      const limit = deadline - now;
      const wait = held === undefined ? limit : Math.min(limit, held - now);
      let granted: boolean;
      try {
        granted = suspend !== undefined ? await suspend(() => this.askOne(info, asked.person, cause, ends, limit, unanswered, wait)) : await this.askOne(info, asked.person, cause, ends, limit, unanswered, wait);
      } finally {
        asked.done?.();
      }
      if (granted) return true;
    }
    return false;
  }

  /**
   * A code module of a node was refused for want of a grant: its request,
   * when it is contained and neither held nor declined (it expired, or it
   * was not issued at load), is issued again without asking. Resolves true
   * when a grant was issued.
   */
  seekCode(node: AppNode, module: string, cause: string): boolean {
    const info = this.requests.find((i) => i.status === 'declared' && i.node === node && i.kind === 'code' && i.contained && i.request?.code === module);
    if (info === undefined) return false;
    // A code request is a request of the instance: the owner is the one entitled to answer it.
    const issuer: Principal = { id: this.owner.id, kind: this.owner.kind, name: this.ownerName, roles: [], onBehalfOf: null };
    let status;
    try {
      status = statusOf(this.grants, this.app, info, issuer);
    } catch {
      return false;
    }
    if (status !== 'unanswered') return false;
    if (issueUnasked(this.grants, this.app, info, issuer, cause) === undefined) return false;
    this.grantsChanged();
    return true;
  }

  /**
   * Who is asked a request for a call, and until when. The person whose own
   * act, on an active visual or voice surface of theirs, started the
   * cascade, when the call acts as them or on their behalf and they are
   * entitled to answer (their own personal request, or any request of the
   * instance when they own it). For a cascade an agent's call started, the
   * person the agent acts for, on the same terms, only while a session of
   * theirs is active, and never again for an agent's work once a question
   * put for it ended without an answer. Nobody otherwise.
   */
  private askerOf(info: RequestInfo, principal: Principal, starter: Origin | null): { person: Principal; ends: AbortSignal[]; agent: boolean; done?: () => void } | undefined {
    if (starter === null || !starter.session.live()) return undefined;
    const by = starter.session.principal;
    const person = by.kind === 'person' ? { id: by.id } : by.kind === 'agent' ? personJson(by) : null;
    if (person === null) return undefined;
    // The call acts as that person, or as the agent or the app on their behalf.
    if (personJson(principal)?.id !== person.id) return undefined;
    const entitled = info.personal || (person.id === this.owner.id && this.owner.kind === 'person');
    if (!entitled) return undefined;
    if (by.kind === 'person') return starter.session.isActive() ? { person: by, ends: [starter.session.ended.signal], agent: false } : undefined;
    if (this.unansweredForAgents.has(JSON.stringify([info.key, person.id]))) return undefined;
    const present = this.presentSession(person.id);
    if (present === undefined) return undefined;
    const gone = this.presenceEnds(person.id);
    return { person: present.principal, ends: [starter.session.ended.signal, gone.signal], agent: true, done: gone.done };
  }

  /** A live, active session of a person's own, when there is one. */
  private presentSession(person: string): Session | undefined {
    for (const s of this.sessions.values()) if (s.principal.kind === 'person' && s.principal.id === person && s.live() && s.isActive()) return s;
    return undefined;
  }

  /** Requests put to a person for an agent's work that ended without an answer, by request and person: not asked again for an agent's work while the instance runs. */
  private readonly unansweredForAgents = new Set<string>();

  /** Told whenever a session ends or a surface of one closes. */
  private readonly presenceWatchers = new Set<() => void>();

  /** A session ended or one of its surfaces closed: whoever waits on a person's presence looks again. */
  presenceChanged(): void {
    for (const f of [...this.presenceWatchers]) {
      try {
        f();
      } catch {
        // One watcher that throws does not stop the others.
      }
    }
  }

  /**
   * A signal aborted when a person no longer has a live, active session of
   * their own on the instance, and `done` to stop watching.
   */
  private presenceEnds(person: string): { signal: AbortSignal; done: () => void } {
    const gone = new AbortController();
    const look = (): void => {
      if (this.presentSession(person) !== undefined) return;
      this.presenceWatchers.delete(look);
      gone.abort();
    };
    this.presenceWatchers.add(look);
    return { signal: gone.signal, done: () => this.presenceWatchers.delete(look) };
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

  /**
   * Asks one request of the person entitled, whose question stays open at
   * most `limitMs`, and waits for it at most `waitMs`. True when a grant was
   * issued. The wait also ends when the instance stops or any of `ends` is
   * aborted.
   */
  private async askOne(info: RequestInfo, person: Principal, cause: string, ends: AbortSignal[], limitMs: number, unanswered?: () => void, waitMs = limitMs): Promise<boolean> {
    // One question per request and answerer at a time: a call that needs the same answer waits for it.
    const key = JSON.stringify([info.key, person.kind, person.id]);
    const pending = this.asking.get(key);
    const asked = pending === undefined ? this.askNow(info, person, cause, limitMs) : pending.then(() => this.heldFor(info, person));
    if (pending === undefined) {
      this.asking.set(key, asked);
      void asked.finally(() => {
        if (this.asking.get(key) === asked) this.asking.delete(key);
      });
    }
    if (unanswered !== undefined) {
      // A question that ends with neither a grant nor a decline is remembered, whenever it ends.
      void asked.then((granted) => {
        if (!granted && this.statusFor(info, person) === 'unanswered') unanswered();
      });
    }
    let limit: unknown;
    const ended = new Promise<boolean>((resolve) => {
      const signals = [this.stopped.signal, ...ends];
      if (signals.some((s) => s.aborted)) resolve(false);
      for (const s of signals) s.addEventListener('abort', () => resolve(false), { once: true });
      // A question already on its way for another call may outlast this call's limit.
      limit = this.clock.setTimer(() => resolve(false), waitMs);
    });
    try {
      return await Promise.race([asked, ended]);
    } finally {
      this.clock.clearTimer(limit);
    }
  }

  private statusFor(info: RequestInfo, principal: Principal): string {
    try {
      return statusOf(this.grants, this.app, info, principal);
    } catch {
      return 'unknown';
    }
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

  private async askNow(info: RequestInfo, person: Principal, cause: string, limitMs: number): Promise<boolean> {
    const approver = this.approver;
    if (approver === undefined) return false;
    const askedOf = { id: person.id, kind: 'person' as const, ...(typeof person.name === 'string' ? { name: person.name } : {}) };
    const reading = this.readingOf(person.id);
    const request: ApprovalRequest = approvalFor(this.grants, this.app, info, askedOf, this.replaced, this.replacedTerms, this.ranOut, reading);
    let decisions: unknown;
    try {
      const meta = approverMeta(this.root.model.definition, reading);
      const answer = Promise.resolve().then(() => approver.decide([request], { app: { ...this.app }, principal: person, meta, moment: 'call' }));
      decisions = await withTimeout(this.clock, limitMs, answer, () => new Error('no answer in time'));
    } catch {
      // No answer in time, or the approver failed: the request stays unanswered.
      return false;
    }
    const decision = own(decisions, info.key);
    if (decision === false) {
      recordDecline(this.grants, this.app, info, person, true, cause, undefined, reading);
      // Every grant and decline that comes to exist while the instance runs ends in the same bookkeeping.
      this.grantsChanged();
      return false;
    }
    if (!approves(decision)) return false;
    const r = issueAnswer(this.grants, this.app, info, decision, person, undefined, cause, reading);
    this.grantsChanged();
    return 'grant' in r;
  }

  /**
   * Who reads a question put to a person: the languages of a session of
   * theirs (the last one opened that is still there), else the host's.
   */
  readingOf(personId: string): PersonLanguages {
    let found: Session | undefined;
    for (const s of this.sessions.values()) if (!s.disposed && s.person?.id === personId) found = s;
    const cfg = found?.envConfig ?? this.hostEnvConfig;
    return personOfEnv(found?.env) ?? personOfConfig(cfg);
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

  /**
   * Ends a session: its timers, its values and its listeners. The instance
   * stops with its last session, unless it may run with nobody present.
   */
  async endSession(session: Session): Promise<void> {
    if (session.disposed) return;
    this.closeSession(session, 'disposed');
    await this.stopIfIdle();
  }

  /**
   * Stops the instance when no session is open, unless it holds a grant on
   * a capability with the `background` trait and the host has room for one
   * more instance running with no session. Called when a session ends and
   * whenever grants change, so an instance running with nobody present
   * stops when its `background` grant is revoked or runs out.
   */
  async stopIfIdle(): Promise<void> {
    if (this.disposed || this.sessions.size > 0 || !this.running) return;
    if (this.backgroundHeld() && this.unattendedRoom(this)) return;
    await this.dispose();
  }

  /** Whether the instance runs with no session open. */
  get unattended(): boolean {
    return !this.disposed && this.sessions.size === 0;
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
    // The moments the session's schedules fall due are kept exact for the person's next session.
    const book = this.personBooks.get(session.place.key);
    if (book !== undefined) this.keep(book.flush());
    this.presenceChanged();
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
    void this.stopIfIdle();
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
      // The moments their schedules fall due go with them.
      const book = this.personBooks.get(key) ?? this.bookAt(key, this.personSchedules());
      this.personBooks.delete(key);
      this.keep(book.remove());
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
    // The last save of the moments schedules fall due, exact, so that a restart neither fires twice nor misses one.
    const books = [...(this.sharedBook === undefined ? [] : [this.sharedBook]), ...this.personBooks.values()].map((b) => b.flush());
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
    await Promise.all(books);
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
      value = evalValue(node, initial, { env: envOf(node, env) });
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

/** `env.now`, `env.today` when the date moved and the other fields that changed, between two environments (`language` and `locale` also when the person's languages or kept choice changed). */
function envChanges(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  return envChangeKeys(before, after);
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

/** Adds a read to make after a flush; a read already asked for the same entry and person keeps the stronger mode. */
function addRefresh(into: Map<string, RefreshRequest>, key: string, req: RefreshRequest): void {
  const had = into.get(key);
  if (had === undefined) {
    into.set(key, req);
    return;
  }
  if (MODE_RANK[req.mode ?? 'always'] > MODE_RANK[had.mode ?? 'always']) had.mode = req.mode ?? 'always';
  if (req.chain.level < had.chain.level) had.chain = req.chain;
}

/** One read answers several requests: it stands at the shallowest level among them. */
function mergeChain(st: { chain: Chain }, chain: Chain): void {
  if (chain.level < st.chain.level) st.chain = chain;
}
