/**
 * Public types of the runtime: what a host configures, what a load returns
 * and the interface of a running app.
 */
import type { Definition, Diagnostic, Linked, Registry } from '@openappdefinition/core';
import type { AppRef, AuditKind, AuditLog, AuditTombstone, AuditView, Decision, GrantStore, IssuedGrant, PersonRef, Principal, PrincipalRef } from '@openappdefinition/grants';
import type { Clock } from './clock.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import type { RandomSource } from './random.ts';
import type { StateStorage } from './storage.ts';

export type { AppRef, Principal, PrincipalRef, PersonRef, Decision };
export type { AuditKind, AuditOutline, AuditRecord, AuditTombstone, AuditView } from '@openappdefinition/grants';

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
  /**
   * Whom the work that made the call belongs to, and where the call stands
   * in its cascade, for every event the provider delivers because of this
   * call (a scheduler `wake`, a store's `changed` after a write): the
   * provider keeps it and hands it back whole and unchanged as the
   * `EventContext` of each such event. Plain JSON of at most
   * `MAX_ABOUT_BYTES` bytes. A provider MAY read `from`, the part path of
   * the definition whose steps made the call, to keep what it holds for one
   * definition apart from another's; everything else in it is the
   * runtime's and opaque to a provider, which neither reads nor changes it.
   */
  about: EventContext;
}

/**
 * What a provider says about one event it delivers. An event of a capability
 * whose contract has the `personal` trait concerns one person, and is
 * delivered only with `person`; so is an event the contract says belongs to
 * a person, such as a scheduler `wake` (the person on whose behalf the wake
 * was scheduled). Any other event leaves `person` out. An event that follows
 * from a call (a scheduler `wake`, a store's `changed` after a write) is
 * delivered with the `about` of that call (`CallContext.about`), unchanged,
 * and is then a level of the call's cascade. An event the contract says
 * belongs to the work that made the call (in the core catalog, the
 * scheduler `wake`) runs for the principal the call was made for, also one
 * acting for no person, and reaches only the definition named by `from`.
 * Any other event reaches every definition subscribed to it, in this
 * instance and in others, and runs for whom it would run with no `about`
 * (an event of a `personal` capability for the person it names).
 */
export interface EventContext {
  person?: { id: string; name?: string };
  /** The part path of the definition whose steps made the call: `[]` for the app itself, `['budget']` for a part. */
  from?: string[];
  /** The principal acting for no person the call was made for. Opaque to a provider. */
  standIn?: { id: string; kind: string; name?: string };
  /**
   * Where the call stands in a cascade (core section 9), so that an event
   * that follows from it is a level of that cascade: `level`, how many
   * levels below the work that started the cascade the call was made;
   * `root`, the audit record of that work; `at`, the moment of the call on
   * the host's clock. Opaque to a provider.
   */
  cascade?: { level: number; root: string; at: string };
}

/** The most bytes of JSON a `CallContext.about` takes. */
export const MAX_ABOUT_BYTES = 8192;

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
  /**
   * The host's promise, scope by scope, that everything done under a scope
   * through this connection stays inside the app (core section 6, "When a
   * request is asked"): it gives the app nothing that belongs to a person or
   * anyone else outside the app, changes nothing outside the instance's own
   * state and what the host shows for this app, reaches no network, no
   * other program and no other person, costs nobody money, and does
   * nothing once the host no longer runs the app. Each value is a short
   * phrase in the host's words, plain text of at most 120 characters, that
   * completes "Not asked: ...". A request whose scopes all carry it is
   * contained: nobody is asked for it. Only the host makes this promise,
   * through the provider it binds; nothing in a definition or a catalog
   * can.
   */
  readonly contained?: Readonly<Record<string, string>>;
}

