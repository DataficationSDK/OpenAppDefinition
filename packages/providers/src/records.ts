/**
 * In-memory record collections and the reference provider for
 * `org.openappdefinition.core:records`.
 *
 * Collections are shared data: every app instance connected with the same
 * `config.collection` on one store reads and changes the same records, and
 * every subscriber of that collection hears `changed` after a write has
 * succeeded, whichever app made it. A host that must keep apps apart gives
 * them different stores or restricts names with `allowCollection`.
 *
 * Paging uses keyset cursors: a cursor remembers the sort values and the
 * natural position of the last record on its page, and the next page starts
 * strictly after that point in the same order. While records change between
 * pages, a record that exists and keeps its sort values throughout is listed
 * exactly once; a record created, deleted or re-sorted meanwhile may or may
 * not be listed, and `total` is counted afresh for each page.
 */
import type { AppRef, CapabilityProvider, ProviderInstance } from '@openappdefinition/runtime';
import {
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  define,
  fail,
  hasOwn,
  isObject,
  limitOption,
  nextId,
  plainJson,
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
  next?: string;
  total?: number;
}

export interface RecordChange {
  id: string;
  change: 'created' | 'updated' | 'deleted';
  record?: RecordValue;
}

/** A store's whole content as plain JSON. */
export interface RecordSnapshot {
  format: 'oad-records';
  version: 1;
  collections: Record<string, { next: number; records: RecordValue[] }>;
}

export interface RecordStoreOptions {
  newId?: IdSource;
  /** Initial records by collection name. A seed record without an `id` is given one. */
  seed?: Record<string, Record<string, unknown>[]>;
  /** Most records in one collection. Default 10000. */
  maxRecords?: number;
  /** Largest record, measured as JSON text. Default 256 KiB. */
  maxRecordBytes?: number;
  /** Most collections in the store. Default 1000. */
  maxCollections?: number;
}

interface Entry {
  seq: number;
  record: RecordValue;
}

interface Collection {
  entries: Map<string, Entry>;
  next: number;
}

const OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains', 'in'] as const;
const FIELD = { min: 1, max: 200, singleLine: true };
const COLLECTION = { min: 1, max: 200, singleLine: true };
const ID = { min: 1, max: 256, singleLine: true };
const MAX_CONDITIONS = 50;
const MAX_SORT_KEYS = 10;
const MAX_IN_VALUES = 1000;
const MAX_CURSOR = 1024 * 1024;

function rank(v: unknown): number {
  if (v === undefined || v === null) return 0;
  if (typeof v === 'boolean') return 1;
  if (typeof v === 'number') return 2;
  if (typeof v === 'string') return 3;
  if (Array.isArray(v)) return 4;
  return 5;
}

/** Canonical JSON text: object keys sorted, so equal values have equal text. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/**
 * The total order used for sorting: missing and null first, then false and
 * true, numbers, text (by UTF-16 code units, so ISO dates in one format
 * sort by time), lists and objects (by canonical JSON text).
 */
export function compareValues(a: unknown, b: unknown): number {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  switch (ra) {
    case 0:
      return 0;
    case 1:
      return a === b ? 0 : a === false ? -1 : 1;
    case 2:
      return (a as number) === (b as number) ? 0 : (a as number) < (b as number) ? -1 : 1;
    case 3:
      return a === b ? 0 : (a as string) < (b as string) ? -1 : 1;
    default: {
      const ca = canonical(a);
      const cb = canonical(b);
      return ca === cb ? 0 : ca < cb ? -1 : 1;
    }
  }
}

function equal(a: unknown, b: unknown): boolean {
  const na = a === undefined ? null : a;
  const nb = b === undefined ? null : b;
  if (typeof na !== 'object' || na === null || typeof nb !== 'object' || nb === null) return na === nb;
  return canonical(na) === canonical(nb);
}

function fieldOf(record: RecordValue, field: string): unknown {
  return hasOwn(record, field) ? record[field] : undefined;
}

/**
 * Whether a record passes a condition. A missing field reads as null.
 * Ordering comparisons hold only between two numbers or two texts;
 * `contains` is a case-sensitive text search; `in` tests equality with any
 * listed value. Equality compares JSON values exactly, with no conversion.
 */
