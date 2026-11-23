/**
 * Effects that happen once (core section 8.3). A `call` step with `once`
 * takes effect at most once per effect record. A record is identified by
 * the definition whose steps made the call (its part path, `[]` for the
 * root), the capability alias, the operation, the key and, for a personal
 * capability, the person on whose behalf the call is made; it holds a
 * digest of the operation input after defaults and the output the provider
 * gave.
 *
 * Records are kept outside every transaction, in the instance's storage,
 * so a call that succeeded stays recorded when the work that made it fails
 * or the host restarts:
 *
 * - `$once.<id>` (`shared`, root): one record, `{ identity, digest, output,
 *   tainted, at }`, where `<id>` is the digest of the identity. A dropped
 *   record is deleted from storage.
 * - `$once.index.<n>` (`shared`, root, `n` from 0 to 15): `{ entries: [[id,
 *   ms, share, bytes], ...] }`, the ids of the records whose id falls in
 *   bucket `n`, when each was made, whose share it counts against and its
 *   size, so the table can be counted and bounded.
 *
 * The table is bounded per share (the person on whose behalf a call is
 * made, as the queue counts work): `HostConfig.maxEffectRecordsPerPerson`
 * records and `maxEffectBytesPerPerson` bytes. Each record is kept at least
 * 30 days; a call is made only while its share is under both bounds, the
 * share's oldest records older than that making room, so a full share fails
 * only its own person's calls, before the provider is called. The record of
 * a call that went ahead is always kept.
 *
 * Reading fails closed: when a record or any part of the table cannot be
 * read, or what is read is not a record, the call fails before the provider
 * is called. A record whose save failed stays in memory, is saved again at
 * every later save and when the instance stops, and is reported as a
 * diagnostic each time its save fails.
 *
 * The records of an instance are kept by the host across the instance's
 * rebuilds and updates, so a call in progress under an identity (followed
 * to its end even after the work that made it ended) holds every later
 * call under that identity, on any rebuilt instance, until its outcome is
 * known. Hosts sharing one storage see each other's records when they look
 * one up; the provider is told the key, so it can refuse a duplicate no
 * host could know about.
 */
import { digestSync } from '@openappdefinition/core';
import type { AppRef } from '@openappdefinition/grants';
import type { Clock } from './clock.ts';
import type { StateStorage, StorageKey } from './storage.ts';
import { msFromIso } from './time.ts';
import { RuntimeError } from './errors.ts';
import { deepEqual, isObject, messageOf, own } from './util.ts';

/** How long a record is kept at least, in ms. */
export const ONCE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

const BUCKETS = 16;

/** Most saved records of this instance kept in memory beside storage, oldest first out. */
const MEMORY = 256;

/** The host's words when the records cannot be read: the call is not made. */
export const ONCE_UNREADABLE = 'this cannot be done now: whether it was done already could not be checked';

export interface EffectIdentity {
  part: string[];
  alias: string;
  operation: string;
  key: string;
  /** The person, for a personal capability; null otherwise. */
  person: string | null;
}

/** What a lookup found under an identity. */
export type EffectLookup = { kind: 'none' } | { kind: 'repeat'; output: unknown; tainted: boolean } | { kind: 'mismatch' };

interface StoredEffect {
  identity: EffectIdentity;
  digest: string;
  output: unknown;
  tainted: boolean;
  at: number;
}

interface IndexEntry {
  at: number;
  share: string;
  bytes: number;
}

export interface EffectHost {
  readonly app: AppRef;
  readonly storage: StateStorage;
  readonly clock: Clock;
  /** Most records per share. */
  readonly maxRecords: number;
  /** Most bytes of records per share. */
  readonly maxBytes: number;
}

/** One call under `once` while it is in progress: what was found, and how its outcome is kept. */
export interface EffectCall {
  readonly lookup: EffectLookup;
  /** Whether the call's share can take one more record: makes room when it can, false when it is full of records younger than 30 days. */
  room(): Promise<boolean>;
  /** Records a successful call, unless a record already exists. Never rejects. */
  record(output: unknown, tainted: boolean): Promise<void>;
  /** Keeps the identity in progress until `outcome` settles, whatever `release` is called. */
  follow(outcome: Promise<unknown>): void;
  /** Ends the call, unless it is followed; another with the same identity may go on. */
  release(): void;
}

function bucketOf(id: string): number {
  return id.charCodeAt(id.length - 1) % BUCKETS;
}

function unreadable(): RuntimeError {
  return new RuntimeError('capability.failed', ONCE_UNREADABLE);
}

function isIdentity(v: unknown): v is EffectIdentity {
  return (
    isObject(v) &&
    Array.isArray(v['part']) &&
    v['part'].every((x) => typeof x === 'string') &&
    typeof v['alias'] === 'string' &&
    typeof v['operation'] === 'string' &&
    typeof v['key'] === 'string' &&
    (v['person'] === null || typeof v['person'] === 'string')
  );
}

function isEntry(e: unknown): e is [string, number, string, number] {
  return Array.isArray(e) && e.length === 4 && typeof e[0] === 'string' && typeof e[1] === 'number' && Number.isFinite(e[1]) && typeof e[2] === 'string' && typeof e[3] === 'number' && Number.isFinite(e[3]) && e[3] >= 0;
}

