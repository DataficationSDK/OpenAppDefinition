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
import type { AuditEntry, AuditFilter, AuditInput, AuditLogOptions, AuditRecord, AuditSnapshot } from '@openappdefinition/grants';
import { SystemClock } from '@openappdefinition/runtime';
import type { Clock } from '@openappdefinition/runtime';
import { HostError, messageOf } from './errors.ts';
import { ensurePrivateDir, ensurePrivateFile, exists, readTextIfExists, removeStaleTemporaries, writeFileAtomic } from './fsutil.ts';
import { FileFolder } from './files.ts';
import { FileStateStorage } from './storage.ts';

const INDEX_FORMAT = 'oad-host-index';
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

const KEPT_KINDS: ReadonlySet<string> = new Set(['grant.issue', 'grant.delegate', 'grant.revoke', 'access', 'update']);
const HOST_AUDIT_FORMAT = 'oad-host-audit';
/** Most records kept past the bound by default. */
export const MAX_KEPT_RECORDS = 10_000;

/**
 * Whether a record is kept for the life of the instance whatever the bound.
 * Only records of decisions are: grants issued, delegated and revoked,
 * access given, updates, a request declined or left unanswered (a
 * `grant.deny` whose data has `check: 'issue'`), and the lifecycle records
 * of a load and of an update, a load that failed included (the grant
 * records of a start name its load as their cause). A use refused under a
 * grant (a rate reached, a condition that does not hold) is an ordinary
 * record, as is any other lifecycle record.
 */
export function isKeptRecord(record: AuditRecord): boolean {
  if (KEPT_KINDS.has(record.kind)) return true;
  if (record.kind === 'grant.deny') return (record.data as { check?: unknown } | null)?.check === 'issue';
  if (record.kind !== 'lifecycle') return false;
  const event = (record.data as { event?: unknown } | null)?.event;
  return event === 'load' || event === 'update';
}

/** The audit log as the data directory keeps it: the bounded log, and the kept records it has evicted. */
export interface PersistedAudit {
  format: typeof HOST_AUDIT_FORMAT;
  version: 1;
  log: AuditSnapshot;
  kept: AuditRecord[];
}

function matchesFilter(r: AuditRecord, filter: AuditFilter): boolean {
  if (filter.app !== undefined) {
    if (r.app === null) return false;
    if (filter.app.id !== undefined && r.app.id !== filter.app.id) return false;
    if (filter.app.instance !== undefined && r.app.instance !== filter.app.instance) return false;
  }
  if (filter.kind !== undefined && !(typeof filter.kind === 'string' ? [filter.kind] : filter.kind).includes(r.kind)) return false;
  if (filter.principal !== undefined) {
    let found = false;
    for (let p = r.principal; p !== undefined; p = p.onBehalfOf) if (p.id === filter.principal) found = true;
    if (!found) return false;
  }
  if (filter.outcome !== undefined && r.outcome !== filter.outcome) return false;
  if (filter.cause !== undefined && r.cause !== filter.cause) return false;
  const at = Date.parse(r.at);
  if (filter.from !== undefined && at < Date.parse(filter.from)) return false;
  if (filter.to !== undefined && at >= Date.parse(filter.to)) return false;
  return true;
}

/** A kept record read back, or undefined for one of a kind no longer kept (an earlier version kept more). */
function readKept(value: unknown): AuditRecord | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('a kept record is not an object');
  const r = JSON.parse(JSON.stringify(value)) as AuditRecord;
  if (typeof r.id !== 'string' || typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at)) || typeof r.kind !== 'string' || (r.outcome !== 'ok' && r.outcome !== 'error')) throw new TypeError('a kept record is incomplete');
  return isKeptRecord(r) ? Object.freeze(r) : undefined;
}

export interface ObservedAuditLogOptions extends AuditLogOptions {
  /** Most records kept past the bound; when there are more, the oldest kept ones go first. Default 10000. */
  maxKeptRecords?: number;
}

/**
 * An audit log that tells its owner about every record appended, so changes
 * can be persisted, and that keeps the records of grants, updates and loads
 * for the life of the instance (see `isKeptRecord`): the bound evicts other
 * records only. Records it keeps past the bound are older than every record
 * the bound kept, and `query`, `get` and `why` return them in their place.
 * The kept records have a bound of their own (`maxKeptRecords`), far above
 * what decisions ever add up to; past it the oldest kept records go first.
 */
