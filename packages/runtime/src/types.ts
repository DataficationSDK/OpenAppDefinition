/**
 * Public types of the runtime: what a host configures, what a load returns
 * and the interface of a running app.
 */
import type { Definition, Diagnostic, Linked, Registry } from '@openappdefinition/core';
import type { AppRef, AuditLog, Decision, GrantStore, IssuedGrant, PersonRef, Principal, PrincipalRef } from '@openappdefinition/grants';
import type { Clock } from './clock.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import type { RandomSource } from './random.ts';
import type { StateStorage } from './storage.ts';

export type { AppRef, Principal, PrincipalRef, PersonRef, Decision };

export type Surface = 'visual' | 'voice' | 'agent';


/** What a provider is told about the work that makes a call. */
export interface CallContext {
  /** The principal acting (core section 6.4.4): a person, an agent, or the app on behalf of someone. */
  principal: Principal;
  /** The person the call is made for (`user.person`), or null when the work acts for no person. */
  person: PersonRef | null;
  /** Aborted when the call times out or the instance is disposed; the runtime has stopped waiting by then. */
  signal: AbortSignal;
  /**
   * The `once` key of the call step (core section 8.3), present only when
   * the step gives one. A provider that can recognize a repeated effect
   * performs it once per key and answers a repeat as it answered the first
   * call (contracts section 4).
   */
  once?: string;
}

/**
 * What a provider says about one event it delivers. An event of a capability
 * whose contract has the `personal` trait concerns one person, and is
 * delivered only with `person`; so is an event the contract says belongs to
 * a person, such as a scheduler `wake` (the person on whose behalf the wake
 * was scheduled). Any other event leaves `person` out.
 */
export interface EventContext {
  person?: { id: string; name?: string };
}

/** Where a provider runs operations for one bound capability of one instance. */
export interface ProviderInstance {
  /**
   * Runs an operation. `signal` is aborted when the call times out or the
   * instance is disposed; the runtime has stopped waiting by then, and a
   * provider should stop its work.
   */
  call(operation: string, input: unknown, ctx: CallContext): Promise<unknown>;
  /** Delivers events. `about` names the person an event concerns or belongs to (see `EventContext`). */
  subscribe?(event: string, listener: (payload: unknown, about?: EventContext) => void): () => void;
  dispose?(): void;
}

/** An implementation of a capability contract registered with a host. */
export interface CapabilityProvider {
  /** Reverse-DNS provider id. */
  id: string;
  /** `<catalogId>:<contractName>`. */
  contract: string;
  /** Catalog version the provider implements. */
  version: string;
  /** Pricing shown to approvers, as a contract's `distribution.pricing`. */
  pricing?: { model: 'free' | 'paid' | 'metered'; terms?: string };
  /**
   * Connects the provider for one capability of one instance, once, when
   * the capability is bound. `alias` is the capability's alias in the
   * definition that declares it and `part` the path of part names from the
   * root to that definition (`[]` for the root app), so a provider serving
   * several parts can tell them apart.
   */
  connect(config: unknown, ctx: ConnectContext): ProviderInstance | Promise<ProviderInstance>;
}

/** What a provider learns when it is connected for a capability. */
export interface ConnectContext {
  app: AppRef;
  alias: string;
  /**
   * Part names from the root app to the definition that declares the
   * capability; `[]` for the root. This runtime always sets it; it is
   * optional so that code connecting a provider directly need not.
   */
  part?: string[];
}

export interface ApprovalScope {
  name: string;
  description: string;
  sensitivity: string;
  /** `use` when the contract marks the scope given by use and the host trusts its catalog; otherwise `asked`. */
  consent: 'asked' | 'use';
}

/**
 * One grant request put to an approver. Everything asked at one moment
 * comes in one `Approver.decide` call, so a host can show one summary and
 * take one act as the answer to all of it.
 */
