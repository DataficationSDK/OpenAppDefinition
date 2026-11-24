/**
 * Time sources. Everything in the runtime that depends on time goes through
 * a `Clock`, so a host can run on real time and tests can run on a manual
 * clock that only moves when told to.
 */
import { isoFromMs, msFromIso } from './time.ts';

export interface Clock {
  /** The current instant as a UTC datetime (`YYYY-MM-DDTHH:MM:SS[.mmm]Z`). */
  now(): string;
  /**
   * Calls `fn` once after `delayMs`. Returns a handle for `clearTimer`.
   * `purpose`, when given, is a short text that says what the timer is for:
   * the runtime's timers pass their id (`instance:env` and
   * `session:<id>:env` for the refresh of `env`, and the id of every rule,
   * flow and read timer). A clock may tell timers apart by it; it never
   * changes when or whether a timer fires, and a clock may ignore it.
   */
  setTimer(fn: () => void, delayMs: number, purpose?: string): unknown;
  clearTimer(handle: unknown): void;
}

/** Real time, through the platform's `Date` and `setTimeout`. Works in browsers and Node. */
export class SystemClock implements Clock {
  now(): string {
    return isoFromMs(Date.now());
  }

  setTimer(fn: () => void, delayMs: number): unknown {
    const g = globalThis as unknown as { setTimeout(f: () => void, ms: number): unknown };
    return g.setTimeout(fn, Math.max(0, Math.min(delayMs, 2_147_483_647)));
  }

  clearTimer(handle: unknown): void {
    const g = globalThis as unknown as { clearTimeout(h: unknown): void };
    g.clearTimeout(handle);
  }
}

interface ManualTimer {
  id: number;
  due: number;
  fn: () => void;
}

/**
 * A clock that moves only when `advance` or `set` is called. Due timers fire
 * in order of due time, then of creation, with the clock reading each
 * timer's due time while it fires. Timers created while advancing fire in
 * the same call when they fall due within it.
 */
export class ManualClock implements Clock {
  private ms: number;
  private nextId = 1;
  private timers = new Map<number, ManualTimer>();

  constructor(start: string | number = '2026-01-01T00:00:00Z') {
    const ms = typeof start === 'number' ? start : msFromIso(start);
    if (!Number.isFinite(ms)) throw new TypeError('ManualClock needs a valid start datetime');
    this.ms = ms;
  }

  now(): string {
    return isoFromMs(this.ms);
  }

  /** The current instant in ms since the epoch. */
  get time(): number {
    return this.ms;
  }

  setTimer(fn: () => void, delayMs: number): unknown {
    const id = this.nextId++;
    const delay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
    this.timers.set(id, { id, due: this.ms + delay, fn });
    return id;
  }

  clearTimer(handle: unknown): void {
    if (typeof handle === 'number') this.timers.delete(handle);
  }

  /** Number of timers waiting to fire. */
  get pending(): number {
    return this.timers.size;
  }

  /** Due time of the earliest waiting timer, in ms, or undefined. */
  nextDue(): number | undefined {
    let best: number | undefined;
    for (const t of this.timers.values()) if (best === undefined || t.due < best) best = t.due;
    return best;
  }

  /** Moves time forward by `ms`, firing every timer that falls due on the way. */
  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError('advance needs a non-negative number of ms');
    const target = this.ms + ms;
    for (;;) {
      let next: ManualTimer | undefined;
      for (const t of this.timers.values()) {
        if (t.due > target) continue;
        if (next === undefined || t.due < next.due || (t.due === next.due && t.id < next.id)) next = t;
      }
      if (next === undefined) break;
      this.timers.delete(next.id);
      if (next.due > this.ms) this.ms = next.due;
      next.fn();
    }
    this.ms = target;
  }

  /** Moves time to an instant, which must not be earlier than now. */
  set(iso: string): void {
    const ms = msFromIso(iso);
    if (!Number.isFinite(ms) || ms < this.ms) throw new RangeError('set needs a datetime no earlier than now');
    this.advance(ms - this.ms);
  }
}

/** Races a promise against a clock timer. */
export function withTimeout<T>(clock: Clock, ms: number, work: Promise<T>, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const handle = clock.setTimer(() => {
      if (done) return;
      done = true;
      reject(onTimeout());
    }, ms);
    work.then(
      (v) => {
        if (done) return;
        done = true;
        clock.clearTimer(handle);
        resolve(v);
      },
      (e) => {
        if (done) return;
        done = true;
        clock.clearTimer(handle);
        reject(e);
      },
    );
  });
}
