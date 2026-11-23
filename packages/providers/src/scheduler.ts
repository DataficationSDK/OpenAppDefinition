/**
 * Reference provider for `org.openappdefinition.core:scheduler`. Wakes are
 * kept by the instance, per bound capability (its part path and alias) and
 * key, timed on the injected clock, and each is delivered once as the
 * `wake` event.
 *
 * - A wake belongs to the person on whose behalf it was scheduled (the
 *   person of the call that scheduled it, or that last replaced its key),
 *   and its event names that person in `EventContext.person`, so its rules
 *   act for them. When the runtime passes `about` with the call (whom the
 *   work belongs to), the event carries that unchanged. Work that belongs
 *   to nobody cannot schedule a wake.
 * - A wake whose time has already passed is due at once: `wakeAt` returns
 *   the current time and the event follows as soon as the clock runs timers.
 * - Scheduling a key that is already pending replaces it, as the contract
 *   says. Keys are per instance, not per person.
 * - The runtime connects the provider once per instance and disposes it when
 *   the instance stops. Pending wakes belong to the instance, not the
 *   connection: when it is disposed its clock timers are released and the
 *   wakes are kept; they are armed again when the instance connects again.
 *   A wake that falls due while no connection listens is held and delivered
 *   once, to the next connection that subscribes to `wake`.
 */
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, EventContext, PersonRef, ProviderInstance } from '@openappdefinition/runtime';
import {
  guarded,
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
  readPerson,
  readSignal,
  jsonSize,
  isObject,
  readString,
  throwIfAborted,
} from './util.ts';

export interface SchedulerOptions {
  id?: string;
  clock?: Clock;
  /** Most pending wakes per app instance. Default 100, the least the contract allows. */
  maxPending?: number;
  /** Most bytes the pending wakes of one instance may take (keys and whom each belongs to). Default 512 KiB. */
  maxPendingBytes?: number;
  /**
   * Earliest time a wake may be scheduled for, given the requested time in
   * ms, for platforms that limit background work. Default: the requested
   * time, or now when it has passed.
   */
  adjust?: (requestedMs: number, nowMs: number) => number;
  /** Furthest ahead a wake may be scheduled, in ms. Default ten years of 365 days, the least the contract allows. */
  maxAheadMs?: number;
}

export interface PendingWake {
  app: AppRef;
  /** Part path and alias of the capability that scheduled it. */
  part: string[];
  alias: string;
  key: string;
  at: string;
  /** The person on whose behalf it was scheduled, or null when the runtime said otherwise in `about`. */
  person: PersonRef | null;
  /** What the event says about whom it belongs to. */
  about: EventContext;
  /** True when it fell due while no connection was listening. */
  held: boolean;
}

export interface SchedulerProvider extends CapabilityProvider {
  /** Pending and held wakes, for one app instance or all. */
  pending(app?: AppRef): PendingWake[];
}

interface WakeEntry {
  key: string;
  dueMs: number;
  at: string;
  person: PersonRef | null;
  about: EventContext;
  bytes: number;
  timer?: unknown;
  held: boolean;
}

interface Live {
  conn: Connection;
  listeners: Set<(payload: unknown, about?: EventContext) => void>;
}

/** The wakes of one bound capability of one instance. */
interface Slot {
  app: AppRef;
  instance: string;
  part: string[];
  alias: string;
  wakes: Map<string, WakeEntry>;
  connections: Live[];
}

const KEY = { min: 1, max: 200, singleLine: true };
const MAX_ABOUT = 8 * 1024;

/**
 * `CallContext.about`, when the runtime passes it: whom the work of the call
 * belongs to, as an event context to hand back unchanged with the wake.
 * Anything that is not `{ person?: { id, name? } }` of a modest size fails
 * the call.
 */
function readAbout(ctx: unknown): EventContext | undefined {
  const a = isObject(ctx) ? ctx['about'] : undefined;
  if (a === undefined) return undefined;
  const bad = (): never => fail('the call says whom it belongs to in a form that is not valid');
  if (!isObject(a) || jsonSize(a) > MAX_ABOUT) return bad();
  for (const k of Object.keys(a)) if (k !== 'person') bad();
  const p = a['person'];
  if (p === undefined) return {};
  if (!isObject(p) || typeof p['id'] !== 'string' || p['id'] === '' || p['id'].length > 256 || (p['name'] !== undefined && typeof p['name'] !== 'string')) return bad();
  for (const k of Object.keys(p)) if (k !== 'id' && k !== 'name') bad();
  return { person: typeof p['name'] === 'string' ? { id: p['id'], name: p['name'] } : { id: p['id'] } };
}
/** Longest single timer; longer waits re-arm, so a platform that clamps delays never fires early. */
const MAX_TIMER_MS = 2_000_000_000;
const TEN_YEARS_MS = 10 * 365 * 86_400_000;
const MIN_PENDING = 100;

