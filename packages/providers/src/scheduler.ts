/**
 * Reference provider for `org.openappdefinition.core:scheduler`. Wakes are
 * kept by the instance, per bound capability (its part path and alias), per
 * definition that scheduled them (`about.from`) and per key, timed on the
 * injected clock, and each is delivered once as the `wake` event.
 *
 * - A wake belongs to whom the work that scheduled it belongs: the call's
 *   `about`, kept whole and handed back unchanged as the event's context,
 *   so its rules act for that person or stand-in. The call that last
 *   replaced a key decides. A call whose `about` cannot be read, or does
 *   not say which definition made it, schedules nothing.
 * - Within one bound capability, the app and each of its parts have their
 *   own keys: a part whose scheduler is mapped to its parent's shares the
 *   parent's connection, and `from` keeps their wakes apart.
 * - A wake whose time has already passed is due at once: `wakeAt` returns
 *   the current time and the event follows as soon as the clock runs timers.
 * - Scheduling a key that is already pending for the same definition
 *   replaces it, as the contract says. Keys are per instance and
 *   definition, not per person. The limits count every wake of the
 *   instance, whatever definition scheduled it.
 * - The runtime connects the provider once per instance and disposes it when
 *   the instance stops. Pending wakes belong to the instance, not the
 *   connection: when it is disposed its clock timers are released and the
 *   wakes are kept; they are armed again when the instance connects again.
 *   A wake that falls due while no connection listens is held and delivered
 *   once, to the next connection that subscribes to `wake`.
 * - A host keeps wakes across its own restart with `snapshot` and `restore`,
 *   saving whenever `onChange` says the wakes changed. A restored wake whose
 *   time has passed is held as above; one ahead is armed when its instance
 *   connects.
 */
import { MAX_ABOUT_BYTES, SystemClock } from '@openappdefinition/runtime';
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
  hasOwn,
  isObject,
  plainJson,
  readString,
  throwIfAborted,
  DEFAULT_PROVIDER_NAMES,
  providerName,
} from './util.ts';

export interface SchedulerOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "Wake-ups timed by this host". */
  name?: string;
  clock?: Clock;
  /** Most pending wakes per app instance, whatever definition of it scheduled them. Default 100, the least the contract allows. */
  maxPending?: number;
  /** Most bytes the pending wakes of one instance may take (keys and whom each belongs to), whatever definition scheduled them. Default 512 KiB. */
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
  /** The part path of the definition whose steps scheduled it (`about.from`): `[]` for the app itself. */
  from: string[];
  key: string;
  at: string;
  /** The person of the call that scheduled it, or null when that call was made for no person. */
  person: PersonRef | null;
  /** The call's `about`, as the event hands it back: whom the wake belongs to. */
  about: EventContext;
  /** True when it fell due while no connection was listening. */
  held: boolean;
}

/** Every pending wake as plain JSON, as `snapshot` gives it and `restore` takes it back. */
export interface WakeSnapshot {
  format: 'oad-wakes';
  version: 1;
  wakes: PendingWake[];
}

/**
 * A change to the pending wakes, as `onChange` reports it: what happened and
 * to which instance's wakes. `app` is null after a restore, which replaces
 * the wakes of every instance.
 */
export interface SchedulerChange {
  kind: 'scheduled' | 'replaced' | 'cancelled' | 'delivered' | 'cleared' | 'restored';
  app: AppRef | null;
}

export interface SchedulerProvider extends CapabilityProvider {
  /** Pending and held wakes, for one app instance or all. */
  pending(app?: AppRef): PendingWake[];
  /** Every pending and held wake, for a host to keep across its own restart. */
  snapshot(): WakeSnapshot;
  /**
   * Replaces every pending wake with a snapshot's. The snapshot is checked in
   * full first; one that is not valid, or of a later version, is refused with
   * a `TypeError` that says why, and the wakes are left as they were. A
   * restored wake whose time has passed is held and delivered once, to the
   * first connection of its instance and capability that listens; one ahead
   * fires at its time.
   */
  restore(snapshot: unknown): void;
  /** Drops every wake of one app instance, for an app the host removed. Returns how many were dropped. */
  clearPending(app: AppRef): number;
  /**
   * Calls `listener` after a wake is scheduled, replaced, cancelled,
   * delivered or cleared, and after a restore, so a host can save the
   * wakes. A listener that throws harms nothing. Returns a function that stops.
   */
  onChange(listener: (change: SchedulerChange) => void): () => void;
}

