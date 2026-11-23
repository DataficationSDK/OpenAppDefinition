/**
 * Where stored state with `shared`, `user` or `device` scope lives, and the
 * runtime's own bookkeeping of an instance. Each value is versioned: a save
 * names the version it was based on, and a save based on a stale version is
 * refused so the writer can apply its entry's conflict policy. `session`
 * state never reaches storage.
 *
 * Keys. A key names the definition and instance, the scope, and whose value
 * it is (core section 7):
 *
 * - `shared`: one value for the instance. `person` and `device` are `''`.
 * - `user`: one value per person. `person` is the person as `person:<id>`,
 *   or, for a principal acting for no person, that principal as
 *   `agent:<id>` (it stands in the person's place, core section 6.4.4).
 *   `device` is `''`.
 * - `device`: one value per person on one device. `person` as for `user`,
 *   `device` the device id.
 *
 * `entry` is the state entry's name prefixed by the part path
 * (`budget.saved`), or an internal name starting with `$` (also prefixed by
 * the part path for a part): `$initial.<entry>` (the instance's evaluated
 * initial value, `shared`), `$flow.<flow>` (flow bookkeeping, in the scope of
 * the flow's collection, `shared` for a singleton), `$source.<entry>` (the
 * last value read for a person, `user`), and, for the root, `$installed`,
 * `$owner`, `$definition`, `$people`, `$replaced`, `$defaultAccess`,
 * `$once.<id>` and `$once.index.<n>` (`shared`), `$seen` and `$replaced`
 * (`user`).
 *
 * What a persistent implementation must do:
 *
 * - Keep every key apart: two keys that differ in any member are different
 *   values, whatever their text. `storageKeyString` gives an unambiguous
 *   string form.
 * - Make `save` atomic per key: compare the stored version with `expected`
 *   and write in one step, and give a new version on every successful save.
 *   Versions are opaque strings and are never reused for a key.
 * - Return values as plain JSON copies the caller may keep; never hand out a
 *   value a later save changes in place.
 * - Treat everything it reads back as untrusted: the runtime checks every
 *   value against the entry's type before using it, and a value that fails
 *   is replaced by the entry's initial value.
 * - Never let one instance read another's keys: `app` and `instance` are
 *   part of every key and a host must not map two instances to one store
 *   location.
 * - Keep the records of effects that happen once (`$once.<id>` and
 *   `$once.index.<n>`) like any other key, across restarts, for at least 30
 *   days after they were written: they are what keeps a retried action from
 *   repeating an outside effect (core section 8.3). The runtime itself
 *   overwrites a record with `null` when it drops it to make room.
 * - Optionally call `subscribe` listeners after every successful save by any
 *   writer, including writers in other processes, so that a runtime sharing
 *   the storage applies changes made elsewhere.
 */
import { deepFreeze, toJson } from './util.ts';

export type StorageScope = 'device' | 'user' | 'shared';

export interface StorageKey {
  /** Definition id of the root app. */
  app: string;
  /** App instance. */
  instance: string;
  scope: StorageScope;
  /**
   * Whose value: `person:<id>` for a person, or `agent:<id>` for a principal
   * acting for no person, which stands in a person's place; `''` for
   * `shared`.
   */
  person: string;
  /** Device id for `device`; `''` otherwise. */
  device: string;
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
  /**
   * Removes what is stored under the key, if anything, leaving nothing
   * behind: a later `load` gives undefined and a later `save` expects
   * `null`. Listeners are not called.
   */
  delete(key: StorageKey): Promise<void>;
  /** Calls `listener` after each successful save under the key, by any writer. Optional. */
  subscribe?(key: StorageKey, listener: (record: StoredRecord) => void): () => void;
}

export function storageKeyString(key: StorageKey): string {
  return JSON.stringify([key.app, key.instance, key.scope, key.person, key.device, key.entry]);
}

export interface MemoryStorageOptions {
  /**
   * When true, change notifications are held until `deliver()` is called,
   * which lets tests create stale writes deterministically.
   */
  holdNotifications?: boolean;
}

/** Storage in memory, shared by every instance and runtime that is given it. */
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

  async delete(key: StorageKey): Promise<void> {
    this.records.delete(storageKeyString(key));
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
      if (set.size === 0) this.listeners.delete(k);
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

  /** Number of keys with at least one listener. */
  get watched(): number {
    return this.listeners.size;
  }

  /** Every stored key with its record, for inspection. */
  dump(): { key: string; record: StoredRecord }[] {
    return [...this.records].map(([key, record]) => ({ key, record }));
  }
}
