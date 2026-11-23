/**
 * Number and date formatting with `Intl` for the person's locale and time
 * zone. Locale, time zone and currency codes come from options or from
 * definitions, so each is checked before use and a value `Intl` refuses
 * falls back to a safe default instead of throwing.
 */
import { clean } from '../dom.ts';
import type { Formats } from './types.ts';

const CURRENCY = /^[A-Z]{3}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function usableLocale(locale: unknown): string {
  if (typeof locale === 'string' && locale.length <= 64) {
    try {
      return Intl.getCanonicalLocales(locale)[0] ?? 'en';
    } catch {
      // Not a locale tag.
    }
  }
  return 'en';
}

function usableZone(zone: unknown): string | undefined {
  if (typeof zone !== 'string' || zone.length > 64) return undefined;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return undefined;
  }
}

/** Whether a string is a calendar date the contracts use. */
export function isIsoDate(s: string): boolean {
  const m = DATE.exec(s);
  if (m === null) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

export function isIsoStamp(s: string): boolean {
  return STAMP.test(s) && Number.isFinite(Date.parse(s));
}

export function isIsoTime(s: string): boolean {
  const m = TIME.exec(s);
  return m !== null && Number(m[1]) < 24 && Number(m[2]) < 60 && (m[3] === undefined || Number(m[3]) < 60);
}

export function createFormats(options: { locale?: unknown; timeZone?: unknown; currency?: unknown }): Formats & { readonly defaultCurrency: string } {
  const fallbackLocale = (globalThis as { navigator?: { language?: string } }).navigator?.language;
  const locale = usableLocale(options.locale ?? fallbackLocale);
  const timeZone = usableZone(options.timeZone);
  const defaultCurrency = typeof options.currency === 'string' && CURRENCY.test(options.currency) ? options.currency : 'USD';
  const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();

  const numberFormat = (key: string, make: () => Intl.NumberFormat): Intl.NumberFormat => {
    let f = cache.get(key) as Intl.NumberFormat | undefined;
    if (f === undefined) {
      try {
        f = make();
      } catch {
        f = new Intl.NumberFormat('en');
      }
      cache.set(key, f);
    }
    return f;
  };
  const dateFormat = (key: string, make: () => Intl.DateTimeFormat): Intl.DateTimeFormat => {
    let f = cache.get(key) as Intl.DateTimeFormat | undefined;
    if (f === undefined) {
      try {
        f = make();
      } catch {
        f = new Intl.DateTimeFormat('en', { timeZone: 'UTC' });
      }
      cache.set(key, f);
    }
    return f;
  };
  const currencyOf = (c: unknown): string => (typeof c === 'string' && CURRENCY.test(c) ? c : defaultCurrency);

  return {
    locale,
    timeZone,
    defaultCurrency,
    number(value, format, currency, opts = {}) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '';
      const max = opts.maximumFractionDigits;
      const min = opts.minimumFractionDigits;
      const compact = opts.compact === true;
      if (format === 'currency') {
        const code = currencyOf(currency);
        // Money keeps the currency's own decimals unless fewer are asked for, or the figure is shortened.
        const digits = compact ? { notation: 'compact' as const, maximumFractionDigits: 1, minimumFractionDigits: 0 } : min !== undefined ? { minimumFractionDigits: min, maximumFractionDigits: Math.max(min, max ?? min) } : max !== undefined && max < 2 ? { maximumFractionDigits: max, minimumFractionDigits: max } : {};
        return numberFormat(`c|${code}|${max}|${min}|${compact}`, () => new Intl.NumberFormat(locale, { style: 'currency', currency: code, ...digits })).format(value);
      }
      if (format === 'percent') {
        return numberFormat(`p|${max}|${compact}`, () => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: max ?? 1 })).format(value);
      }
      return numberFormat(`n|${max}|${min}|${compact}`, () => new Intl.NumberFormat(locale, { maximumFractionDigits: Math.max(max ?? 3, min ?? 0), ...(min !== undefined ? { minimumFractionDigits: min } : {}), ...(compact ? { notation: 'compact' } : {}) })).format(value);
    },
    date(value, mode) {
      if (typeof value !== 'string') return '';
      if (mode === 'time' || (mode !== 'date' && isIsoTime(value) && !isIsoStamp(value))) {
        const m = TIME.exec(value);
        if (m === null || !isIsoTime(value)) return clean(value, 64);
        const d = new Date(Date.UTC(2000, 0, 1, Number(m[1]), Number(m[2]), Number(m[3] ?? 0)));
        return dateFormat('t', () => new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: 'UTC' })).format(d);
      }
      if (isIsoDate(value)) {
        // A calendar date has no time zone: format it as the same day everywhere.
        const m = DATE.exec(value) as RegExpExecArray;
        const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
        return dateFormat('d', () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })).format(d);
      }
      if (isIsoStamp(value)) {
        const d = new Date(Date.parse(value));
        if (mode === 'date') return dateFormat('dz', () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', ...(timeZone === undefined ? {} : { timeZone }) })).format(d);
        return dateFormat('dt', () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', ...(timeZone === undefined ? {} : { timeZone }) })).format(d);
      }
      return clean(value, 64);
    },
    shortDate(value, mode) {
      if (typeof value !== 'string') return '';
      if (mode === 'time' || (!isIsoDate(value) && !isIsoStamp(value))) return this.date(value, mode);
      const thisYear = zonedParts(Date.now(), timeZone).year;
      if (isIsoDate(value)) {
        const m = DATE.exec(value) as RegExpExecArray;
        const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
        const same = Number(m[1]) === thisYear;
        return dateFormat(`sd|${same}`, () => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(same ? {} : { year: 'numeric' }), timeZone: 'UTC' })).format(d);
      }
      const ms = Date.parse(value);
      const same = zonedParts(ms, timeZone).year === thisYear;
      const zone = timeZone === undefined ? {} : { timeZone };
      if (mode === 'date') return dateFormat(`sdz|${same}`, () => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(same ? {} : { year: 'numeric' }), ...zone })).format(new Date(ms));
      return dateFormat(`sdt|${same}`, () => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(same ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit', ...zone })).format(new Date(ms));
    },
    currencySymbol(currency) {
      const code = currencyOf(currency);
      try {
        const parts = new Intl.NumberFormat(locale, { style: 'currency', currency: code }).formatToParts(1);
        const i = parts.findIndex((p) => p.type === 'currency');
        const n = parts.findIndex((p) => p.type === 'integer');
        if (i >= 0) return { symbol: parts[i]!.value, before: i < n, code };
      } catch {
        // Fall through to the code.
      }
      return { symbol: code, before: true, code };
    },
  };
}

/**
 * The parts of a UTC instant in a time zone, for a `datetime-local` field.
 * Without a zone the environment's own is used.
 */
export function zonedParts(ms: number, timeZone: string | undefined): { year: number; month: number; day: number; hour: number; minute: number } {
  if (timeZone === undefined) {
    const d = new Date(ms);
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() };
  }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') % 24, minute: get('minute') };
}

/** The UTC instant of a wall-clock time in a time zone (the earlier one when the time occurs twice). */
export function fromZoned(year: number, month: number, day: number, hour: number, minute: number, timeZone: string | undefined): number {
  if (timeZone === undefined) return new Date(year, month - 1, day, hour, minute).getTime();
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wall;
  // Two corrections settle the offset, including across a change of offset.
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, timeZone);
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += wall - seen;
  }
  return guess;
}

export const pad2 = (n: number): string => String(n).padStart(2, '0');