export interface ApprovalRequest {
  /** The key decisions are given under: part path and name joined with dots (`readSavings`, `budget.readSavings`). */
  key: string;
  /** The request's name in its definition's `grants`. */
  name: string;
  /** Part path when the request came from an included definition; `[]` for the root. */
  part: string[];
  target: { capability: string; contract: string; scopes: ApprovalScope[]; operations?: string[] } | { code: string };
  reason: string;
  where?: string;
  rate?: { count: number; per: string };
  duration?: string;
  required: boolean;
  /** Who is being asked: the owner for a request of the instance, the person for a personal request. */
  askedOf: PrincipalRef & { name?: string };
  /** A personal request: it is answered by each person for themselves and covers only what is done on their behalf. */
  personal: boolean;
  /** The request replaces one the approver answered before: it changed, or the grant that answered it expired. */
  replaces: boolean;
  /** The highest sensitivity among its scopes (`high` for code). */
  sensitivity: 'low' | 'medium' | 'high';
  /** Whether its capability has the `background` or `egress` trait. */
  traits: { background: boolean; egress: boolean };
  /** A request to run a code module. */
  code: boolean;
  provider?: { id: string; pricing?: unknown };
  /** Configuration the host supplied for the capability, which the approver answers too (core section 5). */
  config?: Record<string, unknown>;
}

/**
 * Decides on grant requests. The result maps each request's key to a
 * decision: `false` declines, an object approves and may narrow. A request
 * with no decision stays unanswered: it is not remembered as declined, and
 * a required one fails the load.
 */
export interface Approver {
  decide(requests: ApprovalRequest[], ctx: ApprovalContext): Promise<Record<string, Decision>>;
}

/** Who is being asked about which app, and when. */
export interface ApprovalContext {
  app: AppRef;
  /** The principal at the host's interface who answers: a person, or an agent presenting authority. */
  principal: Principal;
  /**
   * What the root definition calls itself, from its `meta`. This runtime
   * always sets it; it is optional so that code calling an approver
   * directly need not.
   */
  meta?: { name: string; description: string };
  /**
   * When the question is put: as the app loads (`load`), as the owner
   * updates it (`update`), when the host puts unanswered requests to the
   * person (`ask`), or while a call the request would cover waits for the
   * answer (`call`).
   */
  moment?: 'load' | 'update' | 'ask' | 'call';
}

/** The app whose view is loading a value, passed to `HostConfig.isHostReference`. */
export interface HostReferenceContext {
  app: AppRef;
  /** Part path of the definition whose view holds the value; `[]` for the root. */
  part: string[];
}

/** Runs sandboxed code modules. Structurally compatible with the sandbox package's runner. */
export interface CodeRunner {
  /** Checks a module without running it. Optional. Rejects when the module is unusable. */
  validate?(module: { runtime: 'js'; source: string }): Promise<void>;
  /** Runs the module's default export. Rejects with an error whose `code` is `code.limit`, `code.failed` or `code.unsupported`. */
  run(module: { runtime: 'js'; source: string }, input: unknown, limits?: { timeMs?: number; memoryMb?: number }): Promise<unknown>;
  dispose?(): void;
}

export interface EnvConfig {
  timezone?: string;
  locale?: string;
  currency?: string | null;
  online?: boolean;
  host?: { name: string; version: string };
}

/** What a host is asked when a required capability `config` field is left out of the definition. */
export interface ConfigContext {
  app: AppRef;
  /** Part path of the definition that declares the capability; `[]` for the root. */
  part: string[];
  alias: string;
  /** `catalogId:contractName`. */
  contract: string;
  /** The config field the definition leaves out. */
  field: string;
}

