/**
 * Small helpers for plain JSON values. Everything the presenter puts in a
 * tree goes through `toJson`, so a tree never shares objects with the
 * runtime's state and never holds anything that would not survive a wire.
 */
import type { Json } from './types.ts';

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function own(value: unknown, key: string): unknown {
  return isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

export function entries(value: unknown): [string, unknown][] {
  return isObject(value) ? Object.entries(value) : [];
}

/** Defines an own property, so keys such as `__proto__` stay plain data. */
export function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

const MAX_DEPTH = 64;

/**
 * A deep copy of a value as plain JSON: functions, `undefined` and symbols
 * are dropped from objects and become `null` in arrays, non-finite numbers
 * become `null`, and nesting deeper than 64 levels is cut off. Never throws.
 */
export function toJson(value: unknown, depth = 0): Json {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (depth >= MAX_DEPTH || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    const out: Json[] = [];
    for (const v of value) out.push(toJson(v, depth + 1));
    return out;
  }
  const out: Record<string, Json> = {};
  let keys: string[];
  try {
    keys = Object.keys(value);
  } catch {
    return null;
  }
  for (const k of keys) {
    let v: unknown;
    try {
      v = (value as Record<string, unknown>)[k];
    } catch {
      continue;
    }
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') continue;
    define(out, k, toJson(v, depth + 1));
  }
  return out;
}

/**
 * The copies `toJsonShared` keeps, by the value each copies (when that value
 * can never change) and by the copy itself, with the height of the value: 1
 * for an array or object holding no array or object, one more for each
 * level below.
 */
const kept = new WeakMap<object, { copy: Json; height: number; size: number }>();

/** Every copy in `kept`: frozen plain JSON the presenter made, which nothing can change. */
const keptCopies = new WeakSet<object>();

/** How many values (arrays, objects and plain values) the kept copies given again since `sharedValues` was last asked held. */
let shared = 0;

/** How many values the kept copies `toJsonShared` gave again held since this was last asked, and starts counting again. */
export function sharedValues(): number {
  const n = shared;
  shared = 0;
  return n;
}

/** Whether a value is a copy `toJsonShared` kept: frozen plain JSON, frozen all the way down, that nothing can change. */
export function isKept(value: unknown): boolean {
  return value !== null && typeof value === 'object' && keptCopies.has(value);
}

/**
 * `toJson`, except that parts are copied once and given again:
 *
 * - a part of the value that can never change (an array or plain object
 *   that is frozen, holds only data properties, and holds only such parts
 *   and plain values) is copied once, and its copy, frozen, is given
 *   whenever the same part is copied again;
 * - an array or object below the top whose members all end up as such
 *   copies or plain values is frozen and kept as well, and when `previous`
 *   (an earlier result) holds a kept copy at the same place with the same
 *   members, that copy is given instead.
 *
 * So the parts of a value that are the same at every resolve are copied,
 * frozen, checked and written out as text once. The result is equal to what
 * `toJson` gives; the value at the top is a new object or array; and it
 * shares no object with the value copied but the kept copies in it.
 */
export function toJsonShared(value: unknown, previous?: Json): Json {
  return copyShared(value, 0, previous).copy;
}

interface Shared {
  copy: Json;
  /** The height of the value; `Infinity` when it was cut off at the deepest nesting. */
  height: number;
  /** Whether the value copied can never change. */
  fixed: boolean;
  /** Whether the copy is a plain value or a kept copy. */
  settled: boolean;
  /** How many values it holds, itself counted. */
  size: number;
}

function copyShared(value: unknown, depth: number, previous: unknown): Shared {
  if (value === null || typeof value !== 'object') return { copy: toJson(value, depth), height: 0, fixed: true, settled: true, size: 1 };
  if (depth >= MAX_DEPTH) return { copy: null, height: Infinity, fixed: false, settled: false, size: 1 };
  const hit = kept.get(value);
  if (hit !== undefined && depth > 0 && depth + hit.height <= MAX_DEPTH) {
    shared += hit.size;
    return { copy: hit.copy, height: hit.height, fixed: true, settled: true, size: hit.size };
  }
  let fixed: boolean;
  try {
    const proto = Object.getPrototypeOf(value);
    fixed = Object.isFrozen(value) && (Array.isArray(value) ? proto === Array.prototype : proto === Object.prototype || proto === null);
  } catch {
    fixed = false;
  }
  let settled = true;
  let height = 1;
  let size = 1;
  let out: Json[] | Record<string, Json>;
  if (Array.isArray(value)) {
    const list: Json[] = [];
    try {
      for (let i = 0; fixed && i < value.length; i++) {
        const d = Object.getOwnPropertyDescriptor(value, i);
        if (d === undefined || !('value' in d)) fixed = false;
      }
    } catch {
      fixed = false;
    }
    const before = Array.isArray(previous) ? previous : undefined;
    let i = 0;
    for (const v of value) {
      const c = copyShared(v, depth + 1, before?.[i]);
      list.push(c.copy);
      height = Math.max(height, c.height + 1);
      size += c.size;
      fixed &&= c.fixed;
      settled &&= c.settled;
      i++;
    }
    out = list;
  } else {
    const obj: Record<string, Json> = {};
    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch {
      return { copy: null, height: 0, fixed: false, settled: false, size: 1 };
    }
    const before = isObject(previous) ? previous : undefined;
    for (const k of keys) {
      let v: unknown;
      try {
        const d = fixed ? Object.getOwnPropertyDescriptor(value, k) : undefined;
        if (d !== undefined && 'value' in d) v = d.value;
        else {
          fixed = false;
          v = (value as Record<string, unknown>)[k];
        }
      } catch {
        fixed = false;
        continue;
      }
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') continue;
      const c = copyShared(v, depth + 1, before !== undefined && Object.hasOwn(before, k) ? before[k] : undefined);
      define(obj, k, c.copy);
      height = Math.max(height, c.height + 1);
      size += c.size;
      fixed &&= c.fixed;
      settled &&= c.settled;
    }
    out = obj;
  }
  // The value at the top is always a new object or array of its own.
  if (depth === 0 || !settled || height === Infinity) return { copy: out, height, fixed: false, settled: false, size };
  if (!fixed && isKept(previous) && sameMembers(out, previous as Json[] | Record<string, Json>)) return { copy: previous as Json, height, fixed: false, settled: true, size };
  Object.freeze(out);
  const entry = { copy: out, height, size };
  if (fixed) kept.set(value, entry);
  kept.set(out, entry);
  keptCopies.add(out);
  return { copy: out, height, fixed, settled: true, size };
}

/** Whether two arrays, or two objects, hold the same members in the same order: the same plain values (as `Object.is` tells them) and the very same objects. */
function sameMembers(a: Json[] | Record<string, Json>, b: Json[] | Record<string, Json>): boolean {
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as Json[];
    if (a.length !== bb.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], bb[i])) return false;
    return true;
  }
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    const k = ak[i]!;
    if (k !== bk[i] || !Object.is(a[k], (b as Record<string, Json>)[k])) return false;
  }
  return true;
}

