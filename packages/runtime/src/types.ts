/**
 * Public types of the runtime: what a host configures, what a load returns
 * and the interface of a running app.
 */
import type { Definition, Diagnostic, Linked, Registry } from '@openappdefinition/core';
import type { AppRef, AuditLog, Decision, GrantStore, Principal } from '@openappdefinition/grants';
import type { Clock } from './clock.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import type { RandomSource } from './random.ts';
import type { StateStorage } from './storage.ts';

export type { AppRef, Principal, Decision };

export type Surface = 'visual' | 'voice' | 'agent';

/** Where a provider runs operations for one bound capability. */
export interface ProviderInstance {
  /**
   * Runs an operation. `signal` is aborted when the call times out or the app
   * is disposed; the runtime has stopped waiting by then, and a provider
   * should stop its work.
   */
  call(operation: string, input: unknown, ctx: { principal: Principal; signal: AbortSignal }): Promise<unknown>;
  subscribe?(event: string, listener: (payload: unknown) => void): () => void;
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
   * Connects the provider for one capability of one app. `alias` is the
   * capability's alias in the definition that declares it and `part` the
   * path of part names from the root to that definition (`[]` for the root
   * app), so a provider serving several parts can tell them apart.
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
}

/** One grant request shown to an approver. */
export interface ApprovalRequest {
  /** The request's name in its definition's `grants`. */
  name: string;
  /** Part path when the request came from an included definition; `[]` for the root. */
  part: string[];
  target: { capability: string; contract: string; scopes: ApprovalScope[] } | { code: string };
  reason: string;
  where?: string;
  rate?: { count: number; per: string };
  duration?: string;
  required: boolean;
  provider?: { id: string; pricing?: unknown };
  /** An earlier grant for this request was withdrawn because what the app asks for changed. */
  changed?: true;
}

/**
 * Decides on grant requests. The result maps each request's key (its part
 * path and name joined with dots: `readSavings`, `budget.readSavings`) to a
 * decision: `false` declines, an object approves and may narrow. A request
 * with no decision counts as declined.
 */
export interface Approver {
  decide(requests: ApprovalRequest[], ctx: ApprovalContext): Promise<Record<string, Decision>>;
}

