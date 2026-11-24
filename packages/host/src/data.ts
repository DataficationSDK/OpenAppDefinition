/**
 * The data directory: one instance per app id, with its state, the grant
 * store and the audit log, kept across restarts.
 *
 *   <data>/seal.key                  the sealing key, created on first use
 *   <data>/apps/<app id>/index.json  sealed: the instance id and the latest snapshot sequences
 *   <data>/apps/<app id>/state.json  stored state, versioned
 *   <data>/apps/<app id>/grants.json sealed snapshot of the grant store
 *   <data>/apps/<app id>/audit.json  sealed snapshot of the audit log, with the kept records it evicted
 *   <data>/apps/<app id>/files/      files the app was given (see files.ts)
 *   <data>/apps/<app id>/records.json the records provider's collections, versioned by the provider
 *   <data>/apps/<app id>/wakes.json  the scheduler's pending wakes, versioned by the provider
 *   <data>/apps/<app id>/lock        the process using the instance
 *
 * Directories are private to their owner and files are readable by the
 * owner only. Every write goes to a temporary file that is flushed and then
 * renamed over the old one. Snapshots are written before the index that
 * names their sequence, so after a crash the index never asks for a newer
 * snapshot than the one on disk.
 *
 * The grant and audit snapshots are sealed with an HMAC under the key in
 * `seal.key`. The key sits beside the data, so sealing detects accidental
 * damage and partial edits; it does not stop someone who controls the whole
 * directory. A snapshot that fails to open is never replaced by an empty
 * one: opening fails with a `HostError` that says how to start over.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { AuditLog, GrantStore, openSnapshot, sealSnapshot } from '@openappdefinition/grants';
import type { AppendOptions, AuditInput, AuditRecord } from '@openappdefinition/grants';
import { SystemClock } from '@openappdefinition/runtime';
import type { Clock } from '@openappdefinition/runtime';
import { HostError, messageOf } from './errors.ts';
import { ensurePrivateDir, ensurePrivateFile, exists, readTextIfExists, removeStaleTemporaries, writeFileAtomic } from './fsutil.ts';
import { FileFolder, ofEarlierVersion, writtenEarlier } from './files.ts';
import { FileStateStorage } from './storage.ts';
import type { RecordStore, SchedulerProvider } from '@openappdefinition/providers';

/** Largest records or wakes file read back. */
const MAX_PROVIDER_FILE_BYTES = 256 * 1024 * 1024;

/** A provider's own snapshot kept beside the instance: its store, and the text last written. */
interface KeptSnapshot {
  file: string;
  snapshot(): unknown;
  last: string;
  /** Written last of all, after the state and the index (the wakes). */
  late: boolean;
}

const INDEX_FORMAT = 'oad-host-index';
/** The wrapper an earlier version of this host kept the audit log in. */
const EARLIER_AUDIT_FORMAT = 'oad-host-audit';
const KEY_FILE = 'seal.key';
const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;
const APP_ID = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

interface Index {
  format: typeof INDEX_FORMAT;
  version: 1;
  app: string;
  instance: string;
  grants: number;
  audit: number;
  state: boolean;
}

/**
 * An audit log that tells its owner about every record appended, so that
 * changes can be persisted. What is kept for the life of the instance, and
 * what the bound evicts, is the grants package's `AuditLog` rule
 * (`keptForLife`): records of grants, access, declines a person gave and
 * updates are never evicted.
 */
export class ObservedAuditLog extends AuditLog {
  private readonly appended = new Set<(record: AuditRecord) => void>();

  override append(input: AuditInput, options?: AppendOptions): AuditRecord {
    const record = super.append(input, options);
    for (const l of [...this.appended]) {
      try {
        l(record);
      } catch {
        // A listener's failure is its own.
      }
    }
    return record;
  }

  /** Calls `listener` after each record is appended. Returns a function that stops. */
  onAppend(listener: (record: AuditRecord) => void): () => void {
    this.appended.add(listener);
    return () => {
      this.appended.delete(listener);
    };
  }
}

