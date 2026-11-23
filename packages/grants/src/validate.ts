/**
 * Shape checks for untrusted input. Nothing here consults an object's
 * prototype chain: only own, enumerable data properties of plain objects
 * count, so keys such as `__proto__` and `constructor` are ordinary data.
 */

import { fail } from './errors.ts';
import type { GrantErrorReason } from './errors.ts';
import type { AppRef, PrincipalKind, PrincipalRef, Rate } from './model.ts';
import { isPositiveDuration, parseDuration } from './time.ts';

export const NAME_RE = /^(?!(?:true|false|null|in)$)[a-z][a-zA-Z0-9]*$/;
const SEGMENT = '(?!(?:true|false|null|in)(?![a-zA-Z0-9]))[a-z][a-zA-Z0-9]*';
export const SCOPE_RE = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})*$`);
export const QUALIFIED_CONTRACT_RE = new RegExp(`^[a-z0-9-]+(?:\\.[a-z0-9-]+)+:${SEGMENT}$`);
/** `scheme://host[:port]`, lowercase, with no user information, path, query or fragment. */
export const ORIGIN_RE = /^[a-z][a-z0-9+.-]*:\/\/(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/;

/** An opaque basis a host attaches to a capability or code grant: 1 to 128 characters of a safe set. */
export const BASIS_RE = /^[A-Za-z0-9:_=+/.-]{1,128}$/;

/** The digest of a resource's bytes: `sha256-` and the base64url SHA-256, without padding. */
export const DIGEST_RE = /^sha256-[A-Za-z0-9_-]{43}$/;

/** Longest id, name or text accepted from callers. */
export const MAX_ID_LENGTH = 256;
export const MAX_TEXT_LENGTH = 4096;

const hasOwn = Object.prototype.hasOwnProperty;

export const PRINCIPAL_KINDS: readonly PrincipalKind[] = ['person', 'agent', 'app'];

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function own(o: object, key: string): unknown {
  return hasOwn.call(o, key) ? (o as Record<string, unknown>)[key] : undefined;
}

/** Marks a member that is an accessor rather than a data property. */
export const ACCESSOR: unique symbol = Symbol('accessor');

/**
 * The value of an own data property, `undefined` when there is none, or
 * `ACCESSOR` when the member is an accessor: an accessor could answer
 * differently each time it is read, so callers refuse it.
 */
export function ownData(o: object, key: string): unknown {
  const desc = Object.getOwnPropertyDescriptor(o, key);
  if (desc === undefined) return undefined;
  return 'value' in desc ? desc.value : ACCESSOR;
}

export function hasOwnKey(o: Record<string, unknown>, key: string): boolean {
  return hasOwn.call(o, key) && o[key] !== undefined;
}

/** Throws unless every own key of `o` is in `allowed`. Members holding `undefined` count as absent. */
export function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], what: string, reason: GrantErrorReason = 'invalid'): void {
  for (const key of Reflect.ownKeys(o)) {
    if (typeof key !== 'string') fail(reason, `${what} has a symbol key`);
    if (o[key] === undefined) continue;
    if (!allowed.includes(key)) fail(reason, `${what} has an unknown key ${JSON.stringify(key)}`);
  }
}

export function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH;
}

export function isName(v: unknown): v is string {
  return typeof v === 'string' && NAME_RE.test(v);
}

/**
 * Whether a value names an action or a state entry as an access list does:
 * a name, or `part.name` for an action or entry that a part of the app
 * exports. Deeper paths are not names: a definition sees only what its own
 * parts export.
 */
export function isAccessName(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const dot = v.indexOf('.');
  if (dot < 0) return NAME_RE.test(v);
  return NAME_RE.test(v.slice(0, dot)) && NAME_RE.test(v.slice(dot + 1));
}

export function isBasis(v: unknown): v is string {
  return typeof v === 'string' && BASIS_RE.test(v);
}

export function isDigest(v: unknown): v is string {
  return typeof v === 'string' && DIGEST_RE.test(v);
}

export function isScope(v: unknown): v is string {
  return typeof v === 'string' && v.length <= MAX_ID_LENGTH && SCOPE_RE.test(v);
}

export function isText(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_TEXT_LENGTH;
}

export function isAppRef(v: unknown): v is AppRef {
  return isPlainObject(v) && isId(own(v, 'id')) && isId(own(v, 'instance'));
}

export function readAppRef(v: unknown, what: string, reason: GrantErrorReason = 'invalid'): AppRef {
  if (!isPlainObject(v)) fail(reason, `${what} must be an object`);
  onlyKeys(v, ['id', 'instance'], what, reason);
  const id = own(v, 'id');
  const instance = own(v, 'instance');
  if (!isId(id) || !isId(instance)) fail(reason, `${what} needs a non-empty id and instance`);
  return { id, instance };
}

export function isPrincipalRef(v: unknown): v is PrincipalRef {
  return isPlainObject(v) && isId(own(v, 'id')) && PRINCIPAL_KINDS.includes(own(v, 'kind') as PrincipalKind);
}

/** Reads `{ id, kind }` from a principal or principal reference, ignoring other members. Each member is read once. */
export function readPrincipalRef(v: unknown, what: string, reason: GrantErrorReason = 'invalid'): PrincipalRef {
  const ref = principalRefOf(v);
  if (ref === undefined) fail(reason, `${what} must be a principal with an id and a kind of person, agent or app`);
  return ref;
}

