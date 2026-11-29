/**
 * Shared helpers for the reference providers: defensive input reading,
 * plain JSON copies, cancellation, time and ids. Operation input and config
 * are treated as untrusted data that an app author controls, so every reader
 * here refuses anything that is not plain JSON of the expected shape, and
 * every error carries a message that is safe to show to a person.
 */
import type { Clock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, PersonRef, Principal, ProviderInstance } from '@openappdefinition/runtime';

/** The catalog every reference provider implements a contract of. */
export const CORE_CATALOG = 'org.openappdefinition.core';
/** The core catalog version the reference providers implement. */
export const CORE_VERSION = '0.2.0';

/**
 * The name each provider of this package gives itself when the host gives
 * it none: what serves the capability, as a person would say it, shown to
 * the person who answers a permission request. Providers that answer from
 * sample data say so.
 */
export const DEFAULT_PROVIDER_NAMES = {
  notify: 'Notifications sent by this host',
  scheduler: 'Wake-ups timed by this host',
  http: 'Requests to the web',
  files: 'Files kept by this host',
  media: 'Photos and recordings taken through this host',
  location: "This device's location",
  directory: "People listed in this host's directory",
  records: 'Records kept by this host',
  share: 'Sharing through this host',
  clipboard: 'A clipboard kept by this host',
  sample: 'Sample data, not a real service',
} as const;

/**
 * Why nobody is asked for a capability answered from sample data or by a
 * demonstration provider, completing "Not asked: ..." (`ProviderInstance.contained`).
 */
export const SAMPLE_NOT_ASKED = 'sample data, not a real service';

/** Why nobody is asked to let an app notify the person, when the host shows its notices inside the app and by itself passes none on. */
export const NOTICES_NOT_ASKED = 'notices are shown inside this app';

/**
 * The promise that everything done under each of these scopes stays inside
 * the app, with one phrase for all of them, as `ProviderInstance.contained`
 * says it. Frozen.
 */
export function containedScopes(scopes: Iterable<string>, phrase: string): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const s of scopes) out[s] = phrase;
  return Object.freeze(out);
}

/**
 * A connection that answers as `inner` does and makes the promise that
 * everything done under every scope of its contract stays inside the app:
 * for a capability a host answers from sample data that is nobody's.
 */
export function keptInside(inner: ProviderInstance, scopes: Iterable<string>, phrase: string): ProviderInstance {
  const out: ProviderInstance = {
    contained: containedScopes(scopes, phrase),
    call: (operation, input, ctx) => inner.call(operation, input, ctx),
    dispose: () => inner.dispose?.(),
  };
  if (typeof inner.subscribe === 'function') (out as { subscribe?: ProviderInstance['subscribe'] }).subscribe = (event, listener) => inner.subscribe!(event, listener);
  return out;
}

/**
 * The same providers, as a host whose services are real would bind them: no
 * connection promises that anything stays inside the app.
 */
export function withoutPromises(providers: readonly CapabilityProvider[]): CapabilityProvider[] {
  return providers.map((p) => {
    const out = Object.create(p) as CapabilityProvider;
    out.connect = async (config, ctx) => {
      const inner = await p.connect(config, ctx);
      const instance: ProviderInstance = { call: (operation, input, c) => inner.call(operation, input, c), dispose: () => inner.dispose?.() };
      if (typeof inner.subscribe === 'function') (instance as { subscribe?: ProviderInstance['subscribe'] }).subscribe = (event, listener) => inner.subscribe!(event, listener);
      return instance;
    };
    return out;
  });
}

/** Most characters of a provider's name. */
export const MAX_PROVIDER_NAME = 80;

/**
 * A provider's name: the host's own when given, trimmed, which must be
 * plain text of 1 to `MAX_PROVIDER_NAME` characters with no control
 * characters, or the default.
 */
export function providerName(given: unknown, fallback: string): string {
  if (given === undefined) return fallback;
  if (typeof given !== 'string') throw new TypeError('name must be text');
  const name = given.trim();
  const length = [...name].length;
  if (length === 0 || length > MAX_PROVIDER_NAME || /[\u0000-\u001f\u007f-\u009f]/.test(name)) {
    throw new TypeError(`name must be 1 to ${MAX_PROVIDER_NAME} characters of plain text`);
  }
  return name;
}

