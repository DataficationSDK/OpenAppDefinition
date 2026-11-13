import {
  MS_PER_DAY,
  addMonthsToDays,
  civilFromDays,
  daysFromCivil,
  daysInRange,
  formatDate,
  formatDateTime,
  msInRange,
  parseDateTime,
  parseDuration,
  parseTemporal,
  weekday,
} from './dates.ts';
import type { Duration, Temporal } from './dates.ts';
import { ExprEvalError } from './errors.ts';
import type { EvalSubcode } from './errors.ts';
import {
  canonicalKey,
  codePointLength,
  codePoints,
  compareStrings,
  deepEqual,
  deepSize,
  describeKind,
  equalityCost,
  isMap,
  kindOf,
  mapKeys,
  MAX_STRING_LENGTH,
  MAX_STRING_UNITS,
  num,
  ownKeys,
  StringTooLong,
  toText,
} from './values.ts';
import type { MapValue } from './values.ts';

export interface Effects {
  random(): number;
  uuid(): string;
}

export interface CallContext {
  /** Name of the function being called, for messages. */
  name: string;
  pos: number;
  charge(units: number): void;
  /** Cost units left; used to cap metering work. */
  remaining(): number;
  effects: Effects | undefined;
}

export type Impl = (args: unknown[], c: CallContext) => unknown;

export interface Builtin {
  min: number;
  max: number;
  impl: Impl;
}

function fail(c: CallContext, subcode: EvalSubcode, message: string): never {
  throw new ExprEvalError(subcode, `${c.name}(): ${message}`, c.pos);
}

function stringLimitError(pos: number): ExprEvalError {
  return new ExprEvalError('budget', `string would be longer than ${MAX_STRING_LENGTH} characters`, pos);
}

/**
 * Fails before allocation when a string about to be built from pieces
 * totalling `units` UTF-16 code units is certainly over the length limit.
 */
export function checkUnits(units: number, pos: number): void {
  if (units > MAX_STRING_UNITS) throw stringLimitError(pos);
}

/**
 * Applies the length limit exactly to a built string and charges one unit
 * per 1,024 code points of it. Strings under 1,024 UTF-16 units cost nothing
 * and are not counted.
 */
export function finishString(s: string, pos: number, charge: (units: number) => void): string {
  if (s.length < 1024) return s;
  const cps = codePointLength(s);
  if (cps > MAX_STRING_LENGTH) throw stringLimitError(pos);
  charge(Math.floor(cps / 1024));
  return s;
}

/** Converts a value with `string()` rules under the length limit. */
export function boundedText(v: unknown, maxUnits: number, pos: number): string | undefined {
  try {
    return toText(v, maxUnits);
  } catch (e) {
    if (e instanceof StringTooLong) throw stringLimitError(pos);
    throw e;
  }
}

/** Deep equality, charging the smaller of the two operands' deep sizes first. */
export function chargedEqual(a: unknown, b: unknown, charge: (units: number) => void, remaining: number): boolean {
  charge(equalityCost(a, b, remaining));
  return deepEqual(a, b);
}

/** Checks that a computed number is finite and normalizes negative zero. */
export function finite(n: number, pos: number, what: string): number {
  if (!Number.isFinite(n)) throw new ExprEvalError('range', `${what} produced a number outside the representable range`, pos);
  return num(n);
}

// Argument coercion

function argNumber(c: CallContext, v: unknown, label = 'argument'): number {
  if (typeof v !== 'number') fail(c, 'type', `${label} must be a number, got ${describeKind(v)}`);
  return v;
}

function argInteger(c: CallContext, v: unknown, label = 'argument'): number {
  const n = argNumber(c, v, label);
  if (!Number.isInteger(n)) fail(c, 'range', `${label} must be an integer, got ${n}`);
  return n;
}

function argString(c: CallContext, v: unknown, label = 'argument'): string {
  if (typeof v !== 'string') fail(c, 'type', `${label} must be a string, got ${describeKind(v)}`);
  return v;
}

function argList(c: CallContext, v: unknown, label = 'argument'): unknown[] {
  if (!Array.isArray(v)) fail(c, 'type', `${label} must be a list, got ${describeKind(v)}`);
  return v;
}