/** `{ id, kind }` of a principal, reading each member once, or `undefined` when malformed or when either is an accessor. */
export function principalRefOf(v: unknown): PrincipalRef | undefined {
  if (!isPlainObject(v)) return undefined;
  const id = ownData(v, 'id');
  const kind = ownData(v, 'kind');
  if (!isId(id) || !PRINCIPAL_KINDS.includes(kind as PrincipalKind)) return undefined;
  return { id, kind: kind as PrincipalKind };
}

/**
 * Copies the own data properties of a plain object, reading each exactly
 * once and without invoking accessors. Throws for accessors, symbols and
 * anything that is not a plain object.
 */
export function readOnce(v: unknown, what: string): Record<string, unknown> {
  if (!isPlainObject(v)) fail('invalid', `${what} must be an object`);
  const out: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(v)) {
    if (typeof key !== 'string') fail('invalid', `${what} has a symbol key`);
    const desc = Object.getOwnPropertyDescriptor(v, key);
    if (desc === undefined || !desc.enumerable) continue;
    if (!('value' in desc)) fail('invalid', `${what} has an accessor property ${JSON.stringify(key)}`);
    Object.defineProperty(out, key, { value: desc.value, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Reads a strict `{ id, kind }` reference, as stored in a snapshot. */
export function readStrictPrincipalRef(v: unknown, what: string, reason: GrantErrorReason): PrincipalRef {
  if (!isPlainObject(v)) fail(reason, `${what} must be an object`);
  onlyKeys(v, ['id', 'kind'], what, reason);
  return readPrincipalRef(v, what, reason);
}

export function sameRef(a: PrincipalRef, b: PrincipalRef): boolean {
  return a.id === b.id && a.kind === b.kind;
}

export function sameApp(a: AppRef | undefined, b: AppRef | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.id === b.id && a.instance === b.instance;
}

export function samePath(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((s, i) => s === y[i]);
}

/** A list of distinct items that each pass `check`. */
export function readUniqueList(v: unknown, check: (x: unknown) => boolean, what: string, opts: { nonEmpty: boolean }, reason: GrantErrorReason = 'invalid'): string[] {
  if (!Array.isArray(v)) fail(reason, `${what} must be an array`);
  if (opts.nonEmpty && v.length === 0) fail(reason, `${what} must not be empty`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (!hasOwn.call(v, i)) fail(reason, `${what} has a hole`);
    const x: unknown = v[i];
    if (!check(x)) fail(reason, `${what} has an invalid entry ${JSON.stringify(x)}`);
    if (seen.has(x as string)) fail(reason, `${what} lists ${JSON.stringify(x)} twice`);
    seen.add(x as string);
    out.push(x as string);
  }
  return out;
}

/** A part path: a non-empty list of names. An empty list means the root and is normalized to `undefined`. */
export function readPartPath(v: unknown, what: string, reason: GrantErrorReason = 'invalid'): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) fail(reason, `${what} must be an array of part names`);
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    const x: unknown = hasOwn.call(v, i) ? v[i] : undefined;
    if (!isName(x)) fail(reason, `${what} has an invalid part name`);
    out.push(x);
  }
  return out.length === 0 ? undefined : out;
}

export function readRate(v: unknown, what: string, reason: GrantErrorReason = 'invalid'): Rate {
  if (!isPlainObject(v)) fail(reason, `${what} must be an object`);
  onlyKeys(v, ['count', 'per'], what, reason);
  const count = own(v, 'count');
  const per = own(v, 'per');
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) {
    fail(reason, `${what}.count must be an integer of at least 1`);
  }
  const parsed = parseDuration(per);
  if (parsed === undefined || !isPositiveDuration(parsed)) fail(reason, `${what}.per must be a positive ISO 8601 duration`);
  return { count, per: per as string };
}

export function readDuration(v: unknown, what: string, reason: GrantErrorReason = 'invalid'): string {
  const parsed = parseDuration(v);
  if (parsed === undefined || !isPositiveDuration(parsed)) fail(reason, `${what} must be a positive ISO 8601 duration`);
  return v as string;
}

/** Compares strings by Unicode code point. */
export function compareCodePoints(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const p = (x[i] as string).codePointAt(0) as number;
    const q = (y[i] as string).codePointAt(0) as number;
    if (p !== q) return p < q ? -1 : 1;
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

const MAX_JSON_DEPTH = 256;

/**
 * Copies a JSON value into fresh plain objects and arrays. Object members
 * holding `undefined` are dropped, negative zero becomes zero, and anything
 * else outside JSON (functions, symbols, non-finite numbers, class
 * instances, cycles, holes) throws a `TypeError`.
 */
export function cloneJson(value: unknown, depth = 0, seen: Set<object> = new Set()): unknown {
  if (depth > MAX_JSON_DEPTH) throw new TypeError('value is nested too deeply');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('value holds a non-finite number');
    return value === 0 ? 0 : value;
  }
  if (typeof value !== 'object') throw new TypeError(`value holds a ${typeof value}, which is not JSON`);
  if (seen.has(value)) throw new TypeError('value holds a cycle');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i++) {
        if (!hasOwn.call(value, i) || value[i] === undefined) throw new TypeError('value holds an array hole or undefined element');
        out.push(cloneJson(value[i], depth + 1, seen));
      }
      return out;
    }
    if (!isPlainObject(value)) throw new TypeError('value holds an object that is not plain JSON');
    const out: Record<string, unknown> = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') throw new TypeError('value holds a symbol key');
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc === undefined || !desc.enumerable) continue;
      if (!('value' in desc)) throw new TypeError('value holds an accessor property');
      if (desc.value === undefined) continue;
      Object.defineProperty(out, key, { value: cloneJson(desc.value, depth + 1, seen), enumerable: true, writable: true, configurable: true });
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) {
    for (const key of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[key]);
    Object.freeze(v);
  }
  return v;
}
