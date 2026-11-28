/**
 * In-memory record collections and the reference provider for
 * `org.openappdefinition.core:records`.
 *
 * A collection belongs to the app instance that names it in
 * `config.collection` and is shared by every person of that instance:
 * records are not personal, and the provider keeps nothing per person.
 * Instances share nothing (core section 6.4), so two instances that name the
 * same collection get two collections, unless the host says a collection is
 * the host's own with `hostCollection`, in which case every instance that
 * names it reads and changes the same records. Every subscriber of a
 * collection hears `changed` after a write has succeeded, whoever made it,
 * with the `about` of the write call (a copy, whole and unchanged), so that
 * the change is a level of the cascade that made the write. A change no call
 * made (a seed, a restore, a write the host makes on the store directly)
 * comes with none.
 *
 * Paging uses keyset cursors: a cursor remembers the sort values and the
 * natural position of the last record on its page, and the next page starts
 * strictly after that point in the same order. While records change between
 * pages, a record that exists and keeps its sort values throughout is listed
 * exactly once; a record created, deleted or re-sorted meanwhile may or may
 * not be listed, and `total` is counted afresh for each page.
 */
import { MAX_ABOUT_BYTES, SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, EventContext, ProviderInstance } from '@openappdefinition/runtime';
import {
  guarded,
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  DEFAULT_PROVIDER_NAMES,
  OnceLogs,
  canonical,
  clockMs,
  instanceKey,
  jsonSize,
  define,
  fail,
  hasOwn,
  isObject,
  limitOption,
  nextId,
  plainJson,
  providerName,
  randomIds,
  readConnect,
  readEnum,
  readInput,
  readInteger,
  readSignal,
  readString,
  throwIfAborted,
} from './util.ts';
import type { IdSource } from './util.ts';

export type RecordValue = Record<string, unknown> & { id: string };

export interface RecordCondition {
  field: string;
  op: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'contains' | 'in';
  value: unknown;
}

export interface SortKey {
  field: string;
  direction: 'asc' | 'desc';
}

export interface RecordPage {
  items: RecordValue[];
  /** The cursor for the following page, or null when there is none. */
  next: string | null;
  total?: number;
}

export type MeasureOp = 'count' | 'sum' | 'min' | 'max' | 'avg';

export interface RecordMeasure {
  op: MeasureOp;
  field?: string;
}

export interface RecordAggregate {
  groups: { key: Record<string, unknown>; values: Record<string, unknown> }[];
  truncated: boolean;
}

/**
 * Where a collection lives: an app instance's own collection, or (with
 * `null`) one the host keeps for every instance that names it.
 */
export type CollectionOwner = AppRef | null;

export interface RecordChange {
  id: string;
  change: 'created' | 'updated' | 'deleted';
  record?: RecordValue;
}

/** A store's whole content as plain JSON. */
export interface RecordSnapshot {
  format: 'oad-records';
  version: 2;
  /** Every collection: its owner (an app instance, or null for the host's own), its name and its records in natural order. */
  collections: { owner: CollectionOwner; name: string; next: number; records: RecordValue[] }[];
}

/** The limits of a record store that its options leave unset, which a sample's records are checked against. */
export const RECORD_STORE_DEFAULTS = Object.freeze({ maxRecords: 10_000, maxRecordBytes: 256 * 1024, maxCollectionBytes: 16 * 1024 * 1024 });

/** Whether a value is a valid record id: text of 1 to 256 characters with no control characters. */
export function isRecordId(value: unknown): value is string {
  return typeof value === 'string' && value.length >= ID.min && value.length <= ID.max && !/[\u0000-\u001f\u007f]/.test(value);
}

export interface RecordStoreOptions {
  newId?: IdSource;
  /** Initial records of the host's own collections, by name. A seed record without an `id` is given one. */
  seed?: Record<string, Record<string, unknown>[]>;
  /** Most records in one collection. Default 10000. */
  maxRecords?: number;
  /** Largest record, measured as JSON text. Default 256 KiB. */
  maxRecordBytes?: number;
  /** Most collections in the store. Default 1000. */
  maxCollections?: number;
  /** Most bytes (JSON text) the records of one collection may take together. Default 16 MiB. */
  maxCollectionBytes?: number;
  /** Most bytes the collections of one instance may take together. Default 64 MiB. */
  maxInstanceBytes?: number;
  /** Most work one list, count or aggregate may do, in units of about one character examined or one comparison. Default 50 million. */
  maxWork?: number;
  /** Most bytes of records one page of a listing returns; a page stops early, with a cursor, rather than pass it. Default 4 MiB. */
  maxPageBytes?: number;
}

interface Entry {
  seq: number;
  record: RecordValue;
  bytes: number;
  /** The prepared keys of the record's list and object fields, computed once when it is written. */
  texts: Map<string, Key>;
}

interface Collection {
  owner: CollectionOwner;
  name: string;
  entries: Map<string, Entry>;
  next: number;
  bytes: number;
}

function ownerKey(owner: CollectionOwner, name: string): string {
  return JSON.stringify(owner === null ? [null, name] : [owner.id, owner.instance, name]);
}

function readOwner(owner: unknown): CollectionOwner {
  if (owner === null || owner === undefined) return null;
  if (!isObject(owner) || typeof owner['id'] !== 'string' || typeof owner['instance'] !== 'string' || owner['id'].length > 512 || owner['instance'].length > 512) {
    throw new TypeError('the owner of a collection must be an app instance or null');
  }
  return { id: owner['id'], instance: owner['instance'] };
}

const OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains', 'in'] as const;
const FIELD = { min: 1, max: 200, singleLine: true };
const COLLECTION = { min: 1, max: 200, singleLine: true };
const ID = { min: 1, max: 256, singleLine: true };
const MAX_CONDITIONS = 50;
const MAX_SORT_KEYS = 10;
const MAX_IN_VALUES = 1000;
const MAX_CURSOR = 1024 * 1024;
const MAX_GROUP_FIELDS = 10;
const MAX_MEASURES = 50;
const MEASURE_OPS = ['count', 'sum', 'min', 'max', 'avg'] as const;

function rank(v: unknown): number {
  if (v === undefined || v === null) return 0;
  if (typeof v === 'boolean') return 1;
  if (typeof v === 'number') return 2;
  if (typeof v === 'string') return 3;
  if (Array.isArray(v)) return 4;
  return 5;
}

/** Orders two strings by Unicode code point, as the contract's sort order says. */
export function compareCodePoints(a: string, b: string): number {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    // Below the surrogates, and above them, code units order as code points do; a surrogate stands for a code point above every other.
    const sx = x >= 0xd800 && x <= 0xdfff;
    const sy = y >= 0xd800 && y <= 0xdfff;
    if (sx === sy) return x < y ? -1 : 1;
    return sx ? 1 : -1;
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
}

/**
 * The work one listing, count or aggregate may do, in units of about one
 * character examined or one comparison made. It is counted as the work is
 * done and the call fails as soon as it passes the budget, so no input can
 * make a call run for long.
 */
export class Work {
  spent = 0;
  readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  spend(n: number): void {
    this.spent += n;
    if (this.spent > this.limit) fail('this request needs more work than the records provider allows; narrow it with a filter or a smaller limit');
  }
}

/**
 * A value prepared once for comparing: its kind, and for a list or an
 * object its canonical text with its length and a hash, so most
 * comparisons look at two numbers instead of two texts.
 */
interface Key {
  r: number;
  v: unknown;
  /** Canonical text of a list or object. */
  c?: string;
  h?: number;
}

function hashText(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

function keyOf(v: unknown, work: Work): Key {
  const r = rank(v);
  if (r < 4) {
    work.spend(1);
    return { r, v: v ?? null };
  }
  const c = canonical(v);
  work.spend(c.length * 2);
  return { r, v, c, h: hashText(c) };
}

/** Compares two strings by code point, counting the characters it may have to examine. */
function compareStrings(a: string, b: string, work: Work): number {
  work.spend(1);
  if (a === b) return 0;
  // Most strings differ early: compare a short prefix first, and the rest only when it is equal.
  const pa = a.slice(0, 16);
  const pb = b.slice(0, 16);
  if (pa !== pb || (a.length <= 16 && b.length <= 16)) return compareCodePoints(pa, pb) || (a.length < b.length ? -1 : a.length > b.length ? 1 : 0);
  work.spend(Math.min(a.length, b.length));
  return compareCodePoints(a, b);
}

/**
 * The sort order: missing and null, then false and true, numbers by size,
 * strings by code point, then lists, then objects. Lists, and objects, are
 * ordered among themselves by the length of their canonical text, then by
 * a hash of it, then by the text; equal values tie.
 */
function compareKeys(a: Key, b: Key, work: Work): number {
  if (a.r !== b.r) return a.r < b.r ? -1 : 1;
  switch (a.r) {
    case 0:
      return 0;
    case 1:
      return a.v === b.v ? 0 : a.v === false ? -1 : 1;
    case 2:
      return (a.v as number) === (b.v as number) ? 0 : (a.v as number) < (b.v as number) ? -1 : 1;
    case 3:
      return compareStrings(a.v as string, b.v as string, work);
    default: {
      work.spend(1);
      const ca = a.c!;
      const cb = b.c!;
      if (ca.length !== cb.length) return ca.length < cb.length ? -1 : 1;
      if (a.h !== b.h) return a.h! < b.h! ? -1 : 1;
      work.spend(ca.length);
      return compareCodePoints(ca, cb);
    }
  }
}

/** The order of two values in the sort order; see `compareKeys`. */
export function compareValues(a: unknown, b: unknown): number {
  const work = new Work(Number.POSITIVE_INFINITY);
  return compareKeys(keyOf(a, work), keyOf(b, work), work);
}

/** A record with the prepared keys of its list and object fields. */
interface Held {
  record: RecordValue;
  texts?: Map<string, Key>;
}

/** Prepares the keys of a record's list and object fields, once, as it is written. */
function textsOf(record: RecordValue): Map<string, Key> {
  const out = new Map<string, Key>();
  const work = new Work(Number.POSITIVE_INFINITY);
  for (const [f, v] of Object.entries(record)) if (v !== null && typeof v === 'object') out.set(f, keyOf(v, work));
  return out;
}

/** The key of a record's field, prepared in advance for a list or an object. */
function fieldKey(h: Held, field: string, work: Work): Key {
  const v = fieldOf(h.record, field);
  if (v !== null && typeof v === 'object') {
    const k = h.texts?.get(field);
    if (k !== undefined) {
      work.spend(1);
      return k;
    }
  }
  return keyOf(v, work);
}

/** The text a record's field is equal by. */
function fieldIdentity(h: Held, field: string, work: Work): string {
  const k = fieldKey(h, field, work);
  return k.c ?? JSON.stringify(k.v);
}

/** The text two values are equal by: canonical JSON, with missing read as null. */
function identity(v: unknown, work: Work): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'object') {
    const t = JSON.stringify(v);
    work.spend(1 + (typeof v === 'string' ? v.length : 0));
    return t;
  }
  const c = canonical(v);
  work.spend(c.length * 2);
  return c;
}

