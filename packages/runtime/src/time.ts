/**
 * Datetime and duration arithmetic. Calendar rules are taken from the
 * expression package so that timers, grants and expressions agree on every
 * date.
 */
import { evaluate } from '@openappdefinition/expr';

/** The canonical UTC form (`YYYY-MM-DDTHH:MM:SSZ`, with `.mmm` when non-zero) of an instant in ms. */
export function isoFromMs(ms: number): string {
  const iso = new Date(ms).toISOString();
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso;
}

/** Milliseconds since the epoch of a datetime, or NaN when it is not one. */
export function msFromIso(iso: string): number {
  try {
    const seconds = evaluate('durationBetween(a, b)', { a: '1970-01-01T00:00:00Z', b: iso });
    return typeof seconds === 'number' ? Math.round(seconds * 1000) : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/** `datetime` plus an ISO 8601 duration, calendar-aware, or undefined when out of range or malformed. */
export function addDuration(datetime: string, duration: string): string | undefined {
  try {
    const out = evaluate('addDuration(t, d)', { t: datetime, d: duration });
    return typeof out === 'string' ? out : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The length of a duration in ms when added at `from`: calendar months and
 * years count from that instant. NaN when the duration is malformed.
 */
export function durationMs(duration: string, from: string): number {
  const end = addDuration(from, duration);
  if (end === undefined) return Number.NaN;
  return msFromIso(end) - msFromIso(from);
}

/** The calendar date of an instant in an IANA time zone, falling back to UTC. */
export function dateIn(iso: string, timeZone: string | undefined): string {
  const ms = msFromIso(iso);
  if (!Number.isFinite(ms)) return iso.slice(0, 10);
  if (timeZone !== undefined && timeZone !== 'UTC') {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
      const get = (t: string): string | undefined => parts.find((p) => p.type === t)?.value;
      const y = get('year');
      const m = get('month');
      const d = get('day');
      if (y !== undefined && m !== undefined && d !== undefined) return `${y.padStart(4, '0')}-${m}-${d}`;
    } catch {
      // An unknown time zone falls back to UTC.
    }
  }
  return new Date(ms).toISOString().slice(0, 10);
}