export interface AppDataOptions {
  /** Diagnostics: one line per notable event. */
  log?: (line: string) => void;
  /** How long after a change the files are written. Default 250 ms. */
  persistDelayMs?: number;
  /** Clock for the grant store and the audit log. Default: the system clock. */
  clock?: Clock;
  /** Ordinary records the audit log keeps; records of decisions are kept for the life of the instance whatever this says. Default 10000. */
  maxAuditRecords?: number;
}

const lockedHere = new Set<string>();

function unreadable(path: string, detail: string): HostError {
  return new HostError(
    'host.data',
    `The app's stored data in ${path} could not be read (${detail}). Nothing was changed. ` +
      `To start over without it, move or delete ${path}; what it held is then gone.`,
  );
}

function untrusted(appDir: string, what: string, detail: string): HostError {
  return new HostError(
    'host.data',
    `The stored permissions in ${appDir} could not be trusted: ${what} (${detail}). Nothing was changed. ` +
      `To start over, move or delete ${appDir}; the app will then ask for its permissions again and its stored state starts empty.`,
  );
}

function readIndex(value: unknown, appId: string): Index {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('the index is not an object');
  const v = value as Record<string, unknown>;
  const seq = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
  if (v['format'] !== INDEX_FORMAT || v['version'] !== 1) throw new TypeError('the index is not in a format this host reads');
  if (v['app'] !== appId) throw new TypeError('the index belongs to another app');
  if (typeof v['instance'] !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(v['instance'])) throw new TypeError('the index has no usable instance id');
  if (!seq(v['grants']) || !seq(v['audit']) || typeof v['state'] !== 'boolean') throw new TypeError('the index is incomplete');
  return { format: INDEX_FORMAT, version: 1, app: appId, instance: v['instance'], grants: v['grants'], audit: v['audit'], state: v['state'] };
}

/** One app's instance in a data directory. Create it with `openAppData`. */
export class AppData {
  readonly dir: string;
  readonly appDir: string;
  readonly appId: string;
  readonly instance: string;
  readonly storage: FileStateStorage;
  readonly grants: GrantStore;
  readonly audit: ObservedAuditLog;
  /** Files the app was given, kept in `files/`. */
  readonly files: FileFolder;
  private readonly key: Uint8Array;
  private readonly log: (line: string) => void;
  private readonly delayMs: number;
  private index: Index;
  private indexSequence: number;
  private lastGrants: string;
  private lastAudit: string;
  private lastState: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private chain: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly lockPath: string;
  private readonly kept: KeptSnapshot[] = [];
  private readonly keptListeners = new Set<(text: string) => void>();
  /** While this says work is running, the wakes file is not written (see `holdWakesWhile`). */
  private wakesHeld: () => boolean = () => false;
  private wakesFrozen = false;

  /** @internal Use `openAppData`. */
  constructor(parts: {
    dir: string;
    appDir: string;
    appId: string;
    key: Uint8Array;
    index: Index;
    indexSequence: number;
    storage: FileStateStorage;
    grants: GrantStore;
    audit: ObservedAuditLog;
    files: FileFolder;
    log: (line: string) => void;
    delayMs: number;
    lockPath: string;
  }) {
    this.dir = parts.dir;
    this.appDir = parts.appDir;
    this.appId = parts.appId;
    this.key = parts.key;
    this.index = parts.index;
    this.indexSequence = parts.indexSequence;
    this.instance = parts.index.instance;
    this.storage = parts.storage;
    this.grants = parts.grants;
    this.audit = parts.audit;
    this.files = parts.files;
    this.log = parts.log;
    this.delayMs = parts.delayMs;
    this.lockPath = parts.lockPath;
    this.lastGrants = JSON.stringify(this.grants.snapshot());
    this.lastAudit = JSON.stringify(this.audit.snapshot());
    this.lastState = this.storage.changes;
    this.storage.onChange(() => this.changed());
    // The grant store writes a record for everything it changes, and rate windows are used by operations that are recorded too.
    this.audit.onAppend(() => this.changed());
  }