/** The JSON text of each kept copy, made the first time it is asked for. */
const texts = new WeakMap<object, string>();

/** A value `jsonText` leaves to `JSON.stringify`. */
const UNUSUAL = Symbol('unusual');

/**
 * `JSON.stringify(value)`, the same text, made with the text of each part
 * that is a kept copy (`isKept`) made once and used again. Where anything
 * could make `JSON.stringify` read a value another way (a `toJSON` anywhere,
 * an object that is not a plain object or array, a raw JSON value, a big
 * integer), the whole text is `JSON.stringify`'s own.
 */
export function jsonText(value: unknown): string {
  if ('toJSON' in Object.prototype || 'toJSON' in Array.prototype || 'toJSON' in Function.prototype) return JSON.stringify(value);
  try {
    return textOf(value, 0) as string;
  } catch (e) {
    if (e === UNUSUAL) return JSON.stringify(value);
    throw e;
  }
}

const isRawJson = (JSON as unknown as { isRawJSON?: (v: unknown) => boolean }).isRawJSON;

function textOf(value: unknown, depth: number): string | undefined {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'number':
      return Number.isFinite(value) ? JSON.stringify(value) : 'null';
    case 'boolean':
      return value ? 'true' : 'false';
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
    case 'object':
      break;
    default:
      throw UNUSUAL;
  }
  const v = value as object;
  if (keptCopies.has(v)) {
    let t = texts.get(v);
    if (t === undefined) {
      // A copy of one or two levels is written by JSON.stringify; a deeper one from the texts of its members, kept as well.
      t = kept.get(v)!.height <= 2 ? JSON.stringify(v) : membersText(v, depth);
      texts.set(v, t);
    }
    return t;
  }
  if (depth > 2 * MAX_DEPTH) throw UNUSUAL;
  const proto = Object.getPrototypeOf(v);
  const array = Array.isArray(v);
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw UNUSUAL;
  if (typeof (v as { toJSON?: unknown }).toJSON === 'function' || (isRawJson !== undefined && isRawJson(v))) throw UNUSUAL;
  return membersText(v, depth);
}