/** An implementation of a capability contract registered with a host. */
export interface CapabilityProvider {
  /** Reverse-DNS provider id. */
  id: string;
  /**
   * The host's own name for the provider, in plain text, shown to the
   * person who answers a request (`ApprovalRequest.provider.name`). At most
   * 80 characters after trimming; any other value is ignored.
   */
  name?: string;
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
  /**
   * True when the part's definition came with the file as a carried copy
   * (core section 4): its `id` and name are what the file says, not something
   * the host vouches for, and an approver is told so. Absent otherwise.
   */
  carried?: true;
  target: { capability: string; contract: string; scopes: ApprovalScope[]; operations?: string[] } | { code: string };
  /**
   * Why the app asks, as the person asked reads it: a reason written as a
   * reference to one of the app's texts is given in the language the app is
   * shown to that person in. A grant given in answer is kept with that
   * language, and holds while the reason's text in it is unchanged.
   */
  reason: string;
  /**
   * The language `reason` is written in, for a definition with
   * `localization`: the language of the table its text came from, or the
   * default language for a reason written as plain text. Absent for a
   * definition without `localization`.
   */
  language?: string;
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
  /**
   * When `replaces` is true: what is different from the answer it replaces,
   * as member names a host turns into its own words (`RequestChange`).
   * Absent when the request does not replace an answer, and when this host
   * no longer knows what the earlier answer was given for.
   */
  changes?: RequestChange[];
  /** The highest sensitivity among its scopes (`high` for code). */
  sensitivity: 'low' | 'medium' | 'high';
  /** Whether its capability has the `background` or `egress` trait. */
  traits: { background: boolean; egress: boolean };
  /** A request to run a code module. */
  code: boolean;
  /**
   * The provider bound: its id, its pricing, and the host's name for it
   * when the provider gives one (`CapabilityProvider.name`), for the person
   * who answers. A change of provider is told by its id alone.
   */
  provider?: { id: string; name?: string; pricing?: unknown };
  /** Configuration the host supplied for the capability, which the approver answers too (core section 5). */
  config?: Record<string, unknown>;
  /**
   * For a capability whose contract has the `egress` trait: the origin its
   * configuration names, which the host matches every request it fetches
   * under the grant against (core section 6.3). A fact of the binding, not
   * the app's words.
   */
  origin?: string;
}

/**
 * One way a request differs from the request an earlier answer was given
 * for: its `scopes`, its `operations`, its condition (`where`), its `rate`,
 * its `duration`, its `reason`, whether it is `required`, the `contract`,
 * the egress `origin`, the `provider` bound or its `pricing`, the capability's
 * `config` (as written or as the host supplied it), the `catalog` version,
 * the code `module`'s text; or that the grant that answered it `expired`.
 */
export type RequestChange =
  | 'scopes'
  | 'operations'
  | 'where'
  | 'rate'
  | 'duration'
  | 'reason'
  | 'required'
  | 'contract'
  | 'origin'
  | 'provider'
  | 'pricing'
  | 'config'
  | 'catalog'
  | 'module'
  | 'expired';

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
   * directly need not. A name or a description written as a reference to
   * one of the app's texts is given in the language the app is shown to the
   * person asked in; for a definition with `localization`,
   * `nameLanguage` and `descriptionLanguage` say the language each is
   * written in (the language of the table its text came from, or the
   * default language for one written as plain text).
   */
  meta?: { name: string; description: string; nameLanguage?: string; descriptionLanguage?: string };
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

/** The language a definition is shown in to a session's person. */
export interface ShownLanguage {
  /** One of the definition's own tags, or null for a definition without `localization`. */
  language: string | null;
  direction: 'ltr' | 'rtl';
  /** The locale numbers, dates, relative times and plural forms are written in. */
  locale: string;
}

