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
 *   <data>/apps/<app id>/notifications.json the notifications kept for each person, and whether each was seen (see notifications.ts)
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
import { closeSync, constants, fstatSync, linkSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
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
import type { NotificationStore } from './notifications.ts';

/** Largest records or wakes file read back. */
const MAX_PROVIDER_FILE_BYTES = 256 * 1024 * 1024;

/** A provider's own snapshot kept beside the instance: its store, and the text last written. */
interface KeptSnapshot {
  file: string;
  snapshot(): unknown;
  last: string;
  /** Written last of all, after the state and the index (the wakes). */
  late: boolean;
  /**
   * What to write while work runs, from the text last written and the
   * snapshot now (the wakes: see `wakesWhileWorking`). Absent: the snapshot.
   */
  whileWorking?: (last: string, now: string) => string;
}

/** What identifies a pending wake: its instance, capability, the definition that set it and its key. */
function wakeIdentity(w: Record<string, unknown>): string {
  const app = (w['app'] ?? {}) as Record<string, unknown>;
  return JSON.stringify([app['id'], app['instance'], w['part'], w['alias'], w['from'], w['key']]);
}

function wakeList(text: string): Record<string, unknown>[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== 'object') return undefined;
  const wakes = (value as Record<string, unknown>)['wakes'];
  if (!Array.isArray(wakes) || !wakes.every((w) => w !== null && typeof w === 'object' && typeof (w as Record<string, unknown>)['at'] === 'string')) return undefined;
  return wakes as Record<string, unknown>[];
}

/**
 * The wakes to write while work runs: the scheduler's wakes as they are now,
 * and every wake of the file as last written that was due by `nowMs` and is
 * gone from the scheduler or moved on to another time there, since its work
 * may not have finished. A wake set meanwhile is therefore in the file at
 * once, and one that fired stays until a save finds no work running. A kept
 * wake that would take the file past what the scheduler restores (`fits`)
 * is left out, so the file always opens.
 */