const SNAPSHOT_FORMAT = 'oad-wakes';
const SNAPSHOT_VERSION = 1;
const WAKE_FIELDS = ['app', 'part', 'alias', 'from', 'key', 'at', 'person', 'about', 'held'];
const PERSON_ID = /^[^\u0000-\u001f\u007f]{1,256}$/;
const APP_TEXT = { min: 1, max: 512, singleLine: true };
const ALIAS = { min: 1, max: 200, singleLine: true };
const PART_NAME = /^[^.]{1,200}$/;
const MAX_PART_DEPTH = 16;

/** Refuses a snapshot, saying why. */
const refuse = (why: string): never => {
  throw new TypeError(why);
};

/** An own data property, never an accessor and never one reached through a prototype. */
function own(value: object, key: string): unknown {
  const d = Object.getOwnPropertyDescriptor(value, key);
  if (d === undefined) return undefined;
  if (!('value' in d)) return refuse('not a wake snapshot: it is not plain data');
  return d.value;
}

/** Checks that an object has no field outside `allowed`, and every field in it. */
function fieldsOf(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  for (const k of Object.keys(value)) {
    if (!allowed.includes(k)) refuse(`${what} has a field named ${JSON.stringify(k.slice(0, 64))}, which it does not take`);
  }
  for (const k of allowed) {
    if (!hasOwn(value, k)) refuse(`${what} has no ${k}`);
  }
}

/** Runs a check written for calls, turning its failure into a refusal of the snapshot. */
function check<T>(what: string, read: () => T): T {
  try {
    return read();
  } catch (e) {
    return refuse(`${what}: ${e instanceof Error ? e.message : 'not valid'}`);
  }
}

interface WakeEntry {
  /** Where it is kept in its slot: the definition and the key. */
  id: string;
  from: string[];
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

/** The wakes of one bound capability of one instance, by definition and key. */
interface Slot {
  app: AppRef;
  instance: string;
  part: string[];
  alias: string;
  wakes: Map<string, WakeEntry>;
  connections: Live[];
}

const KEY = { min: 1, max: 200, singleLine: true };

/**
 * `CallContext.about`: whom the work of the call belongs to, kept whole to
 * hand back unchanged as the wake's event context. It must be a plain JSON
 * object of at most `MAX_ABOUT_BYTES` bytes with `from`, the part path of
 * the definition that made the call, as a list of strings. Only `from` is
 * read; the rest is the runtime's. Anything else fails the call.
 */
function readAbout(ctx: unknown): { about: EventContext; from: string[] } {
  const bad = (): never => fail('the call does not say in a valid form whom its work belongs to');
  const given = isObject(ctx) && hasOwn(ctx, 'about') ? ctx['about'] : undefined;
  if (!isObject(given)) return bad();
  let about: unknown;
  try {
    about = plainJson(given, 'about');
  } catch {
    return bad();
  }
  if (!isObject(about)) return bad();
  if (new TextEncoder().encode(JSON.stringify(about)).length > MAX_ABOUT_BYTES) fail(`the call says whom its work belongs to in more than ${MAX_ABOUT_BYTES} bytes`);
  const from = hasOwn(about, 'from') ? about['from'] : undefined;
  if (!Array.isArray(from) || !from.every((x) => typeof x === 'string')) return bad();
  return { about: about as EventContext, from: [...(from as string[])] };
}

/** Where a wake is kept within its slot: one definition's key never meets another's. */
const wakeId = (from: string[], key: string): string => JSON.stringify([from, key]);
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
  const changeListeners = new Set<(change: SchedulerChange) => void>();