export interface HostConfig {
  registry: Registry;
  providers?: CapabilityProvider[];
  approver?: Approver;
  storage?: StateStorage;
  codeRunner?: CodeRunner;
  clock?: Clock;
  random?: RandomSource;
  /** The host's own environment, which sessions start from and work with no session sees. */
  env?: EnvConfig;
  /** Surfaces this host serves. Default: all three. */
  surfaces?: Surface[];
  /** What the host's renderer can draw. Without it, every control counts as fully supported. */
  controls?: (catalogId: string, contract: string) => 'full' | 'degraded' | 'none';
  /** Explicit provider choice by capability alias (`bank`) or part path and alias (`budget.bank`). */
  bindings?: Record<string, string>;
  grants?: GrantStore;
  audit?: AuditLog;
  /** Device id of a session that names none. Default `device`. */
  device?: string;
  /** Longest wait for a provider call or provider connection, in ms. Default 30000. */
  callTimeoutMs?: number;
  /** Shortest interval for `every` timers, in ms. Default 16. */
  minIntervalMs?: number;
  /** Most steps one outermost unit may execute. Default 100000. */
  maxSteps?: number;
  /**
   * Most values one outermost unit's writes may convert, check, compare and
   * copy: the nodes of each value written, the nodes on each write's path,
   * the elements of a collection flow compared, and a whole entry when it
   * must be checked whole. Beyond it the work fails with `action.failed`, as
   * beyond `maxSteps`. Default 10000000.
   */
  maxWriteWork?: number;
  /**
   * Longest wait for an answer to a confirmation asked while other work runs
   * (an action marked `confirm` reached through a `run` step), and for one
   * asked before an invocation starts, in ms. A missing answer counts as a
   * refusal. Default 120000.
   */
  confirmTimeoutMs?: number;
  /**
   * When optional grant requests that need an answer are asked: `load`, with
   * the required ones as the app loads, or `later` (the default): when the
   * host puts them to the person (`App.ask`), or when the person's own work
   * first makes a call one of them would cover.
   */
  askOptional?: 'load' | 'later';
  /**
   * Longest wait, in ms, for the answer to a request asked while a call it
   * would cover waits. With no answer in time the call fails with
   * `grant.denied` and the request stays unanswered. While a call waits,
   * every later unit of work on the instance waits behind it; reads do not.
   * Default 60000.
   */
  askTimeoutMs?: number;
  /**
   * Ids of catalogs, beside the core catalog, whose `consent: "use"` marks
   * this host trusts (core section 6, "Given by use"). A scope marked by any
   * other catalog is asked like any other scope. Default none: only the core
   * catalog's marks count.
   */
  trustedConsent?: string[];
  /**
   * Supplies a required capability `config` field a definition leaves out
   * (core section 5), as host policy or from the owner. Returns the value,
   * or undefined when the host has none, which leaves the capability
   * `missing`. Called once per field when the capability is bound.
   */
  config?: (ctx: ConfigContext) => unknown;
  /** Most sessions one instance may have open at once. Default 64. */
  maxSessions?: number;
  /** Most sessions one person (or a principal acting for no person) may have open on one instance. Default 8. */
  maxSessionsPerPerson?: number;
  /** Most listeners (`subscribe` and `onEvent` together) one session may register. Default 256. */
  maxListeners?: number;
  /**
   * Most invocations, handlers and binding writes of one session waiting or
   * running at once. A further one is refused at once with `action.failed`,
   * before its input is read. Default 64.
   */
  maxQueuedPerSession?: number;
  /**
   * As `maxQueuedPerSession`, for one person's sessions and those of the
   * agents acting for them or given access by them, together. Default 256.
   */
  maxQueuedPerPerson?: number;
  /**
   * As `maxQueuedPerSession`, for the whole instance. The owner's work is
   * held only to the per-session and per-person bounds, so members never
   * shut the owner out. Default 1024.
   */
  maxQueued?: number;
  /** Most people (and principals standing in for one) whose values one instance keeps. Default 1000. */
  maxPeople?: number;
  /**
   * Most records of effects that happen once (core section 8.3) one
   * instance keeps for one share: the person on whose behalf the calls were
   * made (a principal acting for no person counts as the queue counts it).
   * Each record is kept at least 30 days; a call is made only while its
   * share holds fewer records than this and fewer bytes than
   * `maxEffectBytesPerPerson`, the share's own records older than 30 days
   * making room; otherwise it fails with `capability.failed` before the
   * provider is called, and only that share's calls fail. Default 1000.
   */
  maxEffectRecordsPerPerson?: number;
  /** Most bytes (UTF-8 JSON) of records of effects that happen once one share holds; see `maxEffectRecordsPerPerson`. Default 1048576. */
  maxEffectBytesPerPerson?: number;
  /**
   * Asks a person to confirm an invocation when no surface of theirs can
   * (core section 8, "Confirmation"): an agent's invocation whose person has
   * no session with a handler registered by `App.onConfirm`, or a person's
   * own invocation that gave no `confirm` callback. Resolves `true` only for
   * a clear yes. Without it, and with no session to ask, the invocation is
   * declined.
   */
  confirm?: (request: ConfirmRequest) => Promise<boolean>;
  /**
   * Whether a value of a `remote` prop that is not an http or https URL is a
   * reference this host issued (a file reference's `uri`, a bundled asset
   * name) to the app named in `ctx`. A reference is good only for the app
   * instance it was issued to, so a host should answer for that instance.
   * Loading such a value is not egress. Default: nothing is, so every such
   * value is refused.
   */
  isHostReference?: (value: string, ctx: HostReferenceContext) => boolean;
  /**
   * Decides whether a file reference in an agent's action input is one this
   * host issued and the agent may hand to the app. Every value at a position
   * whose declared type is the core catalog's `FileRef` (at any depth, inside
   * lists and objects, and through a named type that is itself a `FileRef`)
   * must be accepted, or the invocation fails with `action.invalidInput`.
   * `ref.uri` is the reference's `uri` (`''` when it has none) and `ref.id`
   * its `id`. Without this hook, an agent's input may hold no file
   * reference. A person's page input is checked by the renderer, not here.
   */
  fileRefs?: FileRefPolicy;
}

