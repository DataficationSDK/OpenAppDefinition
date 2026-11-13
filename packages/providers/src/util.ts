/**
 * Shared helpers for the reference providers: defensive input reading,
 * plain JSON copies, cancellation, time and ids. Operation input and config
 * are treated as untrusted data that an app author controls, so every reader
 * here refuses anything that is not plain JSON of the expected shape, and
 * every error carries a message that is safe to show to a person.
 */
import type { Clock } from '@openappdefinition/runtime';
import type { AppRef, Principal } from '@openappdefinition/runtime';

/** The catalog every reference provider implements a contract of. */
export const CORE_CATALOG = 'org.openappdefinition.core';
/** The core catalog version the reference providers implement. */
export const CORE_VERSION = '0.1.0';

/** A source of fresh, unique identifiers. */
export type IdSource = () => string;

/** What every provider operation receives from its host. */
export interface CallContext {
  principal: Principal;
  signal: AbortSignal;
}

/** What `connect` receives from its host. */
export interface ConnectContext {
  app: AppRef;
  alias: string;
  /**
   * Part names from the root to the definition that declares the
   * capability; empty for the root app, and empty when the host does not
   * say.
   */
  part: string[];
}

/**
 * The only error type the providers throw. Its message is written for the
 * person using the app and never contains a secret or another app's data.
 */
export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function fail(message: string): never {
  throw new ProviderError(message);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** Sets an own data property, so a key such as `__proto__` stays plain data. */
export function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

const MAX_DEPTH = 64;
const MAX_NODES = 200_000;

/**
 * A deep copy of a value that must be plain JSON: null, booleans, finite
 * numbers, strings, arrays and plain objects with own data properties. The
 * copy is detached from the caller, so later changes on either side are not
 * seen by the other. Throws `ProviderError` naming `what` otherwise.
 */
export function plainJson(value: unknown, what = 'the value'): unknown {
  let nodes = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (++nodes > MAX_NODES) fail(`${what} is too large`);
    if (depth > MAX_DEPTH) fail(`${what} is nested too deeply`);
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) fail(`${what} contains a number that is not finite`);
      return Object.is(v, -0) ? 0 : v;
    }
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      const n = v.length;
      for (let i = 0; i < n; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (d === undefined || !('value' in d)) fail(`${what} is not plain data`);
        out.push(walk(d.value, depth + 1));
      }
      return out;
    }
    if (typeof v === 'object') {
      const proto = Object.getPrototypeOf(v) as unknown;
      if (proto !== Object.prototype && proto !== null) fail(`${what} is not plain data`);
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v)) {
        const d = Object.getOwnPropertyDescriptor(v, key);
        if (d === undefined || !('value' in d)) fail(`${what} is not plain data`);
        if (d.value === undefined) continue;
        define(out, key, walk(d.value, depth + 1));
      }
      return out;
    }
    return fail(`${what} is not plain data`);
  };
  return walk(value, 0);
}

/** Like `plainJson`, and the result must be an object. */
export function plainObject(value: unknown, what: string): Record<string, unknown> {
  const v = value === undefined || value === null ? {} : plainJson(value, what);
  if (!isObject(v)) fail(`${what} must be an object`);
  return v;
}

/**
 * Reads an operation's input: a plain object with no field outside
 * `allowed`. A missing input reads as an empty object.
 */
export function readInput(input: unknown, operation: string, allowed: readonly string[]): Record<string, unknown> {
  const v = plainObject(input, `the input of ${operation}`);
  for (const key of Object.keys(v)) {
    if (!allowed.includes(key)) fail(`${operation} does not take a field named ${JSON.stringify(key.slice(0, 64))}`);
  }
  return v;
}

/** Characters no short text field may contain: C0 controls other than tab, newline and carriage return, and DEL. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export interface StringRule {
  /** Shortest allowed length. Default 0. */
  min?: number;
  /** Longest allowed length in UTF-16 code units. */
  max: number;
  /** Refuse every control character, including tab and line breaks. */
  singleLine?: boolean;
}

export function readString(value: unknown, name: string, rule: StringRule): string {
  if (typeof value !== 'string') fail(`${name} must be text`);
  if (value.length < (rule.min ?? 0)) fail(rule.min === 1 ? `${name} must not be empty` : `${name} is too short`);
  if (value.length > rule.max) fail(`${name} is longer than ${rule.max} characters`);
  if (rule.singleLine === true ? /[\u0000-\u001f\u007f]/.test(value) : CONTROL.test(value)) fail(`${name} contains control characters`);
  return value;
}