/** The text of an array or plain object from the texts of its members, as JSON.stringify writes it. */
function membersText(v: object, depth: number): string {
  if (Array.isArray(v)) {
    const a = v as unknown[];
    let t = '[';
    for (let i = 0; i < a.length; i++) t += `${i === 0 ? '' : ','}${textOf(a[i], depth + 1) ?? 'null'}`;
    return `${t}]`;
  }
  let t = '{';
  let first = true;
  for (const k of Object.keys(v)) {
    const member = textOf((v as Record<string, unknown>)[k], depth + 1);
    if (member === undefined) continue;
    t += `${first ? '' : ','}${JSON.stringify(k)}:${member}`;
    first = false;
  }
  return `${t}}`;
}

/** Whether two JSON values are equal. */
export function jsonEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (depth > MAX_DEPTH || typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return false;
    for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], bb[i], depth + 1)) return false;
    return true;
  }
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const k of ak) {
    if (!Object.hasOwn(b, k)) return false;
    if (!jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth + 1)) return false;
  }
  return true;
}

/** A text value that was shortened: where it is in the value, as a JSON Pointer, and its full length. */
export interface CutMark {
  pointer: string;
  length: number;
}

const TOO_DEEP = Symbol('too deep');
/** How much of each long text is kept, tried in turn until the whole value fits. */
const KEEP = [Infinity, 1024, 256, 64, 16];

function escapePointer(name: string): string {
  return name.replace(/~/g, '~0').replace(/\//g, '~1');
}

function shorten(value: Json, keep: number, pointer: string, cut: CutMark[], depth: number): Json {
  if (typeof value === 'string') {
    if (value.length <= keep) return value;
    let end = keep;
    // Never split a surrogate pair.
    const last = value.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    cut.push({ pointer, length: value.length });
    return value.slice(0, end);
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH - 1) throw TOO_DEEP;
  if (Array.isArray(value)) return value.map((v, i) => shorten(v, keep, `${pointer}/${i}`, cut, depth + 1));
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(value)) define(out, k, shorten(v, keep, `${pointer}/${escapePointer(k)}`, cut, depth + 1));
  return out;
}

/**
 * Makes a value fit in `max` characters of JSON text by shortening only its
 * long text values: every field and element is kept, and each text value
 * that was shortened keeps its beginning and is listed with its JSON
 * Pointer and full length. Gives `undefined` when the value cannot fit even
 * so, or nests too deeply to be carried whole.
 */
export function cutToFit(value: unknown, max: number): { value: Json; cut: CutMark[] } | undefined {
  const whole = toJson(value);
  for (const keep of KEEP) {
    const cut: CutMark[] = [];
    let v: Json;
    try {
      v = shorten(whole, keep, '', cut, 0);
    } catch {
      return undefined;
    }
    if (JSON.stringify(v).length + JSON.stringify(cut).length <= max) return { value: v, cut };
  }
  return undefined;
}

/** JSON text with object keys in sorted order, so equal values give equal text. */
export function stableText(value: unknown, depth = 0): string {
  if (value === null || value === undefined || depth > MAX_DEPTH) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableText(v, depth + 1)).join(',')}]`;
  if (typeof value !== 'object') return 'null';
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableText((value as Record<string, unknown>)[k], depth + 1)}`)
    .join(',')}}`;
}

/** Freezes a value and everything inside it. */
export function deepFreeze<T>(value: T, depth = 0): T {
  if (value === null || typeof value !== 'object' || depth > MAX_DEPTH + 64 || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const v of Object.values(value as object)) deepFreeze(v, depth + 1);
  return value;
}

export function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
