/**
 * Timers for `every` rules, flow `after` transitions, sourced entries'
 * `refresh.every` and the environment refresh. A gated timer runs only while
 * its own condition holds (core section 6.4.4 says whose activity counts for
 * each: a session being active, any session of a person, the app, or a
 * `background` grant). A gated timer that falls due while its condition does
 * not hold is suspended; when it holds again, a one-shot timer that is past
 * due fires once, and so does a repeating timer marked `catchUp` that fell
 * due while suspended, once however many intervals it missed (see "Rules"
 * in core.md); another repeating timer restarts its interval. A repeating
 * timer may be given the moment it falls due first (`due`, kept in storage
 * by the instance): past due it fires once at once, otherwise at that
 * moment, never more than one interval away. A repeating timer that fired
 * is set again for one interval after the moment it fired for, so that the
 * lateness with which the event loop serves one firing does not push back
 * every firing after it; one served an interval late or more starts its
 * interval again from the moment it fired.
 *
 * No timer fires without the event loop turning. A timer that is already
 * due when it is set fires on a later turn of the event loop, without
 * waiting for the clock, also under a clock that moves only when told to:
 * so a schedule, a timed read or a flow `after` that fell due while nothing
 * ran is taken at once when the instance starts. Between any two firings,
 * input, output and every other task get their turn.
 *
 * A one-shot timer set while the instance runs (a flow entering a state with
 * `after`, a read put off by its rate) for a moment sooner than the host's
 * minimum interval from now is set for that minimum, and waits for the clock
 * like any other: a cycle of states with a very short `after` turns at most
 * as often as the host lets an `every` rule fire. Only a timer set while the
 * timers are held, as the instance is built or resumed (`hold`, `release`),
 * keeps a moment that passed and fires at once.
 */
import type { Clock } from './clock.ts';
import { intervalMs } from './compile.ts';
import { isoFromMs, msFromIso } from './time.ts';

export interface TimerSpec {
  id: string;
  /** Repeat at an ISO 8601 interval. */
  every?: string;
  /** Fire once at a datetime: no sooner than the minimum interval after it is added, unless added while the timers are held. */
  at?: string;
  gated: boolean;
  /** For a gated timer, whether it may run now. Required for a gated timer; one without it never runs. */
  active?: () => boolean;
  /** A repeating gated timer that fell due while suspended fires once when it may run again. */
  catchUp?: boolean;
  /**
   * For a repeating timer, when it falls due first, in ms: kept from before
   * the timer was made. Taken when the timer is first set; a gated timer
   * that is not marked `catchUp` and cannot run then drops it.
   */
  due?: number;
  /** Told each moment a repeating timer is set to fall due at, in ms; `fired` when it was set again because it fired. */
  armed?: (due: number, fired: boolean) => void;
  /**
   * `due` is the moment, in ms, a repeating timer fired for; `late`, for one
   * that fired at once because a moment passed, that moment.
   */
  fire(due?: number, late?: number): void;
}

/** Runs a function on a later turn of the event loop. */
const later: (fn: () => void) => void =
  typeof globalThis.setImmediate === 'function' ? (fn) => void globalThis.setImmediate(fn) : (fn) => void globalThis.setTimeout(fn, 0);

/** The handle of a timer that fires on the next turn of the event loop, without the clock. */
class AtOnce {
  cancelled = false;
  private end!: () => void;
  /** Settles once the timer fired or was cancelled. */
  readonly done = new Promise<void>((resolve) => {
    this.end = resolve;
  });

  finish(): void {
    this.end();
  }
}

export interface TimersOptions {
  /** Told of the wait for each timer that fires on the next turn of the event loop, which settles once it fired or was cancelled. */
  track?: (done: Promise<void>) => void;
}