function argMap(c: CallContext, v: unknown, label = 'argument'): MapValue {
  if (!isMap(v)) fail(c, 'type', `${label} must be a map, got ${describeKind(v)}`);
  return v;
}

function argTemporal(c: CallContext, v: unknown): Temporal {
  const s = argString(c, v, 'date');
  const t = parseTemporal(s);
  if (!t) fail(c, 'range', `${JSON.stringify(s)} is not an ISO 8601 date or UTC datetime`);
  return t;
}

function argDuration(c: CallContext, v: unknown): Duration {
  const s = argString(c, v, 'duration');
  const d = parseDuration(s);
  if (!d) fail(c, 'range', `${JSON.stringify(s)} is not an ISO 8601 duration`);
  return d;
}

/** Numbers from either a single list argument or a variadic argument list. */
function numericArgs(c: CallContext, args: unknown[]): number[] {
  const values = args.length === 1 && Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  return values.map((v) => argNumber(c, v, 'element'));
}

/** Comparable values: all numbers or all strings. */
export function checkComparable(values: unknown[], pos: number, what: string): void {
  let kind: string | undefined;
  for (const v of values) {
    const k = typeof v;
    if (k !== 'number' && k !== 'string') {
      throw new ExprEvalError('type', `${what} must be numbers or strings, got ${describeKind(v)}`, pos);
    }
    if (kind === undefined) kind = k;
    else if (kind !== k) throw new ExprEvalError('type', `${what} must be all numbers or all strings`, pos);
  }
}

export function compareComparable(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return compareStrings(a as string, b as string);
}

function extreme(c: CallContext, args: unknown[], sign: 1 | -1): unknown {
  const values = args.length === 1 && Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (values.length === 0) return null;
  checkComparable(values, c.pos, `${c.name}() arguments`);
  let best = values[0];
  for (let i = 1; i < values.length; i++) {
    if (sign * compareComparable(values[i], best) > 0) best = values[i];
  }
  return typeof best === 'number' ? num(best) : best;
}

/** Index normalization shared by slice and substring: negatives count from the end, then clamp. */
function clampIndex(i: number, len: number): number {
  if (i < 0) return Math.max(0, len + i);
  return Math.min(i, len);
}

// Number parsing for number() and int()

const NUMBER_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

function parseNumberText(c: CallContext, s: string): number {
  if (!NUMBER_TEXT.test(s)) fail(c, 'range', `${JSON.stringify(s)} is not a number`);
  const n = Number(s);
  if (!Number.isFinite(n)) fail(c, 'range', `${JSON.stringify(s)} is outside the representable range`);
  return num(n);
}

// Rounding: half away from zero, decided on the shortest decimal form of x.

export function roundDecimal(x: number, digits: number): number {
  if (x === 0 || !Number.isFinite(x)) return num(x);
  const sign = x < 0 ? -1 : 1;
  // toExponential() without an argument yields the shortest round-trip digits.
  const [mant = '0', e = '0'] = Math.abs(x).toExponential().split('e');
  const ds = mant.replace('.', '');
  const pointPos = Number(e) + 1;
  const keep = pointPos + digits;
  if (keep >= ds.length) return x;
  if (keep < 0) return 0;
  const roundUp = (ds[keep] as string) >= '5';
  const kept = BigInt(ds.slice(0, keep) || '0') + (roundUp ? 1n : 0n);
  if (kept === 0n) return 0;
  return num(sign * Number(`${kept}e${pointPos - keep}`));
}

// Whitespace for trim(): the Unicode White_Space property.

function isWhiteSpace(cp: number): boolean {
  return (
    (cp >= 0x09 && cp <= 0x0d) ||
    cp === 0x20 ||
    cp === 0x85 ||
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000
  );
}

function pad(c: CallContext, args: unknown[], atStart: boolean): string {
  const s = argString(c, args[0], 'string');
  const len = argInteger(c, args[1], 'length');
  const fill = args.length > 2 ? argString(c, args[2], 'pad') : ' ';
  const cur = codePointLength(s);
  if (len <= cur || fill === '') return s;
  if (len > MAX_STRING_LENGTH) throw stringLimitError(c.pos);
  const fillCps = codePoints(fill);
  const need = len - cur;
  const out = fill.repeat(Math.floor(need / fillCps.length)) + fillCps.slice(0, need % fillCps.length).join('');
  return finishString(atStart ? out + s : s + out, c.pos, c.charge);
}

