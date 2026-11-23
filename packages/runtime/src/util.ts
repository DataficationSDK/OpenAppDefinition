/**
 * Small helpers over JSON data shared by every module: own-key access that
 * ignores prototypes, structural equality, defensive copying of untrusted
 * data and deep freezing of values the runtime hands out.
 */

export type Obj = Record<string, unknown>;

export function isObject(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The value of an own property, never one inherited from a prototype. */
export function own(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object') return undefined;
  return Object.prototype.hasOwnProperty.call(value, key) ? (value as Obj)[key] : undefined;
}

export function hasOwn(value: unknown, key: string): boolean {
  return value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key);
}

/** Own enumerable entries of an object, or none for anything else. */
export function entries(value: unknown): [string, unknown][] {
  return isObject(value) ? Object.keys(value).map((k) => [k, value[k]]) : [];
}

/** A map with no prototype, so keys such as `__proto__` are ordinary keys. */
export function dict<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** Defines an own enumerable property, safe for every key including `__proto__`. */
export function define(target: Obj, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** A plain object built from entries with `define`, so hostile keys stay data. */
export function fromEntries(list: Iterable<readonly [string, unknown]>): Obj {
  const out: Obj = {};
  for (const [k, v] of list) define(out, k, v);
  return out;
}

const MAX_DEPTH = 512;

/** Structural equality of JSON values; numbers compare numerically. */
export function deepEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (depth > MAX_DEPTH) return false;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i], depth + 1)) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a as Obj);
  const kb = Object.keys(b as Obj);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!hasOwn(b, k)) return false;
    if (!deepEqual((a as Obj)[k], (b as Obj)[k], depth + 1)) return false;
  }
  return true;
}

export class DataError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = 'DataError';
  }
}

export interface CopyLimits {
  /** Largest nesting depth. */
  depth: number;
  /** Largest number of values (scalars, lists and maps) in total. */
  nodes: number;
}

export const DEFAULT_COPY_LIMITS: CopyLimits = { depth: 256, nodes: 1_000_000 };

/**
 * Copies untrusted data into fresh plain JSON values. Members holding
 * `undefined` are dropped, negative zero becomes zero, and anything outside
 * JSON (functions, symbols, non-finite numbers, class instances, accessors,
 * cycles, sparse arrays) throws a `DataError`, as does data beyond the limits.
 * With `strict`, a member holding `undefined` throws too (the result of a
 * code module, core section 11).
 */
export function toJson(value: unknown, limits: CopyLimits = DEFAULT_COPY_LIMITS, strict = false): unknown {
  let count = 0;
  const seen = new Set<object>();
  const copy = (v: unknown, depth: number): unknown => {
    if (++count > limits.nodes) throw new DataError('the value is too large');
    if (depth > limits.depth) throw new DataError('the value is nested too deeply');
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new DataError('the value holds a number that is not finite');
      return v === 0 ? 0 : v;
    }
    if (typeof v !== 'object') throw new DataError(`the value holds a ${typeof v}, which is not JSON data`);
    if (seen.has(v)) throw new DataError('the value holds a cycle');
    seen.add(v);
    try {
      if (Array.isArray(v)) {
        const out: unknown[] = [];
        for (let i = 0; i < v.length; i++) {
          if (!Object.prototype.hasOwnProperty.call(v, i)) throw new DataError('the value holds a sparse list');
          out.push(copy(v[i], depth + 1));
        }
        return out;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new DataError('the value holds an object that is not plain data');
      const out: Obj = {};
      for (const key of Reflect.ownKeys(v)) {
        if (typeof key !== 'string') throw new DataError('the value holds a symbol key');
        const desc = Object.getOwnPropertyDescriptor(v, key);
        if (desc === undefined || !desc.enumerable) continue;
        if (!('value' in desc)) throw new DataError('the value holds an accessor property');
        if (desc.value === undefined) {
          if (strict) throw new DataError('the value holds undefined, which is not JSON data');
          continue;
        }
        define(out, key, copy(desc.value, depth + 1));
      }
      return out;
    } finally {
      seen.delete(v);
    }
  };
  return copy(value, 0);
}

/** Freezes a value and everything inside it. Already frozen subtrees are skipped. */
export function deepFreeze<T>(value: T): T {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) continue;
    Object.freeze(v);
    for (const key of Object.keys(v)) stack.push((v as Obj)[key]);
  }
  return value;
}

/** A readable message for anything thrown. */
export function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  try {
    return String(e);
  } catch {
    return 'unknown error';
  }
}

/** Walks a dotted path through maps; `undefined` when any step is absent or not a map. */
export function getAt(root: unknown, path: readonly string[]): unknown {
  let cur = root;
  for (const seg of path) {
    if (!isObject(cur) || !hasOwn(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}