function fieldOf(record: RecordValue, field: string): unknown {
  return hasOwn(record, field) ? record[field] : undefined;
}

/** A condition prepared once for a call: its comparison value's text or set of texts computed in advance. */
interface Prepared {
  c: RecordCondition;
  /** For eq and ne: the identity of the value. */
  eq?: string;
  /** For in: the identities of the values. */
  set?: Set<string>;
  /** For contains: the value in lower case. */
  lower?: string;
}

function prepare(c: RecordCondition, work: Work): Prepared {
  if (c.op === 'eq' || c.op === 'ne') return { c, eq: identity(c.value, work) };
  if (c.op === 'in') return { c, set: new Set((c.value as unknown[]).map((x) => identity(x, work))) };
  if (c.op === 'contains' && typeof c.value === 'string') {
    work.spend(c.value.length);
    return { c, lower: c.value.toLowerCase() };
  }
  return { c };
}

/** Whether a record passes a prepared condition; field identities are computed once per record and field. */
function passesPrepared(held: Held, p: Prepared, work: Work, ids: Map<string, string>): boolean {
  const c = p.c;
  const v = fieldOf(held.record, c.field);
  const id = (): string => {
    let t = ids.get(c.field);
    if (t === undefined) {
      t = fieldIdentity(held, c.field, work);
      ids.set(c.field, t);
    }
    return t;
  };
  switch (c.op) {
    case 'eq':
    case 'ne': {
      // Values of different kinds are never equal: no text needs computing.
      const same = rank(v) === rank(c.value) && id() === p.eq;
      return c.op === 'eq' ? same : !same;
    }
    case 'in':
      return p.set!.has(id());
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte': {
      let cmp: number;
      if (typeof v === 'number' && typeof c.value === 'number') cmp = v === c.value ? 0 : v < c.value ? -1 : 1;
      else if (typeof v === 'string' && typeof c.value === 'string') cmp = compareStrings(v, c.value, work);
      else return false;
      return c.op === 'lt' ? cmp < 0 : c.op === 'lte' ? cmp <= 0 : c.op === 'gt' ? cmp > 0 : cmp >= 0;
    }
    case 'contains': {
      if (typeof v !== 'string' || p.lower === undefined) return false;
      // Lowering the field and searching it each cost work in its length.
      work.spend(2 * v.length + p.lower.length);
      return v.toLowerCase().includes(p.lower);
    }
  }
}

/**
 * Whether a record passes a condition. A missing field reads as null.
 * Ordering comparisons hold only between two numbers or two texts;
 * `contains` is a text search that ignores letter case; `in` tests equality with any
 * listed value. Equality compares JSON values exactly, with no conversion.
 */
export function passes(record: RecordValue, c: RecordCondition): boolean {
  const work = new Work(Number.POSITIVE_INFINITY);
  return passesPrepared({ record }, prepare(c, work), work, new Map());
}

function readConditions(value: unknown): RecordCondition[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('filter must be a list of conditions');
  if (value.length > MAX_CONDITIONS) fail(`filter has more than ${MAX_CONDITIONS} conditions`);
  return value.map((c) => {
    if (!isObject(c)) fail('every filter condition must be an object with field, op and value');
    for (const k of Object.keys(c)) if (k !== 'field' && k !== 'op' && k !== 'value') fail('a filter condition has an unknown field');
    if (!hasOwn(c, 'value')) fail('every filter condition needs a value');
    const field = readString(c['field'], 'the field of a condition', FIELD);
    const op = readEnum(c['op'], 'the op of a condition', OPS);
    const v = c['value'];
    if (op === 'in' && (!Array.isArray(v) || v.length > MAX_IN_VALUES)) fail(`the value of an in condition must be a list of at most ${MAX_IN_VALUES} values`);
    if (op === 'contains' && typeof v !== 'string') fail('the value of a contains condition must be text');
    return { field, op, value: v };
  });
}

function readGroupBy(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('groupBy must be a list of field names');
  if (value.length > MAX_GROUP_FIELDS) fail(`groupBy has more than ${MAX_GROUP_FIELDS} fields`);
  const out: string[] = [];
  for (const f of value) {
    const field = readString(f, 'every field of groupBy', FIELD);
    if (out.includes(field)) fail(`groupBy names ${JSON.stringify(field.slice(0, 64))} more than once`);
    out.push(field);
  }
  return out;
}

function readMeasures(value: unknown): [string, RecordMeasure][] {
  if (!isObject(value)) fail('measures must be an object of measures by name');
  const entries = Object.entries(value);
  if (entries.length === 0) fail('measures must name at least one measure');
  if (entries.length > MAX_MEASURES) fail(`measures has more than ${MAX_MEASURES} measures`);
  return entries.map(([name, m]) => {
    readString(name, 'the name of a measure', FIELD);
    if (!isObject(m)) fail('every measure must be an object with op and field');
    for (const k of Object.keys(m)) if (k !== 'op' && k !== 'field') fail('a measure has an unknown field');
    const op = readEnum(m['op'], 'the op of a measure', MEASURE_OPS);
    if (op !== 'count' && m['field'] === undefined) fail(`the measure ${JSON.stringify(name.slice(0, 64))} needs a field`);
    const field = m['field'] === undefined ? undefined : readString(m['field'], 'the field of a measure', FIELD);
    return [name, field === undefined ? { op } : { op, field }];
  });
}