const encoder = new TextEncoder();

export class EffectRecords {
  private readonly host: EffectHost;
  private diag: (message: string) => void = () => {};
  /** Record id to when it was made, its share and size, loaded from storage on first use. */
  private index: Map<string, IndexEntry> | undefined;
  /** The ids of each share's records, beside `index`. */
  private readonly byShare = new Map<string, Set<string>>();
  private loading: Promise<Map<string, IndexEntry>> | undefined;
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Records made here that storage does not hold yet, and a few recent ones. */
  private readonly memory = new Map<string, StoredEffect>();
  /** Records whose save has not succeeded yet, with their index entries. */
  private readonly unsaved = new Map<string, IndexEntry>();
  private saving: Promise<void> = Promise.resolve();

  constructor(host: EffectHost) {
    this.host = host;
  }

  /** Where problems are reported: the instance running now. */
  attach(diag: (message: string) => void): void {
    this.diag = diag;
  }

  private key(entry: string): StorageKey {
    return { app: this.host.app.id, instance: this.host.app.instance, scope: 'shared', person: '', device: '', entry };
  }

  /** The id of an identity: the digest of its parts in a fixed order, never parsed. */
  static idOf(identity: EffectIdentity): string {
    return digestSync([identity.part, identity.alias, identity.operation, identity.key, identity.person]);
  }

  /** The digest of an operation input after defaults. */
  static digestOf(input: unknown): string {
    return digestSync(input);
  }

  private async loadIndex(): Promise<Map<string, IndexEntry>> {
    if (this.index !== undefined) return this.index;
    // A table that could not be read is not kept: the next call reads it again.
    this.loading ??= this.readIndex().finally(() => {
      this.loading = undefined;
    });
    return this.loading;
  }

  private async readIndex(): Promise<Map<string, IndexEntry>> {
    const index = new Map<string, IndexEntry>();
    for (let b = 0; b < BUCKETS; b++) {
      let rec;
      try {
        rec = await this.host.storage.load(this.key(`$once.index.${b}`));
      } catch (e) {
        this.diag(`the records of effects that happen once could not be read: ${messageOf(e)}`);
        throw unreadable();
      }
      if (rec === undefined) continue;
      const entries = own(rec.value, 'entries');
      if (!Array.isArray(entries) || !entries.every(isEntry)) {
        this.diag('the table of records of effects that happen once holds something that is not a table of records');
        throw unreadable();
      }
      for (const [id, at, share, bytes] of entries) index.set(id, { at, share, bytes });
    }
    // Records made here that storage does not hold yet count as well.
    for (const [id, e] of this.unsaved) index.set(id, e);
    this.byShare.clear();
    for (const [id, e] of index) this.shareOf(e.share).add(id);
    this.index = index;
    return index;
  }

  private shareOf(share: string): Set<string> {
    let set = this.byShare.get(share);
    if (set === undefined) {
      set = new Set();
      this.byShare.set(share, set);
    }
    return set;
  }

  private async load(id: string, identity: EffectIdentity): Promise<StoredEffect | undefined> {
    const kept = this.memory.get(id);
    if (kept !== undefined) return kept;
    let rec;
    try {
      rec = await this.host.storage.load(this.key(`$once.${id}`));
    } catch (e) {
      this.diag(`a record of an effect that happens once could not be read: ${messageOf(e)}`);
      throw unreadable();
    }
    if (rec === undefined) return undefined;
    const v = rec.value;
    if (!isObject(v) || !isIdentity(v['identity']) || !deepEqual(v['identity'], identity) || typeof v['digest'] !== 'string' || typeof v['at'] !== 'number' || !('output' in v) || typeof v['tainted'] !== 'boolean') {
      this.diag('a record of an effect that happens once holds something that is not such a record');
      throw unreadable();
    }
    return { identity: v['identity'], digest: v['digest'], output: v['output'], tainted: v['tainted'], at: v['at'] };
  }

  private remember(id: string, rec: StoredEffect): void {
    this.memory.delete(id);
    this.memory.set(id, rec);
    for (const k of this.memory.keys()) {
      if (this.memory.size <= MEMORY) break;
      if (!this.unsaved.has(k)) this.memory.delete(k);
    }
  }

