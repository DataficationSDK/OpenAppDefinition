/**
 * ISO 8601 calendar dates, UTC datetimes and durations, computed with integer
 * arithmetic on the proleptic Gregorian calendar. No host time zone or
 * locale is consulted.
 */

export const MS_PER_DAY = 86_400_000;

export interface Civil {
  y: number;
  m: number;
  d: number;
}

export type Temporal = { kind: 'date'; days: number } | { kind: 'datetime'; ms: number };

export interface Duration {
  years: number;
  months: number;
  days: number;
  /** Time part in milliseconds (hours, minutes and seconds). */
  timeMs: number;
  /** Time part in seconds, exact as written. */
  timeSeconds: number;
}

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

/** Days since 1970-01-01 for a civil date. */
export function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Civil date for a count of days since 1970-01-01. */
export function civilFromDays(days: number): Civil {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

/** ISO weekday, 1 = Monday through 7 = Sunday. */
export function weekday(days: number): number {
  return ((((days + 3) % 7) + 7) % 7) + 1;
}

const MIN_DAYS = daysFromCivil(0, 1, 1);
const MAX_DAYS = daysFromCivil(9999, 12, 31);

export function daysInRange(days: number): boolean {
  return Number.isFinite(days) && days >= MIN_DAYS && days <= MAX_DAYS;
}

export function msInRange(ms: number): boolean {
  return Number.isFinite(ms) && ms >= MIN_DAYS * MS_PER_DAY && ms < (MAX_DAYS + 1) * MS_PER_DAY;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function validCivil(y: number, m: number, d: number): boolean {
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

/** Parses `YYYY-MM-DD` into days since 1970-01-01. */
export function parseDate(s: string): number | undefined {
  const r = DATE_RE.exec(s);
  if (!r) return undefined;
  const y = Number(r[1]);
  const m = Number(r[2]);
  const d = Number(r[3]);
  if (!validCivil(y, m, d)) return undefined;
  return daysFromCivil(y, m, d);
}

/**
 * Parses `YYYY-MM-DDTHH:MM:SS[.fraction](Z|+HH:MM|-HH:MM)` into milliseconds
 * since 1970-01-01T00:00:00Z. Fractions beyond milliseconds are truncated.
 */
export function parseDateTime(s: string): number | undefined {
  const r = DATETIME_RE.exec(s);
  if (!r) return undefined;
  const y = Number(r[1]);
  const mo = Number(r[2]);
  const d = Number(r[3]);
  const h = Number(r[4]);
  const mi = Number(r[5]);
  const sec = Number(r[6]);
  if (!validCivil(y, mo, d) || h > 23 || mi > 59 || sec > 59) return undefined;
  const frac = r[7] ?? '';
  const ms = Number((frac + '000').slice(0, 3));
  let offsetMin = 0;
  const z = r[8] as string;
  if (z !== 'Z') {
    const oh = Number(z.slice(1, 3));
    const om = Number(z.slice(4, 6));
    if (oh > 23 || om > 59) return undefined;
    offsetMin = (oh * 60 + om) * (z[0] === '-' ? -1 : 1);
  }
  const total = daysFromCivil(y, mo, d) * MS_PER_DAY + ((h * 60 + mi - offsetMin) * 60 + sec) * 1000 + ms;
  return msInRange(total) ? total : undefined;
}

export function parseTemporal(s: string): Temporal | undefined {
  if (s.length === 10) {
    const days = parseDate(s);
    return days === undefined ? undefined : { kind: 'date', days };
  }
  const ms = parseDateTime(s);
  return ms === undefined ? undefined : { kind: 'datetime', ms };
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

export function formatDate(days: number): string {
  const c = civilFromDays(days);
  return `${pad(c.y, 4)}-${pad(c.m, 2)}-${pad(c.d, 2)}`;
}

/** Canonical UTC form: seconds always, milliseconds only when not zero. */
export function formatDateTime(ms: number): string {
  const days = Math.floor(ms / MS_PER_DAY);
  let rem = ms - days * MS_PER_DAY;
  const milli = rem % 1000;
  rem = (rem - milli) / 1000;
  const sec = rem % 60;
  rem = (rem - sec) / 60;
  const min = rem % 60;
  const hour = (rem - min) / 60;
  const frac = milli === 0 ? '' : `.${pad(milli, 3)}`;
  return `${formatDate(days)}T${pad(hour, 2)}:${pad(min, 2)}:${pad(sec, 2)}${frac}Z`;
}

const DURATION_RE =
  /^(-)?P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d{1,9}))?S)?)?$/;

/**
 * Parses an ISO 8601 duration such as `P1Y2M3DT4H5M6.5S`, `P2W` or `-PT30M`.
 * Only the seconds component may have a fraction.
 */
export function parseDuration(s: string): Duration | undefined {
  const r = DURATION_RE.exec(s);
  if (!r) return undefined;
  const hasDate = r[2] !== undefined || r[3] !== undefined || r[4] !== undefined || r[5] !== undefined;
  const hasTime = r[6] !== undefined || r[7] !== undefined || r[8] !== undefined;
  if (!hasDate && !hasTime) return undefined;
  if (s.includes('T') && !hasTime) return undefined;
  const sign = r[1] ? -1 : 1;
  const n = (x: string | undefined): number => (x === undefined ? 0 : Number(x));
  const frac = r[9] ?? '';
  const wholeSeconds = n(r[8]);
  const timeMs = ((n(r[6]) * 60 + n(r[7])) * 60 + wholeSeconds) * 1000 + Number((frac + '000').slice(0, 3));
  const timeSeconds = (n(r[6]) * 60 + n(r[7])) * 60 + Number(`${wholeSeconds}.${frac || '0'}`);
  const parts = {
    years: n(r[2]),
    months: n(r[3]),
    days: n(r[4]) * 7 + n(r[5]),
    timeMs,
    timeSeconds,
  };
  if (!Object.values(parts).every(Number.isFinite)) return undefined;
  return {
    years: sign * parts.years || 0,
    months: sign * parts.months || 0,
    days: sign * parts.days || 0,
    timeMs: sign * parts.timeMs || 0,
    timeSeconds: sign * parts.timeSeconds || 0,
  };
}

/** Adds calendar months, clamping the day to the end of the target month. */
export function addMonthsToDays(days: number, months: number): number | undefined {
  const c = civilFromDays(days);
  const index = c.y * 12 + (c.m - 1) + months;
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  if (y < 0 || y > 9999) return undefined;
  const d = Math.min(c.d, daysInMonth(y, m));
  return daysFromCivil(y, m, d);
}
