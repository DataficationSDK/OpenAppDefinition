/**
 * Reference provider for `org.openappdefinition.core:scheduler`. Wake-ups
 * are kept per app instance and key, timed on the injected clock, and
 * delivered as the `wake` event to exactly one connected session of that
 * instance, so rules triggered by a wake run once per instance.
 *
 * - A wake whose time has already passed is due at once: `wakeAt` returns
 *   the current time and the event follows as soon as the clock runs timers.
 * - Scheduling a key that is already pending replaces it, as the contract says.
 * - Disposing a session stops listening. Pending wake-ups belong to the
 *   instance, not the session: when the last session of an instance is
 *   disposed its clock timers are released and the wake-ups are kept; they
 *   are armed again when a session of the instance connects. A wake that
 *   falls due while no session listens is held and delivered once, to the
 *   next session that subscribes to `wake`.
 */
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, ProviderInstance } from '@openappdefinition/runtime';
import {
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  clockMs,
  fail,
  instanceKey,
  isoFromMs,
  limitOption,
  msFromIso,
  readConnect,
  readInput,
  readSignal,
  readString,
  throwIfAborted,
} from './util.ts';

export interface SchedulerOptions {
  id?: string;
  clock?: Clock;
  /** Most pending wake-ups per app instance. Default 100. */
  maxPending?: number;
  /**
   * Earliest time a wake may be scheduled for, given the requested time in
   * ms, for platforms that limit background work. Default: the requested
   * time, or now when it has passed.
   */
  adjust?: (requestedMs: number, nowMs: number) => number;
  /** Furthest ahead a wake may be scheduled, in ms. Default ten years of 365 days. */
  maxAheadMs?: number;
}

export interface PendingWake {
  app: AppRef;
  key: string;
  at: string;
  /** True when it fell due while no session was listening. */
  held: boolean;
}

export interface SchedulerProvider extends CapabilityProvider {
  /** Pending and held wake-ups, for one app instance or all. */
  pending(app?: AppRef): PendingWake[];
}

interface WakeEntry {
  key: string;
  dueMs: number;
  at: string;
  timer?: unknown;
  held: boolean;
}

interface Session {
  conn: Connection;
  listeners: Set<(payload: unknown) => void>;
}

interface InstanceState {
  app: AppRef;
  wakes: Map<string, WakeEntry>;
  sessions: Session[];
}

const KEY = { min: 1, max: 200, singleLine: true };
/** Longest single timer; longer waits re-arm, so a platform that clamps delays never fires early. */
const MAX_TIMER_MS = 2_000_000_000;
const TEN_YEARS_MS = 10 * 365 * 86_400_000;