  private async saveBucket(id: string, update: (entries: [string, number, string, number][]) => [string, number, string, number][]): Promise<boolean> {
    const key = this.key(`$once.index.${bucketOf(id)}`);
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const rec = await this.host.storage.load(key);
        const cur = own(rec?.value, 'entries');
        const entries = (Array.isArray(cur) ? cur : []).filter(isEntry);
        const r = await this.host.storage.save(key, { entries: update(entries) }, rec?.version ?? null);
        if (r.ok) return true;
      } catch (e) {
        this.diag(`the records of effects that happen once could not be saved: ${messageOf(e)}`);
        return false;
      }
    }
    this.diag('the records of effects that happen once could not be saved: storage kept changing');
    return false;
  }

  private async saveRecord(id: string, value: StoredEffect): Promise<boolean> {
    const key = this.key(`$once.${id}`);
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const rec = await this.host.storage.load(key);
        const r = await this.host.storage.save(key, value, rec?.version ?? null);
        if (r.ok) return true;
      } catch (e) {
        this.diag(`a record of an effect that happens once could not be saved: ${messageOf(e)}`);
        return false;
      }
    }
    this.diag('a record of an effect that happens once could not be saved: storage kept changing');
    return false;
  }

  /**
   * Starts a call under an identity: waits for a call in progress under the
   * same identity, then looks the record up against the input's digest.
   * Rejects with `capability.failed` when the record cannot be read. The
   * caller must `release` the result.
   */
  async begin(identity: EffectIdentity, digest: string, share: string): Promise<EffectCall> {
    const id = EffectRecords.idOf(identity);
    for (let pending = this.inFlight.get(id); pending !== undefined; pending = this.inFlight.get(id)) await pending.catch(() => undefined);
    let done!: () => void;
    this.inFlight.set(
      id,
      new Promise<void>((r) => {
        done = r;
      }),
    );
    let released = false;
    let followed = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.inFlight.delete(id);
      done();
    };
    let lookup: EffectLookup = { kind: 'none' };
    try {
      const found = await this.load(id, identity);
      if (found !== undefined) lookup = found.digest === digest ? { kind: 'repeat', output: found.output, tainted: found.tainted } : { kind: 'mismatch' };
    } catch (e) {
      release();
      throw e;
    }
    return {
      lookup,
      release: () => {
        if (!followed) release();
      },
      follow: (outcome) => {
        followed = true;
        outcome.then(release, release);
      },
      room: () => this.room(share),
      record: (output, tainted) => this.record(id, { identity, digest, output, tainted, at: msFromIso(this.host.clock.now()) }, share),
    };
  }

  private used(share: string, index: Map<string, IndexEntry>): { count: number; bytes: number } {
    let bytes = 0;
    const ids = this.byShare.get(share);
    if (ids !== undefined) for (const id of ids) bytes += index.get(id)?.bytes ?? 0;
    return { count: ids?.size ?? 0, bytes };
  }

  private async room(share: string): Promise<boolean> {
    const index = await this.loadIndex();
    const fits = (): boolean => {
      const u = this.used(share, index);
      return u.count < this.host.maxRecords && u.bytes < this.host.maxBytes;
    };
    if (fits()) return true;
    // Every record is kept at least 30 days: the share's oldest older than that make room, and nobody else's.
    const cutoff = msFromIso(this.host.clock.now()) - ONCE_KEPT_MS;
    const old = [...(this.byShare.get(share) ?? [])]
      .map((id) => [id, index.get(id)!.at] as const)
      .filter(([, at]) => at < cutoff)
      .sort((a, b) => a[1] - b[1]);
    for (const [id] of old) {
      if (fits()) break;
      await this.drop(id);
    }
    return fits();
  }

  /** Drops a record: nothing of it is left in storage. */
  private async drop(id: string): Promise<void> {
    const e = this.index?.get(id);
    this.index?.delete(id);
    if (e !== undefined) this.byShare.get(e.share)?.delete(id);
    this.memory.delete(id);
    this.unsaved.delete(id);
    try {
      await this.host.storage.delete(this.key(`$once.${id}`));
    } catch (err) {
      this.diag(`a record of an effect that happens once could not be deleted: ${messageOf(err)}`);
    }
    await this.saveBucket(id, (entries) => entries.filter((x) => x[0] !== id));
  }

  /** Keeps a record: in memory at once, so this host honours it whatever storage does, then in storage. */
  private async record(id: string, rec: StoredEffect, share: string): Promise<void> {
    if (this.memory.has(id)) return;
    try {
      // A record another host saved meanwhile stands.
      if ((await this.host.storage.load(this.key(`$once.${id}`))) !== undefined) return;
    } catch {
      // Unknown: this record is kept, and saving it tells.
    }
    const entry: IndexEntry = { at: rec.at, share, bytes: encoder.encode(JSON.stringify(rec)).length };
    this.unsaved.set(id, entry);
    this.remember(id, rec);
    if (this.index !== undefined) {
      this.index.set(id, entry);
      this.shareOf(share).add(id);
    }
    await this.flush();
  }

  /** Saves every record whose save has not succeeded yet. Never rejects. */
  flush(): Promise<void> {
    this.saving = this.saving.then(async () => {
      for (const [id, e] of [...this.unsaved]) {
        const rec = this.memory.get(id);
        if (rec === undefined) continue;
        const saved = (await this.saveRecord(id, rec)) && (await this.saveBucket(id, (entries) => [...entries.filter((x) => x[0] !== id), [id, e.at, e.share, e.bytes]]));
        if (saved && this.unsaved.get(id) === e) this.unsaved.delete(id);
      }
    }).catch((err: unknown) => this.diag(`the records of effects that happen once could not be saved: ${messageOf(err)}`));
    return this.saving;
  }

  /** How many records the table holds, for tests. */
  async size(): Promise<number> {
    return (await this.loadIndex()).size;
  }
}
