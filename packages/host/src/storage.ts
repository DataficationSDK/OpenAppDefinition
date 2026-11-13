/**
 * State storage that survives restarts. Records are kept in memory, versioned
 * as the runtime's `StateStorage` interface requires, and written to one file
 * by the data directory (see `data.ts`), which calls `toJSON` when it
 * persists. Versions come from a counter that is stored with the records, so
 * a version is never reused across restarts.
 */
import type { SaveResult, StateStorage, StorageKey, StoredRecord } from '@openappdefinition/runtime';

const SCOPES = new Set(['device', 'user', 'shared']);
export const STATE_FORMAT = 'oad-host-state';

/** What `toJSON` returns and `FileStateStorage.fromJSON` reads. */
export interface StateFile {
  format: typeof STATE_FORMAT;
  version: 1;
  counter: number;
  entries: { key: [string, string, string, string, string]; value: unknown; version: string }[];
}

function keyString(key: StorageKey): string {
  return JSON.stringify([key.app, key.instance, key.scope, key.owner, key.entry]);
}

function readKey(key: unknown): StorageKey | undefined {
  if (key === null || typeof key !== 'object') return undefined;
  const k = key as Record<string, unknown>;
  const { app, instance, scope, owner, entry } = k;
  if (typeof app !== 'string' || typeof instance !== 'string' || typeof scope !== 'string' || typeof owner !== 'string' || typeof entry !== 'string') return undefined;
  if (!SCOPES.has(scope)) return undefined;
  return { app, instance, scope: scope as StorageKey['scope'], owner, entry };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** A plain JSON copy; `undefined` is stored as `null`. */
function jsonCopy(value: unknown): unknown {
  const text = JSON.stringify(value === undefined ? null : value);
  return text === undefined ? null : (JSON.parse(text) as unknown);
}

export class FileStateStorage implements StateStorage {
  private readonly records = new Map<string, { key: StorageKey; record: StoredRecord }>();
  private readonly listeners = new Map<string, Set<(record: StoredRecord) => void>>();
  private counter = 0;
  private changeListener: (() => void) | undefined;
  private revision = 0;

  /** Called after every successful save, so the owner can schedule a write. */
  onChange(listener: () => void): void {
    this.changeListener = listener;
  }

  /** Increases with every save; lets the owner tell whether anything changed since it last wrote. */
  get changes(): number {
    return this.revision;
  }

  async load(key: StorageKey): Promise<StoredRecord | undefined> {
    const k = readKey(key);
    if (k === undefined) return undefined;
    return this.records.get(keyString(k))?.record;
  }

  async save(key: StorageKey, value: unknown, expected: string | null): Promise<SaveResult> {
    const k = readKey(key);
    if (k === undefined) throw new TypeError('a storage key needs an app, instance, scope, owner and entry');
    const id = keyString(k);
    const current = this.records.get(id)?.record;
    if ((current?.version ?? null) !== expected) return { ok: false, current };
    const record: StoredRecord = deepFreeze({ value: jsonCopy(value), version: String(++this.counter) });
    this.records.set(id, { key: { ...k }, record });
    this.revision++;
    for (const l of [...(this.listeners.get(id) ?? [])]) {
      try {
        l(record);
      } catch {
        // A listener that throws does not affect other listeners or the writer.
      }
    }
    try {
      this.changeListener?.();
    } catch {
      // Scheduling a write never fails a save.
    }
    return { ok: true, version: record.version };
  }

  subscribe(key: StorageKey, listener: (record: StoredRecord) => void): () => void {
    const k = readKey(key);
    if (k === undefined || typeof listener !== 'function') return () => {};
    const id = keyString(k);
    let set = this.listeners.get(id);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /** Number of keys stored. */
  get size(): number {
    return this.records.size;
  }

  toJSON(): StateFile {
    return {
      format: STATE_FORMAT,
      version: 1,
      counter: this.counter,
      entries: [...this.records.values()].map(({ key, record }) => ({
        key: [key.app, key.instance, key.scope, key.owner, key.entry],
        value: record.value,
        version: record.version,
      })),
    };
  }

  /** Reads a state file in full; throws a `TypeError` naming what is wrong, and nothing is kept. */
  static fromJSON(value: unknown): FileStateStorage {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('the state file is not an object');
    const v = value as Record<string, unknown>;
    if (v['format'] !== STATE_FORMAT || v['version'] !== 1) throw new TypeError('the state file is not in a format this host reads');
    const counter = v['counter'];
    if (typeof counter !== 'number' || !Number.isSafeInteger(counter) || counter < 0) throw new TypeError('the state file has no usable version counter');
    const entries = v['entries'];
    if (!Array.isArray(entries)) throw new TypeError('the state file has no entries');
    const storage = new FileStateStorage();
    for (const [i, raw] of entries.entries()) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError(`state entry ${i} is not an object`);
      const e = raw as Record<string, unknown>;
      const key = e['key'];
      if (!Array.isArray(key) || key.length !== 5 || !key.every((x) => typeof x === 'string')) throw new TypeError(`state entry ${i} has no usable key`);
      const k = readKey({ app: key[0], instance: key[1], scope: key[2], owner: key[3], entry: key[4] });
      if (k === undefined) throw new TypeError(`state entry ${i} has no usable key`);
      const version = e['version'];
      if (typeof version !== 'string' || !/^\d{1,16}$/.test(version) || Number(version) > counter) throw new TypeError(`state entry ${i} has no usable version`);
      if (!Object.hasOwn(e, 'value')) throw new TypeError(`state entry ${i} has no value`);
      const id = keyString(k);
      if (storage.records.has(id)) throw new TypeError(`state entry ${i} repeats a key`);
      storage.records.set(id, { key: k, record: deepFreeze({ value: jsonCopy(e['value']), version }) });
    }
    storage.counter = counter;
    return storage;
  }
}