export function wakesWhileWorking(last: string, now: string, nowMs: number, fits: (snapshot: unknown) => boolean = () => true): string {
  const before = wakeList(last);
  const present = wakeList(now);
  if (before === undefined || present === undefined) return now;
  const base = JSON.parse(now) as Record<string, unknown>;
  const changes: { id: string; wake: Record<string, unknown> }[] = [];
  const at = new Map(present.map((w) => [wakeIdentity(w), w['at']]));
  for (const w of before) {
    const due = Date.parse(w['at'] as string);
    if (!Number.isFinite(due) || due > nowMs) continue;
    const id = wakeIdentity(w);
    if (at.get(id) === w['at']) continue;
    changes.push({ id, wake: w });
  }
  if (changes.length === 0) return now;
  const apply = (list: { id: string; wake: Record<string, unknown> }[]): Record<string, unknown> => {
    const byId = new Map(list.map((c) => [c.id, c.wake]));
    const wakes = present.map((w) => byId.get(wakeIdentity(w)) ?? w);
    const known = new Set(present.map(wakeIdentity));
    for (const c of list) if (!known.has(c.id)) wakes.push(c.wake);
    return { ...base, wakes };
  };
  let chosen = apply(changes);
  if (!fits(chosen)) {
    // One at a time, earliest first, keeping each that still leaves a file the scheduler restores.
    const kept: typeof changes = [];
    for (const c of [...changes].sort((a, b) => Date.parse(a.wake['at'] as string) - Date.parse(b.wake['at'] as string))) {
      if (fits(apply([...kept, c]))) kept.push(c);
    }
    chosen = apply(kept);
  }
  return JSON.stringify(chosen);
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
  /** While this says work is running, the wakes file keeps the wakes that fell due (see `holdWakesWhile`). */
  private wakesHeld: () => boolean = () => false;
  private wakesFrozen = false;
  private readonly clock: Clock;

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
    clock?: Clock;
  }) {
    this.clock = parts.clock ?? new SystemClock();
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
   * Keeps the notifications kept for each person in `notifications.json`:
   * read back now, written with the other files when they change (one
   * arrives, is seen or is cleared). A file the store refuses fails with
   * `host.data` and is never replaced.
   */
  keepNotifications(store: NotificationStore): void {
    this.readKept('notifications.json', (v) => store.restore(v), store.snapshot());
    this.kept.push({ file: 'notifications.json', snapshot: () => store.snapshot(), last: JSON.stringify(store.snapshot()), late: false });
    store.onChange(() => this.changed());
  }

  /**
   * Keeps the scheduler's pending wakes in `wakes.json`: restored now (the
   * wakes of any other instance of this app, one whose folder was removed,
   * are dropped), saved shortly after they change, changes that arrive
   * together written once. A file the scheduler refuses to restore fails
   * with `host.data` and is never replaced. While work runs, a save also
   * keeps the wakes that fell due and whose work may not have finished
   * (`wakesWhileWorking`); `fits` says whether a snapshot is one the
   * scheduler would restore (a scheduler of the same options, say), so that
   * what is kept never takes the file past its limits.
   */
  keepWakes(scheduler: SchedulerProvider, options: { fits?: (snapshot: unknown) => boolean } = {}): void {
    this.readKept('wakes.json', (v) => scheduler.restore(v), scheduler.snapshot());
    for (const w of scheduler.pending()) {
      if (w.app.id !== this.appId || w.app.instance !== this.instance) scheduler.clearPending(w.app);
    }
    const fits = options.fits;
    this.kept.push({
      file: 'wakes.json',
      snapshot: () => scheduler.snapshot(),
      last: JSON.stringify(scheduler.snapshot()),
      late: true,
      whileWorking: (last, now) => wakesWhileWorking(last, now, Date.parse(this.clock.now()), fits),
    });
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
   * Keeps fired wakes in the wakes file while `busy` says the runtime has
   * work running: a wake that fired is gone from the scheduler before its
   * work is done, so a save made meanwhile writes the wakes as they are now
   * together with every wake of the file as last written that was due and
   * is gone or moved on, and a crash in between fires it again after the
   * restart. A wake set meanwhile is written at once. A save made with no
   * work running writes the scheduler's wakes alone.
   */
  holdWakesWhile(busy: () => boolean): void {
    this.wakesHeld = busy;
  }

  /**
   * From now on every save keeps the wakes as while work runs: for a host
   * that stops while work is still running, so that a wake whose work did
   * not finish fires again at the next start, and one set meanwhile is kept.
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

  /**
   * Resolves once every change made so far is written: a write waiting for
   * its delay is made now, and a write under way is waited for. With nothing
   * changed since the last write, nothing is written.
   */
  written(): Promise<void> {
    if (this.timer !== undefined) return this.flush();
    return this.chain;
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
   * fired just before it in the wakes file, to fire again. While work runs
   * (`holdWakesWhile`), and once the host stopped with work still running
   * (`freezeWakes`), the wakes file also keeps the wakes that fell due and
   * whose work may not have finished.
   */
  private async write(): Promise<void> {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const kept: { k: KeptSnapshot; text: string }[] = [];
    // Work running now may have taken a wake it has not finished: the file keeps it until a save finds no work running.
    const working = this.wakesFrozen || this.wakesHeld();
    let keptExtra = false;
    for (const k of this.kept) {
      const now = JSON.stringify(k.snapshot());
      const text = working && k.whileWorking !== undefined ? k.whileWorking(k.last, now) : now;
      if (text !== now) keptExtra = true;
      if (text === k.last) continue;
      kept.push({ k, text });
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
    // Written again shortly, so that once the work has finished the file holds the scheduler's wakes alone.
    if (keptExtra && !this.wakesFrozen) this.changed();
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

/** How long taking the lock keeps trying while it is gone, not yet written, or being taken away from a process that ended, in milliseconds. */
const LOCK_TRY_MS = 3000;
/** The pause between two tries, in milliseconds. */
const LOCK_PAUSE_MS = 2;
/** A lock file still unwritten after this long was left by a process that ended while it wrote it, in milliseconds. */
const UNWRITTEN_LOCK_MS = 5000;
/** The longest lock read: a process number and a newline. */
const MAX_LOCK_BYTES = 32;

type LockSeen = { kind: 'gone' } | { kind: 'pid'; pid: number; ino: bigint } | { kind: 'unwritten'; ino: bigint; ageMs: number };

/** What the lock file at `path` holds now: gone, a process number, or nothing readable yet, with the file's inode to know it again. */
function readLock(path: string): LockSeen {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'gone' };
    throw e;
  }
  try {
    const st = fstatSync(fd, { bigint: true });
    const buf = Buffer.alloc(MAX_LOCK_BYTES + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const m = /^([1-9][0-9]{0,15})\n?$/.exec(buf.subarray(0, n).toString('latin1'));
    const pid = m === null ? NaN : Number(m[1]);
    if (Number.isSafeInteger(pid)) return { kind: 'pid', pid, ino: st.ino };
    return { kind: 'unwritten', ino: st.ino, ageMs: Date.now() - Number(st.mtimeMs) };
  } finally {
    closeSync(fd);
  }
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Whether a lock file seen was left by a process that has ended: one of a process that is not alive, one with this process's number that this process does not hold, or one left unwritten long ago. */
function staleLock(seen: LockSeen): boolean {
  if (seen.kind === 'pid') return seen.pid === process.pid || !pidAlive(seen.pid);
  return seen.kind === 'unwritten' && seen.ageMs >= UNWRITTEN_LOCK_MS;
}

/**
 * Takes away the file at `path` when it is still the very file `seen` (its
 * inode): it is renamed to a name of this process's own, and removed only
 * when what was renamed is that file; anything else is put back. True when
 * it was taken away.
 */
function takeAway(path: string, seen: Exclude<LockSeen, { kind: 'gone' }>): boolean {
  const aside = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.stale`;
  try {
    renameSync(path, aside);
  } catch {
    return false;
  }
  const moved = readLock(aside);
  if (moved.kind !== 'gone' && moved.ino === seen.ino) {
    try {
      unlinkSync(aside);
    } catch {
      // Gone already.
    }
    return true;
  }
  try {
    linkSync(aside, path);
  } catch {
    // A file was made there meanwhile; the one renamed aside is not kept beside it.
  }
  try {
    unlinkSync(aside);
  } catch {
    // Gone already.
  }
  return false;
}

/**
 * Takes the lock on an app's data for this process: a file made only when
 * there is none, holding this process's number. A lock that is gone, or not
 * yet written by the process that made it, is tried again, never taken as
 * stale. A lock of a process that has ended (or one still unwritten long
 * after it was made) is taken away by one process at a time: the one that
 * made `<lock>.taking` looks at the lock again, and only when it is still
 * the very file judged stale renames it to a name of its own, checks that
 * what it renamed is that file, and removes it; then every process tries
 * again. A lock of a process that is alive means the data is in use.
 */
function acquireLock(path: string, appDir: string): void {
  if (lockedHere.has(path)) throw new HostError('host.data', `The app's data in ${appDir} is already in use by this process.`);
  const inUse = (pid: number): HostError =>
    new HostError('host.data', `The app's data in ${appDir} is in use by another process (${pid}). Stop that process first, or use another data directory. If no such process is running this app, delete ${path} and try again.`);
  const failed = (e: unknown): HostError => new HostError('host.data', `The app's data in ${appDir} could not be locked: ${messageOf(e)}`, { cause: e });
  const taking = `${path}.taking`;
  const end = Date.now() + LOCK_TRY_MS;
  for (let attempt = 0; attempt === 0 || Date.now() < end; attempt++) {
    if (attempt > 0) pause(LOCK_PAUSE_MS);
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
      lockedHere.add(path);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw failed(e);
    }
    let seen: LockSeen;
    try {
      seen = readLock(path);
    } catch (e) {
      throw failed(e);
    }
    if (seen.kind === 'pid' && !staleLock(seen)) throw inUse(seen.pid);
    // Gone since, or made and not yet written: tried again.
    if (seen.kind === 'gone' || !staleLock(seen)) continue;
    // Left behind by a process that has ended: one process at a time takes it away.
    try {
      writeFileSync(taking, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw failed(e);
      // Another process is taking it away; one that ended while it did is taken away in its turn.
      const other = readLock(taking);
      if (other.kind !== 'gone' && staleLock(other)) takeAway(taking, other);
      continue;
    }
    try {
      const now = readLock(path);
      if (now.kind !== 'gone' && now.ino === seen.ino && staleLock(now)) takeAway(path, now);
    } finally {
      try {
        unlinkSync(taking);
      } catch {
        // Gone already.
      }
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
      // The index is the lower bound of each snapshot's sequence. A snapshot it does not name yet (the first save
      // put it in place and a crash came before the index) has nothing below it: it is opened, and accepted when
      // its seal is good, exactly as one newer than the index names is.
      if (index.grants > 0 || (await exists(files.grants))) {
        const g = await openSealed(files.grants, key, index.grants, appDir, 'the stored grants');
        if (ofEarlierVersion(g.value, grants.snapshot())) throw writtenEarlier(files.grants, appDir);
        try {
          grants.restore(g.value);
        } catch (e) {
          throw untrusted(appDir, `the stored grants in ${files.grants} are not consistent`, messageOf(e));
        }
        index.grants = g.sequence;
      }
      if (index.audit > 0 || (await exists(files.audit))) {
        const a = await openSealed(files.audit, key, index.audit, appDir, 'the stored audit log');
        const format = a.value !== null && typeof a.value === 'object' ? (a.value as { format?: unknown }).format : undefined;
        if (format === EARLIER_AUDIT_FORMAT || ofEarlierVersion(a.value, audit.snapshot())) throw writtenEarlier(files.audit, appDir);
        try {
          audit.restore(a.value);
        } catch (e) {
          throw untrusted(appDir, `the stored audit log in ${files.audit} is not consistent`, messageOf(e));
        }
        index.audit = a.sequence;
      }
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
    return new AppData({ dir, appDir, appId, key, index, indexSequence, storage, grants, audit, files: fileFolder, log, delayMs: options.persistDelayMs ?? 250, lockPath, clock });
  } catch (e) {
    releaseLock(lockPath);
    throw e;
  }
}