interface Entry {
  spec: TimerSpec;
  /** The clock's handle, or an `AtOnce` for a timer already due when it was set. */
  handle: unknown;
  scheduled: boolean;
  /** When a repeating timer falls due next, in ms, while one is set. */
  due?: number;
  /** For a repeating timer set at once for a moment that passed, that moment, in ms: what it fires for. */
  late?: number;
  /** Whether `due` is a moment given from outside that the next setting takes. */
  given: boolean;
  /** For a one-shot timer, its moment in ms: never sooner than the minimum interval after it was set, unless it was set while held. */
  at?: number;
  /** Whether the next setting waits at least the minimum interval (a moment moved to while running). */
  floor: boolean;
}

export class Timers {
  private readonly clock: Clock;
  private readonly minIntervalMs: number;
  private readonly entries = new Map<string, Entry>();
  private readonly track: ((done: Promise<void>) => void) | undefined;
  private disposed = false;
  /** While held, timers are kept but none is set, and a one-shot timer keeps a moment that passed. */
  private held = false;

  constructor(clock: Clock, minIntervalMs: number, options: TimersOptions = {}) {
    this.clock = clock;
    this.minIntervalMs = minIntervalMs;
    this.track = options.track;
  }

  /**
   * Holds every timer: none fires until `release`. A one-shot timer added
   * while held for a moment that passed fires at once when released,
   * instead of after the minimum interval.
   */
  hold(): void {
    this.held = true;
  }

