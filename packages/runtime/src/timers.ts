/**
 * Timers for `every` rules, flow `after` transitions, sourced entries'
 * `refresh.every` and the environment refresh. A gated timer runs only while
 * its own condition holds (core section 6.4.4 says whose activity counts for
 * each: a session being active, any session of a person, the app, or a
 * `background` grant). A gated timer that falls due while its condition does
 * not hold is suspended; when it holds again, a repeating timer restarts its
 * interval and a one-shot timer that is past due fires once.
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
  fire(): void;
}

interface Entry {
  spec: TimerSpec;
  handle: unknown;
  scheduled: boolean;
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
    const e: Entry = { spec, handle: undefined, scheduled: false };
    this.entries.set(spec.id, e);
    this.schedule(e);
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
        this.schedule(e);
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

  private schedule(e: Entry): void {
    if (this.disposed) return;
    if (e.spec.gated && !this.activeFor(e)) return;
    const now = this.clock.now();
    let delay: number;
    if (e.spec.every !== undefined) {
      delay = intervalMs(e.spec.every, now, this.minIntervalMs);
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
    if (e.spec.every === undefined) this.entries.delete(e.spec.id);
    else this.schedule(e);
    try {
      e.spec.fire();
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