function measure(m: RecordMeasure, records: Held[], work: Work): unknown {
  if (m.op === 'count') return records.length;
  work.spend(records.length);
  const values = records.map((r) => fieldOf(r.record, m.field!));
  if (m.op === 'sum' || m.op === 'avg') {
    const nums = values.filter((v): v is number => typeof v === 'number');
    if (m.op === 'avg' && nums.length === 0) return null;
    let total = 0;
    for (const n of nums) total += n;
    const out = m.op === 'sum' ? total : total / nums.length;
    if (!Number.isFinite(out)) fail(`the ${m.op} of ${m.field} is too large`);
    return out;
  }
  let best: Key | undefined;
  for (const r of records) {
    const v = fieldOf(r.record, m.field!);
    if (v === null || v === undefined) continue;
    const k = fieldKey(r, m.field!, work);
    if (best === undefined) best = k;
    else {
      const cmp = compareKeys(k, best, work);
      if (m.op === 'min' ? cmp < 0 : cmp > 0) best = k;
    }
  }
  return best === undefined ? null : structuredClone(best.v);
}

function readSort(value: unknown): SortKey[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('sort must be a list of sort keys');
  if (value.length > MAX_SORT_KEYS) fail(`sort has more than ${MAX_SORT_KEYS} keys`);
  return value.map((k) => {
    if (!isObject(k)) fail('every sort key must be an object with field and direction');
    for (const name of Object.keys(k)) if (name !== 'field' && name !== 'direction') fail('a sort key has an unknown field');
    return { field: readString(k['field'], 'the field of a sort key', FIELD), direction: readEnum(k['direction'], 'the direction of a sort key', ['asc', 'desc'] as const) };
  });
}

// Cursors

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) fail('the cursor is not valid');
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  let bin: string;
  try {
    bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  } catch {
    return fail('the cursor is not valid');
  }
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail('the cursor is not valid');
  }
}

/** A short fingerprint of a listing, so a cursor is used only with the listing that produced it. */
function fingerprint(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

interface Cursor {
  values: unknown[];
  seq: number;
}

function encodeCursor(listing: string, values: unknown[], seq: number): string {
  return toBase64Url(JSON.stringify({ v: 1, l: listing, k: values, s: seq }));
}

function decodeCursor(text: unknown, listing: string, keys: number): Cursor | undefined {
  if (text === undefined || text === null) return undefined;
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_CURSOR) fail('the cursor is not valid');
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(text));
  } catch {
    return fail('the cursor is not valid');
  }
  if (!isObject(parsed) || parsed['v'] !== 1 || !Array.isArray(parsed['k']) || parsed['k'].length !== keys || !Number.isSafeInteger(parsed['s']) || (parsed['s'] as number) < 0) {
    fail('the cursor is not valid');
  }
  if (parsed['l'] !== listing) fail('the cursor belongs to a different listing; list again without it');
  return { values: plainJson(parsed['k'], 'the cursor') as unknown[], seq: parsed['s'] as number };
}

/** Records in one store, by collection. */
export class RecordStore {
  private readonly ids: IdSource;
  private readonly collections = new Map<string, Collection>();
  private readonly listeners = new Map<string, Set<(change: RecordChange, about?: EventContext) => void>>();
  readonly maxRecords: number;
  readonly maxRecordBytes: number;
  readonly maxCollections: number;
  readonly maxCollectionBytes: number;
  readonly maxInstanceBytes: number;
  readonly maxWork: number;
  readonly maxPageBytes: number;
  /** Bytes of records per owning instance. */
  private readonly instanceBytes = new Map<string, number>();
  private work = 0;

  constructor(options: RecordStoreOptions = {}) {
    this.ids = options.newId ?? randomIds();
    this.maxRecords = limitOption(options.maxRecords, 'maxRecords', RECORD_STORE_DEFAULTS.maxRecords);
    this.maxRecordBytes = limitOption(options.maxRecordBytes, 'maxRecordBytes', RECORD_STORE_DEFAULTS.maxRecordBytes);
    this.maxCollections = limitOption(options.maxCollections, 'maxCollections', 1000);
    this.maxCollectionBytes = limitOption(options.maxCollectionBytes, 'maxCollectionBytes', RECORD_STORE_DEFAULTS.maxCollectionBytes);
    this.maxInstanceBytes = limitOption(options.maxInstanceBytes, 'maxInstanceBytes', 64 * 1024 * 1024);
    this.maxWork = limitOption(options.maxWork, 'maxWork', 50_000_000);
    this.maxPageBytes = limitOption(options.maxPageBytes, 'maxPageBytes', 4 * 1024 * 1024);
    for (const [name, records] of Object.entries(options.seed ?? {})) this.seed(name, records);
  }

  /** The work the last list, count or aggregate did, in the units of `maxWork`. */
  get lastWork(): number {
    return this.work;
  }

  /** The bytes the records of an instance take, across its collections. */
  bytesOf(owner: AppRef): number {
    return this.instanceBytes.get(instanceKey(owner)) ?? 0;
  }

  private collection(owner: CollectionOwner, name: string, create: boolean): Collection | undefined {
    const key = ownerKey(owner, name);
    let c = this.collections.get(key);
    if (c === undefined && create) {
      if (this.collections.size >= this.maxCollections) fail('the record store has no room for another collection');
      c = { owner: owner === null ? null : { ...owner }, name, entries: new Map(), next: 0, bytes: 0 };
      this.collections.set(key, c);
    }
    return c;
  }

  /** The size of a record, refused when it is larger than one record may be. */
  private sizeOf(record: RecordValue): number {
    const n = jsonSize(record);
    if (!(n <= this.maxRecordBytes)) fail(`the record is larger than ${this.maxRecordBytes} bytes`);
    return n;
  }

