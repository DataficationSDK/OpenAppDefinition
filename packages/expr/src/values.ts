/**
 * The expression data model: null, boolean, number, string, list (array) and
 * map (plain object with string keys). Helpers here never consult the
 * prototype chain, so inherited members such as `constructor` or `__proto__`
 * behave as missing keys.
 */

export type ValueKind = 'null' | 'boolean' | 'number' | 'string' | 'list' | 'map';

export type MapValue = Record<string, unknown>;

/** Longest string, in code points, that a string-building operation may produce. */
export const MAX_STRING_LENGTH = 1_048_576;

/**
 * A string has at least half as many code points as UTF-16 code units, so a
 * UTF-16 length above this bound is certainly over `MAX_STRING_LENGTH`.
 */
export const MAX_STRING_UNITS = 2 * MAX_STRING_LENGTH;

const hasOwn = Object.prototype.hasOwnProperty;

export function isMap(v: unknown): v is MapValue {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Returns the kind of a value, or `undefined` for values outside the data model. */
export function kindOf(v: unknown): ValueKind | undefined {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return 'boolean';
    case 'number':
      return 'number';
    case 'string':
      return 'string';
    case 'object':
      if (Array.isArray(v)) return 'list';
      if (isMap(v)) return 'map';
      return undefined;
    default:
      return undefined;
  }
}

/** Describes a value's kind for error messages. */
export function describeKind(v: unknown): string {
  return kindOf(v) ?? (v === undefined ? 'undefined' : 'unsupported value');
}

/** Own-property lookup. Returns `undefined` when the key is absent. */
export function getOwn(m: MapValue, key: string): unknown {
  return hasOwn.call(m, key) ? m[key] : undefined;
}

export function hasKey(m: MapValue, key: string): boolean {
  return hasOwn.call(m, key) && m[key] !== undefined;
}

/** Defines an own enumerable property, safe for keys such as `__proto__`. */
export function defineEntry(m: MapValue, key: string, value: unknown): void {
  Object.defineProperty(m, key, { value, writable: true, enumerable: true, configurable: true });
}

/** Keys of a map that hold a value, in no particular order. */
export function ownKeys(m: MapValue): string[] {
  return Object.keys(m).filter((k) => m[k] !== undefined);
}

/** Keys of a map that hold a value, in ascending code point order: the only order the language exposes. */
export function mapKeys(m: MapValue): string[] {
  return ownKeys(m).sort(compareStrings);
}

/** Normalizes negative zero to zero. */
export function num(n: number): number {
  return n === 0 ? 0 : n;
}

/** Deep structural equality. Never throws. Map key order is not significant. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const ka = kindOf(a);
  const kb = kindOf(b);
  if (ka !== kb || ka === undefined) return false;
  if (ka === 'list') {
    const la = a as unknown[];
    const lb = b as unknown[];
    if (la.length !== lb.length) return false;
    for (let i = 0; i < la.length; i++) if (!deepEqual(la[i], lb[i])) return false;
    return true;
  }
  if (ka === 'map') {
    const ma = a as MapValue;
    const mb = b as MapValue;
    const keysA = ownKeys(ma);
    if (keysA.length !== ownKeys(mb).length) return false;
    for (const k of keysA) {
      if (!hasKey(mb, k) || !deepEqual(ma[k], mb[k])) return false;
    }
    return true;
  }
  // Primitives that are not identical (numbers compare with ===, so 0 equals -0).
  return false;
}

/**
 * Deep size: 0 for a scalar; for a list or map, its element or key count plus
 * the deep sizes of its members. Stops counting once the total exceeds `cap`
 * and then returns `cap + 1`, so the work done is bounded by `cap`.
 */
export function deepSize(v: unknown, cap: number): number {
  let n = 0;
  const visit = (x: unknown): void => {
    if (Array.isArray(x)) {
      n += x.length;
      for (const e of x) {
        if (n > cap) return;
        visit(e);
      }
    } else if (isMap(x)) {
      const keys = ownKeys(x);
      n += keys.length;
      for (const k of keys) {
        if (n > cap) return;
        visit(x[k]);
      }
    }
  };
  visit(v);
  return Math.min(n, cap + 1);
}

/** Cost of comparing two values for equality: the smaller of their deep sizes (capped). */
export function equalityCost(a: unknown, b: unknown, cap: number): number {
  const sa = deepSize(a, cap);
  if (sa === 0) return 0;
  return Math.min(sa, deepSize(b, Math.min(sa, cap)));
}

/**
 * Compares two strings by Unicode code point. Returns a negative number, zero
 * or a positive number.
 */
export function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return fixup(x) - fixup(y);
  }
  return a.length - b.length;
}