export interface EnvConfig {
  timezone?: string;
  locale?: string;
  currency?: string | null;
  online?: boolean;
  host?: { name: string; version: string };
  /**
   * The person's languages, in order of preference, as the platform gives
   * them (BCP 47 tags; a tag that cannot be read is skipped). Without it the
   * person's languages are `[locale]`. A definition with `localization` is
   * shown in the language chosen from them; one without ignores them.
   */
  languages?: string[];
  /**
   * The language the person chose for this app and the host kept: one of
   * the app's own tags, or null for none. A choice that is not one of a
   * definition's tags is ignored for that definition, not an error.
   */
  language?: string | null;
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

/**
 * What one evaluation of an expression of a definition cost, as
 * `HostConfig.costs` is told it: the expression's source (without the
 * leading `=` of a dynamic value), whether it is an expression of a dynamic
 * value, the part it belongs to (empty for the app itself), and its cost in
 * cost units. When the evaluation gave a value, `cost` is the least budget
 * with which it gives that value; when it ran out of its budget of 100000,
 * `cost` is more than that.
 */
export interface ExpressionCost {
  source: string;
  dynamic: boolean;
  part: readonly string[];
  cost: number;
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
  /** Longest wait for a provider call or provider connection, in ms. A call of an interactive operation has `interactiveTimeoutMs` instead. Default 30000. */
  callTimeoutMs?: number;
  /**
   * Longest wait for a call of an operation whose contract marks it
   * `interactive`, in ms: a step the person takes (choosing, saving or
   * sharing a file, a capture), which waits on them and not on a provider
   * alone. Beyond it the call fails as a call past `callTimeoutMs` fails.
   * Default 600000.
   */
  interactiveTimeoutMs?: number;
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
   * Longest wait for an answer to a confirmation, in ms: one asked before an
   * invocation starts, and one asked when the action runs (an invocation
   * whose `allow` or `require` held only then, an action a visual handler
   * runs), while the work is suspended and holds nothing. A missing answer
   * counts as a refusal. Default 120000.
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
   * Whether a request to run a code module is put to a person all the same.
   * A module runs in the host's sandbox, with no network, storage, clock or
   * host object, so by default (`false`) its request is contained: its grant
   * is issued for the module's text without asking, and recorded so. With
   * `true` it is asked as a request that needs an answer.
   */
  askCode?: boolean;
  /**
   * Longest wait, in ms, for the answer to a request asked while a call it
   * would cover waits. With no answer in time the call fails with
   * `grant.denied` and the request stays unanswered. The question is put
   * while the work that made the call is suspended and holds nothing; work
   * that changed something before the call holds the instance for the
   * answer no longer than `callTimeoutMs`, and the question stays open for
   * this long all the same. Default 60000.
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
  /**
   * Most instances this host keeps running with no session open, under a
   * grant on a capability with the `background` trait. An instance whose
   * last session ends when this many run so already stops, and `Host.resume`
   * refuses one more. Default 16.
   */
  maxUnattended?: number;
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
   * Told the cost of each evaluation of an expression of a definition that
   * the runtime does with the budget of 100000: derived state, steps,
   * guards, `with`, initial values and every value a session evaluates
   * (`App.tryEvaluate`), but not the selectors of a path. For tools that
   * show an author how close an expression comes to its budget; it changes
   * nothing an app does, and a host that serves people leaves it out. It is
   * called while the evaluation's caller waits, so it must be quick, and
   * what it throws is dropped.
   */
  costs?: (cost: ExpressionCost) => void;
  /**
   * As `maxQueuedPerSession`, for the whole instance. The owner's work is
   * held only to the per-session and per-person bounds, so members never
   * shut the owner out. Default 1024.
   */
  maxQueued?: number;
  /**
   * Most acts of one person, in any hour on the host's clock, that write
   * records the audit log keeps for the life of the instance: giving and
   * taking back a delegation (`App.delegate`, `undelegate`) and answering,
   * declining and revoking a request through a session (`allow`, `decline`,
   * `revoke`, the answers `ask` brings back), counted for the person whoever
   * acts for them, the owner included. A further one is refused with
   * `action.failed` and writes nothing. Default 60.
   */
  maxGrantChangesPerPerson?: number;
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

/**
 * The host's check of file references an agent passes in action input. A
 * reference is good for one instance: `app` is the instance the call is
 * made on, so that a host refuses a reference it issued on another one. A
 * policy written with two parameters keeps working.
 */
export interface FileRefPolicy {
  accepts(ref: { uri: string; id?: string }, principal: Principal, app: AppRef): boolean;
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
  /** The person's languages, in order of preference: `env.language`, `env.direction` and `env.locale` are worked out again. */
  languages?: string[];
  /** The kept choice of language, or null to clear it: `env.language`, `env.direction` and `env.locale` are worked out again. */
  language?: string | null;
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

/**
 * What a report item is about. `type` is a type reference through a catalog
 * the host cannot find (treated as `any`); `origin` is the definition
 * `meta.derivedFrom` names.
 */
export type ReportKind = 'catalog' | 'control' | 'capability' | 'part' | 'surface' | 'grant' | 'code' | 'design' | 'state' | 'flow' | 'type' | 'origin';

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

/**
 * Required requests whose decline stands, which kept a load from completing.
 * `requests` holds those the principal who tried to load may answer (their
 * own personal requests; the instance's when they are its owner), each as
 * the approver would be asked it, so that a host can name them and offer the
 * way back (`LoadOptions.allow`). `others` is true when a required request
 * someone else answers was declined too; nothing more is said of it.
 */
export interface DeclinedAtLoad {
  requests: ApprovalRequest[];
  others: boolean;
}

export type LoadResult =
  | { ok: true; app: App; report: ResolutionReport; changed?: DefinitionChange }
  | {
      ok: false;
      report: ResolutionReport;
      diagnostics: Diagnostic[];
      error: AppError;
      /** Present when the load failed because required requests stand declined. */
      declined?: DeclinedAtLoad;
    };

/**
 * A query of `App.people`: the page after an entry already read (`after`,
 * the `key` of the last entry of the previous page), at most `limit`
 * (default 100, at most 500).
 */
export interface PeopleQuery {
  after?: string;
  limit?: number;
}

/** One person admitted to an instance, as `App.people` shows them. */
export interface PersonEntry {
  /** `person:<id>`: what `PeopleQuery.after` takes. */
  key: string;
  id: string;
  name: string;
  /** The roles they hold in the instance. */
  roles: string[];
  owner: boolean;
  /** When the access they hold now was given (for the owner, when the instance was installed). */
  since: string;
}

export interface PeoplePage {
  people: PersonEntry[];
  next: string | null;
}

/**
 * A query of `App.audit`: records of some kinds, between two times, in an
 * order, a page after the records already read (`after`, the `next` of the
 * previous page), at most `limit` (default 100, at most 500); or, with
 * `why`, the cause chain of one record, root first.
 */
export interface AuditQuery {
  kind?: AuditKind | AuditKind[];
  from?: string;
  to?: string;
  after?: string;
  limit?: number;
  /**
   * `'oldest'` (the default) reads the oldest records first and each `next`
   * leads to newer ones; `'newest'` reads the newest first and each `next`
   * leads to older ones. Both give the same records, reversed. A cursor is
   * read only with the order that gave it. Not used with `why`.
   */
  order?: 'oldest' | 'newest';
  why?: string;
}

/**
 * A page of the audit log as a principal may read it: each record in full
 * (`AuditRecord`) or in outline (`AuditOutline`: what happened, when, and
 * to which action, rule, flow or operation, without inputs, outputs or
 * messages), in the order the query asked for (oldest first by default).
 * `next` is the `after` of the following page, or null on the last.
 */
export interface AuditPage {
  records: (AuditView | AuditTombstone)[];
  /** The `after` of the following page, or null when this page is the last. */
  next: string | null;
  /** Why nothing was read: `after` is not a cursor this log gave in this order, or `order` is neither order (`action.invalidInput`). */
  error?: AppError;
}

/**
 * The outcome of `Host.resume`: the instance runs with no session, or why
 * it does not. Nothing in it can act on the instance.
 */
export type ResumeResult = { ok: true } | { ok: false; error: AppError };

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
      /**
       * What the app says it did (core section 8, "Saying it was done"), for
       * whoever invoked the action from outside: for an invocation, the
       * action's `done` message; for a visual handler, that of the last
       * action its own `run` steps ran that has one. Present only when there
       * is a message. Cleaned to one line of at most 200 characters. `by` is
       * `app` for the app's words, `host` for the host's words that replace
       * them for an agent that may not read what they were computed from.
       */
      done?: { message: string; by: 'app' | 'host' };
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
  /** The action's description, in the language the app is shown to the person asked in when it is a reference to one of the app's texts. */
  description: string;
  /** The language `description` is written in, for a definition with `localization`: the language of the table its text came from, or the default language for a plain text. */
  language?: string;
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
  /**
   * What is done under it stays inside the app: a code module run in the
   * host's sandbox, or a capability whose provider promises it for every
   * scope requested. Nobody is asked.
   */
  contained: boolean;
  /** When `contained`: why nobody is asked, a phrase in the host's words that completes "Not asked: ...". */
  notAsked?: string;
  status: RequestStatus;
  /** Whether the session's person may answer it, change the answer or revoke it. */
  answerable: boolean;
  /** What an approver would be shown, when it can be asked. */
  request?: ApprovalRequest;
  /** For a request that is held: when the grant in force for it was issued (an ISO 8601 date and time). */
  allowedAt?: string;
  /**
   * For a request that is held: who allowed it, only when that is the
   * session's own person (`you`) or the owner of the instance; left out for
   * anyone else. An agent's session is told as its person would be.
   */
  allowedBy?: { id: string; name: string; you: boolean };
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
  /**
   * The language this handle's definition is shown in to the session's
   * person, as its expressions read it: `env.language`, `env.direction` and
   * `env.locale`. A part has its own, from its own table. `language` is
   * null for a definition without `localization`.
   */
  language(): ShownLanguage;
  /**
   * The direction of the language of a text as the definition writes it,
   * when that language is known: a plain literal is in the default
   * language; a value that is exactly one `t()` call is in the language of
   * the table its entry comes from for this session. Null for anything
   * else (a text joined in an expression, a value read from state), and
   * always for a definition without `localization`.
   */
  textDirection(value: unknown): 'ltr' | 'rtl' | null;
  /**
   * A fixed-text place of this handle's definition (`meta.name`, a
   * description, a grant's reason, a type's title, an asset's credit) as the
   * session's person reads it: a value that is exactly `=t('key')` is the
   * key's text in the language the definition is shown in; any other value
   * comes back as it is.
   */
  fixedText(value: string): string;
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
   * Whether the session's principal holds full access (core section 6.1)
   * at the moment it is read: the owner; access that says every action,
   * such as the default member access; a delegation of all of such an
   * access. A list never does, whatever it names. False for a session that
   * ended.
   */
  readonly fullAccess: boolean;
  /**
   * Registers a listener told once, with the reason, when this handle's
   * session ends; on a session that ended already it is told at once. Counts
   * as a listener. Returns the function that removes it.
   */
  onEnd(listener: (end: SessionEnd) => void): () => void;
  /**
   * Reads the instance's audit log as this session's principal may (core
   * section 15): records in full or in outline, oldest first or newest
   * first (`order`), a bounded page at a time; or, with `why`, one record's cause chain. Empty for a
   * session that ended. The only way a principal reads the log.
   */
  audit(query?: AuditQuery): AuditPage;
  /**
   * The resolution report as it stands now (core section 14), for this
   * session's principal: what was resolved when the instance was built,
   * and every grant request with where it stands at this moment (grants
   * change while an app runs). `report` is the report as it was at load.
   * For an agent without full access, each item is reduced to its kind,
   * name and status. Empty, with `ok: false`, for a session that ended.
   */
  currentReport(): ResolutionReport;
  /**
   * Who uses the instance, a bounded page at a time: the owner reads every
   * person admitted; anyone else the owner's entry and their own; an agent
   * what its person would, and only with full access. Empty for a session
   * that ended.
   */
  people(query?: PeopleQuery): PeoplePage;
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
