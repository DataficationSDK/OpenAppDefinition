/**
 * Formatting for people: `formatNumber`, `formatDate`, `relativeTime` and
 * `plural`, built on the host's `Intl` locale data.
 *
 * What "Formatting for people" in expressions.md fixes is computed here, not
 * left to `Intl`: numbers are rounded half away from zero on their shortest
 * decimal form (percentages are scaled by moving the decimal point), and the
 * rounded decimal text is handed to `Intl` with exactly the fraction digits
 * to show, so `Intl` only chooses digit shapes, separators and symbols. Dates
 * use the Gregorian calendar whatever the locale prefers.
 */

import { MS_PER_DAY, civilFromDays } from './dates.ts';
import { wallTime } from './zones.ts';

/** The locale used when `env.locale` is not a well-formed language tag. */
export const FALLBACK_LOCALE = 'en-US';

const MAX_TAG_LENGTH = 100;

/** A usable locale for a BCP 47 tag: the canonical tag, or the fallback for a malformed one. */
export function localeFor(tag: string): string {
  if (tag.length === 0 || tag.length > MAX_TAG_LENGTH) return FALLBACK_LOCALE;
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    return canonical ?? FALLBACK_LOCALE;
  } catch {
    return FALLBACK_LOCALE;
  }
}

const cache = new Map<string, unknown>();
const CACHE_LIMIT = 128;

function cached<T>(key: string, make: () => T): T {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit as T;
  }
  const v = make();
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, v);
  return v;
}

/** Builds an `Intl` object, falling back to the default locale if the host refuses the tag. */
function withLocale<T>(locale: string, make: (l: string) => T): T {
  try {
    return make(locale);
  } catch (e) {
    if (e instanceof RangeError && locale !== FALLBACK_LOCALE) return make(FALLBACK_LOCALE);
    throw e;
  }
}

// Exact decimal arithmetic on the shortest round-trip form of a number.

/** A decimal `sign * digits * 10^exp`, with `digits` a non-negative integer. */
interface Decimal {
  neg: boolean;
  digits: bigint;
  exp: number;
}

function shortestDecimal(n: number): Decimal {
  if (n === 0) return { neg: false, digits: 0n, exp: 0 };
  const [mant = '0', e = '0'] = Math.abs(n).toExponential().split('e');
  const ds = mant.replace('.', '');
  return { neg: n < 0, digits: BigInt(ds), exp: Number(e) - (ds.length - 1) };
}

/** Rounds to `fraction` digits after the point, ties away from zero. */
function roundTo(d: Decimal, fraction: number): Decimal {
  if (d.exp >= -fraction) return d;
  const drop = -fraction - d.exp;
  const text = d.digits.toString();
  if (drop > text.length) return { neg: false, digits: 0n, exp: -fraction };
  const unit = 10n ** BigInt(drop);
  let kept = d.digits / unit;
  const rest = d.digits % unit;
  if (rest * 2n >= unit) kept += 1n;
  return { neg: d.neg && kept !== 0n, digits: kept, exp: -fraction };
}

/** Plain decimal text with exactly `fraction` digits after the point (no exponent). */
function plainText(d: Decimal, fraction: number): string {
  let digits = d.digits;
  if (d.exp > -fraction) digits *= 10n ** BigInt(d.exp + fraction);
  else if (d.exp < -fraction) digits /= 10n ** BigInt(-fraction - d.exp);
  let text = digits.toString();
  if (fraction > 0) {
    text = text.padStart(fraction + 1, '0');
    text = `${text.slice(0, text.length - fraction)}.${text.slice(text.length - fraction)}`;
  }
  return d.neg && digits !== 0n ? `-${text}` : text;
}

/** Number of fraction digits left after dropping trailing zeros. */
function significantFraction(d: Decimal, max: number): number {
  if (d.digits === 0n) return 0;
  let digits = d.digits;
  let exp = d.exp;
  while (exp < 0 && digits % 10n === 0n) {
    digits /= 10n;
    exp++;
  }
  return Math.min(max, Math.max(0, -exp));
}

export type NumberStyle = 'decimal' | 'percent' | 'currency' | 'compact';

export interface NumberRequest {
  locale: string;
  style: NumberStyle;
  /** Fraction digits; `undefined` for the style's default. */
  digits: number | undefined;
  /** The currency code, or `null` when none is known (currency style only). */
  currency: string | null;
}

type NumberFormatOptionsWithStrings = Intl.NumberFormatOptions & { roundingMode?: string; signDisplay?: string };

function numberFormat(locale: string, options: NumberFormatOptionsWithStrings): Intl.NumberFormat {
  return cached(`n${JSON.stringify([locale, options])}`, () =>
    withLocale(locale, (l) => new Intl.NumberFormat(l, options as Intl.NumberFormatOptions)),
  );
}

function formatDecimalText(format: Intl.NumberFormat, text: string): string {
  return (format.format as (v: string) => string)(text);
}

/** Minor unit of a currency by the host's data; 2 for a code the host does not know. */
function currencyDigits(locale: string, currency: string): number {
  const f = numberFormat(locale, { style: 'currency', currency });
  return f.resolvedOptions().maximumFractionDigits ?? 2;
}

