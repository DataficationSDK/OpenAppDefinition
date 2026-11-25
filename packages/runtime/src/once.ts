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
 * known. Hosts sharing one storage share the records: a call claims its
 * identity in storage (`$once.<id>` holds `{ identity, claim: { until } }`)
 * when it starts, saves the claim again with a fresh `until` on a heartbeat
 * while it is in progress (also while its person is asked, and while its
 * outcome is followed) until it ends or its instance stops, and saves it
 * again immediately before the provider is called (`hold`), never calling
 * it on a claim another host has taken since; a call on another host that
 * finds the claim waits for the record, for the claim to be given up or to
 * run out, which a host that stopped or died lets it do within the claim's
 * time.
 * A share's count is read from storage each time and the call's place in it
 * reserved before the provider is called, so no host's count lets a share
 * be exceeded. The provider is told the key, so it can refuse a duplicate
 * no host could know about.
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
  /**
   * How long a claim on an identity holds other hosts off, in ms, from when
   * it is taken or saved again just before the provider is called: longer
   * than a provider call may take. Default 60000.
   */
  readonly claimMs?: number;
}

/** What storage holds under a record's key: a record, a claim another call holds on its identity, or nothing. */
type Found = { kind: 'record'; record: StoredEffect } | { kind: 'claim'; until: number; version: string } | { kind: 'none'; version: string | null };

/**
 * Most times a call loses a race for a claim before it fails closed; and a
 * call waits for another host's call in progress (whose claim that host
 * saves again while it runs) at most this many times the claim's time.
 */
const MAX_LOOKS = 16;

/** One call under `once` while it is in progress: what was found, and how its outcome is kept. */
export interface EffectCall {
  readonly lookup: EffectLookup;
  /** Whether the call's share can take one more record: makes room when it can, false when it is full of records younger than 30 days. */
  room(): Promise<boolean>;
  /**
   * Saves the call's claim on its identity again, with a versioned save and
   * a fresh `until`, immediately before the provider is called. False when
   * the claim is no longer this call's (it ran out and another host moved
   * on): the provider must not be called, and the record is looked at
   * again. Rejects with `capability.failed` when storage cannot be written.
   */
  hold(): Promise<boolean>;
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

  private async load(id: string, identity: EffectIdentity): Promise<Found> {
    const kept = this.memory.get(id);
    if (kept !== undefined) return { kind: 'record', record: kept };
    let rec;
    try {
      rec = await this.host.storage.load(this.key(`$once.${id}`));
    } catch (e) {
      this.diag(`a record of an effect that happens once could not be read: ${messageOf(e)}`);
      throw unreadable();
    }
    if (rec === undefined) return { kind: 'none', version: null };
    const v = rec.value;
    if (!isObject(v) || !isIdentity(v['identity']) || !deepEqual(v['identity'], identity)) {
      this.diag('a record of an effect that happens once holds something that is not such a record');
      throw unreadable();
    }
    // A claim: a call under this identity is in progress on some host until `until`; zero is a claim given up.
    const claim = v['claim'];
    if (isObject(claim) && typeof claim['until'] === 'number' && Number.isFinite(claim['until']) && !('digest' in v)) {
      return claim['until'] > msFromIso(this.host.clock.now()) ? { kind: 'claim', until: claim['until'], version: rec.version } : { kind: 'none', version: rec.version };
    }
    if (typeof v['digest'] !== 'string' || typeof v['at'] !== 'number' || !('output' in v) || typeof v['tainted'] !== 'boolean') {
      this.diag('a record of an effect that happens once holds something that is not such a record');
      throw unreadable();
    }
    return { kind: 'record', record: { identity: v['identity'], digest: v['digest'], output: v['output'], tainted: v['tainted'], at: v['at'] } };
  }