export function schedulerProvider(options: SchedulerOptions = {}): SchedulerProvider {
  const clock = options.clock ?? new SystemClock();
  const maxPending = limitOption(options.maxPending, 'maxPending', 100);
  const maxAhead = limitOption(options.maxAheadMs, 'maxAheadMs', TEN_YEARS_MS);
  const instances = new Map<string, InstanceState>();

  const stateOf = (app: AppRef): InstanceState => {
    const key = instanceKey(app);
    let s = instances.get(key);
    if (s === undefined) {
      s = { app: { ...app }, wakes: new Map(), sessions: [] };
      instances.set(key, s);
    }
    return s;
  };

  const forget = (s: InstanceState): void => {
    if (s.wakes.size === 0 && s.sessions.length === 0) instances.delete(instanceKey(s.app));
  };

  const disarm = (w: WakeEntry): void => {
    if (w.timer !== undefined) clock.clearTimer(w.timer);
    delete w.timer;
  };

  /** The session that receives this instance's wakes: the earliest live one that listens. */
  const receiver = (s: InstanceState): Session | undefined => s.sessions.find((x) => !x.conn.disposed && x.listeners.size > 0);

  const deliver = (s: InstanceState, w: WakeEntry): boolean => {
    const target = receiver(s);
    if (target === undefined) return false;
    const payload = { key: w.key, at: w.at };
    for (const l of [...target.listeners]) {
      try {
        l({ ...payload });
      } catch {
        // A failing listener does not stop delivery to the others.
      }
    }
    return true;
  };

  const fire = (s: InstanceState, w: WakeEntry): void => {
    delete w.timer;
    if (s.wakes.get(w.key) !== w) return;
    const now = clockMs(clock);
    if (now < w.dueMs) {
      arm(s, w);
      return;
    }
    if (deliver(s, w)) {
      s.wakes.delete(w.key);
      forget(s);
    } else {
      w.held = true;
    }
  };

  const arm = (s: InstanceState, w: WakeEntry): void => {
    disarm(w);
    if (w.held) return;
    const delay = Math.max(0, Math.min(w.dueMs - clockMs(clock), MAX_TIMER_MS));
    w.timer = clock.setTimer(() => fire(s, w), delay);
  };

  const flushHeld = (s: InstanceState): void => {
    const held = [...s.wakes.values()].filter((w) => w.held).sort((a, b) => a.dueMs - b.dueMs);
    for (const w of held) {
      if (s.wakes.get(w.key) !== w) continue;
      if (!deliver(s, w)) return;
      s.wakes.delete(w.key);
    }
    forget(s);
  };

  const provider: SchedulerProvider = {
    id: options.id ?? 'org.openappdefinition.providers.scheduler',
    contract: `${CORE_CATALOG}:scheduler`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    pending(app) {
      const out: PendingWake[] = [];
      for (const s of instances.values()) {
        if (app !== undefined && instanceKey(app) !== instanceKey(s.app)) continue;
        for (const w of s.wakes.values()) out.push({ app: { ...s.app }, key: w.key, at: w.at, held: w.held });
      }
      return out;
    },
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app } = readConnect(ctx);
      const s = stateOf(app);
      const session: Session = { conn: new Connection(), listeners: new Set() };
      const first = s.sessions.every((x) => x.conn.disposed);
      s.sessions.push(session);
      if (first) for (const w of s.wakes.values()) arm(s, w);
      session.conn.onDispose(() => {
        session.listeners.clear();
        s.sessions = s.sessions.filter((x) => x !== session);
        if (s.sessions.length === 0) for (const w of s.wakes.values()) disarm(w);
        forget(s);
      });
      return {
        async call(operation, input, callCtx) {
          session.conn.check();
          throwIfAborted(readSignal(callCtx));
          if (operation === 'wakeAt') {
            const v = readInput(input, 'wakeAt', ['at', 'key']);
            const key = readString(v['key'], 'key', KEY);
            const requested = typeof v['at'] === 'string' ? msFromIso(v['at']) : Number.NaN;
            if (!Number.isFinite(requested)) fail('at must be a datetime');
            const now = clockMs(clock);
            let due = Math.max(requested, now);
            if (options.adjust !== undefined) {
              let adjusted = Number.NaN;
              try {
                adjusted = options.adjust(due, now);
              } catch {
                adjusted = Number.NaN;
              }
              // The host may only move a wake later, never earlier.
              due = Number.isFinite(adjusted) ? Math.max(due, adjusted) : due;
            }
            if (due - now > maxAhead) fail('at is too far in the future');
            const existing = s.wakes.get(key);
            if (existing === undefined && s.wakes.size >= maxPending) fail(`this app already has ${maxPending} pending wake-ups`);
            if (existing !== undefined) disarm(existing);
            const w: WakeEntry = { key, dueMs: due, at: isoFromMs(due), held: false };
            s.wakes.set(key, w);
            if (s.sessions.some((x) => !x.conn.disposed)) arm(s, w);
            return w.at;
          }
          if (operation === 'cancel') {
            const v = readInput(input, 'cancel', ['key']);
            const key = readString(v['key'], 'key', KEY);
            const w = s.wakes.get(key);
            if (w === undefined) return false;
            disarm(w);
            s.wakes.delete(key);
            return true;
          }
          return fail(`scheduler has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
        },
        subscribe(event, listener) {
          if (event !== 'wake' || typeof listener !== 'function' || session.conn.disposed) return () => {};
          session.listeners.add(listener);
          if ([...s.wakes.values()].some((w) => w.held)) queueMicrotask(() => flushHeld(s));
          return () => {
            session.listeners.delete(listener);
          };
        },
        dispose: () => session.conn.dispose(),
      };
    },
  };
  return provider;
}
