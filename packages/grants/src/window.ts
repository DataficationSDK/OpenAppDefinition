/**
 * The uses of one grant inside its rate window, in bounded memory.
 *
 * A use counts while `addDuration(usedAt, per)` is later than now. For a
 * count of at most `MAX_ENTRIES` every use is kept, oldest first. For a
 * larger count, uses are kept per slice of time, and a slice counts every
 * use in it until its end plus `per`: each use counts for at least as long
 * as it should, so the approximation can only refuse more, never allow
 * more than `count` uses in any window.
 *
 * Expired entries leave from the front. When the clock goes back, a newer
 * entry may expire before an older one still at the front; it then counts
 * until the older one leaves, which again errs on the side of refusing.
 * Every operation that counts or checks a use is amortized constant time.
 */

import { addDuration, canonicalDateTime, parseDuration, toMs } from './time.ts';

/** Most entries one window keeps. */
export const MAX_ENTRIES = 10_000;

/** Slices across the shortest length of the window, for a count above `MAX_ENTRIES`. */
const SLICES = 9_000;
const DAY_MS = 86_400_000;

interface Entry {
  /** The use time, or the end of the slice, as a canonical datetime. */
  at: string;
  /** Slice number; unused for exact entries. */
  slice: number;
  /** When the entry stops counting, in ms; `Infinity` when out of range. */
  until: number;
  n: number;
}

export class RateWindow {
  readonly per: string;
  readonly count: number;
  private readonly exact: boolean;
  private readonly sliceMs: number;
  private entries: Entry[] = [];
  private head = 0;
  private total = 0;

  constructor(per: string, count: number) {
    this.per = per;
    this.count = count;
    this.exact = count <= MAX_ENTRIES;
    const d = parseDuration(per);
    const shortest = d === undefined ? 1 : d.months * 28 * DAY_MS + d.fixedMs;
    this.sliceMs = Math.max(1, Math.floor(shortest / SLICES));
  }

  private untilOf(at: string): number {
    const end = addDuration(at, this.per);
    return end === undefined ? Infinity : toMs(end);
  }

  private drop(nowMs: number): void {
    while (this.head < this.entries.length && (this.entries[this.head] as Entry).until <= nowMs) {
      this.total -= (this.entries[this.head] as Entry).n;
      this.head++;
    }
    if (this.head > 1024 && this.head * 2 > this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
  }

  /** Uses that count at `nowMs` (never fewer than the true number). */
  inWindow(nowMs: number): number {
    this.drop(nowMs);
    return this.total;
  }

  /** Whether the window holds no entries. */
  get empty(): boolean {
    return this.head >= this.entries.length;
  }

  /** Counts `n` uses at `at`. */
  add(at: string, nowMs: number, n = 1): void {
    this.drop(nowMs);
    if (this.exact) {
      const room = Math.max(0, MAX_ENTRIES - (this.entries.length - this.head));
      const k = Math.min(n, room);
      const until = this.untilOf(at);
      for (let i = 0; i < k; i++) this.entries.push({ at, slice: 0, until, n: 1 });
      this.total += k;
      return;
    }
    const ms = toMs(at);
    const slice = Math.floor(ms / this.sliceMs);
    const last = this.entries[this.entries.length - 1];
    if (last !== undefined && this.head < this.entries.length && slice <= last.slice) {
      // The same slice, or a time before the last slice when the clock went back: count it with the later slice.
      last.n += n;
      this.total += n;
      return;
    }
    const endIso = canonicalDateTime(new Date((slice + 1) * this.sliceMs).toISOString()) ?? at;
    this.entries.push({ at: endIso, slice, until: this.untilOf(endIso), n });
    this.total += n;
  }

  /** The index of the first entry that still counts at `nowMs`; changes nothing. */
  private firstLive(nowMs: number): number {
    let i = this.head;
    while (i < this.entries.length && (this.entries[i] as Entry).until <= nowMs) i++;
    return i;
  }

  /**
   * The earliest moment, in ms and never before `nowMs`, at which fewer
   * than `count` uses count, if no use is added before it: `nowMs` when
   * fewer count already, `Infinity` when a use never stops counting.
   * Entries leave from the front, so an entry leaves when it and every
   * entry before it have stopped counting, exactly as `inWindow` sees it.
   * Changes nothing, and its work is at most the entries that must leave.
   */
  freeAt(nowMs: number): number {
    let i = this.head;
    let total = this.total;
    while (i < this.entries.length && (this.entries[i] as Entry).until <= nowMs) {
      total -= (this.entries[i] as Entry).n;
      i++;
    }
    let at = nowMs;
    while (total >= this.count && i < this.entries.length) {
      const e = this.entries[i] as Entry;
      if (e.until > at) at = e.until;
      total -= e.n;
      i++;
    }
    return total >= this.count ? Infinity : at;
  }

  /** The entries that still count at `nowMs`, oldest first, as `[datetime, uses]`; changes nothing. */
  private live(nowMs: number): [string, number][] {
    return this.entries.slice(this.firstLive(nowMs)).map((e) => [e.at, e.n]);
  }

  /** The entries that still count, oldest first, as `[datetime, uses]`. */
  dump(nowMs: number): [string, number][] {
    this.drop(nowMs);
    return this.live(nowMs);
  }

  /**
   * Takes over the uses another window still counts, as if they had been
   * made under this one, without changing the other window. When there
   * are more than this window keeps exactly, the latest are kept, which are
   * the last to leave.
   */
  absorb(other: RateWindow, nowMs: number): void {
    const list = other.live(nowMs);
    if (this.exact) {
      let keep = Math.min(this.count, MAX_ENTRIES);
      const picked: [string, number][] = [];
      for (let i = list.length - 1; i >= 0 && keep > 0; i--) {
        const [at, n] = list[i] as [string, number];
        const k = Math.min(n, keep);
        picked.push([at, k]);
        keep -= k;
      }
      for (let i = picked.length - 1; i >= 0; i--) this.add((picked[i] as [string, number])[0], nowMs, (picked[i] as [string, number])[1]);
      return;
    }
    for (const [at, n] of list) this.add(at, nowMs, n);
  }
}
