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