  /** Fails unless a collection, and its instance, have room for `delta` more bytes. */
  private room(c: Collection, delta: number): void {
    if (delta <= 0) return;
    if (c.bytes + delta > this.maxCollectionBytes) fail(`the collection holds the most data allowed (${this.maxCollectionBytes} bytes)`);
    if (c.owner !== null && (this.instanceBytes.get(instanceKey(c.owner)) ?? 0) + delta > this.maxInstanceBytes) {
      fail(`this app's collections hold the most data allowed (${this.maxInstanceBytes} bytes)`);
    }
  }

  private account(c: Collection, delta: number): void {
    c.bytes += delta;
    if (c.owner === null) return;
    const k = instanceKey(c.owner);
    const n = (this.instanceBytes.get(k) ?? 0) + delta;
    if (n <= 0) this.instanceBytes.delete(k);
    else this.instanceBytes.set(k, n);
  }

  private newWork(): Work {
    const w = new Work(this.maxWork);
    this.work = 0;
    return w;
  }

  private freshId(c: Collection): string {
    for (let i = 0; i < 3; i++) {
      const id = nextId(this.ids);
      if (!c.entries.has(id)) return id;
    }
    return fail('the host could not issue an identifier');
  }

  private emit(owner: CollectionOwner, collection: string, change: RecordChange, about: EventContext | undefined): void {
    const set = this.listeners.get(ownerKey(owner, collection));
    if (set === undefined || set.size === 0) return;
    const targets = [...set];
    // Delivered after the write has completed and the caller has its result.
    queueMicrotask(() => {
      for (const l of targets) {
        if (!set.has(l)) continue;
        try {
          if (about === undefined) l(structuredClone(change));
          else l(structuredClone(change), structuredClone(about));
        } catch {
          // A failing listener does not stop delivery to the others.
        }
      }
    });
  }

  /**
   * Adds records to a collection, keeping given ids and assigning missing
   * ones. The collection is the instance `owner`'s, or the host's own when
   * `owner` is null or left out. Every record is checked before any is
   * added: when one is refused, the store is left as it was. Raises no
   * events.
   */
  seed(collection: string, records: Record<string, unknown>[], owner: CollectionOwner = null): void {
    const name = readString(collection, 'the collection name', COLLECTION);
    if (!Array.isArray(records)) throw new TypeError('seed records must be a list');
    const who = readOwner(owner);
    const existing = this.collection(who, name, false);
    // Checked against a copy of the collection, which takes the place of the original only once every record fits.
    const c: Collection = existing === undefined ? { owner: who === null ? null : { ...who }, name, entries: new Map(), next: 0, bytes: 0 } : { ...existing, entries: new Map(existing.entries) };
    if (existing === undefined && this.collections.size >= this.maxCollections) fail('the record store has no room for another collection');
    let added = 0;
    for (const raw of records) {
      const fields = plainJson(raw, 'a seed record');
      if (!isObject(fields)) throw new TypeError('every seed record must be an object');
      const id = fields['id'] === undefined ? this.freshId(c) : readString(fields['id'], 'the id of a seed record', ID);
      if (c.entries.has(id)) throw new TypeError(`the record ${id} is seeded twice`);
      const record = { id } as RecordValue;
      for (const [k, v] of Object.entries(fields)) if (k !== 'id') define(record, k, v);
      const bytes = this.sizeOf(record);
      if (c.entries.size >= this.maxRecords) fail(`the collection holds the most records allowed (${this.maxRecords})`);
      if (c.bytes + bytes > this.maxCollectionBytes) fail(`the collection holds the most data allowed (${this.maxCollectionBytes} bytes)`);
      c.entries.set(id, { seq: c.next++, record, bytes, texts: textsOf(record) });
      c.bytes += bytes;
      added += bytes;
    }
    if (who !== null && (this.instanceBytes.get(instanceKey(who)) ?? 0) + added > this.maxInstanceBytes) fail(`this app's collections hold the most data allowed (${this.maxInstanceBytes} bytes)`);
    const kept = existing ?? c;
    if (existing !== undefined) Object.assign(existing, { entries: c.entries, next: c.next });
    else this.collections.set(ownerKey(who, name), kept);
    // `account` adds to the collection's bytes as well; the copy already counted them.
    kept.bytes = c.bytes - added;
    this.account(kept, added);
  }

  /** Whether the store holds a collection of `owner` by this name: one seeded, restored or written to, even when every record was deleted since. */
  has(collection: string, owner: CollectionOwner = null): boolean {
    return this.collections.has(ownerKey(readOwner(owner), collection));
  }

  private matching(owner: CollectionOwner, collection: string, filter: RecordCondition[], work: Work): Entry[] {
    const c = this.collection(owner, collection, false);
    const all = c === undefined ? [] : [...c.entries.values()];
    const prepared = filter.map((f) => prepare(f, work));
    const out: Entry[] = [];
    for (const e of all) {
      work.spend(1);
      const ids = new Map<string, string>();
      if (prepared.every((p) => passesPrepared(e, p, work, ids))) out.push(e);
    }
    return out;
  }

  /** Runs a query with a fresh work budget and keeps what it spent, also when it fails. */
  private measured<T>(fn: (work: Work) => T): T {
    const work = this.newWork();
    try {
      return fn(work);
    } finally {
      this.work = work.spent;
    }
  }

