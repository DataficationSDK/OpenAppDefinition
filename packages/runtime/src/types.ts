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
  connect(config: unknown, ctx: { app: AppRef; alias: string }): ProviderInstance | Promise<ProviderInstance>;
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
}

/**
 * Decides on grant requests. The result maps each request's key (its part
 * path and name joined with dots: `readSavings`, `budget.readSavings`) to a
 * decision: `false` declines, an object approves and may narrow. A request
 * with no decision counts as declined.
 */
export interface Approver {
  decide(requests: ApprovalRequest[], ctx: { app: AppRef; principal: Principal }): Promise<Record<string, Decision>>;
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
   * Whether a value of a `remote` prop that is not an http or https URL is a
   * reference this host issued (a file reference's `uri`, a bundled asset
   * name). Loading such a value is not egress. Default: nothing is, so every
   * such value is refused.
   */
  isHostReference?: (value: string) => boolean;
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

export interface InvokeContext {
  principal: Principal;
  surface: Surface | null;
  confirm?: (prompt: { action: string; description: string; input: unknown }) => Promise<boolean>;
}

export interface EvalScope {
  locals?: Record<string, unknown>;
  view?: Record<string, unknown>;
  event?: unknown;
  principal?: Principal;
}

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
  evaluate(value: unknown, scope?: EvalScope): unknown;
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