/** A source of fresh, unique identifiers. */
export type IdSource = () => string;

/**
 * What every provider operation receives from its host: the principal
 * acting, the person the call is made for (null when the work acts for no
 * person), the cancellation signal and, for a call step that carries one,
 * its `once` key.
 */
export interface CallContext {
  principal: Principal;
  person: PersonRef | null;
  signal: AbortSignal;
  once?: string;
  /** Whom the work of the call belongs to, as the event context of an event the call schedules. */
  about?: { person?: { id: string; name?: string } };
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

/** The error codes a provider failure stands for (core section 17). */
export type ProviderErrorCode = 'capability.failed' | 'capability.unavailable';

/**
 * The only error type the providers throw. Its message is written for the
 * person using the app and never contains a secret or another app's data.
 * `code` says what the failure stands for: `capability.unavailable` when the
 * host cannot carry the operation out at all (an interactive operation with
 * no interaction interface), `capability.failed` otherwise.
 */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;

  constructor(message: string, code: ProviderErrorCode = 'capability.failed') {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
  }
}

export function fail(message: string): never {
  throw new ProviderError(message);
}

/** Fails with `capability.unavailable`. */
export function unavailable(message: string): never {
  throw new ProviderError(message, 'capability.unavailable');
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

const PERSON_ID = /^[^\u0000-\u001f\u007f]{1,256}$/;

/**
 * The person a call is made for, from `CallContext.person`: `{ id, name }`,
 * or null when the work acts for no person. Never derived from anything
 * else, so a provider cannot mistake an agent or the app for a person. A
 * malformed person fails the call.
 */
export function readPerson(ctx: unknown): PersonRef | null {
  const p = isObject(ctx) ? ctx['person'] : undefined;
  if (p === null || p === undefined) return null;
  if (!isObject(p) || typeof p['id'] !== 'string' || !PERSON_ID.test(p['id'])) fail('the call names a person that is not valid');
  const name = typeof p['name'] === 'string' && p['name'].length > 0 && p['name'].length <= 4096 ? p['name'] : p['id'];
  return { id: p['id'], name };
}

/** The person a call is made for; fails when the work acts for no person. */
export function requirePerson(ctx: unknown, what = 'this operation'): PersonRef {
  const person = readPerson(ctx);
  if (person === null) fail(`${what} acts for a person, and this work acts for no person`);
  return person;
}

/**
 * The `once` key of a call, when the host passed one: a string of 1 to 200
 * code points. Anything else fails the call.
 */
export function readOnce(ctx: unknown): string | undefined {
  const k = isObject(ctx) ? ctx['once'] : undefined;
  if (k === undefined) return undefined;
  if (typeof k !== 'string') fail('the once key must be text');
  const n = [...k].length;
  if (n < 1 || n > 200) fail('the once key must be 1 to 200 characters');
  return k;
}

/**
 * The agent that started the work of a call, if any: the acting principal
 * when it is an agent, or the first agent along its `onBehalfOf` chain.
 */
export function agentOf(principal: Principal): { id: string; name?: string } | null {
  let p: unknown = principal;
  for (let depth = 0; isObject(p) && depth < 32; depth++) {
    if (p['kind'] === 'agent' && typeof p['id'] === 'string') {
      return typeof p['name'] === 'string' ? { id: p['id'], name: p['name'] } : { id: p['id'] };
    }
    p = p['onBehalfOf'];
  }
  return null;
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

/** Canonical JSON text: object keys sorted, so equal values have equal text. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** The length of a value's JSON text, or Infinity when it has none (too deep, cyclic, not data). */
export function jsonSize(v: unknown): number {
  try {
    const t = JSON.stringify(v);
    return typeof t === 'string' ? t.length : 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * How deeply a parsed JSON value nests, counted without recursion and
 * stopping as soon as it passes `limit`, so a hostile document cannot
 * exhaust the stack. Returns `limit + 1` for anything deeper.
 */
export function depthOf(value: unknown, limit: number): number {
  let deepest = 0;
  const stack: [unknown, number][] = [[value, 0]];
  let visited = 0;
  while (stack.length > 0) {
    const [v, d] = stack.pop()!;
    if (++visited > MAX_NODES * 10) return limit + 1;
    if (d > deepest) deepest = d;
    if (deepest > limit) return limit + 1;
    if (v !== null && typeof v === 'object') for (const x of Object.values(v as object)) if (x !== null && typeof x === 'object') stack.push([x, d + 1]);
  }
  return deepest;
}

/**
 * A list that keeps its newest entries within a count and a byte budget.
 * An entry larger than the whole budget is not kept.
 */
export class BoundedLog<T> {
  private readonly items: { item: T; bytes: number }[] = [];
  private bytes = 0;
  private readonly limit: number;
  private readonly maxBytes: number;

  constructor(limit: number, maxBytes: number) {
    this.limit = limit;
    this.maxBytes = maxBytes;
  }

  /** Adds an entry of the given size; false when it alone is larger than the budget. */
  push(item: T, bytes: number): boolean {
    if (!(bytes <= this.maxBytes)) return false;
    this.items.push({ item, bytes });
    this.bytes += bytes;
    while (this.items.length > this.limit || this.bytes > this.maxBytes) this.bytes -= this.items.shift()!.bytes;
    return true;
  }

  list(): T[] {
    return this.items.map((x) => x.item);
  }

  clear(): void {
    this.items.length = 0;
    this.bytes = 0;
  }

  get size(): number {
    return this.items.length;
  }

  get byteSize(): number {
    return this.bytes;
  }
}

/** The SHA-256 of a text, in hex, from the platform's `crypto`. */
export async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  let out = '';
  for (const b of digest) out += b.toString(16).padStart(2, '0');
  return out;
}

/** How long a provider remembers an effect made under a `once` key: 30 days. */
export const ONCE_KEEP_MS = 30 * 86_400_000;
/** The largest answer to an effect a provider keeps to answer a repeat with, as JSON text. */
export const ONCE_MAX_ANSWER = 16 * 1024;

interface OnceEntry {
  digest: string;
  at: number;
  made: boolean;
  /** The first answer as JSON text, when it was small enough to keep. */
  answer?: string;
  bytes: number;
  pending?: Promise<void>;
}

/** Bytes an entry costs beyond its answer: its identity and digest. */
const ONCE_ENTRY_BYTES = 256;

/**
 * The effects one instance made under `once` keys (contracts section 4): an
 * effect is performed once per identity, and a repeat with an equal input is
 * answered as the first call was. The input is kept only as its SHA-256. A
 * repeat with a different input is refused, a repeat while the first is in
 * progress waits for it, and a call that failed before its effect was made
 * is forgotten so it can be tried again.
 *
 * The work calls `made()` the moment its effect has happened; from then on
 * the effect stays recorded whatever happens to the answer. An answer up to
 * `ONCE_MAX_ANSWER` is kept to answer a repeat with; for a larger one, or
 * an effect whose answer never came back, a repeat is refused saying the
 * effect was already made. At most `max` effects and `maxBytes` bytes are
 * remembered, each for 30 days; the oldest are forgotten first.
 */
export class OnceLog {
  private readonly entries = new Map<string, OnceEntry>();
  private readonly max: number;
  private readonly maxBytes: number;
  private bytes = 0;
  private readonly now: () => number;

  constructor(max: number, maxBytes: number, now: () => number) {
    this.max = max;
    this.maxBytes = maxBytes;
    this.now = now;
  }

  get size(): number {
    return this.entries.size;
  }

  get byteSize(): number {
    return this.bytes;
  }

  async run<T>(identity: string, input: unknown, work: (made: () => void) => Promise<T>): Promise<T> {
    const digest = await sha256(canonical(input));
    for (let round = 0; round < 3; round++) {
      this.expire();
      const e = this.entries.get(identity);
      if (e === undefined) break;
      if (e.digest !== digest) fail('this effect was already made under the same once key with a different input');
      if (e.pending === undefined) {
        if (e.answer === undefined) fail('this effect was already made under the same once key');
        return JSON.parse(e.answer) as T;
      }
      await e.pending;
    }
    if (this.entries.has(identity)) fail('this effect is still in progress under the same once key');
    let settle: () => void = () => {};
    const entry: OnceEntry = { digest, at: this.now(), made: false, bytes: ONCE_ENTRY_BYTES + identity.length, pending: new Promise<void>((r) => (settle = r)) };
    this.entries.set(identity, entry);
    this.bytes += entry.bytes;
    this.trim(entry);
    try {
      const answer = await work(() => {
        entry.made = true;
      });
      entry.made = true;
      let text: string | undefined;
      try {
        text = JSON.stringify(answer ?? null);
      } catch {
        text = undefined;
      }
      if (text !== undefined && text.length <= ONCE_MAX_ANSWER) {
        entry.answer = text;
        entry.bytes += text.length;
        this.bytes += text.length;
        this.trim(entry);
      }
      return answer;
    } catch (e) {
      // An effect that was made stays recorded, so a repeat cannot make it twice.
      if (!entry.made && this.entries.get(identity) === entry) this.drop(identity);
      throw e;
    } finally {
      delete entry.pending;
      settle();
    }
  }

  private drop(key: string): void {
    const e = this.entries.get(key);
    if (e === undefined) return;
    this.entries.delete(key);
    this.bytes -= e.bytes;
  }

  /** Forgets the oldest entries, never `keep`, until within the count and the byte budget. */
  private trim(keep: OnceEntry): void {
    for (const [k, e] of this.entries) {
      if (this.entries.size <= this.max && this.bytes <= this.maxBytes) return;
      if (e !== keep && e.pending === undefined) this.drop(k);
    }
  }

  private expire(): void {
    const now = this.now();
    for (const [k, e] of this.entries) {
      if (now - e.at <= ONCE_KEEP_MS) break;
      if (e.pending === undefined) this.drop(k);
    }
  }
}

/** Default limits of the `once` records of one instance. */
export const ONCE_MAX_EFFECTS = 1000;
export const ONCE_MAX_BYTES = 1024 * 1024;

/**
 * Once logs by instance, for a provider factory: each instance has its own,
 * kept across its connections, and at most `maxInstances` are kept (the
 * least recently used is forgotten).
 */
export class OnceLogs {
  private readonly logs = new Map<string, OnceLog>();
  private readonly now: () => number;
  private readonly maxInstances: number;

  constructor(now: () => number, maxInstances = 1000) {
    this.now = now;
    this.maxInstances = maxInstances;
  }

  of(app: AppRef): OnceLog {
    const key = instanceKey(app);
    let log = this.logs.get(key);
    if (log !== undefined) {
      this.logs.delete(key);
      this.logs.set(key, log);
      return log;
    }
    log = new OnceLog(ONCE_MAX_EFFECTS, ONCE_MAX_BYTES, this.now);
    this.logs.set(key, log);
    while (this.logs.size > this.maxInstances) this.logs.delete(this.logs.keys().next().value as string);
    return log;
  }

  /**
   * Runs `work` for a call: once per identity when the call carries a
   * `once` key, and plainly otherwise. `identity` names the effect within
   * the instance (the part, the alias, the operation and, for a personal
   * capability, the person); the key is added to it. `work` calls `made()`
   * as soon as its effect has happened.
   */
  run<T>(app: AppRef, ctx: unknown, identity: unknown[], input: unknown, work: (made: () => void) => Promise<T>): Promise<T> {
    const key = readOnce(ctx);
    if (key === undefined) return work(() => {});
    return this.of(app).run(JSON.stringify([...identity, key]), input, work);
  }
}

/**
 * Wraps a provider instance so that whatever its code throws reaches the
 * runtime as a `ProviderError`: anything else (a stack overflow, a bug) is
 * reported with a fixed message that names nothing.
 */
export function guarded<T extends { call(operation: string, input: unknown, ctx: never): Promise<unknown> }>(instance: T): T {
  const inner = instance.call.bind(instance);
  instance.call = (async (operation: string, input: unknown, ctx: never): Promise<unknown> => {
    try {
      return await inner(operation, input, ctx);
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new ProviderError('the capability failed unexpectedly');
    }
  }) as T['call'];
  return instance;
}
