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
 * moment, never more than one interval away.
 */
import type { Clock } from './clock.ts';
import { intervalMs } from './compile.ts';
import { msFromIso } from './time.ts';

export interface TimerSpec {
  id: string;
  /** Repeat at an ISO 8601 interval. */
  every?: string;
  /** Fire once at a datetime. */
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
  /** `due` is the moment, in ms, a repeating timer fired for. */
  fire(due?: number): void;
}

interface Entry {
  spec: TimerSpec;
  handle: unknown;
  scheduled: boolean;
  /** When a repeating timer falls due next, in ms, while one is set. */
  due?: number;
  /** Whether `due` is a moment given from outside that the next setting takes. */
  given: boolean;
}

export class Timers {
  private readonly clock: Clock;
  private readonly minIntervalMs: number;
  private readonly entries = new Map<string, Entry>();
  private disposed = false;

  constructor(clock: Clock, minIntervalMs: number) {
    this.clock = clock;
    this.minIntervalMs = minIntervalMs;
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
    const e: Entry = { spec, handle: undefined, scheduled: false, given, ...(given ? { due: spec.due! } : {}) };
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
    if (e.scheduled) this.clock.clearTimer(e.handle);
    e.scheduled = false;
    e.due = due;
    e.given = true;
    this.schedule(e, false);
  }

  remove(id: string): void {
    const e = this.entries.get(id);
    if (e === undefined) return;
    if (e.scheduled) this.clock.clearTimer(e.handle);
    this.entries.delete(id);
  }

  /** Schedules suspended timers whose condition holds, and suspends gated timers whose condition does not. */
  resync(): void {
    for (const e of this.entries.values()) {
      if (e.spec.gated && !this.activeFor(e)) {
        if (e.scheduled) {
          this.clock.clearTimer(e.handle);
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

  private schedule(e: Entry, fired: boolean): void {
    if (this.disposed) return;
    if (e.spec.gated && !this.activeFor(e)) {
      // A moment given from outside is the timer's only while it may run when first set, unless it catches up.
      if (e.spec.catchUp !== true && e.given) {
        e.given = false;
        delete e.due;
      }
      return;
    }
    const now = this.clock.now();
    let delay: number;
    if (e.spec.every !== undefined) {
      const interval = intervalMs(e.spec.every, now, this.minIntervalMs);
      const nowMs = msFromIso(now);
      if ((e.spec.catchUp === true || e.given) && e.due !== undefined && Number.isFinite(interval)) {
        // Resumed: once at once when it fell due meanwhile; otherwise at its due time, never more than an interval
        // away (the clock may have jumped back).
        delay = Math.min(Math.max(0, e.due - nowMs), interval);
      } else {
        delay = interval;
      }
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
      delay = msFromIso(e.spec.at ?? now) - msFromIso(now);
      if (!Number.isFinite(delay) || delay < 0) delay = 0;
    }
    if (!Number.isFinite(delay)) return;
    e.scheduled = true;
    e.handle = this.clock.setTimer(() => this.fired(e), delay);
  }

  private fired(e: Entry): void {
    e.scheduled = false;
    if (this.disposed || this.entries.get(e.spec.id) !== e) return;
    if (e.spec.gated && !this.activeFor(e)) return;
    const firedFor = e.due;
    if (e.spec.every === undefined) this.entries.delete(e.spec.id);
    else {
      delete e.due;
      e.given = false;
      this.schedule(e, true);
    }
    try {
      e.spec.fire(firedFor);
    } catch {
      // A timer callback only enqueues work; it never takes the timer system down.
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries.values()) if (e.scheduled) this.clock.clearTimer(e.handle);
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
