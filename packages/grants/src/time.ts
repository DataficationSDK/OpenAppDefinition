/**
 * Datetimes and durations. Calendar arithmetic is delegated to the
 * expression package so that grants and expressions agree on every date.
 */

import { evaluate } from '@openappdefinition/expr';

const EPOCH = '1970-01-01T00:00:00Z';
const DAY_MS = 86_400_000;

/**
 * The canonical UTC form of an ISO 8601 datetime (`YYYY-MM-DDTHH:MM:SS[.mmm]Z`),
 * or `undefined` when `s` is not a datetime. Calendar dates are not datetimes.
 */
export function canonicalDateTime(s: unknown): string | undefined {
  if (typeof s !== 'string' || s.length > 64) return undefined;
  try {
    const out = evaluate('addDuration(t, d)', { t: s, d: 'PT0S' });
    return typeof out === 'string' ? out : undefined;
  } catch {
    return undefined;
  }
}

const msCache = new Map<string, number>();

/** Milliseconds since 1970-01-01T00:00:00Z of a canonical datetime. */
export function toMs(canonical: string): number {
  const hit = msCache.get(canonical);
  if (hit !== undefined) return hit;
  const seconds = evaluate('durationBetween(a, b)', { a: EPOCH, b: canonical });
  if (typeof seconds !== 'number') throw new TypeError(`not a datetime: ${canonical}`);
  const ms = Math.round(seconds * 1000);
  if (msCache.size >= 4096) msCache.clear();
  msCache.set(canonical, ms);
  return ms;
}

/** `datetime` plus `duration`, calendar-aware, or `undefined` when the result is out of range. */
export function addDuration(datetime: string, duration: string): string | undefined {
  try {
    const out = evaluate('addDuration(t, d)', { t: datetime, d: duration });
    return typeof out === 'string' ? out : undefined;
  } catch {
    return undefined;
  }
}

/** A duration split into calendar months and a fixed number of milliseconds. */
export interface ParsedDuration {
  months: number;
  fixedMs: number;
}

/** As in the definition schema: unsigned, at least one component, only seconds fractional. */
const DURATION_RE = /^P(?!$)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d{1,9}))?S)?)?$/;

export function parseDuration(s: unknown): ParsedDuration | undefined {
  if (typeof s !== 'string' || s.length > 64) return undefined;
  const r = DURATION_RE.exec(s);
  if (!r) return undefined;
  const n = (x: string | undefined): number => (x === undefined ? 0 : Number(x));
  const months = n(r[1]) * 12 + n(r[2]);
  const days = n(r[3]) * 7 + n(r[4]);
  const seconds = (n(r[5]) * 60 + n(r[6])) * 60 + n(r[7]);
  const fraction = Number(((r[8] ?? '') + '000').slice(0, 3));
  const fixedMs = days * DAY_MS + seconds * 1000 + fraction;
  if (!Number.isSafeInteger(months) || !Number.isSafeInteger(fixedMs)) return undefined;
  return { months, fixedMs };
}

export function isPositiveDuration(d: ParsedDuration): boolean {
  return d.months > 0 || d.fixedMs > 0;
}

/**
 * True when `a` is no longer than `b` from every starting instant. Two
 * sufficient tests are used, so the answer is never wrongly `true`:
 *
 * - `a` has no more calendar months and no more fixed time than `b`
 *   (adding months is monotonic, then fixed time is added); or
 * - the longest `a` can be (31 days per month) is no more than the
 *   shortest `b` can be (28 days per month).
 */
export function durationNoLonger(a: string, b: string): boolean {
  const x = parseDuration(a);
  const y = parseDuration(b);
  if (x === undefined || y === undefined) return false;
  if (x.months <= y.months && x.fixedMs <= y.fixedMs) return true;
  return x.fixedMs + x.months * 31 * DAY_MS <= y.fixedMs + y.months * 28 * DAY_MS;
}