export function passes(record: RecordValue, c: RecordCondition): boolean {
  const v = fieldOf(record, c.field);
  switch (c.op) {
    case 'eq':
      return equal(v, c.value);
    case 'ne':
      return !equal(v, c.value);
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte': {
      const comparable = (typeof v === 'number' && typeof c.value === 'number') || (typeof v === 'string' && typeof c.value === 'string');
      if (!comparable) return false;
      const cmp = compareValues(v, c.value);
      return c.op === 'lt' ? cmp < 0 : c.op === 'lte' ? cmp <= 0 : c.op === 'gt' ? cmp > 0 : cmp >= 0;
    }
    case 'contains':
      return typeof v === 'string' && typeof c.value === 'string' && v.includes(c.value);
    case 'in':
      return Array.isArray(c.value) && c.value.some((x) => equal(v, x));
  }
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
  private readonly listeners = new Map<string, Set<(change: RecordChange) => void>>();
  readonly maxRecords: number;
  readonly maxRecordBytes: number;
  readonly maxCollections: number;

  constructor(options: RecordStoreOptions = {}) {
    this.ids = options.newId ?? randomIds();
    this.maxRecords = limitOption(options.maxRecords, 'maxRecords', 10_000);
    this.maxRecordBytes = limitOption(options.maxRecordBytes, 'maxRecordBytes', 256 * 1024);
    this.maxCollections = limitOption(options.maxCollections, 'maxCollections', 1000);
    for (const [name, records] of Object.entries(options.seed ?? {})) this.seed(name, records);
  }

  private collection(name: string, create: boolean): Collection | undefined {
    let c = this.collections.get(name);
    if (c === undefined && create) {
      if (this.collections.size >= this.maxCollections) fail('the record store has no room for another collection');
      c = { entries: new Map(), next: 0 };
      this.collections.set(name, c);
    }
    return c;
  }

  private checkSize(record: RecordValue): void {
    if (JSON.stringify(record).length > this.maxRecordBytes) fail(`the record is larger than ${this.maxRecordBytes} bytes`);
  }

  private freshId(c: Collection): string {
    for (let i = 0; i < 3; i++) {
      const id = nextId(this.ids);
      if (!c.entries.has(id)) return id;
    }
    return fail('the host could not issue an identifier');
  }

  private emit(collection: string, change: RecordChange): void {
    const set = this.listeners.get(collection);
    if (set === undefined || set.size === 0) return;
    const targets = [...set];
    // Delivered after the write has completed and the caller has its result.
    queueMicrotask(() => {
      for (const l of targets) {
        if (!set.has(l)) continue;
        try {
          l(structuredClone(change));
        } catch {
          // A failing listener does not stop delivery to the others.
        }
      }
    });
  }

  /** Adds records to a collection, keeping given ids and assigning missing ones. Raises no events. */
  seed(collection: string, records: Record<string, unknown>[]): void {
    const name = readString(collection, 'the collection name', COLLECTION);
    if (!Array.isArray(records)) throw new TypeError('seed records must be a list');
    const c = this.collection(name, true)!;
    for (const raw of records) {
      const fields = plainJson(raw, 'a seed record');
      if (!isObject(fields)) throw new TypeError('every seed record must be an object');
      const id = fields['id'] === undefined ? this.freshId(c) : readString(fields['id'], 'the id of a seed record', ID);
      if (c.entries.has(id)) throw new TypeError(`the record ${id} is seeded twice`);
      const record = { id } as RecordValue;
      for (const [k, v] of Object.entries(fields)) if (k !== 'id') define(record, k, v);
      this.checkSize(record);
      if (c.entries.size >= this.maxRecords) fail(`the collection holds the most records allowed (${this.maxRecords})`);
      c.entries.set(id, { seq: c.next++, record });
    }
  }

  /** Lists records; see the module notes for paging guarantees. */
  list(collection: string, query: { filter?: unknown; sort?: unknown; limit?: unknown; cursor?: unknown } = {}): RecordPage {
    const filter = readConditions(query.filter);
    const sort = readSort(query.sort);
    const limit = readInteger(query.limit, 'limit', 1, 500, 50);
    const listing = fingerprint(canonical({ c: collection, f: filter, s: sort }));
    const cursor = decodeCursor(query.cursor, listing, sort.length);
    const c = this.collection(collection, false);
    const all = c === undefined ? [] : [...c.entries.values()];
    const matching = all.filter((e) => filter.every((cond) => passes(e.record, cond)));
    const compare = (a: { values: unknown[]; seq: number }, b: { values: unknown[]; seq: number }): number => {
      for (let i = 0; i < sort.length; i++) {
        const cmp = compareValues(a.values[i], b.values[i]);
        if (cmp !== 0) return sort[i]!.direction === 'desc' ? -cmp : cmp;
      }
      return a.seq - b.seq;
    };
    const keyed = matching.map((e) => ({ e, key: { values: sort.map((k) => fieldOf(e.record, k.field) ?? null), seq: e.seq } }));
    keyed.sort((a, b) => compare(a.key, b.key));
    const after = cursor === undefined ? keyed : keyed.filter((x) => compare(x.key, cursor) > 0);
    const page = after.slice(0, limit);
    const out: RecordPage = { items: page.map((x) => structuredClone(x.e.record)), total: matching.length };
    if (after.length > limit) {
      const last = page[page.length - 1]!;
      out.next = encodeCursor(listing, last.key.values, last.key.seq);
    }
    return out;
  }

  get(collection: string, id: string): RecordValue | null {
    const e = this.collection(collection, false)?.entries.get(id);
    return e === undefined ? null : structuredClone(e.record);
  }

  create(collection: string, fields: unknown): RecordValue {
    const v = plainJson(fields, 'fields');
    if (!isObject(v)) fail('fields must be an object');
    if (hasOwn(v, 'id')) fail('the id of a new record is assigned by the provider');
    const c = this.collection(collection, true)!;
    if (c.entries.size >= this.maxRecords) fail(`the collection holds the most records allowed (${this.maxRecords})`);
    const record = { id: this.freshId(c) } as RecordValue;
    for (const [k, x] of Object.entries(v)) define(record, k, x);
    this.checkSize(record);
    c.entries.set(record.id, { seq: c.next++, record });
    this.emit(collection, { id: record.id, change: 'created', record: structuredClone(record) });
    return structuredClone(record);
  }

  update(collection: string, id: string, fields: unknown): RecordValue {
    const v = plainJson(fields, 'fields');
    if (!isObject(v)) fail('fields must be an object');
    if (hasOwn(v, 'id') && v['id'] !== id) fail('the id of a record cannot be changed');
    const e = this.collection(collection, false)?.entries.get(id);
    if (e === undefined) fail('there is no record with that id');
    const record = structuredClone(e.record);
    for (const [k, x] of Object.entries(v)) if (k !== 'id') define(record, k, x);
    this.checkSize(record);
    e.record = record;
    this.emit(collection, { id, change: 'updated', record: structuredClone(record) });
    return structuredClone(record);
  }

  delete(collection: string, id: string): boolean {
    const c = this.collection(collection, false);
    if (c === undefined || !c.entries.delete(id)) return false;
    this.emit(collection, { id, change: 'deleted' });
    return true;
  }

  /** Hears every change to a collection, after it has been made. */
  subscribe(collection: string, listener: (change: RecordChange) => void): () => void {
    let set = this.listeners.get(collection);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(collection, set);
    }
    const s = set;
    s.add(listener);
    return () => {
      s.delete(listener);
      if (s.size === 0 && this.listeners.get(collection) === s) this.listeners.delete(collection);
    };
  }

  /** Names of the collections that hold or have held records. */
  names(): string[] {
    return [...this.collections.keys()];
  }

  /** The whole store as plain JSON, records in natural order. */
  snapshot(): RecordSnapshot {
    const collections: RecordSnapshot['collections'] = {};
    for (const [name, c] of this.collections) {
      const records = [...c.entries.values()].sort((a, b) => a.seq - b.seq).map((e) => structuredClone(e.record));
      define(collections as Record<string, unknown>, name, { next: c.next, records });
    }
    return { format: 'oad-records', version: 1, collections };
  }

  /**
   * Replaces the whole store with a snapshot. The snapshot is checked in
   * full first, and the store is left as it was when it is not valid.
   * Raises no events.
   */
  restore(snapshot: unknown): void {
    const s = plainJson(snapshot, 'the snapshot');
    if (!isObject(s) || s['format'] !== 'oad-records' || s['version'] !== 1 || !isObject(s['collections'])) throw new TypeError('not a record store snapshot');
    const next = new Map<string, Collection>();
    const names = Object.keys(s['collections']);
    if (names.length > this.maxCollections) throw new TypeError('the snapshot has too many collections');
    for (const name of names) {
      const raw = s['collections'][name];
      if (name.length === 0 || name.length > COLLECTION.max || !isObject(raw) || !Array.isArray(raw['records']) || !Number.isSafeInteger(raw['next'])) {
        throw new TypeError('the snapshot has an invalid collection');
      }
      const records = raw['records'];
      if (records.length > this.maxRecords) throw new TypeError('the snapshot has a collection with too many records');
      const c: Collection = { entries: new Map(), next: Math.max(raw['next'] as number, records.length) };
      records.forEach((r, i) => {
        if (!isObject(r) || typeof r['id'] !== 'string' || r['id'].length === 0 || r['id'].length > ID.max || c.entries.has(r['id'])) throw new TypeError('the snapshot has an invalid record');
        if (JSON.stringify(r).length > this.maxRecordBytes) throw new TypeError('the snapshot has a record that is too large');
        c.entries.set(r['id'], { seq: i, record: r as RecordValue });
      });
      next.set(name, c);
    }
    this.collections.clear();
    for (const [k, v] of next) this.collections.set(k, v);
  }
}