  const emit = (kind: SchedulerChange['kind'], app: AppRef | null): void => {
    for (const l of [...changeListeners]) {
      try {
        l({ kind, app: app === null ? null : { id: app.id, instance: app.instance } });
      } catch {
        // A listener's failure is its own.
      }
    }
  };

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
    if (s.wakes.get(w.id) !== w) return;
    disarm(w);
    s.wakes.delete(w.id);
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
    if (s.wakes.get(w.id) !== w) return;
    const now = clockMs(clock);
    if (now < w.dueMs) {
      arm(s, w);
      return;
    }
    if (deliver(s, w)) {
      const was = s.wakes.get(w.id) === w;
      remove(s, w);
      forget(s);
      if (was) emit('delivered', s.app);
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
      if (s.wakes.get(w.id) !== w) continue;
      if (!deliver(s, w)) return;
      if (s.wakes.get(w.id) === w) {
        remove(s, w);
        emit('delivered', s.app);
      }
    }
    forget(s);
  };

  interface Staged {
    app: AppRef;
    part: string[];
    alias: string;
    entry: WakeEntry;
  }

  /** Reads one wake of a snapshot as strictly as `wakeAt` reads a call. */
  const readWake = (raw: unknown, n: number, now: number): Staged => {
    const what = `wake ${n} of the snapshot`;
    if (!isObject(raw)) return refuse(`${what} is not an object`);
    const v = check(what, () => plainJson(raw, 'the wake')) as Record<string, unknown>;
    fieldsOf(v, WAKE_FIELDS, what);
    const rawApp = v['app'];
    if (!isObject(rawApp)) return refuse(`${what}: app must be an app instance`);
    fieldsOf(rawApp, ['id', 'instance'], `the app of ${what}`);
    const app: AppRef = {
      id: check(what, () => readString(rawApp['id'], 'the app id', APP_TEXT)),
      instance: check(what, () => readString(rawApp['instance'], 'the app instance', APP_TEXT)),
    };
    const part = v['part'];
    if (!Array.isArray(part) || part.length > MAX_PART_DEPTH || !part.every((p) => typeof p === 'string' && PART_NAME.test(p))) {
      return refuse(`${what}: part must be a list of at most ${MAX_PART_DEPTH} part names`);
    }
    const alias = check(what, () => readString(v['alias'], 'alias', ALIAS));
    const from = v['from'];
    if (!Array.isArray(from) || !from.every((x) => typeof x === 'string')) return refuse(`${what}: from must be a list of part names`);
    const key = check(what, () => readString(v['key'], 'key', KEY));
    const at = v['at'];
    const due = typeof at === 'string' ? msFromIso(at) : Number.NaN;
    if (typeof at !== 'string' || !Number.isFinite(due) || isoFromMs(due) !== at) return refuse(`${what}: at must be a datetime in UTC as the scheduler writes it`);
    if (due - now > maxAhead) refuse(`${what}: at is further ahead than this scheduler allows`);
    const rawPerson = v['person'];
    let person: PersonRef | null = null;
    if (rawPerson !== null) {
      if (!isObject(rawPerson)) return refuse(`${what}: person must be a person or null`);
      fieldsOf(rawPerson, ['id', 'name'], `the person of ${what}`);
      const id = rawPerson['id'];
      const name = rawPerson['name'];
      if (typeof id !== 'string' || !PERSON_ID.test(id) || typeof name !== 'string' || name.length === 0 || name.length > 4096) {
        return refuse(`${what}: person must be a person or null`);
      }
      person = { id, name };
    }
    const about = v['about'];
    if (!isObject(about)) return refuse(`${what}: about must be an object`);
    if (new TextEncoder().encode(JSON.stringify(about)).length > MAX_ABOUT_BYTES) refuse(`${what}: about takes more than ${MAX_ABOUT_BYTES} bytes`);
    const aboutFrom = hasOwn(about, 'from') ? about['from'] : undefined;
    if (!Array.isArray(aboutFrom) || JSON.stringify(aboutFrom) !== JSON.stringify(from)) return refuse(`${what}: the from of about must be the wake's from`);
    const held = v['held'];
    if (typeof held !== 'boolean') return refuse(`${what}: held must be true or false`);
    const entry: WakeEntry = {
      id: wakeId(from as string[], key),
      from: [...(from as string[])],
      key,
      dueMs: due,
      at,
      person,
      about: about as EventContext,
      bytes: key.length + jsonSize(about) + 64,
      // Held means due with nobody listening, on this host's clock: a wake whose time passed while the
      // host was down is held, and one whose time is still ahead waits for it, whatever the snapshot said.
      held: due <= now,
    };
    return { app, part: [...(part as string[])], alias, entry };
  };

  /** Checks a whole snapshot without changing anything, and returns its wakes. */
  const readSnapshot = (snapshot: unknown): Staged[] => {
    if (!isObject(snapshot)) return refuse('not a wake snapshot');
    const proto = Object.getPrototypeOf(snapshot) as unknown;
    if (proto !== Object.prototype && proto !== null) return refuse('not a wake snapshot: it is not plain data');
    if (own(snapshot, 'format') !== SNAPSHOT_FORMAT) return refuse('not a wake snapshot');
    const version = own(snapshot, 'version');
    if (typeof version === 'number' && Number.isSafeInteger(version) && version > SNAPSHOT_VERSION) {
      return refuse(`the wake snapshot is of version ${version}, later than this scheduler reads (${SNAPSHOT_VERSION})`);
    }
    if (version !== SNAPSHOT_VERSION) return refuse(`not a wake snapshot of version ${SNAPSHOT_VERSION}`);
    fieldsOf(snapshot, ['format', 'version', 'wakes'], 'the wake snapshot');
    const list = own(snapshot, 'wakes');
    if (!Array.isArray(list)) return refuse('the wake snapshot has no list of wakes');
    const now = clockMs(clock);
    const out: Staged[] = [];
    const seen = new Set<string>();
    const count = new Map<string, number>();
    const bytes = new Map<string, number>();
    const length = list.length;
    for (let i = 0; i < length; i++) {
      const staged = readWake(own(list, String(i)), i + 1, now);
      const where = JSON.stringify([slotKey(staged.app, staged.part, staged.alias), staged.entry.id]);
      if (seen.has(where)) refuse(`wake ${i + 1} of the snapshot has the key of an earlier wake of the same instance, capability and definition`);
      seen.add(where);
      const inst = instanceKey(staged.app);
      const n = (count.get(inst) ?? 0) + 1;
      if (n > maxPending) refuse(`the wake snapshot has more than ${maxPending} wakes of one app instance`);
      count.set(inst, n);
      const b = (bytes.get(inst) ?? 0) + staged.entry.bytes;
      if (b > maxPendingBytes) refuse('the wake snapshot has wakes of one app instance that take more room than this scheduler allows');
      bytes.set(inst, b);
      out.push(staged);
    }
    return out;
  };

  const provider: SchedulerProvider = {
    id: options.id ?? 'org.openappdefinition.providers.scheduler',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.scheduler),
    contract: `${CORE_CATALOG}:scheduler`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    pending(app) {
      const out: PendingWake[] = [];
      for (const s of slots.values()) {
        if (app !== undefined && instanceKey(app) !== s.instance) continue;
        for (const w of s.wakes.values()) out.push({ app: { ...s.app }, part: [...s.part], alias: s.alias, from: [...w.from], key: w.key, at: w.at, person: w.person === null ? null : { ...w.person }, about: structuredClone(w.about), held: w.held });
      }
      return out;
    },
    snapshot() {
      return { format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION, wakes: provider.pending() };
    },
    restore(snapshot) {
      let staged: Staged[];
      try {
        staged = readSnapshot(snapshot);
      } catch (e) {
        // A value whose reading itself throws (a proxy, say) is refused like any other.
        if (e instanceof TypeError) throw e;
        throw new TypeError('not a wake snapshot: it cannot be read');
      }
      // Every wake held now is released, timers first, so none fires after it was replaced.
      for (const s of [...slots.values()]) {
        for (const w of s.wakes.values()) disarm(w);
        s.wakes.clear();
        forget(s);
      }
      counts.clear();
      sizes.clear();
      const touched = new Set<Slot>();
      for (const { app, part, alias, entry } of staged) {
        const s = slotOf(app, part, alias);
        s.wakes.set(entry.id, entry);
        bump(s, entry, 1);
        touched.add(s);
      }
      for (const s of touched) {
        if (!s.connections.some((x) => !x.conn.disposed)) continue;
        for (const w of s.wakes.values()) arm(s, w);
        if (receiver(s) !== undefined && [...s.wakes.values()].some((w) => w.held)) queueMicrotask(() => flushHeld(s));
      }
      emit('restored', null);
    },
    clearPending(app) {
      if (!isObject(app) || typeof app.id !== 'string' || typeof app.instance !== 'string') throw new TypeError('clearPending takes an app instance');
      const inst = instanceKey(app);
      let dropped = 0;
      for (const s of [...slots.values()]) {
        if (s.instance !== inst) continue;
        for (const w of [...s.wakes.values()]) {
          remove(s, w);
          dropped++;
        }
        forget(s);
      }
      if (dropped > 0) emit('cleared', app);
      return dropped;
    },
    onChange(listener) {
      if (typeof listener !== 'function') throw new TypeError('onChange takes a function');
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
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
            // The wake's event belongs to whom the work belongs, exactly as the runtime said.
            const { about, from } = readAbout(callCtx);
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
            const id = wakeId(from, key);
            const existing = s.wakes.get(id);
            if (existing === undefined && (counts.get(s.instance) ?? 0) >= maxPending) fail(`this app already has ${maxPending} pending wakes`);
            const w: WakeEntry = { id, from, key, dueMs: due, at: isoFromMs(due), person: person === null ? null : { ...person }, about, bytes: key.length + jsonSize(about) + 64, held: false };
            if ((sizes.get(s.instance) ?? 0) - (existing?.bytes ?? 0) + w.bytes > maxPendingBytes) fail('this app\'s pending wakes take all the room the host allows');
            if (existing !== undefined) remove(s, existing);
            s.wakes.set(id, w);
            bump(s, w, 1);
            if (s.connections.some((x) => !x.conn.disposed)) arm(s, w);
            emit(existing === undefined ? 'scheduled' : 'replaced', s.app);
            return w.at;
          }
          if (operation === 'cancel') {
            const { from } = readAbout(callCtx);
            const v = readInput(input, 'cancel', ['key']);
            const key = readString(v['key'], 'key', KEY);
            const w = s.wakes.get(wakeId(from, key));
            if (w === undefined) return false;
            remove(s, w);
            emit('cancelled', s.app);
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