export function optionalString(value: unknown, name: string, rule: StringRule): string | undefined {
  return value === undefined ? undefined : readString(value, name, rule);
}

export function readEnum<T extends string>(value: unknown, name: string, values: readonly T[], fallback?: T): T {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) fail(`${name} must be one of ${values.join(', ')}`);
  return value as T;
}

export function readBoolean(value: unknown, name: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(`${name} must be true or false`);
  return value;
}

export function readInteger(value: unknown, name: string, min: number, max: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) fail(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}

/** A positive integer option for a factory, or its default. Throws `TypeError` for a host mistake. */
export function limitOption(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer`);
  return value;
}

// Cancellation

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) fail('the operation was cancelled');
}

/**
 * Settles with `work`, or rejects as soon as `signal` aborts. The caller is
 * responsible for stopping the work itself; this only stops the wait.
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work;
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(new ProviderError('the operation was cancelled'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new ProviderError('the operation was cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/**
 * Runs a host callback and turns anything it throws into a safe, fixed
 * message, so a host error text (which might name paths, devices or
 * accounts) never reaches the app. A `ProviderError` passes through.
 */
export async function hostCallback<T>(fn: () => T | Promise<T>, signal: AbortSignal | undefined, failure: string): Promise<T> {
  throwIfAborted(signal);
  let work: Promise<T>;
  try {
    work = Promise.resolve(fn());
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    return fail(failure);
  }
  try {
    return await untilAborted(work, signal);
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    return fail(failure);
  }
}

// Context

/** Checks the connect context a host passed and returns the app reference. */
export function readConnect(ctx: unknown): ConnectContext {
  if (!isObject(ctx)) throw new ProviderError('the provider was connected without an app');
  const app = ctx['app'];
  const alias = ctx['alias'];
  if (!isObject(app) || typeof app['id'] !== 'string' || typeof app['instance'] !== 'string' || typeof alias !== 'string') {
    throw new ProviderError('the provider was connected without an app');
  }
  // Hosts that do not pass a part path, or pass one that is not a list of names, are treated as the root.
  const raw = ctx['part'];
  const part = Array.isArray(raw) && raw.length <= 16 && raw.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 200 && !p.includes('.')) ? [...(raw as string[])] : [];
  return { app: { id: app['id'], instance: app['instance'] }, alias, part };
}

/** A key that names one app instance; sessions of the same instance share it. */
export function instanceKey(app: AppRef): string {
  return JSON.stringify([app.id, app.instance]);
}

/** The principal a call is made by, checked to be a principal. */
export function readPrincipal(ctx: unknown): Principal {
  const p = isObject(ctx) ? ctx['principal'] : undefined;
  if (!isObject(p) || typeof p['id'] !== 'string' || typeof p['kind'] !== 'string') fail('the call has no principal');
  return p as unknown as Principal;
}

export function readSignal(ctx: unknown): AbortSignal | undefined {
  const s = isObject(ctx) ? ctx['signal'] : undefined;
  return s instanceof AbortSignal ? s : undefined;
}

/**
 * The person a principal ultimately acts for: the principal itself when it
 * is a person, otherwise the first person along its `onBehalfOf` chain.
 * Undefined when the chain reaches no person.
 */
export function actingPerson(principal: Principal): Principal | undefined {
  let p: Principal | null | undefined = principal;
  for (let depth = 0; p !== null && p !== undefined && depth < 32; depth++) {
    if (isObject(p) && p.kind === 'person' && typeof p.id === 'string') return p;
    p = isObject(p) ? (p.onBehalfOf as Principal | null | undefined) : undefined;
  }
  return undefined;
}

// Time

const DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

/** Milliseconds since the epoch of an OAD datetime, or NaN when it is not one. */
export function msFromIso(value: string): number {
  if (typeof value !== 'string' || value.length > 64) return Number.NaN;
  const m = DATETIME.exec(value);
  if (m === null) return Number.NaN;
  const fraction = m[7] === undefined ? '' : `.${m[7].slice(0, 3)}`;
  const normalized = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${fraction}${m[8]}`;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return Number.NaN;
  // Date.parse rolls invalid calendar days over; a round trip of the date part catches that.
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (day.getUTCFullYear() !== Number(m[1]) || day.getUTCMonth() !== Number(m[2]) - 1 || day.getUTCDate() !== Number(m[3])) return Number.NaN;
  if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59) return Number.NaN;
  return ms;
}