  /** Lists records of a collection of `owner`; see the module notes for paging guarantees. */
  list(collection: string, query: { filter?: unknown; sort?: unknown; limit?: unknown; cursor?: unknown } = {}, owner: CollectionOwner = null): RecordPage {
    const filter = readConditions(query.filter);
    const sort = readSort(query.sort);
    const limit = readInteger(query.limit, 'limit', 1, 500, 50);
    const listing = fingerprint(canonical({ o: owner === null ? null : [owner.id, owner.instance], c: collection, f: filter, s: sort }));
    const cursor = decodeCursor(query.cursor, listing, sort.length);
    return this.measured((work) => {
      const matching = this.matching(owner, collection, filter, work);
      const compare = (a: { keys: Key[]; seq: number }, b: { keys: Key[]; seq: number }): number => {
        for (let i = 0; i < sort.length; i++) {
          const cmp = compareKeys(a.keys[i]!, b.keys[i]!, work);
          if (cmp !== 0) return sort[i]!.direction === 'desc' ? -cmp : cmp;
        }
        return a.seq - b.seq;
      };
      // Every sort value is prepared once, so sorting compares prepared keys.
      const keyed = matching.map((e) => {
        const values = sort.map((k) => fieldOf(e.record, k.field) ?? null);
        return { e, values, key: { keys: sort.map((k) => fieldKey(e, k.field, work)), seq: e.seq } };
      });
      keyed.sort((a, b) => compare(a.key, b.key));
      const from = cursor === undefined ? undefined : { keys: cursor.values.map((v) => keyOf(v, work)), seq: cursor.seq };
      const after = from === undefined ? keyed : keyed.filter((x) => compare(x.key, from) > 0);
      // A page stops at `limit` records, or earlier once its records pass the byte budget (always at least one).
      const page: typeof after = [];
      let bytes = 0;
      for (const x of after) {
        if (page.length >= limit || (page.length > 0 && bytes + x.e.bytes > this.maxPageBytes)) break;
        page.push(x);
        bytes += x.e.bytes;
      }
      const out: RecordPage = { items: page.map((x) => structuredClone(x.e.record)), next: null, total: matching.length };
      if (after.length > page.length) {
        const last = page[page.length - 1]!;
        out.next = encodeCursor(listing, last.values, last.key.seq);
      }
      return out;
    });
  }

  /** The number of records of a collection that pass every condition. */
  count(collection: string, query: { filter?: unknown } = {}, owner: CollectionOwner = null): { count: number } {
    const filter = readConditions(query.filter);
    return this.measured((work) => ({ count: this.matching(owner, collection, filter, work).length }));
  }

  /**
   * Groups the records that pass every condition by the values of `groupBy`
   * and computes `measures` for each group, as the contract says: groups in
   * ascending order of their keys in the sort order, at most `limit` of
   * them, `truncated` when there were more.
   */
  aggregate(collection: string, query: { filter?: unknown; groupBy?: unknown; measures?: unknown; limit?: unknown }, owner: CollectionOwner = null): RecordAggregate {
    const filter = readConditions(query.filter);
    const groupBy = readGroupBy(query.groupBy);
    const measures = readMeasures(query.measures);
    const limit = readInteger(query.limit, 'limit', 1, 1000, 100);
    return this.measured((work) => {
      const groups = new Map<string, { values: unknown[]; keys: Key[]; records: Held[] }>();
      for (const e of this.matching(owner, collection, filter, work)) {
        const values = groupBy.map((f) => fieldOf(e.record, f) ?? null);
        // Each value's text is computed once and serves both to group and to order.
        const keys = groupBy.map((f) => fieldKey(e, f, work));
        const k = keys.map((x) => (x.c !== undefined ? x.c : JSON.stringify(x.v))).join('\u0000');
        let g = groups.get(k);
        if (g === undefined) {
          g = { values, keys, records: [] };
          groups.set(k, g);
        }
        g.records.push(e);
      }
      const ordered = [...groups.values()].sort((a, b) => {
        for (let i = 0; i < groupBy.length; i++) {
          const cmp = compareKeys(a.keys[i]!, b.keys[i]!, work);
          if (cmp !== 0) return cmp;
        }
        return 0;
      });
      const out: RecordAggregate = { groups: [], truncated: ordered.length > limit };
      for (const g of ordered.slice(0, limit)) {
        const key: Record<string, unknown> = {};
        groupBy.forEach((f, i) => define(key, f, structuredClone(g.values[i])));
        const values: Record<string, unknown> = {};
        for (const [name, m] of measures) define(values, name, measure(m, g.records, work));
        out.groups.push({ key, values });
      }
      return out;
    });
  }

  get(collection: string, id: string, owner: CollectionOwner = null): RecordValue | null {
    const e = this.collection(owner, collection, false)?.entries.get(id);
    return e === undefined ? null : structuredClone(e.record);
  }

  /**
   * Writes raise `changed` for every subscriber of the collection, with
   * `about` when given: the `about` of the call that made the write, which
   * each subscriber receives a copy of.
   */
  create(collection: string, fields: unknown, owner: CollectionOwner = null, about?: EventContext): RecordValue {
    const v = plainJson(fields, 'fields');
    if (!isObject(v)) fail('fields must be an object');
    if (hasOwn(v, 'id')) fail('the id of a new record is assigned by the provider');
    const c = this.collection(owner, collection, true)!;
    if (c.entries.size >= this.maxRecords) fail(`the collection holds the most records allowed (${this.maxRecords})`);
    const record = { id: this.freshId(c) } as RecordValue;
    for (const [k, x] of Object.entries(v)) define(record, k, x);
    const bytes = this.sizeOf(record);
    this.room(c, bytes);
    c.entries.set(record.id, { seq: c.next++, record, bytes, texts: textsOf(record) });
    this.account(c, bytes);
    this.emit(owner, collection, { id: record.id, change: 'created', record: structuredClone(record) }, about);
    return structuredClone(record);
  }