  /**
   * Waits until what storage holds under a key may have changed: a save
   * under it (when the storage tells of saves) or the moment a claim runs
   * out, whichever comes first.
   */
  private wait(key: StorageKey, until: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let off: (() => void) | undefined;
      let timer: unknown;
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        try {
          off?.();
        } catch {
          // Ignore a storage that fails to unsubscribe.
        }
        if (timer !== undefined) this.host.clock.clearTimer(timer);
        resolve();
      };
      try {
        off = this.host.storage.subscribe?.(key, finish);
      } catch {
        off = undefined;
      }
      timer = this.host.clock.setTimer(finish, Math.max(0, until - msFromIso(this.host.clock.now())));
    });
  }

  /**
   * Gives up the claim this call saved as `version`, so that another host's
   * call under the identity goes on at once. A claim another host has taken
   * since, and a record that arrived meanwhile, stand. Never rejects.
   */
  private async unclaim(id: string, identity: EffectIdentity, version: string): Promise<void> {
    const key = this.key(`$once.${id}`);
    try {
      const r = await this.host.storage.save(key, { identity, claim: { until: 0 } }, version);
      if (r.ok) await this.host.storage.delete(key);
    } catch (e) {
      this.diag(`a claim on an effect that happens once could not be given up: ${messageOf(e)}`);
    }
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
  async begin(identity: EffectIdentity, digest: string, share: string, stop?: AbortSignal): Promise<EffectCall> {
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
    // The version of this call's claim in storage, while it holds one.
    let claimed: string | undefined;
    let recorded = false;
    let reserved = false;
    const claimMs = this.host.claimMs ?? 60_000;
    const clock = this.host.clock;
    const key = this.key(`$once.${id}`);
    // Every save of the claim, one after another, so that no save is made with a version another save replaced.
    let saves: Promise<unknown> = Promise.resolve();
    const saveClaim = (): Promise<boolean> => {
      const next = saves.then(async () => {
        if (claimed === undefined) return false;
        const r = await this.host.storage.save(key, { identity, claim: { until: msFromIso(clock.now()) + claimMs } }, claimed);
        // Another host saved under the identity since: the claim is no longer this call's to give up either.
        claimed = r.ok ? r.version : undefined;
        return r.ok;
      });
      saves = next.catch(() => undefined);
      return next;
    };
    // While the call is in progress its claim is saved again every third of the claim's time, so that no other host
    // takes the identity while this one still waits (on a person, on the provider); a host that stopped, or that
    // died, saves it no more, and the identity is free again within the claim's time.
    let beat: unknown;
    let beating = false;
    const stopBeating = (): void => {
      beating = false;
      if (beat !== undefined) clock.clearTimer(beat);
      beat = undefined;
      stop?.removeEventListener('abort', stopBeating);
    };
    const nextBeat = (): void => {
      if (!beating || claimed === undefined) return;
      beat = clock.setTimer(() => {
        beat = undefined;
        if (!beating) return;
        void saveClaim().then(
          (held) => {
            if (held) nextBeat();
            else stopBeating();
          },
          (e: unknown) => {
            // Storage could not be written this time: the next beat tries again.
            this.diag(`a claim on an effect that happens once could not be saved again: ${messageOf(e)}`);
            nextBeat();
          },
        );
      }, Math.max(1, Math.floor(claimMs / 3)));
    };
    const startBeating = (): void => {
      if (stop?.aborted === true) return;
      beating = true;
      stop?.addEventListener('abort', stopBeating, { once: true });
      nextBeat();
    };
    const release = (): void => {
      if (released) return;
      released = true;
      stopBeating();
      this.inFlight.delete(id);
      // A call that was not recorded gives its claim, and its place in its share, up.
      if (!recorded) {
        void saves.then(() => (claimed !== undefined ? this.unclaim(id, identity, claimed) : undefined));
        if (reserved) void this.unreserve(id);
      }
      done();
    };
    let lookup: EffectLookup = { kind: 'none' };
    try {
      // Another host sharing the storage may be making the call: its claim is waited for, as a call in
      // progress here is, and a call claims the identity in storage before the provider is called.
      const giveUp = msFromIso(clock.now()) + MAX_LOOKS * claimMs;
      for (let lost = 0; ; lost++) {
        if (lost >= MAX_LOOKS) {
          this.diag('a record of an effect that happens once kept changing while it was being checked');
          throw unreadable();
        }
        const found = await this.load(id, identity);
        if (found.kind === 'record') {
          lookup = found.record.digest === digest ? { kind: 'repeat', output: found.record.output, tainted: found.record.tainted } : { kind: 'mismatch' };
          break;
        }
        if (found.kind === 'claim') {
          if (msFromIso(clock.now()) >= giveUp) {
            this.diag('a call of an effect that happens once stayed in progress on another host for too long');
            throw unreadable();
          }
          await this.wait(key, found.until);
          lost--;
          continue;
        }
        const until = msFromIso(this.host.clock.now()) + (this.host.claimMs ?? 60_000);
        let r;
        try {
          r = await this.host.storage.save(this.key(`$once.${id}`), { identity, claim: { until } }, found.version);
        } catch (e) {
          this.diag(`a record of an effect that happens once could not be claimed: ${messageOf(e)}`);
          throw unreadable();
        }
        if (r.ok) {
          claimed = r.version;
          startBeating();
          break;
        }
      }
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
      room: async () => {
        const ok = await this.room(share, id);
        reserved ||= ok;
        return ok;
      },
      hold: async () => {
        try {
          return await saveClaim();
        } catch (e) {
          this.diag(`a record of an effect that happens once could not be claimed: ${messageOf(e)}`);
          throw unreadable();
        }
      },
      record: async (output, tainted) => {
        recorded = true;
        stopBeating();
        await this.record(id, { identity, digest, output, tainted, at: msFromIso(this.host.clock.now()) }, share);
      },
    };
  }

  private used(share: string, index: Map<string, IndexEntry>): { count: number; bytes: number } {
    let bytes = 0;
    const ids = this.byShare.get(share);
    if (ids !== undefined) for (const id of ids) bytes += index.get(id)?.bytes ?? 0;
    return { count: ids?.size ?? 0, bytes };
  }

  /**
   * Whether the share can take one more record, and if so a place in it for
   * the call `id`. The table is read from storage each time, so that what
   * another host sharing the storage recorded counts, and the place is
   * reserved in the table before the provider is called: of two hosts that
   * reserve the share's last place at once, the one whose reservation is
   * older (by time, then id) keeps it and the other is refused.
   */
  private async room(share: string, id: string): Promise<boolean> {
    this.index = undefined;
    const index = await this.loadIndex();
    const fits = (): boolean => {
      const u = this.used(share, index);
      return u.count < this.host.maxRecords && u.bytes < this.host.maxBytes;
    };
    if (!fits()) {
      // Every record is kept at least 30 days: the share's oldest older than that make room, and nobody else's.
      const cutoff = msFromIso(this.host.clock.now()) - ONCE_KEPT_MS;
      const old = [...(this.byShare.get(share) ?? [])]
        .map((x) => [x, index.get(x)!.at] as const)
        .filter(([, at]) => at < cutoff)
        .sort((a, b) => a[1] - b[1]);
      for (const [x] of old) {
        if (fits()) break;
        await this.drop(x);
      }
      if (!fits()) return false;
    }
    const at = msFromIso(this.host.clock.now());
    if (!(await this.saveBucket(id, (entries) => [...entries.filter((x) => x[0] !== id), [id, at, share, 0]]))) return false;
    // Read again: a reservation another host made meanwhile counts, and the older one wins.
    this.index = undefined;
    const now = await this.loadIndex();
    const mine = now.get(id);
    if (mine === undefined) return false;
    const ahead = [...(this.byShare.get(share) ?? [])].map((x) => [x, now.get(x)!] as const).filter(([x, e]) => x !== id && (e.at < mine.at || (e.at === mine.at && x < id)));
    const bytes = ahead.reduce((n, [, e]) => n + e.bytes, 0);
    if (ahead.length < this.host.maxRecords && bytes < this.host.maxBytes) return true;
    await this.unreserve(id);
    return false;
  }

  /** Takes back a place reserved for a call that was not recorded. Never rejects. */
  private async unreserve(id: string): Promise<void> {
    if (this.memory.has(id)) return;
    const e = this.index?.get(id);
    if (e !== undefined && e.bytes === 0) {
      this.index?.delete(id);
      this.byShare.get(e.share)?.delete(id);
    }
    await this.saveBucket(id, (entries) => entries.filter((x) => x[0] !== id || x[3] > 0));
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
      // A record another host saved meanwhile stands (a claim does not).
      const v = (await this.host.storage.load(this.key(`$once.${id}`)))?.value;
      if (isObject(v) && 'digest' in v) return;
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