/** Non-overlapping occurrences of a non-empty `sub` in `s`, scanning left to right. */
function occurrences(s: string, sub: string): number {
  let n = 0;
  for (let i = s.indexOf(sub); i >= 0; i = s.indexOf(sub, i + sub.length)) n++;
  return n;
}

// Date helpers

function dateResult(c: CallContext, days: number): string {
  if (!daysInRange(days)) fail(c, 'range', 'result is outside years 0000 to 9999');
  return formatDate(days);
}

function dateTimeResult(c: CallContext, ms: number): string {
  if (!msInRange(ms)) fail(c, 'range', 'result is outside years 0000 to 9999');
  return formatDateTime(ms);
}

function splitMs(ms: number): { days: number; time: number } {
  const days = Math.floor(ms / MS_PER_DAY);
  return { days, time: ms - days * MS_PER_DAY };
}

function temporalDays(t: Temporal): number {
  return t.kind === 'date' ? t.days : Math.floor(t.ms / MS_PER_DAY);
}

function temporalMs(t: Temporal): number {
  return t.kind === 'date' ? t.days * MS_PER_DAY : t.ms;
}

const DATE_PARTS = new Set(['year', 'month', 'day', 'weekday', 'hour', 'minute', 'second']);
const START_UNITS = new Set(['day', 'week', 'month', 'year']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function def(min: number, max: number, impl: Impl): Builtin {
  return { min, max, impl };
}

const VARIADIC = Number.POSITIVE_INFINITY;

/** The builtin function table. A `Map`, so names such as `toString` are never inherited. */
export const BUILTINS: ReadonlyMap<string, Builtin> = new Map<string, Builtin>([
  // Collections and sizes
  [
    'size',
    def(1, 1, (a, c) => {
      const v = a[0];
      if (typeof v === 'string') return codePointLength(v);
      if (Array.isArray(v)) return v.length;
      if (isMap(v)) return ownKeys(v).length;
      return fail(c, 'type', `expected a string, list or map, got ${describeKind(v)}`);
    }),
  ],
  [
    'sum',
    def(1, VARIADIC, (a, c) => {
      let total = 0;
      for (const n of numericArgs(c, a)) total += n;
      return finite(total, c.pos, 'sum()');
    }),
  ],
  [
    'avg',
    def(1, VARIADIC, (a, c) => {
      const ns = numericArgs(c, a);
      if (ns.length === 0) return null;
      let total = 0;
      for (const n of ns) total += n;
      return finite(total / ns.length, c.pos, 'avg()');
    }),
  ],
  ['min', def(1, VARIADIC, (a, c) => extreme(c, a, -1))],
  ['max', def(1, VARIADIC, (a, c) => extreme(c, a, 1))],

  // Numbers
  ['abs', def(1, 1, (a, c) => num(Math.abs(argNumber(c, a[0]))))],
  ['floor', def(1, 1, (a, c) => num(Math.floor(argNumber(c, a[0]))))],
  ['ceil', def(1, 1, (a, c) => num(Math.ceil(argNumber(c, a[0]))))],
  [
    'round',
    def(1, 2, (a, c) => {
      const x = argNumber(c, a[0]);
      const digits = a.length > 1 ? argInteger(c, a[1], 'digits') : 0;
      if (digits < -15 || digits > 15) fail(c, 'range', 'digits must be between -15 and 15');
      return finite(roundDecimal(x, digits), c.pos, 'round()');
    }),
  ],
  [
    'int',
    def(1, 1, (a, c) => {
      const v = a[0];
      if (typeof v === 'number') return num(Math.trunc(v));
      if (typeof v === 'string') return num(Math.trunc(parseNumberText(c, v)));
      return fail(c, 'type', `expected a number or string, got ${describeKind(v)}`);
    }),
  ],
  [
    'number',
    def(1, 1, (a, c) => {
      const v = a[0];
      if (typeof v === 'number') return num(v);
      if (typeof v === 'string') return parseNumberText(c, v);
      return fail(c, 'type', `expected a number or string, got ${describeKind(v)}`);
    }),
  ],
  [
    'string',
    def(1, 1, (a, c) => {
      const v = a[0];
      const t = boundedText(v, MAX_STRING_UNITS, c.pos);
      if (t === undefined) fail(c, 'type', `cannot convert ${describeKind(v)} to a string`);
      return typeof v === 'string' ? t : finishString(t, c.pos, c.charge);
    }),
  ],
  [
    'bool',
    def(1, 1, (a, c) => {
      const v = a[0];
      if (typeof v === 'boolean') return v;
      if (v === 'true') return true;
      if (v === 'false') return false;
      if (typeof v === 'string') return fail(c, 'range', `${JSON.stringify(v)} is not "true" or "false"`);
      return fail(c, 'type', `expected a boolean or string, got ${describeKind(v)}`);
    }),
  ],
  [
    'type',
    def(1, 1, (a, c) => {
      const k = kindOf(a[0]);
      if (k === undefined) fail(c, 'type', 'unsupported value');
      return k;
    }),
  ],

  // Maps
  ['keys', def(1, 1, (a, c) => mapKeys(argMap(c, a[0])))],
  [
    'values',
    def(1, 1, (a, c) => {
      const m = argMap(c, a[0]);
      return mapKeys(m).map((k) => m[k]);
    }),
  ],
  [
    'entries',
    def(1, 1, (a, c) => {
      const m = argMap(c, a[0]);
      return mapKeys(m).map((k) => ({ key: k, value: m[k] }));
    }),
  ],

  // Lists
  [
    'reverse',
    def(1, 1, (a, c) => {
      const v = a[0];
      if (typeof v === 'string') return codePoints(v).reverse().join('');
      return argList(c, v, 'argument').slice().reverse();
    }),
  ],
  [
    'slice',
    def(2, 3, (a, c) => {
      const v = a[0];
      const isStr = typeof v === 'string';
      const items = isStr ? codePoints(v) : argList(c, v, 'argument');
      const start = clampIndex(argInteger(c, a[1], 'start'), items.length);
      const end = a.length > 2 ? clampIndex(argInteger(c, a[2], 'end'), items.length) : items.length;
      const out = end > start ? items.slice(start, end) : [];
      return isStr ? out.join('') : out;
    }),
  ],
  [
    'first',
    def(1, 1, (a, c) => {
      const l = argList(c, a[0]);
      return l.length === 0 ? null : l[0];
    }),
  ],
  [
    'last',
    def(1, 1, (a, c) => {
      const l = argList(c, a[0]);
      return l.length === 0 ? null : l[l.length - 1];
    }),
  ],
  [
    'flatten',
    def(1, 1, (a, c) => {
      const items = argList(c, a[0]);
      let total = 0;
      for (const item of items) total += Array.isArray(item) ? item.length : 1;
      c.charge(total);
      const out: unknown[] = [];
      for (const item of items) {
        if (Array.isArray(item)) for (const x of item) out.push(x);
        else out.push(item);
      }
      return out;
    }),
  ],
  [
    'distinct',
    def(1, 1, (a, c) => {
      const seen = new Set<string>();
      const strings = new Map<string, number>();
      const out: unknown[] = [];
      for (const item of argList(c, a[0])) {
        c.charge(deepSize(item, c.remaining()));
        const k = canonicalKey(item, strings);
        if (!seen.has(k)) {
          seen.add(k);
          out.push(item);
        }
      }
      return out;
    }),
  ],
  [
    'range',
    def(1, 1, (a, c) => {
      const n = argInteger(c, a[0], 'count');
      if (n < 0) fail(c, 'range', 'count must not be negative');
      c.charge(n);
      const out: number[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = i;
      return out;
    }),
  ],

  // Strings (contains and indexOf also accept lists)
  [
    'contains',
    def(2, 2, (a, c) => {
      const v = a[0];
      if (Array.isArray(v)) return v.some((x) => chargedEqual(x, a[1], c.charge, c.remaining()));
      return argString(c, v, 'argument').includes(argString(c, a[1], 'substring'));
    }),
  ],
  ['startsWith', def(2, 2, (a, c) => argString(c, a[0]).startsWith(argString(c, a[1], 'prefix')))],
  ['endsWith', def(2, 2, (a, c) => argString(c, a[0]).endsWith(argString(c, a[1], 'suffix')))],
  ['lower', def(1, 1, (a, c) => finishString(argString(c, a[0]).toLowerCase(), c.pos, c.charge))],
  ['upper', def(1, 1, (a, c) => finishString(argString(c, a[0]).toUpperCase(), c.pos, c.charge))],
  [
    'trim',
    def(1, 1, (a, c) => {
      const cps = codePoints(argString(c, a[0]));
      let i = 0;
      let j = cps.length;
      while (i < j && isWhiteSpace((cps[i] as string).codePointAt(0) as number)) i++;
      while (j > i && isWhiteSpace((cps[j - 1] as string).codePointAt(0) as number)) j--;
      return cps.slice(i, j).join('');
    }),
  ],
  [
    'split',
    def(2, 2, (a, c) => {
      const s = argString(c, a[0]);
      const sep = argString(c, a[1], 'separator');
      // Charge for the parts before building them.
      c.charge(sep === '' ? codePointLength(s) : occurrences(s, sep) + 1);
      return sep === '' ? codePoints(s) : s.split(sep);
    }),
  ],
  [
    'join',
    def(1, 2, (a, c) => {
      const l = argList(c, a[0]);
      const sep = a.length > 1 ? argString(c, a[1], 'separator') : '';
      let units = sep.length * Math.max(0, l.length - 1);
      for (const x of l) units += argString(c, x, 'element').length;
      checkUnits(units, c.pos);
      return finishString(l.join(sep), c.pos, c.charge);
    }),
  ],
  [
    'replace',
    def(3, 3, (a, c) => {
      const s = argString(c, a[0]);
      const from = argString(c, a[1], 'search');
      const to = argString(c, a[2], 'replacement');
      if (from === '') fail(c, 'range', 'search string must not be empty');
      checkUnits(s.length + occurrences(s, from) * (to.length - from.length), c.pos);
      return finishString(s.split(from).join(to), c.pos, c.charge);
    }),
  ],
  [
    'substring',
    def(2, 3, (a, c) => {
      const cps = codePoints(argString(c, a[0]));
      const start = clampIndex(argInteger(c, a[1], 'start'), cps.length);
      const end = a.length > 2 ? clampIndex(argInteger(c, a[2], 'end'), cps.length) : cps.length;
      return end > start ? cps.slice(start, end).join('') : '';
    }),
  ],
  [
    'indexOf',
    def(2, 2, (a, c) => {
      const v = a[0];
      if (Array.isArray(v)) return v.findIndex((x) => chargedEqual(x, a[1], c.charge, c.remaining()));
      const s = argString(c, v);
      const sub = argString(c, a[1], 'substring');
      const unit = s.indexOf(sub);
      return unit < 0 ? -1 : codePointLength(s.slice(0, unit));
    }),
  ],
  ['padStart', def(2, 3, (a, c) => pad(c, a, true))],
  ['padEnd', def(2, 3, (a, c) => pad(c, a, false))],

  // Dates and times
  [
    'addDays',
    def(2, 2, (a, c) => {
      const t = argTemporal(c, a[0]);
      const n = argInteger(c, a[1], 'days');
      if (t.kind === 'date') return dateResult(c, t.days + n);
      return dateTimeResult(c, t.ms + n * MS_PER_DAY);
    }),
  ],
  [
    'addMonths',
    def(2, 2, (a, c) => {
      const t = argTemporal(c, a[0]);
      const n = argInteger(c, a[1], 'months');
      const base = t.kind === 'date' ? { days: t.days, time: 0 } : splitMs(t.ms);
      const days = addMonthsToDays(base.days, n);
      if (days === undefined) fail(c, 'range', 'result is outside years 0000 to 9999');
      if (t.kind === 'date') return dateResult(c, days);
      return dateTimeResult(c, days * MS_PER_DAY + base.time);
    }),
  ],
  [
    'addDuration',
    def(2, 2, (a, c) => {
      const s = argString(c, a[0], 'datetime');
      const ms = parseDateTime(s);
      if (ms === undefined) fail(c, 'range', `${JSON.stringify(s)} is not an ISO 8601 UTC datetime`);
      const d = argDuration(c, a[1]);
      const base = splitMs(ms);
      const days = addMonthsToDays(base.days, d.years * 12 + d.months);
      if (days === undefined) fail(c, 'range', 'result is outside years 0000 to 9999');
      return dateTimeResult(c, (days + d.days) * MS_PER_DAY + base.time + d.timeMs);
    }),
  ],
  [
    'daysBetween',
    def(2, 2, (a, c) => num(temporalDays(argTemporal(c, a[1])) - temporalDays(argTemporal(c, a[0])))),
  ],
  [
    'durationBetween',
    def(2, 2, (a, c) => num((temporalMs(argTemporal(c, a[1])) - temporalMs(argTemporal(c, a[0]))) / 1000)),
  ],
  [
    'datePart',
    def(2, 2, (a, c) => {
      const t = argTemporal(c, a[0]);
      const part = argString(c, a[1], 'part');
      if (!DATE_PARTS.has(part)) fail(c, 'range', `unknown part ${JSON.stringify(part)}`);
      const { days, time } = t.kind === 'date' ? { days: t.days, time: -1 } : splitMs(t.ms);
      const civil = civilFromDays(days);
      switch (part) {
        case 'year':
          return civil.y;
        case 'month':
          return civil.m;
        case 'day':
          return civil.d;
        case 'weekday':
          return weekday(days);
        default:
          break;
      }
      if (time < 0) fail(c, 'range', `a calendar date has no ${part}`);
      const secs = Math.floor(time / 1000);
      if (part === 'hour') return Math.floor(secs / 3600);
      if (part === 'minute') return Math.floor(secs / 60) % 60;
      return secs % 60;
    }),
  ],
  [
    'startOf',
    def(2, 2, (a, c) => {
      const t = argTemporal(c, a[0]);
      const unit = argString(c, a[1], 'unit');
      if (!START_UNITS.has(unit)) fail(c, 'range', `unknown unit ${JSON.stringify(unit)}`);
      const days = temporalDays(t);
      const civil = civilFromDays(days);
      let start: number;
      if (unit === 'day') start = days;
      else if (unit === 'week') start = days - (weekday(days) - 1);
      else if (unit === 'month') start = daysFromCivil(civil.y, civil.m, 1);
      else start = daysFromCivil(civil.y, 1, 1);
      return t.kind === 'date' ? dateResult(c, start) : dateTimeResult(c, start * MS_PER_DAY);
    }),
  ],
  ['toDate', def(1, 1, (a, c) => dateResult(c, temporalDays(argTemporal(c, a[0]))))],
  [
    'seconds',
    def(1, 1, (a, c) => {
      const d = argDuration(c, a[0]);
      if (d.years !== 0 || d.months !== 0) fail(c, 'range', 'durations with years or months have no fixed length');
      return finite(d.days * 86400 + d.timeSeconds, c.pos, 'seconds()');
    }),
  ],

  // Effects
  [
    'random',
    def(0, 0, (_a, c) => {
      if (!c.effects) fail(c, 'effect', 'random() is only available where effects are allowed');
      const r = c.effects.random();
      if (typeof r !== 'number' || !(r >= 0 && r < 1)) fail(c, 'effect', 'the effects provider returned an invalid number');
      return num(r);
    }),
  ],
  [
    'uuid',
    def(0, 0, (_a, c) => {
      if (!c.effects) fail(c, 'effect', 'uuid() is only available where effects are allowed');
      const u = c.effects.uuid();
      if (typeof u !== 'string' || !UUID_RE.test(u)) fail(c, 'effect', 'the effects provider returned an invalid UUID');
      return u;
    }),
  ],
]);

export function extraCost(args: unknown[]): number {
  let n = 0;
  for (const a of args) {
    if (Array.isArray(a)) n += a.length;
    else if (isMap(a)) n += ownKeys(a).length;
  }
  return n;
}