  update(collection: string, id: string, fields: unknown, owner: CollectionOwner = null, about?: EventContext): RecordValue {
    const v = plainJson(fields, 'fields');
    if (!isObject(v)) fail('fields must be an object');
    if (hasOwn(v, 'id') && v['id'] !== id) fail('the id of a record cannot be changed');
    const c = this.collection(owner, collection, false);
    const e = c?.entries.get(id);
    if (c === undefined || e === undefined) fail('there is no record with that id');
    const record = structuredClone(e.record);
    for (const [k, x] of Object.entries(v)) if (k !== 'id') define(record, k, x);
    const bytes = this.sizeOf(record);
    this.room(c, bytes - e.bytes);
    this.account(c, bytes - e.bytes);
    e.record = record;
    e.bytes = bytes;
    e.texts = textsOf(record);
    this.emit(owner, collection, { id, change: 'updated', record: structuredClone(record) }, about);
    return structuredClone(record);
  }

  delete(collection: string, id: string, owner: CollectionOwner = null, about?: EventContext): boolean {
    const c = this.collection(owner, collection, false);
    const e = c?.entries.get(id);
    if (c === undefined || e === undefined) return false;
    c.entries.delete(id);
    this.account(c, -e.bytes);
    this.emit(owner, collection, { id, change: 'deleted' }, about);
    return true;
  }

  /** Hears every change to a collection of `owner`, after it has been made, with the `about` of the call that made it, if any. */
  subscribe(collection: string, listener: (change: RecordChange, about?: EventContext) => void, owner: CollectionOwner = null): () => void {
    const key = ownerKey(owner, collection);
    let set = this.listeners.get(key);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(key, set);
    }
    const s = set;
    s.add(listener);
    return () => {
      s.delete(listener);
      if (s.size === 0 && this.listeners.get(key) === s) this.listeners.delete(key);
    };
  }

  /** The collections that hold or have held records, with their owners. */
  names(): { owner: CollectionOwner; name: string }[] {
    return [...this.collections.values()].map((c) => ({ owner: c.owner === null ? null : { ...c.owner }, name: c.name }));
  }

  /** The whole store as plain JSON, records in natural order. */
  snapshot(): RecordSnapshot {
    const collections: RecordSnapshot['collections'] = [];
    for (const c of this.collections.values()) {
      const records = [...c.entries.values()].sort((a, b) => a.seq - b.seq).map((e) => structuredClone(e.record));
      collections.push({ owner: c.owner === null ? null : { ...c.owner }, name: c.name, next: c.next, records });
    }
    return { format: 'oad-records', version: 2, collections };
  }

  /**
   * Replaces the whole store with a snapshot. The snapshot is checked in
   * full first, and the store is left as it was when it is not valid.
   * Raises no events.
   */
  restore(snapshot: unknown): void {
    let s: unknown;
    try {
      s = plainJson(snapshot, 'the snapshot');
    } catch {
      throw new TypeError('not a record store snapshot');
    }
    if (!isObject(s) || s['format'] !== 'oad-records' || s['version'] !== 2 || !Array.isArray(s['collections'])) throw new TypeError('not a record store snapshot of version 2');
    const next = new Map<string, Collection>();
    const sizes = new Map<string, number>();
    const list = s['collections'];
    if (list.length > this.maxCollections) throw new TypeError('the snapshot has too many collections');
    for (const raw of list) {
      if (!isObject(raw)) throw new TypeError('the snapshot has an invalid collection');
      const name = raw['name'];
      if (typeof name !== 'string' || name.length === 0 || name.length > COLLECTION.max || !Array.isArray(raw['records']) || !Number.isSafeInteger(raw['next'])) {
        throw new TypeError('the snapshot has an invalid collection');
      }
      const owner = readOwner(raw['owner']);
      const key = ownerKey(owner, name);
      if (next.has(key)) throw new TypeError('the snapshot has a collection twice');
      const records = raw['records'];
      if (records.length > this.maxRecords) throw new TypeError('the snapshot has a collection with too many records');
      const c: Collection = { owner, name, entries: new Map(), next: Math.max(raw['next'] as number, records.length), bytes: 0 };
      records.forEach((r, i) => {
        if (!isObject(r) || typeof r['id'] !== 'string' || r['id'].length === 0 || r['id'].length > ID.max || c.entries.has(r['id'])) throw new TypeError('the snapshot has an invalid record');
        const bytes = jsonSize(r);
        if (!(bytes <= this.maxRecordBytes)) throw new TypeError('the snapshot has a record that is too large');
        c.entries.set(r['id'], { seq: i, record: r as RecordValue, bytes, texts: textsOf(r as RecordValue) });
        c.bytes += bytes;
      });
      if (c.bytes > this.maxCollectionBytes) throw new TypeError('the snapshot has a collection that holds more data than allowed');
      if (owner !== null) {
        const k = instanceKey(owner);
        const n = (sizes.get(k) ?? 0) + c.bytes;
        if (n > this.maxInstanceBytes) throw new TypeError('the snapshot has an instance whose collections hold more data than allowed');
        sizes.set(k, n);
      }
      next.set(key, c);
    }
    this.collections.clear();
    for (const [k, v] of next) this.collections.set(k, v);
    this.instanceBytes.clear();
    for (const [k, n] of sizes) this.instanceBytes.set(k, n);
  }
}

