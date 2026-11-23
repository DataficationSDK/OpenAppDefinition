/**
 * What the adapter takes from the host and the agent's session. Both are
 * narrow on purpose: they list exactly the members the adapter uses, so the
 * type checker rejects any use of the members of a session handle an agent
 * adapter must not touch (`snapshot`, `evaluate`, `test`, `dispatch`,
 * `write`, `egress`, `parts`, `delegate`, `dispose` and the rest).
 */
import type { Linked } from '@openappdefinition/core';
import type { AppRef, AuditInput, AuditRecord, EffectiveAccess, GrantFilter, IssuedGrant, Principal } from '@openappdefinition/grants';
import type { ActionResult, AppError, AuditPage, AuditQuery, ConfirmPrompt, InvokeContext, ResolutionReport, SessionEnd, SessionInfo } from '@openappdefinition/runtime';
import type { AgentServerLimits } from './limits.ts';

/**
 * The members of an agent's session handle the adapter uses. The session's
 * principal is fixed (`session.principal`); `invoke` and `read` act and read
 * as that principal, and the runtime checks the agent surface and the
 * agent's access on every call. `audit` and `currentReport` read the audit
 * log and the resolution report as that principal may. `ended` and `onEnd`
 * say when the session ended. `subscribe` and `onEvent` are used only as
 * signals that something changed; nothing they deliver is forwarded.
 * `ref`, `linked` and `report` describe the app.
 */
export interface AgentApp {
  readonly ref: AppRef;
  readonly linked: Linked;
  readonly report: ResolutionReport;
  readonly session: SessionInfo;
  readonly ended: boolean;
  /**
   * Whether the session's principal holds full access at the moment it is
   * read, as the runtime decides it (core section 6.1); false once the
   * session ended. The adapter uses it only to decide whether the agent is
   * served the app's explanation.
   */
  readonly fullAccess: boolean;
  invoke(action: string, input: unknown, ctx?: InvokeContext): Promise<ActionResult>;
  read(resource: string): { ok: true; value: unknown } | { ok: false; error: AppError };
  audit(query?: AuditQuery): AuditPage;
  currentReport(): ResolutionReport;
  onEnd(listener: (end: SessionEnd) => void): () => void;
  subscribe(listener: (change: { changed: string[] }) => void): () => void;
  onEvent(listener: (event: { name: string; payload: unknown; at?: string }) => void): () => void;
}

/** The members of a host the adapter uses. A runtime `Host` satisfies it. */
export interface AgentHost {
  readonly grants: {
    effectiveAccess(app: AppRef, principal: Principal): EffectiveAccess;
    list(filter?: GrantFilter): IssuedGrant[];
  };
  /** Only to record the adapter's own refusals; the agent reads the log through its session. */
  readonly audit: {
    append(input: AuditInput): AuditRecord;
  };
  readonly clock: {
    now(): string;
    setTimer(fn: () => void, delayMs: number): unknown;
    clearTimer(handle: unknown): void;
  };
}

/**
 * Whether calls of a tool whose action asks for confirmation go ahead. An
 * agent never confirms for itself: the runtime asks the agent's person.
 *
 * - `refuse` (the default): the adapter refuses such a call before it
 *   reaches the app, with `action.declined`, so the agent cannot put
 *   questions to its person at all.
 * - `ask`: the call goes to the app, and the runtime asks the agent's person
 *   through the channels the host set up (a handler registered with
 *   `App.onConfirm` on a session of that person, then `HostConfig.confirm`).
 * - `elicit`: as `ask`, and the adapter's `confirm` handler asks the person
 *   at the MCP client through a form elicitation, for the host to use as
 *   one of those channels. It asks only about a tool call of this adapter
 *   still waiting for the answer, and declines any other prompt unasked.
 *
 * Anything but an explicit yes is a refusal.
 */
export type ConfirmationPolicy =
  | 'refuse'
  | 'ask'
  | 'elicit'
  | { mode: 'refuse' }
  | { mode: 'ask' }
  | { mode: 'elicit'; timeoutMs?: number };

/** A file reference as the adapter passes it to the host. */
export interface AgentFileRef {
  id: string;
  name: string;
  mediaType: string;
  size?: number;
  uri?: string;
}

/** For whom a file reference was issued: this agent, on this app instance. */
export interface FileRefHolder {
  app: AppRef;
  agent: Principal;
}

/**
 * How the adapter takes part in the host's tracking of file references: an
 * agent may pass in a tool's input only a file reference the host issued to
 * that agent for that instance.
 */
export interface AgentFiles {
  /**
   * Told of each file reference the agent receives: an object with a string
   * `uri` (and a string `id` when it has one), found in a tool's output or in
   * a state resource the agent read, at any depth, with the agent and the
   * instance it was given to. The host decides whether it is one of its own,
   * and accepts it back only from that agent on that instance: the runtime's
   * `FileRefPolicy.accepts(ref, principal, app)` is passed the instance the
   * call is made on, and refuses a reference issued for another.
   */
  given(ref: { uri: string; id?: string }, holder: FileRefHolder): void;
  /**
   * Keeps a file the agent hands over and returns the reference issued for
   * it. With it, the adapter offers the tool `host_add_file` while the agent
   * may call a tool whose input takes a file reference. Throw an `Error` to
   * refuse the file; its message is returned to the agent.
   */
  add?(file: { name: string; mediaType: string; bytes: Uint8Array }, holder: FileRefHolder): AgentFileRef | Promise<AgentFileRef>;
  /** Largest file `host_add_file` takes, in bytes. Default 524288. */
  maxBytes?: number;
}

/** Why the adapter stopped serving the agent. */
export type EndReason = 'ended' | 'closed';

export interface AgentServerOptions {
  /** The host the session was loaded by, for its grant store, the records of the adapter's own refusals, and its clock. */
  host: AgentHost;
  /**
   * The agent's own session handle on the instance, as `Host.load` returned
   * it for the agent principal (the root handle). Its principal must be an
   * agent. The adapter never holds a person's handle.
   */
  app: AgentApp;
  confirmation?: ConfirmationPolicy;
  limits?: Partial<AgentServerLimits>;
  /** File references the agent receives, and files it hands over. Without it, neither is tracked and no file tool is offered. */
  files?: AgentFiles;
  /**
   * Told once when the adapter stops serving: `ended` when the session ended
   * (the agent's access was taken away or ran out, its person was dismissed,
   * or the session was ended or replaced), `closed` when the connection or
   * the adapter was closed. A session that ended is never served again;
   * access given again needs a new session and a new adapter.
   */
  onEnd?: (reason: EndReason) => void;
}

export type { ConfirmPrompt };
