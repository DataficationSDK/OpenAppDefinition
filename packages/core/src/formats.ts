/**
 * Recognizers for the string formats used by type shorthands and by the
 * `format` keyword: calendar dates, datetimes, durations and absolute URIs.
 * Date, datetime and duration grammars follow the expression chapter.
 */

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const DURATION = /^-?P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,9})?)S)?)?$/;

function validCalendar(y: string, m: string, d: string): boolean {
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** `YYYY-MM-DD`, a real calendar day. */
export function isDate(value: string): boolean {
  const m = DATE.exec(value);
  return m !== null && validCalendar(m[1]!, m[2]!, m[3]!);
}

/** `YYYY-MM-DDTHH:MM:SS[.f]` followed by `Z` or `+HH:MM` / `-HH:MM`. */
export function isDateTime(value: string): boolean {
  if (value.length > 64) return false;
  const m = DATETIME.exec(value);
  if (m === null || !validCalendar(m[1]!, m[2]!, m[3]!)) return false;
  if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59) return false;
  if (m[7] !== undefined && (Number(m[8]) > 23 || Number(m[9]) > 59)) return false;
  return true;
}

export interface DurationParts {
  negative: boolean;
  years: number;
  months: number;
  weeks: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

/** Parses `[-]P[nY][nM][nW][nD][T[nH][nM][nS]]`, or undefined when malformed. */
export function parseDuration(value: string): DurationParts | undefined {
  if (value.length > 128) return undefined;
  const m = DURATION.exec(value);
  if (m === null) return undefined;
  const hasDate = m[1] !== undefined || m[2] !== undefined || m[3] !== undefined || m[4] !== undefined;
  const tIndex = value.indexOf('T');
  const hasTime = m[5] !== undefined || m[6] !== undefined || m[7] !== undefined;
  if (tIndex >= 0 && !hasTime) return undefined;
  if (!hasDate && !hasTime) return undefined;
  const n = (s: string | undefined): number => (s === undefined ? 0 : Number(s));
  return {
    negative: value.startsWith('-'),
    years: n(m[1]),
    months: n(m[2]),
    weeks: n(m[3]),
    days: n(m[4]),
    hours: n(m[5]),
    minutes: n(m[6]),
    seconds: n(m[7]),
  };
}

export function isDuration(value: string): boolean {
  return parseDuration(value) !== undefined;
}

/**
 * An approximate length in seconds, counting a year as 365 days and a month
 * as 30 days. Used only to compare durations and to spot zero-length ones.
 */
export function approximateSeconds(d: DurationParts): number {
  const s =
    d.years * 365 * 86400 +
    d.months * 30 * 86400 +
    d.weeks * 7 * 86400 +
    d.days * 86400 +
    d.hours * 3600 +
    d.minutes * 60 +
    d.seconds;
  return d.negative ? -s : s;
}

const URI = /^[A-Za-z][A-Za-z0-9+.-]*:[^\s]+$/;

/** An absolute URI with a scheme and no whitespace. */
export function isUri(value: string): boolean {
  return URI.test(value);
}

/**
 * The origin (`scheme://host[:port]`, lowercased scheme and host) of an
 * absolute http or https URL, or undefined when the text is not one.
 */
export function originOf(value: string): string | undefined {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#\s]*)/.exec(value);
  if (m === null) return undefined;
  const scheme = m[1]!.toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return undefined;
  let authority = m[2]!;
  const at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);
  if (authority === '') return undefined;
  let host = authority.toLowerCase();
  const defaultPort = scheme === 'https' ? ':443' : ':80';
  if (host.endsWith(defaultPort)) host = host.slice(0, -defaultPort.length);
  return `${scheme}://${host}`;
}