  /**
   * Reads a provider's snapshot from `name` in the app's folder; a missing
   * file reads nothing. Throws `host.data` naming the file when it cannot be
   * read back, with its own words when an earlier version of this host wrote
   * it (the format of `current`, an earlier version).
   */
  private readKept(name: string, restore: (value: unknown) => void, current: unknown): boolean {
    const path = join(this.appDir, name);
    let text: string | undefined;
    try {
      text = readTextIfExists(path, MAX_PROVIDER_FILE_BYTES);
    } catch (e) {
      throw unreadable(path, messageOf(e));
    }
    if (text === undefined) return false;
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch (e) {
      throw unreadable(path, messageOf(e));
    }
    if (ofEarlierVersion(value, current)) throw writtenEarlier(path, this.appDir);
    try {
      restore(value);
    } catch (e) {
      throw unreadable(path, messageOf(e));
    }
    return true;
  }

  /**
   * Keeps the records provider's collections in `records.json`: read back
   * now, written with the other files when they change. A file the store
   * refuses fails with `host.data` and is never replaced.
   */
  keepRecords(store: RecordStore): void {
    this.readKept('records.json', (v) => store.restore(v), store.snapshot());
    this.kept.push({ file: 'records.json', snapshot: () => store.snapshot(), last: JSON.stringify(store.snapshot()), late: false });
  }

  /**
   * Keeps the scheduler's pending wakes in `wakes.json`: restored now (the
   * wakes of any other instance of this app, one whose folder was removed,
   * are dropped), saved shortly after they change, changes that arrive
   * together written once. A file the scheduler refuses to restore fails
   * with `host.data` and is never replaced.
   */
  keepWakes(scheduler: SchedulerProvider): void {
    this.readKept('wakes.json', (v) => scheduler.restore(v), scheduler.snapshot());
    for (const w of scheduler.pending()) {
      if (w.app.id !== this.appId || w.app.instance !== this.instance) scheduler.clearPending(w.app);
    }
    this.kept.push({ file: 'wakes.json', snapshot: () => scheduler.snapshot(), last: JSON.stringify(scheduler.snapshot()), late: true });
    scheduler.onChange(() => this.changed());
  }

  /**
   * Calls `listener` with the text of a provider's snapshot (records or
   * wakes) each time a save takes one that changed, before the save takes
   * the files, so that the host can tell what the instance keeps. Returns a
   * function that stops.
   */
  onKept(listener: (text: string) => void): () => void {
    this.keptListeners.add(listener);
    return () => {
      this.keptListeners.delete(listener);
    };
  }

  /**
   * Holds the wakes file while `busy` says the runtime has work running: a
   * wake that fired is gone from the scheduler before its work is done, so
   * the file keeps it until a save finds no work running, and a crash in
   * between fires it again after the restart.
   */
  holdWakesWhile(busy: () => boolean): void {
    this.wakesHeld = busy;
  }

  /**
   * Leaves the wakes file as it was last saved from now on: for a host that
   * stops while work is still running, so that a wake whose work did not
   * finish fires again at the next start.
   */
  freezeWakes(): void {
    this.wakesFrozen = true;
  }

  /** Schedules a write shortly. Changes that arrive meanwhile are written together. */
  changed(): void {
    if (this.closed || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.delayMs);
  }

  /** Writes whatever changed since the last write. Failures are logged, not thrown, and retried on the next change. */
  flush(): Promise<void> {
    const run = this.chain.then(() => this.write());
    this.chain = run.catch(() => {});
    return run.catch((e: unknown) => {
      this.log(`the app's data could not be saved: ${messageOf(e)}`);
    });
  }