/** The host's check of file references an agent passes in action input. */
export interface FileRefPolicy {
  accepts(ref: { uri: string; id?: string }, principal: Principal): boolean;
}

/** A change of the host's environment, applied to every session and to work with no session. */
export interface EnvironmentPatch {
  /** Whether the host has network connectivity, seen as `env.online`. */
  online?: boolean;
}

/** A change of one session's environment. */
export interface SessionEnvironmentPatch {
  online?: boolean;
  timezone?: string;
  locale?: string;
  currency?: string | null;
}

export interface LoadOptions {
  /** The principal whose session this is. Its `roles` are ignored: roles come from the grant store. */
  principal: Principal;
  /** The instance's name. Each definition id and name is one instance on a host. Default: a new name. */
  instance?: string;
  /**
   * The owner host policy names, used only when this load installs the
   * instance. Without it the owner is the loading principal's person. A
   * person the policy names who is not the loading principal's person
   * admits the loading principal as a member, by the same policy.
   */
  owner?: PrincipalRef & { name?: string };
  /** The roles the owner holds when this load installs the instance. Default every declared role. */
  ownerRoles?: string[];
  /** The device this session runs on. Default `HostConfig.device`. */
  device?: string;
  /** The session's environment, over the host's. */
  env?: Omit<EnvConfig, 'host'>;
  /** Ids of authority grants an agent principal presents to answer capability requests. */
  authority?: string[];
  /**
   * Keys of requests the loading person declined before and now allows, in
   * the host's own interface (a decline stands until the person changes
   * it, and a required one keeps the app from loading until then).
   */
  allow?: string[];
}

export type ReportKind = 'catalog' | 'control' | 'capability' | 'part' | 'surface' | 'grant' | 'code' | 'design' | 'state' | 'flow';

export interface ReportItem {
  kind: ReportKind;
  name: string;
  pointer?: string;
  status: 'satisfied' | 'degraded' | 'missing';
  note?: string;
  detail?: unknown;
}

export interface ResolutionReport {
  ok: boolean;
  items: ReportItem[];
}

/** That the definition an instance runs changed since this session's person last used it. */
export interface DefinitionChange {
  fromVersion: string | null;
  toVersion: string;
}

export type LoadResult =
  | { ok: true; app: App; report: ResolutionReport; changed?: DefinitionChange }
  | { ok: false; report: ResolutionReport; diagnostics: Diagnostic[]; error: AppError };

/** One `navigate` step a visual handler ran: a view's name with its input, or `back`. */
export interface Navigation {
  target: string;
  input: unknown;
}

export type ActionResult =
  | {
      ok: true;
      output?: unknown;
      record: string;
      /** For an invocation: the input after validation and defaults, as a voice `reply` reads it. */
      input?: unknown;
      /** For a visual handler or a binding written to view state: every view state entry of the view after it. */
      viewState?: Record<string, unknown>;
      /** For a visual handler: its `navigate` steps, in the order they ran. */
      navigations?: Navigation[];
      /**
       * For a handler of an embedded part view whose `navigate` steps were
       * ignored (an embedded view does not navigate): those steps, in the
       * order they ran. Present only when there was one.
       */
      ignoredNavigations?: Navigation[];
    }
  | { ok: false; error: AppError; record: string };

