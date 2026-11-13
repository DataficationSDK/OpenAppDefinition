/**
 * What the adapter takes from the host and the app. Both are narrow on
 * purpose: they list exactly the members the adapter uses, so the type
 * checker rejects any use of the runtime's host-internal members
 * (`snapshot`, `evaluate`, `test`, `dispatch`, `write`, `egress`, `parts`).
 */
import type { Linked } from '@openappdefinition/core';
import type {
  AppRef,
  AuditEntry,
  AuditFilter,
  AuditInput,
  AuditRecord,
  EffectiveAccess,
  GrantFilter,
  IssuedGrant,
  Principal,
} from '@openappdefinition/grants';
import type { ActionResult, AppError, InvokeContext, ResolutionReport } from '@openappdefinition/runtime';
import type { AgentServerLimits } from './limits.ts';

/**
 * The members of a loaded app the adapter uses. `invoke` and `read` are the
 * only calls that act or return state, and both check the caller. `subscribe`
 * and `onEvent` are used only as signals that something changed; nothing
 * they deliver is forwarded. `ref`, `linked` and `report` describe the app.
 */
export interface AgentApp {
  readonly ref: AppRef;
  readonly linked: Linked;
  readonly report: ResolutionReport;
  invoke(action: string, input: unknown, ctx: InvokeContext): Promise<ActionResult>;
  read(resource: string, ctx: { principal: Principal }): { ok: true; value: unknown } | { ok: false; error: AppError };
  subscribe(listener: (change: { changed: string[] }) => void): () => void;
  onEvent(listener: (event: { name: string; payload: unknown }) => void): () => void;
}

/** The members of a host the adapter uses. A runtime `Host` satisfies it. */
export interface AgentHost {
  readonly grants: {
    effectiveAccess(app: AppRef, principal: Principal): EffectiveAccess;
    list(filter?: GrantFilter): IssuedGrant[];
  };
  readonly audit: {
    query(filter?: AuditFilter): AuditRecord[];
    get(id: string): AuditEntry | undefined;
    append(input: AuditInput): AuditRecord;
  };
  readonly clock: {
    now(): string;
    setTimer(fn: () => void, delayMs: number): unknown;
    clearTimer(handle: unknown): void;
  };
}

/** What a host callback is told when an action needs a person's confirmation. */
export interface ConfirmationRequest {
  /** The agent that called the tool. */
  agent: Principal;
  /** The tool the agent called. */
  tool: string;
  /** The arguments the agent passed, as received. */
  arguments: Record<string, unknown>;
  /** The action that needs confirmation: the tool's own action or one it runs. */
  action: string;
  /** That action's description from the definition. */
  description: string;
  /** That action's validated input. */
  input: unknown;
}

/**
 * How a confirmation is obtained. An agent never confirms for itself.
 *
 * - `refuse` (the default): an action that needs confirmation fails with
 *   `action.forbidden`.
 * - `ask`: the host's callback asks a person and resolves `true` to allow.
 * - `elicit`: the person at the MCP client is asked through an elicitation
 *   request, when the client declared form elicitation; otherwise refused.
 *
 * A missing, failed, cancelled or timed out answer is a refusal.
 */
export type ConfirmationPolicy =
  | 'refuse'
  | 'elicit'
  | { mode: 'refuse' }
  | { mode: 'elicit'; timeoutMs?: number }
  | { mode: 'ask'; ask: (request: ConfirmationRequest, ctx: { signal: AbortSignal }) => Promise<boolean>; timeoutMs?: number };

/** A file reference as the adapter passes it to the host. */
export interface AgentFileRef {
  id: string;
  name: string;
  mediaType: string;
  size?: number;
  uri?: string;
}

/**
 * How the adapter takes part in the host's tracking of file references: an
 * agent may pass in a tool's input only a file reference the host gave it.
 */
export interface AgentFiles {
  /**
   * Told of each file reference the agent receives: an object with a string
   * `uri` (and a string `id` when it has one), found in a tool's output or in
   * a state resource the agent read, at any depth. The host decides whether
   * it is one of its own.
   */
  given(ref: { uri: string; id?: string }): void;
  /**
   * Keeps a file the agent hands over and returns the reference issued for
   * it. With it, the adapter offers the tool `host_add_file` while the agent
   * may call a tool whose input takes a file reference. Throw an `Error` to
   * refuse the file; its message is returned to the agent.
   */
  add?(file: { name: string; mediaType: string; bytes: Uint8Array }): AgentFileRef | Promise<AgentFileRef>;
  /** Largest file `host_add_file` takes, in bytes. Default 524288. */
  maxBytes?: number;
}

export interface AgentServerOptions {
  /** The host the app was loaded by, for its grant store, audit log and clock. */
  host: AgentHost;
  /** The root app. */
  app: AgentApp;
  /**
   * The agent, as the host authenticated it: kind `agent`, with the chain of
   * principals it acts for in `onBehalfOf`. Nothing the agent says about
   * itself over the protocol changes it.
   */
  principal: Principal;
  confirmation?: ConfirmationPolicy;
  limits?: Partial<AgentServerLimits>;
  /** File references the agent receives, and files it hands over. Without it, neither is tracked and no file tool is offered. */
  files?: AgentFiles;
}