  /**
   * One save, of one moment: every snapshot it writes (the files that
   * changed, the records, the wakes, the state, the grants, the audit log)
   * is taken here, synchronously, before the first `await`, so nothing a
   * later change adds can enter a file written later in the same save; it
   * is kept for the next one. Written in this order: file contents, the
   * files index, records, state, the sealed snapshots, the index that names
   * them, and the wakes last. A crash between two renames then leaves what
   * the app counted never ahead of what was kept for it, and a wake that
   * fired just before it in the wakes file, to fire again. The wakes are not
   * written while work runs (`holdWakesWhile`) or once the host stopped with
   * work still running (`freezeWakes`).
   */
  private async write(): Promise<void> {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const kept: { k: KeptSnapshot; text: string }[] = [];
    // Work running now may have taken a wake it has not finished: the wakes file waits for a save with none.
    const holdLate = this.wakesFrozen || this.wakesHeld();
    let heldLate = false;
    for (const k of this.kept) {
      const text = JSON.stringify(k.snapshot());
      if (text === k.last) continue;
      if (k.late && holdLate) heldLate = !this.wakesFrozen;
      else kept.push({ k, text });
    }
    for (const { text } of kept) {
      for (const l of [...this.keptListeners]) {
        try {
          l(text);
        } catch {
          // A listener's failure is its own.
        }
      }
    }
    const stateRevision = this.storage.changes;
    const stateText = stateRevision === this.lastState ? undefined : JSON.stringify(this.storage.toJSON());
    const grantsText = JSON.stringify(this.grants.snapshot());
    const auditText = JSON.stringify(this.audit.snapshot());
    // The files last of the snapshots, so an upload a record names is taken in this save.
    const files = this.files.capture();

    const next: Index = { ...this.index };
    let dirty = false;
    // Files before the state, so the stored state never names a file the folder does not hold.
    if (files !== undefined) await this.files.save(files);
    for (const { k, text } of kept) {
      if (k.late) continue;
      await writeFileAtomic(join(this.appDir, k.file), `${text}\n`);
      k.last = text;
    }
    if (stateText !== undefined) {
      await writeFileAtomic(join(this.appDir, 'state.json'), `${stateText}\n`);
      this.lastState = stateRevision;
      if (!next.state) {
        next.state = true;
        dirty = true;
      }
    }
    if (grantsText !== this.lastGrants) {
      next.grants = this.index.grants + 1;
      const sealed = await sealSnapshot(JSON.parse(grantsText) as unknown, this.key, { sequence: next.grants });
      await writeFileAtomic(join(this.appDir, 'grants.json'), `${JSON.stringify(sealed)}\n`);
      this.lastGrants = grantsText;
      dirty = true;
    }
    if (auditText !== this.lastAudit) {
      next.audit = this.index.audit + 1;
      const sealed = await sealSnapshot(JSON.parse(auditText) as unknown, this.key, { sequence: next.audit });
      await writeFileAtomic(join(this.appDir, 'audit.json'), `${JSON.stringify(sealed)}\n`);
      this.lastAudit = auditText;
      dirty = true;
    }
    // The index comes after the snapshots, so it never names a sequence newer than the snapshot on disk.
    if (dirty) {
      const sequence = this.indexSequence + 1;
      const sealed = await sealSnapshot(next, this.key, { sequence });
      await writeFileAtomic(join(this.appDir, 'index.json'), `${JSON.stringify(sealed)}\n`);
      this.index = next;
      this.indexSequence = sequence;
    }
    // The wakes last: a wake whose effect is not kept yet is still in the file, and fires again after a crash.
    for (const { k, text } of kept) {
      if (!k.late) continue;
      await writeFileAtomic(join(this.appDir, k.file), `${text}\n`);
      k.last = text;
    }
    // Tried again shortly, once the work has finished.
    if (heldLate) this.changed();
  }

  /** Writes what changed and releases the instance for other processes. */
  async close(): Promise<void> {
    if (this.closed) return;
    await this.flush();
    this.closed = true;
    this.files.detach();
    if (this.timer !== undefined) clearTimeout(this.timer);
    releaseLock(this.lockPath);
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function acquireLock(path: string, appDir: string): void {
  if (lockedHere.has(path)) throw new HostError('host.data', `The app's data in ${appDir} is already in use by this process.`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
      lockedHere.add(path);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new HostError('host.data', `The app's data in ${appDir} could not be locked: ${messageOf(e)}`, { cause: e });
    }
    let pid = NaN;
    try {
      pid = Number.parseInt(readFileSync(path, 'utf8').trim(), 10);
    } catch {
      // An unreadable lock is treated as stale.
    }
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) {
      throw new HostError('host.data', `The app's data in ${appDir} is in use by another process (${pid}). Stop that process first, or use another data directory. If no such process is running this app, delete ${path} and try again.`);
    }
    // Left behind by a process that has ended.
    try {
      unlinkSync(path);
    } catch {
      // Someone else removed it; try again.
    }
  }
  throw new HostError('host.data', `The app's data in ${appDir} could not be locked.`);
}