export class ObservedAuditLog extends AuditLog {
  private readonly appended = new Set<(record: AuditRecord) => void>();
  /** Every kept record, in append order. */
  private kept = new Map<string, AuditRecord>();
  private readonly maxKept: number;

  constructor(options: ObservedAuditLogOptions) {
    const { maxKeptRecords, ...rest } = options;
    super(rest);
    const max = maxKeptRecords ?? MAX_KEPT_RECORDS;
    if (!Number.isSafeInteger(max) || max < 1) throw new TypeError('maxKeptRecords must be a positive integer');
    this.maxKept = max;
  }

  /** Records kept for the life of the instance, those the bound still holds included. */
  get keptSize(): number {
    return this.kept.size;
  }

  private trimKept(): void {
    for (const id of this.kept.keys()) {
      if (this.kept.size <= this.maxKept) break;
      this.kept.delete(id);
    }
  }

  override append(input: AuditInput): AuditRecord {
    const record = super.append(input);
    if (isKeptRecord(record)) {
      this.kept.set(record.id, record);
      this.trimKept();
    }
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

  /** Kept records the bound has evicted, oldest first. */
  private evictedKept(): AuditRecord[] {
    const out: AuditRecord[] = [];
    for (const r of this.kept.values()) {
      const e = super.get(r.id);
      if (e === undefined || 'evicted' in e) out.push(r);
    }
    return out;
  }

  override query(filter: AuditFilter = {}): AuditRecord[] {
    const retained = super.query(filter);
    const old = this.evictedKept().filter((r) => matchesFilter(r, filter));
    return old.length === 0 ? retained : [...old, ...retained];
  }

  override get(id: string): AuditEntry | undefined {
    const e = super.get(id);
    if ((e === undefined || 'evicted' in e) && this.kept.has(id)) return this.kept.get(id);
    return e;
  }

  override why(id: string): AuditEntry[] {
    const out: AuditEntry[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = id;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const e = this.get(cur);
      if (e === undefined) break;
      out.push(e);
      cur = e.cause;
    }
    return out.reverse();
  }

  /** The log as the data directory keeps it. */
  persisted(): PersistedAudit {
    return { format: HOST_AUDIT_FORMAT, version: 1, log: this.snapshot(), kept: this.evictedKept().map((r) => JSON.parse(JSON.stringify(r)) as AuditRecord) };
  }

  /**
   * Restores what `persisted` returned, or a plain snapshot of the audit log
   * as earlier versions of this host kept it. Throws and leaves the log
   * unchanged when it is not valid.
   */
  restorePersisted(value: unknown): void {
    const v = value as Partial<PersistedAudit> | null;
    const host = v !== null && typeof v === 'object' && v.format === HOST_AUDIT_FORMAT;
    if (host && (v.version !== 1 || !Array.isArray(v.kept))) throw new TypeError('the audit log is not in a format this host reads');
    const log = host ? v.log : value;
    const kept = new Map<string, AuditRecord>();
    for (const raw of host ? (v.kept as unknown[]) : []) {
      const r = readKept(raw);
      if (r === undefined) continue;
      if (kept.has(r.id)) throw new TypeError('a kept record appears twice');
      kept.set(r.id, r);
    }
    // Kept records inside the snapshot, read before the bound may evict them.
    const entries = (log as { entries?: unknown } | null)?.entries;
    const inLog: AuditRecord[] = [];
    if (Array.isArray(entries)) {
      for (const e of entries) {
        if (e === null || typeof e !== 'object' || (e as { evicted?: unknown }).evicted === true) continue;
        if (isKeptRecord(e as AuditRecord) && !kept.has((e as AuditRecord).id)) inLog.push(e as AuditRecord);
      }
    }
    super.restore(log);
    for (const r of inLog) {
      const e = super.get(r.id);
      const record = e !== undefined && !('evicted' in e) ? e : readKept(r);
      if (record !== undefined) kept.set(r.id, record);
    }
    this.kept = kept;
    this.trimKept();
  }
}

export interface AppDataOptions {
  /** Diagnostics: one line per notable event. */
  log?: (line: string) => void;
  /** How long after a change the files are written. Default 250 ms. */
  persistDelayMs?: number;
  /** Clock for the grant store and the audit log. Default: the system clock. */
  clock?: Clock;
  /** Records the audit log keeps. Default 10000. */
  maxAuditRecords?: number;
  /** Records of decisions kept past that bound. Default 10000. */
  maxKeptAuditRecords?: number;
}

const lockedHere = new Set<string>();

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
    this.lastAudit = JSON.stringify(this.audit.persisted());
    this.lastState = this.storage.changes;
    this.storage.onChange(() => this.changed());
    // The grant store writes a record for everything it changes, and rate windows are used by operations that are recorded too.
    this.audit.onAppend(() => this.changed());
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