// UTF-16 code unit order differs from code point order only when a surrogate
// is compared with a unit in U+E000..U+FFFF; shift surrogates above that range.
function fixup(c: number): number {
  if (c >= 0xd800 && c <= 0xdfff) return c + 0x2000;
  if (c >= 0xe000) return c - 0x800;
  return c;
}

/** Splits a string into code points. */
export function codePoints(s: string): string[] {
  return Array.from(s);
}

export function codePointLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

/** Formats a number as ECMAScript `Number.prototype.toString` does, with `-0` as `0`. */
export function formatNumber(n: number): string {
  return String(num(n));
}

/** Raised by the bounded string builders when a result would be too long. */
export class StringTooLong extends Error {
  constructor() {
    super('string too long');
    this.name = 'StringTooLong';
  }
}

/**
 * Converts a value to a string with the rules of `string()`. Returns
 * `undefined` for values outside the data model. Throws `StringTooLong` if
 * converting a list or map would exceed `maxUnits` UTF-16 code units.
 */
export function toText(v: unknown, maxUnits = Number.POSITIVE_INFINITY): string | undefined {
  switch (kindOf(v)) {
    case 'null':
      return 'null';
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      return formatNumber(v as number);
    case 'string':
      return v as string;
    case 'list':
    case 'map':
      return toJson(v, maxUnits);
    default:
      return undefined;
  }
}

/**
 * Compact JSON text of a value, with map keys in ascending code point order.
 * Returns `undefined` for values outside the data model. Throws
 * `StringTooLong` as soon as the text would exceed `maxUnits` UTF-16 code
 * units, before sorting or serializing anything further.
 */
export function toJson(v: unknown, maxUnits = Number.POSITIVE_INFINITY): string | undefined {
  const parts: string[] = [];
  let units = 0;
  const push = (s: string): void => {
    units += s.length;
    if (units > maxUnits) throw new StringTooLong();
    parts.push(s);
  };
  const write = (x: unknown): boolean => {
    switch (kindOf(x)) {
      case 'null':
        push('null');
        return true;
      case 'boolean':
        push(x ? 'true' : 'false');
        return true;
      case 'number':
        if (!Number.isFinite(x as number)) return false;
        push(formatNumber(x as number));
        return true;
      case 'string':
        if (units + (x as string).length + 2 > maxUnits) throw new StringTooLong();
        push(JSON.stringify(x));
        return true;
      case 'list': {
        const l = x as unknown[];
        // Each element takes at least one unit plus a separator.
        if (units + 2 * l.length > maxUnits) throw new StringTooLong();
        push('[');
        for (let i = 0; i < l.length; i++) {
          if (i > 0) push(',');
          if (!write(l[i])) return false;
        }
        push(']');
        return true;
      }
      case 'map': {
        const m = x as MapValue;
        const keys = ownKeys(m);
        // Each member takes at least `"":0` plus a separator.
        if (units + 5 * keys.length > maxUnits) throw new StringTooLong();
        keys.sort(compareStrings);
        push('{');
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i] as string;
          if (i > 0) push(',');
          if (units + k.length + 3 > maxUnits) throw new StringTooLong();
          push(`${JSON.stringify(k)}:`);
          if (!write(m[k])) return false;
        }
        push('}');
        return true;
      }
      default:
        return false;
    }
  };
  return write(v) ? parts.join('') : undefined;
}

/**
 * A canonical text key such that two values have the same key exactly when
 * they are deeply equal. Strings are replaced by small interned numbers, so a
 * key's length is proportional to the value's deep size, not to the length of
 * the strings inside it.
 */
export function canonicalKey(v: unknown, strings: Map<string, number>): string {
  switch (kindOf(v)) {
    case 'null':
      return 'n';
    case 'boolean':
      return v ? 't' : 'f';
    case 'number':
      return `#${formatNumber(v as number)}`;
    case 'string': {
      let id = strings.get(v as string);
      if (id === undefined) {
        id = strings.size;
        strings.set(v as string, id);
      }
      return `s${id}`;
    }
    case 'list':
      return `[${(v as unknown[]).map((x) => canonicalKey(x, strings)).join(',')}]`;
    case 'map': {
      const m = v as MapValue;
      const keys = mapKeys(m);
      return `{${keys.map((k) => `${canonicalKey(k, strings)}:${canonicalKey(m[k], strings)}`).join(',')}}`;
    }
    default:
      return '?';
  }
}

/** Deep copy of JSON-like data, preserving key order and own `__proto__` keys. */
export function cloneData<T>(v: T): T {
  if (Array.isArray(v)) return v.map((x) => cloneData(x)) as T;
  if (isMap(v)) {
    const out: MapValue = {};
    for (const k of Object.keys(v)) defineEntry(out, k, cloneData(v[k]));
    return out as T;
  }
  return v;
}