function releaseLock(path: string): void {
  if (!lockedHere.delete(path)) return;
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

function decodeKey(text: string): Uint8Array | undefined {
  const t = text.trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(t)) return undefined;
  const bytes = Buffer.from(t, 'base64url');
  return bytes.byteLength === 32 && bytes.toString('base64url') === t ? new Uint8Array(bytes) : undefined;
}

async function loadKey(dir: string, appDir: string, mayCreate: boolean, log: (line: string) => void): Promise<Uint8Array> {
  const path = join(dir, KEY_FILE);
  let text: string | undefined;
  try {
    text = readTextIfExists(path, 1024);
  } catch (e) {
    throw new HostError('host.data', `The sealing key ${path} could not be read: ${messageOf(e)}`, { cause: e });
  }
  if (text === undefined) {
    if (!mayCreate) throw untrusted(appDir, 'the sealing key is missing', path);
    const fresh = randomBytes(32);
    try {
      writeFileSync(path, `${fresh.toString('base64url')}\n`, { flag: 'wx', mode: 0o600 });
      log('created a sealing key for stored permissions');
      return new Uint8Array(fresh);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new HostError('host.data', `The sealing key ${path} could not be created: ${messageOf(e)}`, { cause: e });
      text = readTextIfExists(path, 1024) ?? '';
    }
  }
  await ensurePrivateFile(path, log);
  const key = decodeKey(text);
  if (key === undefined) throw untrusted(appDir, 'the sealing key is damaged', path);
  return key;
}

async function openSealed(path: string, key: Uint8Array, minSequence: number, appDir: string, what: string): Promise<{ value: unknown; sequence: number }> {
  let text: string | undefined;
  try {
    text = readTextIfExists(path, MAX_SNAPSHOT_BYTES);
  } catch (e) {
    throw untrusted(appDir, `${what} could not be read`, messageOf(e));
  }
  if (text === undefined) throw untrusted(appDir, `${what} is missing`, path);
  let sealed: unknown;
  try {
    sealed = JSON.parse(text);
  } catch (e) {
    throw untrusted(appDir, `${what} in ${path} is damaged`, messageOf(e));
  }
  try {
    const value = await openSnapshot(sealed, key, { minSequence });
    const sequence = (sealed as { sequence?: unknown }).sequence;
    return { value, sequence: typeof sequence === 'number' ? sequence : minSequence };
  } catch (e) {
    throw untrusted(appDir, `${what} in ${path} did not pass its check`, messageOf(e));
  }
}

/**
 * Opens (or creates) the instance of `appId` in the data directory `dir` and
 * restores its state, grants and audit log. Holds a lock until `close`.
 */
