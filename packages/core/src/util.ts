/** Small helpers for reading untrusted JSON without touching prototypes. */

export type Obj = Record<string, unknown>;

export function isObject(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The own property `key` of `value`, or undefined. Never reads inherited members. */
export function own(value: unknown, key: string): unknown {
  if (!isObject(value) && !Array.isArray(value)) return undefined;
  return Object.hasOwn(value, key) ? (value as Obj)[key] : undefined;
}

export function hasOwn(value: unknown, key: string): boolean {
  return (isObject(value) || Array.isArray(value)) && Object.hasOwn(value, key);
}

/** Own string-keyed entries of an object, or none. */
export function entriesOf(value: unknown): [string, unknown][] {
  if (!isObject(value)) return [];
  return Object.keys(value).map((k) => [k, value[k]]);
}

export function keysOf(value: unknown): string[] {
  return isObject(value) ? Object.keys(value) : [];
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asObject(value: unknown): Obj {
  return isObject(value) ? value : EMPTY;
}

const EMPTY: Obj = Object.freeze(Object.create(null) as Obj);

/** A fresh object with no prototype, safe to key by untrusted names. */
export function dict<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** Sets an own data property, even for names such as `__proto__`. */
export function setOwn(target: Obj, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

/**
 * Checks that a value is JSON data of bounded depth: plain objects, arrays,
 * strings, finite numbers, booleans and null, with no cycles. Iterative, so
 * hostile nesting cannot exhaust the stack.
 */
export function jsonShapeProblem(value: unknown, maxDepth: number): string | undefined {
  const stack: { v: unknown; d: number }[] = [{ v: value, d: 0 }];
  const seen = new Set<object>();
  while (stack.length > 0) {
    const { v, d } = stack.pop()!;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') continue;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return 'contains a number that is not finite';
      continue;
    }
    if (typeof v !== 'object') return `contains a value of type ${typeof v}, which is not JSON`;
    if (d > maxDepth) return `is nested more than ${maxDepth} levels deep`;
    if (seen.has(v)) return 'contains a cycle or a shared reference';
    seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) stack.push({ v: item, d: d + 1 });
    } else {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return 'contains an object that is not a plain JSON object';
      for (const key of Object.keys(v)) stack.push({ v: (v as Obj)[key], d: d + 1 });
    }
  }
  return undefined;
}

/** Deep equality of JSON values. */
export function jsonEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (depth > 512) return false;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return false;
    return a.every((x, i) => jsonEqual(x, bb[i], depth + 1));
  }
  const ka = Object.keys(a as Obj);
  const kb = Object.keys(b as Obj);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b as Obj, k) && jsonEqual((a as Obj)[k], (b as Obj)[k], depth + 1));
}

/** Code-point order comparison used wherever output order must be stable. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * A text that is equal for two JSON values exactly when they are equal as the
 * expression language compares them: numbers by value (`1` and `1.0`, `0` and
 * `-0`), strings by code points, lists by position, maps by members in any
 * order. For a value that can be canonicalized it is its canonical form
 * (RFC 8785); unlike `canonicalize`, it also accepts strings with lone
 * surrogates. Throws a RangeError for a value nested more than `maxDepth`
 * levels deep.
 */
export function equalityKey(value: unknown, maxDepth = 512): string {
  const out: string[] = [];
  const stack: { v: unknown; d: number; close?: string }[] = [{ v: value, d: 0 }];
  while (stack.length > 0) {
    const { v, d, close } = stack.pop()!;
    if (close !== undefined) {
      out.push(close);
      continue;
    }
    if (typeof v === 'string') out.push(JSON.stringify(v));
    else if (typeof v === 'number') out.push(Number.isFinite(v) ? String(v) : 'null');
    else if (v === null || typeof v === 'boolean') out.push(String(v));
    else if (Array.isArray(v) || isObject(v)) {
      if (d >= maxDepth) throw new RangeError(`a value nested more than ${maxDepth} levels deep has no equality key`);
      if (Array.isArray(v)) {
        out.push('[');
        stack.push({ v: undefined, d, close: ']' });
        for (let i = v.length - 1; i >= 0; i--) {
          stack.push({ v: v[i], d: d + 1 });
          if (i > 0) stack.push({ v: undefined, d, close: ',' });
        }
      } else {
        const keys = Object.keys(v).sort();
        out.push('{');
        stack.push({ v: undefined, d, close: '}' });
        for (let i = keys.length - 1; i >= 0; i--) {
          stack.push({ v: v[keys[i]!], d: d + 1 });
          stack.push({ v: undefined, d, close: `${JSON.stringify(keys[i])}:` });
          if (i > 0) stack.push({ v: undefined, d, close: ',' });
        }
      }
    } else out.push('null');
  }
  return out.join('');
}