  /** Sets every timer that was held. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    for (const e of this.entries.values()) if (!e.scheduled) this.schedule(e, false);
  }

  /** The shortest interval a repeating timer waits, in ms. */
  get minInterval(): number {
    return this.minIntervalMs;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  /** Adds a timer, replacing one with the same id. */
  add(spec: TimerSpec): void {
    if (this.disposed) return;
    this.remove(spec.id);
    const given = spec.every !== undefined && spec.due !== undefined && Number.isFinite(spec.due);
    const e: Entry = { spec, handle: undefined, scheduled: false, given, floor: false, ...(given ? { due: spec.due! } : {}) };
    if (spec.every === undefined) {
      const now = msFromIso(this.clock.now());
      const at = msFromIso(spec.at ?? this.clock.now());
      // Set by work that runs: never sooner than the minimum interval from now.
      e.at = this.held || !Number.isFinite(at) ? at : Math.max(at, now + this.minIntervalMs);
    }
    this.entries.set(spec.id, e);
    this.schedule(e, false);
  }

  /** When a repeating timer falls due next, in ms, while it is set. */
  dueOf(id: string): number | undefined {
    const e = this.entries.get(id);
    return e?.scheduled === true ? e.due : undefined;
  }

  /**
   * Sets a repeating timer to fall due at a moment, in ms, instead of the
   * one it was set to: at once when that moment passed, never more than
   * one interval away.
   */
  moveTo(id: string, due: number): void {
    const e = this.entries.get(id);
    if (e === undefined || e.spec.every === undefined || !Number.isFinite(due)) return;
    if (e.scheduled) this.cancel(e);
    e.scheduled = false;
    e.due = due;
    e.given = true;
    e.floor = true;
    this.schedule(e, false);
  }

  remove(id: string): void {
    const e = this.entries.get(id);
    if (e === undefined) return;
    if (e.scheduled) this.cancel(e);
    this.entries.delete(id);
  }

  /** Schedules suspended timers whose condition holds, and suspends gated timers whose condition does not. */
  resync(): void {
    for (const e of this.entries.values()) {
      if (e.spec.gated && !this.activeFor(e)) {
        if (e.scheduled) {
          this.cancel(e);
          e.scheduled = false;
        }
      } else if (!e.scheduled) {
        this.schedule(e, false);
      }
    }
  }

  private activeFor(e: Entry): boolean {
    if (e.spec.active === undefined) return false;
    try {
      return e.spec.active() === true;
    } catch {
      return false;
    }
  }

  /** Removes every timer whose id starts with `prefix`. */
  removeAll(prefix: string): void {
    for (const id of [...this.entries.keys()]) if (id.startsWith(prefix)) this.remove(id);
  }

  /** `after`, for a repeating timer set again because it fired, is the moment in ms it fired for. */
  private schedule(e: Entry, fired: boolean, after?: number): void {
    if (this.disposed) return;
    if (e.spec.gated && !this.activeFor(e)) {
      // A moment given from outside is the timer's only while it may run when first set, unless it catches up.
      if (e.spec.catchUp !== true && e.given) {
        e.given = false;
        delete e.due;
      }
      return;
    }
    if (this.held) return;
    const now = this.clock.now();
    let delay: number;
    if (e.spec.every !== undefined) {
      const interval = intervalMs(e.spec.every, now, this.minIntervalMs);
      const nowMs = msFromIso(now);
      if ((e.spec.catchUp === true || e.given) && e.due !== undefined && Number.isFinite(interval)) {
        // Resumed: once at once when it fell due meanwhile; otherwise at its due time, never more than an interval
        // away (the clock may have jumped back).
        delay = Math.min(Math.max(0, e.due - nowMs), interval);
        if (e.due <= nowMs) e.late = e.due;
        else delete e.late;
      } else {
        delay = interval;
        // Set again because it fired: one interval after the moment it fired for, not after the moment the clock
        // let it fire, so that a timer the event loop serves a little late keeps its pace instead of losing that
        // lateness at every firing. One served an interval late or more starts its interval again from now.
        if (fired && after !== undefined && Number.isFinite(after) && Number.isFinite(interval)) {
          const next = after + intervalMs(e.spec.every, isoFromMs(after), this.minIntervalMs);
          if (Number.isFinite(next) && next > nowMs && next - nowMs < interval) delay = next - nowMs;
        }
      }
      if (e.floor) delay = Math.max(delay, this.minIntervalMs);
      e.floor = false;
      e.given = false;
      e.due = nowMs + delay;
      if (Number.isFinite(e.due)) {
        try {
          e.spec.armed?.(e.due, fired);
        } catch {
          // Keeping the moment is the instance's concern; the timer runs either way.
        }
      }
    } else {
      delay = (e.at ?? Number.NaN) - msFromIso(now);
      if (!Number.isFinite(delay) || delay < 0) delay = 0;
    }
    if (!Number.isFinite(delay)) return;
    e.scheduled = true;
    if (delay > 0) {
      e.handle = this.clock.setTimer(() => this.fired(e), delay, e.spec.id);
      return;
    }
    // Already due: on the next turn of the event loop, whatever the clock.
    const handle = new AtOnce();
    e.handle = handle;
    later(() => {
      try {
        if (!handle.cancelled && e.handle === handle) this.fired(e);
      } finally {
        handle.finish();
      }
    });
    try {
      this.track?.(handle.done);
    } catch {
      // Waiting for the timer is the caller's concern; the timer runs either way.
    }
  }

  private cancel(e: Entry): void {
    const h = e.handle;
    if (h instanceof AtOnce) {
      h.cancelled = true;
      h.finish();
    } else this.clock.clearTimer(h);
  }

  private fired(e: Entry): void {
    e.scheduled = false;
    if (this.disposed || this.entries.get(e.spec.id) !== e) return;
    if (e.spec.gated && !this.activeFor(e)) return;
    const firedFor = e.due;
    const late = e.late;
    if (e.spec.every === undefined) this.entries.delete(e.spec.id);
    else {
      delete e.due;
      delete e.late;
      e.given = false;
      // A timer that fired at once for a moment that passed takes up its pace from now.
      this.schedule(e, true, late === undefined ? firedFor : undefined);
    }
    try {
      e.spec.fire(firedFor, late);
    } catch {
      // A timer callback only enqueues work; it never takes the timer system down.
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries.values()) if (e.scheduled) this.cancel(e);
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