export async function openAppData(dir: string, appId: string, options: AppDataOptions = {}): Promise<AppData> {
  const log = options.log ?? (() => {});
  if (typeof appId !== 'string' || !APP_ID.test(appId) || appId.length > 255) throw new HostError('host.data', 'The app id cannot name a data folder.');
  await ensurePrivateDir(dir, log);
  const appsDir = join(dir, 'apps');
  await ensurePrivateDir(appsDir, log);
  const appDir = join(appsDir, appId);
  await ensurePrivateDir(appDir, log);
  const lockPath = join(appDir, 'lock');
  acquireLock(lockPath, appDir);
  try {
    await removeStaleTemporaries(appDir);
    const indexPath = join(appDir, 'index.json');
    const hasIndex = await exists(indexPath);
    const key = await loadKey(dir, appDir, !hasIndex, log);
    const clock = options.clock ?? new SystemClock();
    const audit = new ObservedAuditLog({ now: () => clock.now(), newId: () => randomUUID(), ...(options.maxAuditRecords === undefined ? {} : { maxRecords: options.maxAuditRecords }) });
    const grants = new GrantStore({ now: () => clock.now(), newId: () => randomUUID(), audit });
    let storage = new FileStateStorage();
    let index: Index;
    let indexSequence = 0;
    const files = { grants: join(appDir, 'grants.json'), audit: join(appDir, 'audit.json'), state: join(appDir, 'state.json') };

    if (!hasIndex) {
      for (const [name, path] of Object.entries(files)) {
        if (await exists(path)) throw untrusted(appDir, `the record of what was stored is missing, but ${name}.json is there`, indexPath);
      }
      index = { format: INDEX_FORMAT, version: 1, app: appId, instance: randomUUID(), grants: 0, audit: 0, state: false };
      const sealed = await sealSnapshot(index, key, { sequence: 0 });
      await writeFileAtomic(indexPath, `${JSON.stringify(sealed)}\n`);
      log(`created a new instance of ${appId}`);
    } else {
      const opened = await openSealed(indexPath, key, 0, appDir, 'the index');
      if (ofEarlierVersion(opened.value, { format: INDEX_FORMAT, version: 1 })) throw writtenEarlier(indexPath, appDir);
      try {
        index = readIndex(opened.value, appId);
      } catch (e) {
        throw untrusted(appDir, 'the index is not usable', messageOf(e));
      }
      indexSequence = opened.sequence;
      if (index.grants > 0) {
        const g = await openSealed(files.grants, key, index.grants, appDir, 'the stored grants');
        if (ofEarlierVersion(g.value, grants.snapshot())) throw writtenEarlier(files.grants, appDir);
        try {
          grants.restore(g.value);
        } catch (e) {
          throw untrusted(appDir, `the stored grants in ${files.grants} are not consistent`, messageOf(e));
        }
        index.grants = g.sequence;
      } else if (await exists(files.grants)) throw untrusted(appDir, 'grants.json is there but the index names none', files.grants);
      if (index.audit > 0) {
        const a = await openSealed(files.audit, key, index.audit, appDir, 'the stored audit log');
        const format = a.value !== null && typeof a.value === 'object' ? (a.value as { format?: unknown }).format : undefined;
        if (format === EARLIER_AUDIT_FORMAT || ofEarlierVersion(a.value, audit.snapshot())) throw writtenEarlier(files.audit, appDir);
        try {
          audit.restore(a.value);
        } catch (e) {
          throw untrusted(appDir, `the stored audit log in ${files.audit} is not consistent`, messageOf(e));
        }
        index.audit = a.sequence;
      } else if (await exists(files.audit)) throw untrusted(appDir, 'audit.json is there but the index names none', files.audit);
      let stateText: string | undefined;
      try {
        stateText = readTextIfExists(files.state, MAX_SNAPSHOT_BYTES);
      } catch (e) {
        throw new HostError('host.data', `The stored state in ${files.state} could not be read: ${messageOf(e)}. Nothing was changed. To start over, move or delete ${appDir}.`, { cause: e });
      }
      if (stateText === undefined && index.state) {
        throw new HostError('host.data', `The stored state ${files.state} is missing. Nothing was changed. To start over, move or delete ${appDir}.`);
      }
      if (stateText !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(stateText);
        } catch {
          parsed = undefined;
        }
        if (ofEarlierVersion(parsed, storage.toJSON())) throw writtenEarlier(files.state, appDir);
        try {
          storage = FileStateStorage.fromJSON(JSON.parse(stateText) as unknown);
        } catch (e) {
          throw new HostError('host.data', `The stored state in ${files.state} is damaged: ${messageOf(e)}. Nothing was changed. To start over, move or delete ${appDir}.`, { cause: e });
        }
      }
      for (const path of Object.values(files)) if (await exists(path)) await ensurePrivateFile(path, log);
    }
    await ensurePrivateFile(indexPath, log);
    const fileFolder = await FileFolder.open(appDir, log);
    return new AppData({ dir, appDir, appId, key, index, indexSequence, storage, grants, audit, files: fileFolder, log, delayMs: options.persistDelayMs ?? 250, lockPath });
  } catch (e) {
    releaseLock(lockPath);
    throw e;
  }
}