/** Who is loading which app, passed to an approver with the requests. */
export interface ApprovalContext {
  app: AppRef;
  principal: Principal;
  /**
   * What the root definition calls itself, from its `meta`. This runtime
   * always sets it; it is optional so that code calling an approver
   * directly need not.
   */
  meta?: { name: string; description: string };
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

export interface HostConfig {
  registry: Registry;
  providers?: CapabilityProvider[];
  approver?: Approver;
  storage?: StateStorage;
  codeRunner?: CodeRunner;
  clock?: Clock;
  random?: RandomSource;
  env?: EnvConfig;
  /** Surfaces this host serves. Default: all three. */
  surfaces?: Surface[];
  /** What the host's renderer can draw. Without it, every control counts as fully supported. */
  controls?: (catalogId: string, contract: string) => 'full' | 'degraded' | 'none';
  /** Explicit provider choice by capability alias (`bank`) or part path and alias (`budget.bank`). */
  bindings?: Record<string, string>;
  grants?: GrantStore;
  audit?: AuditLog;
  /** Device id used to key `device` state. Default `device`. */
  device?: string;
  /** Longest wait for a provider call or provider connection, in ms. Default 30000. */
  callTimeoutMs?: number;
  /** Shortest interval for `every` timers, in ms. Default 16. */
  minIntervalMs?: number;
  /** Most steps one outermost unit may execute. Default 100000. */
  maxSteps?: number;
  /**
   * Longest wait for an answer to a confirmation asked while other work runs
   * (an action marked `confirm` reached through a `run` step), and for one
   * asked before an invocation starts, in ms. A missing answer counts as a
   * refusal. Default 120000.
   */
  confirmTimeoutMs?: number;
  /**
   * Whether a value of a `remote` prop that is not an http or https URL is a
   * reference this host issued (a file reference's `uri`, a bundled asset
   * name) to the app named in `ctx`. A reference is good only for the app
   * instance it was issued to, so a host should answer for that instance.
   * Loading such a value is not egress. Implementations that take only the
   * value keep working. Default: nothing is, so every such value is refused.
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

/** A change of the host's environment, applied to every app it has loaded. */
export interface EnvironmentPatch {
  /** Whether the host has network connectivity, seen as `env.online`. */
  online?: boolean;
}

export interface LoadOptions {
  principal: Principal;
  instance?: string;
  /** Ids of authority grants an agent principal presents to approve capability requests. */
  authority?: string[];
}

export type ReportKind = 'catalog' | 'control' | 'capability' | 'part' | 'surface' | 'grant' | 'code' | 'design';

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

export type LoadResult =
  | { ok: true; app: App; report: ResolutionReport }
  | { ok: false; report: ResolutionReport; diagnostics: Diagnostic[]; error: AppError };

export type ActionResult = { ok: true; output?: unknown; record: string } | { ok: false; error: AppError; record: string };

/**
 * What a `confirm` callback is shown. `input` is the action's input as an
 * audit record would hold it: fields that flow into sensitive state, or the
 * whole input when the work asking has read sensitive values, are
 * `[redacted]`. `principal` is who is invoking.
 */
export interface ConfirmPrompt {
  action: string;
  description: string;
  input: unknown;
  principal: Principal;
}

export interface InvokeContext {
  principal: Principal;
  surface: Surface | null;
  confirm?: (prompt: ConfirmPrompt) => Promise<boolean>;
}

export interface EvalScope {
  locals?: Record<string, unknown>;
  view?: Record<string, unknown>;
  event?: unknown;
  principal?: Principal;
  /** The surface evaluating, seen as `env.surface`. Default `null`. */
  surface?: Surface | null;
}

/** The result of `App.tryEvaluate`. */
export type EvalResult = { ok: true; value: unknown } | { ok: false; error: AppError };

/** Data a renderer supplies when it runs a handler: never steps. */
export interface DispatchContext extends InvokeContext {
  /** Names in scope at the node: `item` and `index` of an `each`, the local named by `as`, and slot variables. */
  locals?: Record<string, unknown>;
  view?: Record<string, unknown>;
  event?: unknown;
  navigate?: (target: string, input: unknown) => void;
}

export interface Snapshot {
  state: Record<string, unknown>;
  sources: Record<string, unknown>;
  flows: Record<string, unknown>;
  capabilities: Record<string, unknown>;
  parts: Record<string, unknown>;
  env: Record<string, unknown>;
}

export interface App {
  readonly ref: AppRef;
  /** Part path of this app inside its root; `[]` for the root. */
  readonly path: string[];
  readonly definition: Definition;
  readonly linked: Linked;
  readonly report: ResolutionReport;
  readonly parts: Record<string, App>;
  open(surface: Surface): Promise<void>;
  close(surface: Surface): Promise<void>;
  dispose(): Promise<void>;
  snapshot(): Snapshot;
  subscribe(listener: (change: { changed: string[] }) => void): () => void;
  onEvent(listener: (event: { name: string; payload: unknown }) => void): () => void;
  invoke(action: string, input: unknown, ctx: InvokeContext): Promise<ActionResult>;
  read(resource: string, ctx: { principal: Principal }): { ok: true; value: unknown } | { ok: false; error: AppError };
  /** Evaluates a dynamic value against committed state. A failure yields `null` and a diagnostic. */
  evaluate(value: unknown, scope?: EvalScope): unknown;
  /** As `evaluate`, telling a failure apart from a value that is `null`. */
  tryEvaluate(value: unknown, scope?: EvalScope): EvalResult;
  test(expression: string, scope?: EvalScope): boolean;
  /**
   * Runs a visual handler of this app's definition, named by the JSON Pointer
   * of the value under a node's `on/<event>`. Only a person on the visual
   * surface may. The result carries no output.
   */
  dispatch(pointer: string, ctx: DispatchContext): Promise<ActionResult>;
  /**
   * Writes through a binding of this app's definition, named by the JSON
   * Pointer of an entry of a node's `bind` map. Only a person on the visual
   * surface may.
   */
  write(pointer: string, value: unknown, ctx: InvokeContext): Promise<ActionResult>;
  /** Core section 6.3: whether the renderer may load a `remote` prop's value; `record` is the audit record of the decision. */
  egress(url: string): { allowed: boolean; code?: string; record: string };
  settled(): Promise<void>;
  /** Problems contained while running: expression errors, refused provider data, storage failures. */
  diagnostics(): RuntimeDiagnostic[];
}