/** The message of an action whose `confirm` is `{ "message" }`. */
export interface ConfirmMessage {
  text: string;
  /**
   * `app`: the app's own words, which the host shows marked as such. `host`:
   * the host's words, which replace a message that could not be evaluated.
   */
  by: 'app' | 'host';
}

/**
 * What a person is shown when asked to confirm an invocation (core section
 * 8, "Confirmation"): the action, its input after defaults, who is asking
 * and, for `confirm: { "message" }`, the message evaluated just before
 * asking. Frozen.
 */
export interface ConfirmPrompt {
  action: string;
  /** Part path of the definition whose action it is; `[]` for the root. */
  part: string[];
  description: string;
  input: unknown;
  /** Who is asking: the principal invoking (a person, or an agent acting for the person asked). */
  principal: Principal;
  message?: ConfirmMessage;
}

/** A confirmation put to a person through `HostConfig.confirm`. */
export interface ConfirmRequest {
  app: AppRef;
  /** The person asked: the person of the principal invoking. Never anyone else. */
  person: PersonRef;
  prompt: ConfirmPrompt;
  /** Aborted when the answer is no longer wanted: the time limit passed, or the work ended. */
  signal: AbortSignal;
}

/**
 * How an invocation reached the app. The principal is always the session's.
 * `confirm` asks the session's person at the control they used; it is
 * ignored on an agent's session, since an agent never confirms for itself:
 * its person is asked instead (`App.onConfirm`, `HostConfig.confirm`).
 */
export interface InvokeContext {
  surface: Surface | null;
  /**
   * Asks the session's person. `signal` fires when the runtime stops
   * waiting for the answer (the time allowed ran out, the work ended, the
   * session ended or the app stopped); an answer after it is not used.
   */
  confirm?: (prompt: ConfirmPrompt, signal: AbortSignal) => Promise<boolean>;
}

/**
 * Why a session ended: `disposed` (`App.dispose`), `access` (its principal's
 * access was taken away or ran out), `dismissed` (`Host.dismiss` took away
 * its person's access, or the access its agent was given from it),
 * `updated` (the instance was replaced by an update) or `stopped` (the
 * instance stopped).
 */
export type SessionEndReason = 'disposed' | 'access' | 'dismissed' | 'updated' | 'stopped';

/** What a listener registered with `App.onEnd` is told, once. */
export interface SessionEnd {
  reason: SessionEndReason;
}

/** Data for a read made for the session's principal. */
export interface EvalScope {
  locals?: Record<string, unknown>;
  /** The view's input values and view state, read as `view.<name>`. */
  view?: Record<string, unknown>;
  event?: unknown;
  /** `input`, for a voice intent's `reply`: the input of the action it ran, as `ActionResult.input` gives it, or `{}`. */
  input?: unknown;
  /** `output`, for a voice intent's `reply`: the action's output, or `null`. */
  output?: unknown;
  /** The surface evaluating, seen as `env.surface`. Default `null`. */
  surface?: Surface | null;
}

/** The result of `App.tryEvaluate`. */
export type EvalResult = { ok: true; value: unknown } | { ok: false; error: AppError };

/**
 * Data a presenter supplies when it writes through a binding: never paths.
 * Selectors in the binding's path see these names.
 */
export interface WriteContext extends InvokeContext {
  /** Names in scope at the node: `item` and `index` of an `each`, the locals named by `as` and `indexAs`, and slot variables. */
  locals?: Record<string, unknown>;
  /** The view's input values, read as `view.<name>`. */
  view?: Record<string, unknown>;
  /** The view's state as the presenter holds it now (`initialViewState`, then the results of handlers and bindings). */
  viewState?: Record<string, unknown>;
}

/** Data a presenter supplies when it runs a handler: never steps. */
export interface DispatchContext extends WriteContext {
  event?: unknown;
  /** Told each `navigate` step, in order, once the handler succeeded; `target` is a view's name or `back`. */
  navigate?: (target: string, input: unknown) => void;
}

/** The view state a view opens with (`App.initialViewState`). */
export type ViewStateResult = { ok: true; state: Record<string, unknown> } | { ok: false; error: AppError };

export interface Snapshot {
  state: Record<string, unknown>;
  sources: Record<string, unknown>;
  flows: Record<string, unknown>;
  capabilities: Record<string, unknown>;
  grants: Record<string, unknown>;
  parts: Record<string, unknown>;
  env: Record<string, unknown>;
}