export interface RecordsOptions {
  id?: string;
  /** The store collections live in. Default: a store of the provider's own. */
  store?: RecordStore;
  newId?: IdSource;
  /** Whether an app may use a collection. Default: any name. */
  allowCollection?: (collection: string, app: AppRef) => boolean;
}

export interface RecordsProvider extends CapabilityProvider {
  readonly store: RecordStore;
}

export function recordsProvider(options: RecordsOptions = {}): RecordsProvider {
  const store = options.store ?? new RecordStore(options.newId === undefined ? {} : { newId: options.newId });
  return {
    id: options.id ?? 'org.openappdefinition.providers.records',
    contract: `${CORE_CATALOG}:records`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    store,
    connect(config: unknown, ctx: unknown): ProviderInstance {
      const { app } = readConnect(ctx);
      const cfg = readInput(config, 'the records config', ['collection']);
      const collection = readString(cfg['collection'], 'collection', COLLECTION);
      if (options.allowCollection !== undefined) {
        let ok = false;
        try {
          ok = options.allowCollection(collection, { ...app }) === true;
        } catch {
          ok = false;
        }
        if (!ok) fail('this app may not use that collection');
      }
      const conn = new Connection();
      return {
        async call(operation, input, callCtx) {
          conn.check();
          throwIfAborted(readSignal(callCtx));
          switch (operation) {
            case 'list': {
              const v = readInput(input, 'list', ['filter', 'sort', 'limit', 'cursor']);
              return store.list(collection, v);
            }
            case 'get': {
              const v = readInput(input, 'get', ['id']);
              return store.get(collection, readString(v['id'], 'id', ID));
            }
            case 'create': {
              const v = readInput(input, 'create', ['fields']);
              if (!isObject(v['fields'])) fail('fields must be an object');
              return store.create(collection, v['fields']);
            }
            case 'update': {
              const v = readInput(input, 'update', ['id', 'fields']);
              const id = readString(v['id'], 'id', ID);
              if (!isObject(v['fields'])) fail('fields must be an object');
              return store.update(collection, id, v['fields']);
            }
            case 'delete': {
              const v = readInput(input, 'delete', ['id']);
              return store.delete(collection, readString(v['id'], 'id', ID));
            }
            default:
              return fail(`records has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          }
        },
        subscribe(event, listener) {
          if (event !== 'changed' || typeof listener !== 'function' || conn.disposed) return () => {};
          const off = store.subscribe(collection, (change) => {
            if (!conn.disposed) listener(change);
          });
          conn.onDispose(off);
          return off;
        },
        dispose: () => conn.dispose(),
      };
    },
  };
}