/** The canonical UTC form of an instant, as the runtime's clocks give it. */
export function isoFromMs(ms: number): string {
  const iso = new Date(ms).toISOString();
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso;
}

/** The current instant of a clock, in ms. */
export function clockMs(clock: Clock): number {
  const ms = msFromIso(clock.now());
  if (!Number.isFinite(ms)) throw new ProviderError('the host clock gave an invalid time');
  return ms;
}

const DURATION = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,9})?)S)?)?$/;

/**
 * The length of a non-negative ISO 8601 duration in ms, counting a year as
 * 365 days and a month as 30 days, or NaN when it is malformed or negative.
 */
export function durationMs(value: unknown): number {
  if (typeof value !== 'string' || value.length > 64) return Number.NaN;
  const m = DURATION.exec(value);
  if (m === null || value === 'P' || value.endsWith('T')) return Number.NaN;
  const n = (s: string | undefined): number => (s === undefined ? 0 : Number(s));
  const seconds = n(m[1]) * 365 * 86400 + n(m[2]) * 30 * 86400 + n(m[3]) * 7 * 86400 + n(m[4]) * 86400 + n(m[5]) * 3600 + n(m[6]) * 60 + n(m[7]);
  return Number.isFinite(seconds) ? seconds * 1000 : Number.NaN;
}

/** The default id source: random UUIDs from the platform's `crypto`. */
export function randomIds(): IdSource {
  return () => crypto.randomUUID();
}

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * An id source of unguessable ids: `bytes` random bytes (default 16, that is
 * 128 bits, and never fewer) from the platform's `crypto`, written in
 * base64url without padding.
 */
export function secretIds(bytes = 16): IdSource {
  const n = Number.isSafeInteger(bytes) && bytes >= 16 && bytes <= 64 ? bytes : 16;
  return () => {
    const b = crypto.getRandomValues(new Uint8Array(n));
    let out = '';
    let acc = 0;
    let bits = 0;
    for (const byte of b) {
      acc = (acc << 8) | byte;
      bits += 8;
      while (bits >= 6) {
        bits -= 6;
        out += BASE64URL[(acc >> bits) & 63];
      }
      acc &= (1 << bits) - 1;
    }
    if (bits > 0) out += BASE64URL[(acc << (6 - bits)) & 63];
    return out;
  };
}

/** Reads a fresh id from an id source and checks it is usable. */
export function nextId(ids: IdSource): string {
  const id = ids();
  if (typeof id !== 'string' || id.length === 0 || id.length > 200) throw new ProviderError('the host could not issue an identifier');
  return id;
}

/** Calls each listener with its own copy of a payload; a listener that throws does not stop the others. */
export function notifyAll(listeners: Iterable<(payload: unknown) => void>, payload: unknown): void {
  for (const l of [...listeners]) {
    try {
      l(structuredClone(payload));
    } catch {
      // A failing listener is the listener's problem; delivery to the rest continues.
    }
  }
}

/** A bounded list that drops its oldest entries. */
export class Ring<T> {
  private readonly items: T[] = [];
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  push(item: T): void {
    this.items.push(item);
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
  }

  list(): T[] {
    return [...this.items];
  }

  clear(): void {
    this.items.length = 0;
  }

  get size(): number {
    return this.items.length;
  }
}

/** A provider instance's own lifecycle: calls fail once it is disposed. */
export class Connection {
  disposed = false;
  private readonly cleanups: (() => void)[] = [];

  check(): void {
    if (this.disposed) fail('the capability has been disconnected');
  }

  onDispose(fn: () => void): void {
    if (this.disposed) {
      fn();
      return;
    }
    this.cleanups.push(fn);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const fn of this.cleanups.splice(0).reverse()) {
      try {
        fn();
      } catch {
        // Cleanup continues past a failing step.
      }
    }
  }
}

/** A listener registry keyed by event name, with an unsubscribe for each listener. */
export class Listeners {
  private readonly map = new Map<string, Set<(payload: unknown) => void>>();

  add(event: string, listener: (payload: unknown) => void): () => void {
    let set = this.map.get(event);
    if (set === undefined) {
      set = new Set();
      this.map.set(event, set);
    }
    const s = set;
    s.add(listener);
    return () => {
      s.delete(listener);
    };
  }

  get(event: string): Set<(payload: unknown) => void> {
    return this.map.get(event) ?? new Set();
  }

  count(event: string): number {
    return this.map.get(event)?.size ?? 0;
  }

  clear(): void {
    this.map.clear();
  }
}