/** Who a session is for. */
export interface SessionInfo {
  id: string;
  principal: Principal;
  /** The session's person, or null when its principal acts for no person. */
  person: PersonRef | null;
  device: string;
  /** Whether the session's person owns the instance. */
  owner: boolean;
}

/** Where a grant request stands for the session's person, or for the instance. */
export type RequestStatus =
  /** A grant for it is in force. */
  | 'held'
  /** Someone entitled to answer said no, or revoked its grant, and nobody entitled has allowed it since. */
  | 'declined'
  /** Nobody entitled has answered it yet (or it changed, or its grant expired). */
  | 'unanswered'
  /** The including definition declined it with `false`; it is never asked. */
  | 'declinedByParent'
  /** Its capability or code module is not available here; it is not asked. */
  | 'unavailable';

/** One grant request of the instance as a session's handle shows it. */
export interface RequestView {
  key: string;
  name: string;
  part: string[];
  personal: boolean;
  required: boolean;
  /** Every scope is given by use: nobody is asked. */
  byUse: boolean;
  status: RequestStatus;
  /** Whether the session's person may answer it, change the answer or revoke it. */
  answerable: boolean;
  /** What an approver would be shown, when it can be asked. */
  request?: ApprovalRequest;
}

/** The outcome of putting requests to a person (`App.ask`). */
export interface AskResult {
  /** Keys of the requests put to the approver. */
  asked: string[];
  /** Keys of the requests a grant is now held for. */
  held: string[];
  /** Keys of the requests now declined. */
  declined: string[];
}

/** The outcome of changing an answer. */
export type AnswerResult = { ok: true; grant?: IssuedGrant } | { ok: false; error: AppError };

/** Access a person gives an agent (`App.delegate`). */
export interface DelegationSpec {
  /** Actions the agent may invoke. Default: those of the person. */
  actions?: string[] | '*';
  /** State entries the agent may read. Default: those of the person. */
  resources?: string[] | '*';
  /** Roles the agent holds, among the person's. Default none. */
  roles?: string[];
  expiresAt?: string;
  /** Lifetime from now (an ISO 8601 duration). */
  duration?: string;
}

/** Access host policy gives a member of an instance (`Host.admit`). */
export interface AdmitSpec {
  /** Default every action that is not `internal`, and the actions the instance's parts export as `part.action`. */
  actions?: string[] | '*';
  /** Default every state entry. */
  resources?: string[] | '*';
  /** Default none. */
  roles?: string[];
  expiresAt?: string;
}

/**
 * One session's handle on an instance (or on a part of it). Every read
 * through it is made for the session's principal, with the session's
 * values and environment, and every invocation acts as that principal.
 */