export interface RecordsOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "Records kept by this host". */
  name?: string;
  /** The store collections live in. Default: a store of the provider's own. */
  store?: RecordStore;
  newId?: IdSource;
  /** The clock `once` records are timed on. */
  clock?: Clock;
  /** Whether an app instance may use a collection. Default: any name. */
  allowCollection?: (collection: string, app: AppRef) => boolean;
  /**
   * Whether a collection is the host's own, shared by every instance that
   * names it, rather than the instance's. Default: none is.
   */
  hostCollection?: (collection: string, app: AppRef) => boolean;
  /**
   * The records a collection starts with, asked when a capability connects
   * to a collection the store does not hold yet (one never seeded, restored
   * or written to): a list fills it, as `seed` does, before the first call;
   * undefined leaves it empty. A collection is filled at most once, so one
   * restored from a snapshot, or emptied by deleting every record, is never
   * filled again. A list the store refuses fails the connection.
   */
  fill?: (collection: string, ctx: { app: AppRef; alias: string; part: string[] }) => Record<string, unknown>[] | undefined;
}

export interface RecordsProvider extends CapabilityProvider {
  readonly store: RecordStore;
}

/**
 * A copy of the call's `about`, to hand back with the changes the call
 * makes: a plain JSON object of at most `MAX_ABOUT_BYTES` bytes, kept whole.
 * Anything else is not handed back, and the change comes with no `about`.
 */
function aboutOfCall(ctx: unknown): EventContext | undefined {
  const given = isObject(ctx) && hasOwn(ctx, 'about') ? ctx['about'] : undefined;
  if (!isObject(given)) return undefined;
  try {
    const about = plainJson(given, 'about');
    if (!isObject(about) || new TextEncoder().encode(JSON.stringify(about)).length > MAX_ABOUT_BYTES) return undefined;
    return about as EventContext;
  } catch {
    return undefined;
  }
}

function asks(fn: ((collection: string, app: AppRef) => boolean) | undefined, collection: string, app: AppRef): boolean | undefined {
  if (fn === undefined) return undefined;
  try {
    return fn(collection, { ...app }) === true;
  } catch {
    return false;
  }
}

export function recordsProvider(options: RecordsOptions = {}): RecordsProvider {
  const store = options.store ?? new RecordStore(options.newId === undefined ? {} : { newId: options.newId });
  const clock = options.clock ?? new SystemClock();
  const once = new OnceLogs(() => clockMs(clock));
  return {
    id: options.id ?? 'org.openappdefinition.providers.records',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.records),
    contract: `${CORE_CATALOG}:records`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    store,
    connect(config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias, part } = readConnect(ctx);
      const cfg = readInput(config, 'the records config', ['collection']);
      const collection = readString(cfg['collection'], 'collection', COLLECTION);
      if (asks(options.allowCollection, collection, app) === false) fail('this app may not use that collection');
      const owner: CollectionOwner = asks(options.hostCollection, collection, app) === true ? null : { id: app.id, instance: app.instance };
      if (options.fill !== undefined && !store.has(collection, owner)) {
        const records = options.fill(collection, { app: { ...app }, alias, part: [...part] });
        if (records !== undefined) {
          try {
            store.seed(collection, records, owner);
          } catch (e) {
            fail(`the records ${alias} starts with could not fill its collection: ${e instanceof Error ? e.message.slice(0, 500) : 'they were refused'}`);
          }
        }
      }
      const conn = new Connection();
      return guarded({
        async call(operation, input, callCtx) {
          conn.check();
          throwIfAborted(readSignal(callCtx));
          switch (operation) {
            case 'list': {
              const v = readInput(input, 'list', ['filter', 'sort', 'limit', 'cursor']);
              return store.list(collection, v, owner);
            }
            case 'get': {
              const v = readInput(input, 'get', ['id']);
              return store.get(collection, readString(v['id'], 'id', ID), owner);
            }
            case 'count': {
              const v = readInput(input, 'count', ['filter']);
              return store.count(collection, v, owner);
            }
            case 'aggregate': {
              const v = readInput(input, 'aggregate', ['filter', 'groupBy', 'measures', 'limit']);
              return store.aggregate(collection, v, owner);
            }
            case 'create': {
              const v = readInput(input, 'create', ['fields']);
              if (!isObject(v['fields'])) fail('fields must be an object');
              return once.run(app, callCtx, [part, alias, 'create'], v, async () => store.create(collection, v['fields'], owner, aboutOfCall(callCtx)));
            }
            case 'update': {
              const v = readInput(input, 'update', ['id', 'fields']);
              const id = readString(v['id'], 'id', ID);
              if (!isObject(v['fields'])) fail('fields must be an object');
              return once.run(app, callCtx, [part, alias, 'update'], v, async () => store.update(collection, id, v['fields'], owner, aboutOfCall(callCtx)));
            }
            case 'delete': {
              const v = readInput(input, 'delete', ['id']);
              const id = readString(v['id'], 'id', ID);
              return once.run(app, callCtx, [part, alias, 'delete'], v, async () => store.delete(collection, id, owner, aboutOfCall(callCtx)));
            }
            default:
              return fail(`records has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          }
        },
        subscribe(event, listener) {
          if (event !== 'changed' || typeof listener !== 'function' || conn.disposed) return () => {};
          // A change comes with the `about` of the write that made it, also to the listeners of other connections.
          const off = store.subscribe(
            collection,
            (change, about) => {
              if (conn.disposed) return;
              if (about === undefined) listener(change);
              else listener(change, about);
            },
            owner,
          );
          conn.onDispose(off);
          return off;
        },
        dispose: () => conn.dispose(),
      });
    },
  };
}
