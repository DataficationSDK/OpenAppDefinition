/**
 * A session (core section 6.4): one principal's use of an instance through
 * its surfaces on one device. It holds the principal, its place (whose
 * values it reads and writes), its own environment, its open surfaces and
 * its listeners. Its `session` values live in the instance's slots under
 * the session's id. A session is active while a person has a visual or
 * voice surface of it open; an agent's session never is.
 */
import type { PersonRef, Principal } from '@openappdefinition/grants';
import type { AppNode } from './node.ts';
import type { Place } from './place.ts';
import type { Committed } from './state.ts';
import type { ConfirmPrompt, EnvConfig, SessionEnd, SessionEndReason, Surface } from './types.ts';

export class Session {
  readonly id: string;
  /** The session's principal, as checked when it opened; roles are never taken from it. */
  readonly principal: Principal;
  readonly person: PersonRef | null;
  readonly place: Place;
  readonly device: string;
  /** What the session's environment is made from: the host's, with the session's own changes. */
  readonly envConfig: EnvConfig;
  /** The fields of `envConfig` the session set itself, which the host's changes leave alone. */
  readonly ownEnv = new Set<keyof EnvConfig>();
  /** The session's environment now. */
  env: Record<string, unknown>;
  /** The environment its triggers were last tested with. */
  envSeen: Record<string, unknown>;
  readonly open = new Set<Surface>();
  readonly changeListeners = new Map<AppNode, Set<(c: { changed: string[] }) => void>>();
  readonly eventListeners = new Map<AppNode, Set<(e: { name: string; payload: unknown; at?: string }) => void>>();
  /** What each node's listeners were last told about. */
  readonly seen = new Map<AppNode, { state: Committed; env: Record<string, unknown> }>();
  /** Authority grants an agent presented when it loaded. */
  readonly authority: string[];
  /** The record of the load that opened the session. */
  loadRecord = '';
  disposed = false;
  /** The session ended because its principal no longer holds access. */
  lostAccess = false;
  /**
   * Aborted when the session is about to end: the waits of the work its
   * handle started (a held call, a confirmation, a provider call) end, so
   * nothing it started holds up its ending.
   */
  readonly stopWaits = new AbortController();
  /** Aborted when the session ends: work it started and waits it holds end with it. */
  readonly ended = new AbortController();
  /** Handlers registered with `App.onConfirm`: how this session's person is asked to confirm work made for them elsewhere. */
  readonly confirmers = new Set<(prompt: ConfirmPrompt, signal: AbortSignal) => Promise<boolean>>();
  /** Listeners registered with `App.onEnd`, told once when the session ends. */
  readonly endListeners = new Set<(end: SessionEnd) => void>();
  /** Why the session ended, once it has. */
  endReason: SessionEndReason | undefined = undefined;
  /** Invocations, handlers and binding writes of this session not finished yet. */
  pending = 0;
  /** Environment changes merged into the one environment unit of this session waiting in the queue, if any. */
  envPatch: Record<string, unknown> | undefined = undefined;
  /** Whose share of the instance's bounds this session counts against (`Instance.shareOf`). */
  share: string | undefined = undefined;
  /** Listeners registered on the session's handles, all nodes together. */
  listeners = 0;
  /**
   * Whether the session's principal still holds access to the instance.
   * The instance sets it; until then a session holds nothing.
   */
  allowed: () => boolean = () => false;

  constructor(o: { id: string; principal: Principal; person: PersonRef | null; place: Place; device: string; envConfig: EnvConfig; env: Record<string, unknown>; authority: string[] }) {
    this.id = o.id;
    this.principal = o.principal;
    this.person = o.person;
    this.place = o.place;
    this.device = o.device;
    this.envConfig = o.envConfig;
    this.env = o.env;
    this.envSeen = o.env;
    this.authority = o.authority;
  }

  /** Records why the session ended and tells its end listeners, once. */
  markEnded(reason: SessionEndReason): void {
    if (this.endReason !== undefined) return;
    this.endReason = reason;
    const listeners = [...this.endListeners];
    this.endListeners.clear();
    for (const l of listeners) {
      try {
        l({ reason });
      } catch {
        // A listener that throws does not stop the others being told.
      }
    }
  }

  /** A person has a visual or voice surface of this session open. An agent's connection is not a person. */
  isActive(): boolean {
    return !this.disposed && this.principal.kind === 'person' && (this.open.has('visual') || this.open.has('voice')) && this.allowed();
  }

  /** Some surface of the session is open, an agent's included, and its principal still holds access. */
  connected(): boolean {
    return !this.disposed && this.open.size > 0 && this.allowed();
  }

  /** The session goes on: not ended, and its principal still holds access. */
  live(): boolean {
    return !this.disposed && this.allowed();
  }
}