  private async write(): Promise<void> {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const next: Index = { ...this.index };
    let dirty = false;
    // Files before the state, so the stored state never names a file the folder does not hold.
    await this.files.write();
    if (this.storage.changes !== this.lastState) {
      const revision = this.storage.changes;
      await writeFileAtomic(join(this.appDir, 'state.json'), `${JSON.stringify(this.storage.toJSON())}\n`);
      this.lastState = revision;
      if (!next.state) {
        next.state = true;
        dirty = true;
      }
    }
    const grants = this.grants.snapshot();
    const grantsText = JSON.stringify(grants);
    if (grantsText !== this.lastGrants) {
      next.grants = this.index.grants + 1;
      const sealed = await sealSnapshot(grants, this.key, { sequence: next.grants });
      await writeFileAtomic(join(this.appDir, 'grants.json'), `${JSON.stringify(sealed)}\n`);
      this.lastGrants = grantsText;
      dirty = true;
    }
    const audit = this.audit.persisted();
    const auditText = JSON.stringify(audit);
    if (auditText !== this.lastAudit) {
      next.audit = this.index.audit + 1;
      const sealed = await sealSnapshot(audit, this.key, { sequence: next.audit });
      await writeFileAtomic(join(this.appDir, 'audit.json'), `${JSON.stringify(sealed)}\n`);
      this.lastAudit = auditText;
      dirty = true;
    }
    // The index comes last, so it never names a sequence newer than the snapshot on disk.
    if (dirty) {
      const sequence = this.indexSequence + 1;
      const sealed = await sealSnapshot(next, this.key, { sequence });
      await writeFileAtomic(join(this.appDir, 'index.json'), `${JSON.stringify(sealed)}\n`);
      this.index = next;
      this.indexSequence = sequence;
    }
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
    throw untrusted(appDir, `${what} is damaged`, messageOf(e));
  }
  try {
    const value = await openSnapshot(sealed, key, { minSequence });
    const sequence = (sealed as { sequence?: unknown }).sequence;
    return { value, sequence: typeof sequence === 'number' ? sequence : minSequence };
  } catch (e) {
    throw untrusted(appDir, `${what} did not pass its check`, messageOf(e));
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
    const audit = new ObservedAuditLog({ now: () => clock.now(), newId: () => randomUUID(), ...(options.maxAuditRecords === undefined ? {} : { maxRecords: options.maxAuditRecords }), ...(options.maxKeptAuditRecords === undefined ? {} : { maxKeptRecords: options.maxKeptAuditRecords }) });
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
      try {
        index = readIndex(opened.value, appId);
      } catch (e) {
        throw untrusted(appDir, 'the index is not usable', messageOf(e));
      }
      indexSequence = opened.sequence;
      if (index.grants > 0) {
        const g = await openSealed(files.grants, key, index.grants, appDir, 'the stored grants');
        try {
          grants.restore(g.value);
        } catch (e) {
          throw untrusted(appDir, 'the stored grants are not consistent', messageOf(e));
        }
        index.grants = g.sequence;
      } else if (await exists(files.grants)) throw untrusted(appDir, 'grants.json is there but the index names none', files.grants);
      if (index.audit > 0) {
        const a = await openSealed(files.audit, key, index.audit, appDir, 'the stored audit log');
        try {
          audit.restorePersisted(a.value);
        } catch (e) {
          throw untrusted(appDir, 'the stored audit log is not consistent', messageOf(e));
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
