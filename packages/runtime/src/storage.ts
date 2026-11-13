/**
 * Where stored state with `device`, `user` or `shared` scope lives. Each
 * value is versioned: a save names the version it was based on, and a save
 * based on a stale version is refused so the writer can apply its entry's
 * conflict policy. `session` state never reaches storage.
 */
import { deepFreeze, toJson } from './util.ts';

export interface StorageKey {
  /** Definition id of the root app. */
  app: string;
  /** App instance. */
  instance: string;
  scope: 'device' | 'user' | 'shared';
  /** Device id for `device`, principal id for `user`, and the empty string for `shared`. */
  owner: string;
  /** Entry name, prefixed by the part path (`budget.saved`), or an internal name starting with `$`. */
  entry: string;
}

export interface StoredRecord {
  value: unknown;
  /** Opaque version; changes on every save. */
  version: string;
}

export type SaveResult = { ok: true; version: string } | { ok: false; current: StoredRecord | undefined };

export interface StateStorage {
  /** The stored record, or undefined when nothing was saved under the key. */
  load(key: StorageKey): Promise<StoredRecord | undefined>;
  /**
   * Saves a value when the stored version equals `expected` (`null`: nothing
   * is stored yet). Otherwise refuses and returns what is stored now.
   */
  save(key: StorageKey, value: unknown, expected: string | null): Promise<SaveResult>;
  /** Calls `listener` after each successful save under the key, by any writer. Optional. */
  subscribe?(key: StorageKey, listener: (record: StoredRecord) => void): () => void;
}

export function storageKeyString(key: StorageKey): string {
  return JSON.stringify([key.app, key.instance, key.scope, key.owner, key.entry]);
}

export interface MemoryStorageOptions {
  /**
   * When true, change notifications are held until `deliver()` is called,
   * which lets tests create stale writes deterministically.
   */
  holdNotifications?: boolean;
}

/** Storage in memory, shared by every session that is given the same instance. */
export class MemoryStorage implements StateStorage {
  private readonly records = new Map<string, StoredRecord>();
  private readonly listeners = new Map<string, Set<(record: StoredRecord) => void>>();
  private readonly held: (() => void)[] = [];
  private readonly hold: boolean;
  private counter = 0;

  constructor(options: MemoryStorageOptions = {}) {
    this.hold = options.holdNotifications === true;
  }

  async load(key: StorageKey): Promise<StoredRecord | undefined> {
    return this.records.get(storageKeyString(key));
  }

  async save(key: StorageKey, value: unknown, expected: string | null): Promise<SaveResult> {
    const k = storageKeyString(key);
    const current = this.records.get(k);
    if ((current?.version ?? null) !== expected) return { ok: false, current };
    const record: StoredRecord = deepFreeze({ value: toJson(value), version: String(++this.counter) });
    this.records.set(k, record);
    const notify = (): void => {
      for (const l of [...(this.listeners.get(k) ?? [])]) {
        try {
          l(record);
        } catch {
          // A listener that throws does not affect other listeners or the writer.
        }
      }
    };
    if (this.hold) this.held.push(notify);
    else notify();
    return { ok: true, version: record.version };
  }

  subscribe(key: StorageKey, listener: (record: StoredRecord) => void): () => void {
    const k = storageKeyString(key);
    let set = this.listeners.get(k);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(k, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /** Delivers held notifications, oldest first. */
  deliver(): void {
    while (this.held.length > 0) this.held.shift()!();
  }

  /** Number of keys stored. */
  get size(): number {
    return this.records.size;
  }

  /** Every stored key with its record, for inspection. */
  dump(): { key: string; record: StoredRecord }[] {
    return [...this.records].map(([key, record]) => ({ key, record }));
  }
}