export function schedulerProvider(options: SchedulerOptions = {}): SchedulerProvider {
  const clock = options.clock ?? new SystemClock();
  const maxPending = limitOption(options.maxPending, 'maxPending', MIN_PENDING);
  const maxAhead = limitOption(options.maxAheadMs, 'maxAheadMs', TEN_YEARS_MS);
  const slots = new Map<string, Slot>();
  /** Pending wakes per instance, across its slots, and the bytes they take. */
  const counts = new Map<string, number>();
  const sizes = new Map<string, number>();
  const maxPendingBytes = limitOption(options.maxPendingBytes, 'maxPendingBytes', 512 * 1024);

  const slotKey = (app: AppRef, part: string[], alias: string): string => JSON.stringify([app.id, app.instance, part, alias]);

  const slotOf = (app: AppRef, part: string[], alias: string): Slot => {
    const key = slotKey(app, part, alias);
    let s = slots.get(key);
    if (s === undefined) {
      s = { app: { ...app }, instance: instanceKey(app), part: [...part], alias, wakes: new Map(), connections: [] };
      slots.set(key, s);
    }
    return s;
  };

  const forget = (s: Slot): void => {
    if (s.wakes.size === 0 && s.connections.length === 0) slots.delete(slotKey(s.app, s.part, s.alias));
  };

  const bump = (s: Slot, w: WakeEntry, sign: 1 | -1): void => {
    const n = (counts.get(s.instance) ?? 0) + sign;
    if (n <= 0) counts.delete(s.instance);
    else counts.set(s.instance, n);
    const b = (sizes.get(s.instance) ?? 0) + sign * w.bytes;
    if (b <= 0) sizes.delete(s.instance);
    else sizes.set(s.instance, b);
  };

  const remove = (s: Slot, w: WakeEntry): void => {
    if (s.wakes.get(w.key) !== w) return;
    disarm(w);
    s.wakes.delete(w.key);
    bump(s, w, -1);
  };

  const disarm = (w: WakeEntry): void => {
    if (w.timer !== undefined) clock.clearTimer(w.timer);
    delete w.timer;
  };

  /** The connection that receives this slot's wakes: the earliest live one that listens. */
  const receiver = (s: Slot): Live | undefined => s.connections.find((x) => !x.conn.disposed && x.listeners.size > 0);

  const deliver = (s: Slot, w: WakeEntry): boolean => {
    const target = receiver(s);
    if (target === undefined) return false;
    const payload = { key: w.key, at: w.at };
    for (const l of [...target.listeners]) {
      try {
        l({ ...payload }, structuredClone(w.about));
      } catch {
        // A failing listener does not stop delivery to the others.
      }
    }
    return true;
  };

  const fire = (s: Slot, w: WakeEntry): void => {
    delete w.timer;
    if (s.wakes.get(w.key) !== w) return;
    const now = clockMs(clock);
    if (now < w.dueMs) {
      arm(s, w);
      return;
    }
    if (deliver(s, w)) {
      remove(s, w);
      forget(s);
    } else {
      w.held = true;
    }
  };

  const arm = (s: Slot, w: WakeEntry): void => {
    disarm(w);
    if (w.held) return;
    const delay = Math.max(0, Math.min(w.dueMs - clockMs(clock), MAX_TIMER_MS));
    w.timer = clock.setTimer(() => fire(s, w), delay);
  };

  const flushHeld = (s: Slot): void => {
    const held = [...s.wakes.values()].filter((w) => w.held).sort((a, b) => a.dueMs - b.dueMs);
    for (const w of held) {
      if (s.wakes.get(w.key) !== w) continue;
      if (!deliver(s, w)) return;
      remove(s, w);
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
      for (const s of slots.values()) {
        if (app !== undefined && instanceKey(app) !== s.instance) continue;
        for (const w of s.wakes.values()) out.push({ app: { ...s.app }, part: [...s.part], alias: s.alias, key: w.key, at: w.at, person: w.person === null ? null : { ...w.person }, about: structuredClone(w.about), held: w.held });
      }
      return out;
    },
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias, part } = readConnect(ctx);
      const s = slotOf(app, part, alias);
      const live: Live = { conn: new Connection(), listeners: new Set() };
      const first = s.connections.every((x) => x.conn.disposed);
      s.connections.push(live);
      if (first) for (const w of s.wakes.values()) arm(s, w);
      live.conn.onDispose(() => {
        live.listeners.clear();
        s.connections = s.connections.filter((x) => x !== live);
        if (s.connections.length === 0) for (const w of s.wakes.values()) disarm(w);
        forget(s);
      });
      return guarded({
        async call(operation, input, callCtx) {
          live.conn.check();
          throwIfAborted(readSignal(callCtx));
          if (operation === 'wakeAt') {
            const person = readPerson(callCtx);
            // The wake's event belongs to whom the work belongs: as the runtime says, or the person of the call.
            const given = readAbout(callCtx);
            const about: EventContext | undefined = given ?? (person === null ? undefined : { person: { id: person.id, name: person.name } });
            if (about === undefined) fail('a wake must belong to someone, and this work belongs to no person');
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
            if (existing === undefined && (counts.get(s.instance) ?? 0) >= maxPending) fail(`this app already has ${maxPending} pending wakes`);
            const w: WakeEntry = { key, dueMs: due, at: isoFromMs(due), person: person === null ? null : { ...person }, about, bytes: key.length + jsonSize(about) + 64, held: false };
            if ((sizes.get(s.instance) ?? 0) - (existing?.bytes ?? 0) + w.bytes > maxPendingBytes) fail('this app\'s pending wakes take all the room the host allows');
            if (existing !== undefined) remove(s, existing);
            s.wakes.set(key, w);
            bump(s, w, 1);
            if (s.connections.some((x) => !x.conn.disposed)) arm(s, w);
            return w.at;
          }
          if (operation === 'cancel') {
            const v = readInput(input, 'cancel', ['key']);
            const key = readString(v['key'], 'key', KEY);
            const w = s.wakes.get(key);
            if (w === undefined) return false;
            remove(s, w);
            return true;
          }
          return fail(`scheduler has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
        },
        subscribe(event, listener) {
          if (event !== 'wake' || typeof listener !== 'function' || live.conn.disposed) return () => {};
          live.listeners.add(listener);
          if ([...s.wakes.values()].some((w) => w.held)) queueMicrotask(() => flushHeld(s));
          return () => {
            live.listeners.delete(listener);
          };
        },
        dispose: () => live.conn.dispose(),
      });
    },
  };
  return provider;
}
