/**
 * Tells the host the page's height: after the first draw and on every real
 * change, at most once per animation frame, never for a change under one
 * pixel, never above the cap, and never in a loop.
 */
import type { Clock } from './bridge.ts';

/** The page's clock with the browser's animation frames. */
export interface ScreenClock extends Clock {
  requestFrame(fn: () => void): void;
}

/** The tallest the page makes the frame in the inline display mode. */
export const HEIGHT_CAP = 640;
/** Most heights sent within one second; further changes wait for the next second. */
export const MAX_HEIGHTS_PER_SECOND = 10;
/** A height going back and forth between two values more than this many times in a row, in quick turns, stops being sent. */
const SWINGS_TO_STOP = 2;
/** Turns closer together than this count as swings. */
const SWING_MS = 1000;

export interface HeightReporter {
  /** Starts sending: nothing is measured or sent before the page's first draw. */
  begin(): void;
  /** Measures on the next animation frame and sends the height if it really changed. */
  schedule(): void;
  /** Turns sending on (the inline display mode) or off (full screen). Turning it on sends the height again. */
  setEnabled(enabled: boolean): void;
  /** Sets the cap. */
  setCap(cap: number): void;
  /** The cap in use. */
  readonly cap: number;
  /** Stops for good. */
  stop(): void;
}

export interface HeightOptions {
  clock: ScreenClock;
  /** The page's height as laid out, in pixels. */
  measure(): number;
  /** Sends the height; false when it could not be sent. */
  send(height: number): boolean;
}

/**
 * The tallest the page asks the frame to be while the host draws a dialog
 * over the app, so that the dialog can be shown whole (`frame-room.ts`).
 */
export const ROOM_HEIGHT_CAP = 1600;

/** The cap for a host's container: `most` (640 px by default), or the host's maximum or fixed height when that is less. */
export function capFor(dims: { maxHeight?: number; height?: number } | undefined, most: number = HEIGHT_CAP): number {
  let cap = most;
  for (const v of [dims?.maxHeight, dims?.height]) if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < cap) cap = v;
  return Math.floor(cap);
}

export function heightReporter(options: HeightOptions): HeightReporter {
  const { clock, measure, send } = options;
  let cap = HEIGHT_CAP;
  let enabled = true;
  let stopped = false;
  let begun = false;
  let scheduled = false;
  let last: number | undefined;
  let lastRaw: number | undefined;
  let lastAt = -Infinity;
  const history: number[] = [];
  let swings = 0;
  let windowStart = -Infinity;
  let inWindow = 0;
  let waitTimer: unknown;

  function flush(): void {
    if (stopped || !enabled) return;
    const raw = measure();
    if (!Number.isFinite(raw) || raw < 0) return;
    if (lastRaw !== undefined && Math.abs(raw - lastRaw) < 1) return;
    const h = Math.min(Math.ceil(raw), cap);
    if (h === last) return;
    const now = clock.now();
    // A height that goes back to the one before the last, again and again in quick turns, is a loop between the page and the
    // host: stop it. A change that comes after a quiet second is sent again.
    const before = history[history.length - 2];
    if (before !== undefined && before === h && now - lastAt < SWING_MS) {
      swings += 1;
      if (swings > SWINGS_TO_STOP) return;
    } else swings = 0;
    if (now - windowStart >= 1000) {
      windowStart = now;
      inWindow = 0;
    }
    if (inWindow >= MAX_HEIGHTS_PER_SECOND) {
      if (waitTimer === undefined) {
        waitTimer = clock.setTimeout(() => {
          waitTimer = undefined;
          schedule();
        }, windowStart + 1000 - now);
      }
      return;
    }
    if (!send(h)) return;
    inWindow += 1;
    last = h;
    lastRaw = raw;
    lastAt = now;
    history.push(h);
    if (history.length > 4) history.shift();
  }

  function schedule(): void {
    if (stopped || !begun || !enabled || scheduled) return;
    scheduled = true;
    clock.requestFrame(() => {
      scheduled = false;
      flush();
    });
  }

  return {
    begin() {
      begun = true;
      schedule();
    },
    schedule,
    setEnabled(on) {
      if (on === enabled) return;
      enabled = on;
      if (on) {
        last = undefined;
        lastRaw = undefined;
        history.length = 0;
        swings = 0;
        schedule();
      }
    },
    setCap(c) {
      if (c === cap) return;
      cap = c;
      lastRaw = undefined;
      schedule();
    },
    get cap() {
      return cap;
    },
    stop() {
      stopped = true;
      if (waitTimer !== undefined) clock.clearTimeout(waitTimer);
    },
  };
}