export function formatNumberText(n: number, r: NumberRequest): string {
  let d = shortestDecimal(n);
  const base: NumberFormatOptionsWithStrings = { useGrouping: true, notation: 'standard', signDisplay: 'auto' };
  switch (r.style) {
    case 'decimal': {
      if (r.digits !== undefined) {
        d = roundTo(d, r.digits);
        const f = numberFormat(r.locale, { ...base, style: 'decimal', minimumFractionDigits: r.digits, maximumFractionDigits: r.digits });
        return formatDecimalText(f, plainText(d, r.digits));
      }
      d = roundTo(d, 3);
      const shown = significantFraction(d, 3);
      const f = numberFormat(r.locale, { ...base, style: 'decimal', minimumFractionDigits: shown, maximumFractionDigits: shown });
      return formatDecimalText(f, plainText(d, shown));
    }
    case 'percent': {
      const digits = r.digits ?? 0;
      // Scale by moving the decimal point, round, then give Intl the value it multiplies back by 100.
      const scaled = roundTo({ ...d, exp: d.exp + 2 }, digits);
      const f = numberFormat(r.locale, { ...base, style: 'percent', minimumFractionDigits: digits, maximumFractionDigits: digits });
      return formatDecimalText(f, plainText({ ...scaled, exp: scaled.exp - 2 }, digits + 2));
    }
    case 'currency': {
      if (r.currency === null) {
        const digits = r.digits ?? 2;
        d = roundTo(d, digits);
        const f = numberFormat(r.locale, { ...base, style: 'decimal', minimumFractionDigits: digits, maximumFractionDigits: digits });
        return formatDecimalText(f, plainText(d, digits));
      }
      const digits = r.digits ?? currencyDigits(r.locale, r.currency);
      d = roundTo(d, digits);
      const f = numberFormat(r.locale, {
        ...base,
        style: 'currency',
        currency: r.currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
      return formatDecimalText(f, plainText(d, digits));
    }
    case 'compact': {
      const digits = r.digits ?? 1;
      // The locale chooses the scale; Intl rounds the scaled value half away
      // from zero, on the exact decimal text it is given.
      const f = numberFormat(r.locale, {
        style: 'decimal',
        notation: 'compact',
        compactDisplay: 'short',
        minimumFractionDigits: 0,
        maximumFractionDigits: digits,
        roundingMode: 'halfExpand',
        signDisplay: 'negative',
        useGrouping: true,
      });
      return formatDecimalText(f, plainText(d, Math.max(0, -d.exp)));
    }
  }
}

// Dates

export type DateStyle = 'short' | 'medium' | 'long' | 'time';

function dateTimeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return cached(`d${JSON.stringify([locale, options])}`, () => withLocale(locale, (l) => new Intl.DateTimeFormat(l, options)));
}

/**
 * Formats a calendar date (`zone` undefined: shown as it is) or an instant in
 * `zone`. `ms` is milliseconds since 1970-01-01T00:00:00Z.
 */
export function formatDateText(locale: string, style: DateStyle, ms: number, zone: string | undefined): string {
  const options: Intl.DateTimeFormatOptions = { calendar: 'gregory', timeZone: zone ?? 'UTC' };
  if (style !== 'time') {
    options.year = 'numeric';
    options.month = style === 'short' ? 'numeric' : style === 'medium' ? 'short' : 'long';
    options.day = 'numeric';
  }
  if (zone !== undefined) {
    options.hour = 'numeric';
    options.minute = '2-digit';
  }
  const f = dateTimeFormat(locale, options);
  const date = new Date(ms);
  if (style === 'time') return f.format(date);
  // The host's calendar has no year 0 and may show early years in another
  // era, so a year before 1000 is written as the number of its own year.
  const local = zone === undefined ? ms : (wallTime(zone, ms) ?? ms);
  const year = civilFromDays(Math.floor(local / MS_PER_DAY)).y;
  if (year >= 1000) return f.format(date);
  const digits = cached(`y${locale}`, () => withLocale(locale, (l) => new Intl.NumberFormat(l, { useGrouping: false })));
  return f
    .formatToParts(date)
    .filter((p) => p.type !== 'era')
    .map((p) => (p.type === 'year' ? digits.format(year) : p.value))
    .join('')
    .trim();
}

export type RelativeUnit = 'year' | 'month' | 'week' | 'day' | 'hour' | 'minute' | 'second';

const UNITS: readonly [RelativeUnit, number][] = [
  ['year', 365 * 86400],
  ['month', 30 * 86400],
  ['week', 7 * 86400],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
];

/** The unit and signed count `relativeTime` shows for a difference in seconds. */
export function relativeParts(seconds: number, datesOnly: boolean): { unit: RelativeUnit; count: number } {
  const size = Math.abs(seconds);
  const sign = seconds < 0 ? -1 : 1;
  for (const [unit, length] of UNITS) {
    if (datesOnly && length < 86400) break;
    if (size >= length) return { unit, count: sign * Math.trunc(size / length) };
  }
  return { unit: datesOnly ? 'day' : 'second', count: 0 };
}

export function relativeTimeText(locale: string, seconds: number, datesOnly: boolean): string {
  const { unit, count } = relativeParts(seconds, datesOnly);
  // "now", "today", and the locale's words for one day before or after.
  const auto = count === 0 || (unit === 'day' && Math.abs(count) === 1);
  const f = cached(`r${JSON.stringify([locale, auto])}`, () =>
    withLocale(locale, (l) => new Intl.RelativeTimeFormat(l, { numeric: auto ? 'auto' : 'always', style: 'long' })),
  );
  return f.format(count === 0 ? 0 : count, unit);
}

// Plural categories

export const PLURAL_CATEGORIES: readonly string[] = ['zero', 'one', 'two', 'few', 'many', 'other'];

/** The cardinal plural category of `n` in `locale`, applied to its shortest decimal form. */
export function pluralCategory(locale: string, n: number): string {
  const d = shortestDecimal(n);
  const fraction = Math.min(100, Math.max(0, -d.exp));
  const rules = cached(`p${JSON.stringify([locale, fraction])}`, () =>
    withLocale(locale, (l) => new Intl.PluralRules(l, { type: 'cardinal', minimumFractionDigits: fraction, maximumFractionDigits: fraction })),
  );
  return rules.select(n);
}