export interface App {
  readonly ref: AppRef;
  /** Part path of this app inside its root; `[]` for the root. */
  readonly path: string[];
  readonly definition: Definition;
  readonly linked: Linked;
  readonly report: ResolutionReport;
  readonly parts: Record<string, App>;
  readonly session: SessionInfo;
  /** A surface of this session opens. A person's visual or voice surface makes the session active. */
  open(surface: Surface): Promise<void>;
  close(surface: Surface): Promise<void>;
  /** Ends the session. The instance stops when its last session ends. */
  dispose(): Promise<void>;
  snapshot(): Snapshot;
  subscribe(listener: (change: { changed: string[] }) => void): () => void;
  /**
   * App events raised by work done for this session's person. On an agent's
   * session, only the events the agent surface lists (a part's as
   * `part.name`), told on the root handle by name and time (`at`) with a
   * null payload.
   */
  onEvent(listener: (event: { name: string; payload: unknown; at?: string }) => void): () => void;
  /**
   * Invokes an action as the session's principal. On an agent's session,
   * only on the root handle, and a part's exported action as `part.name`
   * when the agent surface lists it.
   */
  invoke(action: string, input: unknown, ctx?: InvokeContext): Promise<ActionResult>;
  /** Reads a state entry. On an agent's session, as `invoke`: a part's exported entry as `part.name`. */
  read(resource: string): { ok: true; value: unknown } | { ok: false; error: AppError };
  /** Evaluates a dynamic value against committed state, for the session's principal. A failure yields `null` and a diagnostic. */
  evaluate(value: unknown, scope?: EvalScope): unknown;
  /** As `evaluate`, telling a failure apart from a value that is `null`. */
  tryEvaluate(value: unknown, scope?: EvalScope): EvalResult;
  test(expression: string, scope?: EvalScope): boolean;
  /**
   * Runs a visual handler of this app's definition, named by the JSON Pointer
   * of the value under a node's `on/<event>`. Only a person's session on the
   * visual surface may. The result carries no output; a handler that
   * succeeded carries the view state after it and its navigation.
   */
  dispatch(pointer: string, ctx: DispatchContext): Promise<ActionResult>;
  /**
   * Writes through a binding of this app's definition, named by the JSON
   * Pointer of an entry of a node's `bind` map. Only a person's session on
   * the visual surface may. A binding to view state is not queued and
   * returns the view state after the write.
   */
  write(pointer: string, value: unknown, ctx: WriteContext): Promise<ActionResult>;
  /**
   * Reads the value a binding shows, through its path's selectors. A
   * selector that matches no element, or fails, gives `state.noElement` or
   * `expression.error`: the control is shown empty and disabled.
   */
  readBinding(pointer: string, ctx?: WriteContext): EvalResult;
  /**
   * The view state a view opens with: each entry's `initial` evaluated with
   * the view's `input`, `state`, `user` and `env` (a failing or
   * non-conforming one gives `null`). The presenter holds it while the view
   * is on its navigation stack; the runtime never stores it.
   */
  initialViewState(view: string, input?: Record<string, unknown>): ViewStateResult;
  /**
   * Registers how this session's person is asked to confirm an invocation
   * made for them elsewhere: by an agent acting for them, or by them on a
   * surface that gave no `confirm` callback. Only a person's session may;
   * counts as a listener. `signal` fires when the runtime stops waiting for
   * the answer (the time allowed ran out, the work ended, the session that
   * asked or this one ended, the app stopped); an answer after it is not
   * used. Returns the function that removes it.
   */
  onConfirm(handler: (prompt: ConfirmPrompt, signal: AbortSignal) => Promise<boolean>): () => void;
  /**
   * Whether this handle's session has ended, for any reason. Reading it
   * notices access that ended, as every use of the handle does.
   */
  readonly ended: boolean;
  /**
   * Registers a listener told once, with the reason, when this handle's
   * session ends; on a session that ended already it is told at once. Counts
   * as a listener. Returns the function that removes it.
   */
  onEnd(listener: (end: SessionEnd) => void): () => void;
  /** Core section 6.3: whether the renderer may load a `remote` prop's value; `record` is the audit record of the decision. */
  egress(url: string): { allowed: boolean; code?: string; record: string };
  /** Changes this session's environment; what reads it is brought up to date at once. */
  setEnvironment(patch: SessionEnvironmentPatch): void;
  /** The instance's grant requests and this session's person's personal ones, with where each stands. */
  grants(): RequestView[];
  /**
   * Puts this session's person's unanswered requests to them, all of them or
   * the keys given, in one `Approver.decide` call: personal requests, and
   * requests of the instance when the person is the owner.
   */
  ask(keys?: string[]): Promise<AskResult>;
  /** The person entitled to answer allows a request, declined or unanswered, as given or narrowed. */
  allow(key: string, decision?: Decision): AnswerResult;
  /** The person entitled to answer declines an unanswered request. */
  decline(key: string): AnswerResult;
  /**
   * Revokes a grant in force, which leaves its request declined. A personal
   * grant is revoked by its person or by the owner (`person` names whose);
   * a grant for the instance by the owner.
   */
  revoke(key: string, person?: PrincipalRef): AnswerResult;
  /** The session's person gives an agent part of their access. */
  delegate(agent: Principal, spec?: DelegationSpec): AnswerResult;
  /** The session's person takes back what they gave an agent. */
  undelegate(agent: Principal): AnswerResult;
  settled(): Promise<void>;
  /**
   * Problems contained while running (expression errors, refused provider
   * data, storage failures): those that arose for this session's person and
   * those of the definition and of storage that carry no provider's text.
   * None on an agent's session or a session that ended.
   */
  diagnostics(): RuntimeDiagnostic[];
}
