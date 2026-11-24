/**
 * Files the app was given, kept in the app's data folder so that a file
 * reference held in stored state still opens after a restart.
 *
 *   <data>/apps/<app id>/files/index.json    what each file is: id, uri, name, media type, owners, size, digest
 *   <data>/apps/<app id>/files/<digest>.bin   its bytes
 *
 * The folder is created when the first file arrives. Each content file is
 * named by the SHA-256 of the file's id, never by its name or anything else
 * an app or a person chose, so no path is built from untrusted text. Files
 * are written before the index that names them, both atomically and readable
 * by the owner only; the data directory writes the files before the state,
 * so stored state never names a file the folder does not hold. On opening,
 * content files no index entry names (left by a crash) are removed. A file
 * whose content is missing, of another size or another digest is not
 * restored, so a reference to it reads as no file, and the log says so.
 *
 * A file stays as long as the app's folder does: a file the stored state no
 * longer names is kept, because whether anything still refers to it (a
 * value being edited, another instance it was given to, an audit record) is
 * not something the host can tell with certainty. The one exception is an
 * upload that nothing took yet (see uploads.ts): the index marks it as
 * waiting, and one still waiting when the process ended is removed at the
 * next start. An index without the mark reads as nothing waiting.
 */
import { createHash } from 'node:crypto';
import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileStore, StoredFileRecord } from '@openappdefinition/providers';
import { HostError, messageOf } from './errors.ts';
import { ensurePrivateDir, ensurePrivateFile, exists, readBytesIfExists, readTextIfExists, removeStaleTemporaries, writeFileAtomic } from './fsutil.ts';

const FORMAT = 'oad-host-files';
const MAX_INDEX_BYTES = 16 * 1024 * 1024;
/** Largest content file read back. The file store keeps files up to 10 MiB by default. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const BLOB = /^[0-9a-f]{64}\.bin$/;

interface IndexEntry {
  id: string;
  uri: string;
  name: string;
  mediaType: string;
  created: string;
  owners: { id: string; instance: string }[];
  size: number;
  sha256: string;
  /** An upload nothing took yet. */
  waiting?: true;
}

/** What one save of the folder writes, taken at one moment (see `FileFolder.capture`). */
export interface FilePlan {
  /** The changed files: each one's record as the store held it then, or undefined when it was gone. */
  changed: { id: string; file: StoredFileRecord | undefined }[];
  /** The uploads waiting then. */
  waiting: Set<string>;
}

/**
 * Whether `value` is a whole document in an earlier format of the kind
 * `current` is: the same `format` with a lower `version`.
 */
export function ofEarlierVersion(value: unknown, current: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || current === null || typeof current !== 'object') return false;
  const v = value as { format?: unknown; version?: unknown };
  const c = current as { format?: unknown; version?: unknown };
  return typeof c.format === 'string' && v.format === c.format && typeof v.version === 'number' && typeof c.version === 'number' && Number.isSafeInteger(v.version) && v.version >= 0 && v.version < c.version;
}

/** The refusal of a file of the data directory that an earlier version of this host wrote. */
export function writtenEarlier(path: string, appDir: string): HostError {
  return new HostError(
    'host.data',
    `${path} was written by an earlier version of this host, which this version does not read. Nothing was changed. ` +
      `To go on, move the app's folder ${appDir} somewhere else; the app then starts empty and asks for its permissions again.`,
  );
}

function blobName(id: string): string {
  return `${createHash('sha256').update(id, 'utf8').digest('hex')}.bin`;
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readEntry(v: unknown): IndexEntry {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('an entry is not an object');
  const e = v as Record<string, unknown>;
  for (const k of ['id', 'uri', 'name', 'mediaType', 'created', 'sha256']) if (typeof e[k] !== 'string') throw new TypeError(`an entry has no ${k}`);
  if (typeof e['size'] !== 'number' || !Number.isSafeInteger(e['size']) || e['size'] < 0) throw new TypeError('an entry has no size');
  if (!/^[0-9a-f]{64}$/.test(e['sha256'] as string)) throw new TypeError('an entry has no digest');
  if (!Array.isArray(e['owners']) || !e['owners'].every((o: unknown) => o !== null && typeof o === 'object' && typeof (o as { id?: unknown }).id === 'string' && typeof (o as { instance?: unknown }).instance === 'string')) {
    throw new TypeError('an entry has no owners');
  }
  if (e['waiting'] !== undefined && e['waiting'] !== true) throw new TypeError('an entry says it is waiting in a form that is not usable');
  return {
    id: e['id'] as string,
    uri: e['uri'] as string,
    name: e['name'] as string,
    mediaType: e['mediaType'] as string,
    created: e['created'] as string,
    owners: (e['owners'] as { id: string; instance: string }[]).map((o) => ({ id: o.id, instance: o.instance })),
    size: e['size'],
    sha256: e['sha256'] as string,
    ...(e['waiting'] === true ? { waiting: true as const } : {}),
  };
}

/** The files of one app instance in its data folder. Create it with `FileFolder.open`. */
export class FileFolder {
  readonly dir: string;
  private readonly log: (line: string) => void;
  private entries = new Map<string, IndexEntry>();
  /** Files read back at open, waiting for `attach`. */
  private restored: StoredFileRecord[];
  private store: FileStore | undefined;
  private stop: (() => void) | undefined;
  private readonly dirty = new Set<string>();
  private onChange: () => void = () => {};
  /** Uploads nothing took yet. */
  private readonly waiting = new Set<string>();
  /** Uploads that were still waiting when the process ended, not restored, removed with the next write after `removeStale`. */
  private stale: string[];

  private constructor(dir: string, log: (line: string) => void, entries: Map<string, IndexEntry>, restored: StoredFileRecord[], stale: string[] = []) {
    this.dir = dir;
    this.log = log;
    this.entries = entries;
    this.restored = restored;
    this.stale = stale;
  }

  /**
   * Reads the files kept in `<appDir>/files`. A damaged index fails with a
   * `HostError` (`host.data`); a single file that cannot be read back is left
   * out with a log line.
   */
  static async open(appDir: string, log: (line: string) => void): Promise<FileFolder> {
    const dir = join(appDir, 'files');
    const entries = new Map<string, IndexEntry>();
    const restored: StoredFileRecord[] = [];
    if (!(await exists(dir))) return new FileFolder(dir, log, entries, restored);
    await ensurePrivateDir(dir, log);
    await removeStaleTemporaries(dir);
    const indexPath = join(dir, 'index.json');
    let text: string | undefined;
    try {
      text = readTextIfExists(indexPath, MAX_INDEX_BYTES);
    } catch (e) {
      throw new HostError('host.data', `The list of kept files ${indexPath} could not be read: ${messageOf(e)}. Nothing was changed. To start over, move or delete ${appDir}.`, { cause: e });
    }
    if (text !== undefined) {
      await ensurePrivateFile(indexPath, log);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      if (ofEarlierVersion(parsed, { format: FORMAT, version: 1 })) throw writtenEarlier(indexPath, appDir);
      try {
        const value = JSON.parse(text) as { format?: unknown; version?: unknown; files?: unknown };
        if (value === null || typeof value !== 'object' || value.format !== FORMAT || value.version !== 1 || !Array.isArray(value.files)) throw new TypeError('it is not in a format this host reads');
        for (const raw of value.files) {
          const e = readEntry(raw);
          if (entries.has(e.id)) throw new TypeError('it names a file twice');
          entries.set(e.id, e);
        }
      } catch (e) {
        throw new HostError('host.data', `The list of kept files ${indexPath} is damaged: ${messageOf(e)}. Nothing was changed. To start over, move or delete ${appDir}.`, { cause: e });
      }
    }
    let lost = 0;
    const stale: string[] = [];
    for (const e of [...entries.values()]) {
      // An upload nothing took before the process ended is not restored; `removeStale` removes it.
      if (e.waiting === true) {
        stale.push(e.id);
        continue;
      }
      const path = join(dir, blobName(e.id));
      try {
        const s = await stat(path).catch(() => undefined);
        if (s === undefined || !s.isFile() || s.size !== e.size || s.size > MAX_FILE_BYTES) throw new Error('its content is missing or of another size');
        await ensurePrivateFile(path, log);
        const bytes = readBytesIfExists(path, MAX_FILE_BYTES);
        if (bytes === undefined || digest(bytes) !== e.sha256) throw new Error('its content has changed');
        restored.push({ id: e.id, uri: e.uri, name: e.name, mediaType: e.mediaType, created: e.created, owners: e.owners, bytes: new Uint8Array(bytes) });
      } catch {
        lost++;
        entries.delete(e.id);
      }
    }
    if (lost > 0) log(`${lost} kept file${lost === 1 ? '' : 's'} could not be read back, so references to ${lost === 1 ? 'it' : 'them'} will not open`);
    // Content no entry names was written by a run that stopped before its index; nothing refers to it.
    const named = new Set([...entries.values()].map((e) => blobName(e.id)));
    for (const name of await readdir(dir)) if (BLOB.test(name) && !named.has(name)) await unlink(join(dir, name)).catch(() => {});
    return new FileFolder(dir, log, entries, restored, stale);
  }

  /** How many files are kept. */
  get size(): number {
    return this.entries.size;
  }

  /**
   * Puts the kept files into `store` and from then on keeps every file the
   * store adds, gives or deletes. `changed` is called when there is
   * something to write.
   */
  attach(store: FileStore, changed: () => void): void {
    this.stop?.();
    this.store = store;
    this.onChange = changed;
    let refused = 0;
    for (const r of this.restored) {
      try {
        store.restore(r);
      } catch {
        refused++;
        this.entries.delete(r.id);
        this.dirty.add(r.id);
      }
    }
    if (refused > 0) this.log(`${refused} kept file${refused === 1 ? '' : 's'} could not be restored, so references to ${refused === 1 ? 'it' : 'them'} will not open`);
    this.restored = [];
    if (this.dirty.size > 0) changed();
    this.stop = store.onChange((c) => {
      this.dirty.add(c.id);
      this.onChange();
    });
  }

  /** Stops following the store. */
  detach(): void {
    this.stop?.();
    this.stop = undefined;
  }

  /** Marks a file as an upload nothing took yet, or as taken; the index says so with the next write. */
  setWaiting(id: string, waiting: boolean): void {
    if (waiting === this.waiting.has(id)) return;
    if (waiting) this.waiting.add(id);
    else this.waiting.delete(id);
    this.dirty.add(id);
    this.onChange();
  }

  /** Whether a file is an upload nothing took yet. */
  isWaiting(id: string): boolean {
    return this.waiting.has(id);
  }

  /**
   * Removes, with the next write, the uploads that were still waiting when
   * the process ended. Called once the instance's host is assembled, so a
   * start that is refused changes nothing. Returns how many there were.
   */
  removeStale(): number {
    const ids = this.stale;
    this.stale = [];
    for (const id of ids) this.dirty.add(id);
    if (ids.length > 0) {
      this.log(`${ids.length} file${ids.length === 1 ? '' : 's'} chosen before the app last stopped and never used ${ids.length === 1 ? 'was' : 'were'} removed`);
      this.onChange();
    }
    return ids.length;
  }

  /**
   * Takes what the next write holds, at this moment and synchronously: the
   * record of every changed file as the store holds it now, and which
   * uploads wait. Nothing that changes afterwards enters this plan; it is
   * kept for the next one. Undefined when nothing changed.
   */
  capture(): FilePlan | undefined {
    if (this.dirty.size === 0 || this.store === undefined) return undefined;
    const store = this.store;
    const changed = [...this.dirty].map((id) => ({ id, file: store.exportFile(id) }));
    this.dirty.clear();
    return { changed, waiting: new Set(this.waiting) };
  }

  /** Writes what changed: new content first, then the index, then removes content the index no longer names. */
  async write(): Promise<void> {
    const plan = this.capture();
    if (plan !== undefined) await this.save(plan);
  }

  /** Writes a plan `capture` took: new content first, then the index, then removes content the index no longer names. */
  async save(plan: FilePlan): Promise<void> {
    const ids = plan.changed.map((c) => c.id);
    try {
      const next = new Map(this.entries);
      const gone: string[] = [];
      let created = false;
      for (const { id, file: f } of plan.changed) {
        if (f === undefined) {
          if (next.delete(id)) gone.push(id);
          continue;
        }
        const known = next.get(id);
        if (known === undefined) {
          if (!created) {
            await ensurePrivateDir(this.dir, this.log);
            created = true;
          }
          await writeFileAtomic(join(this.dir, blobName(id)), f.bytes);
        }
        next.set(id, { id: f.id, uri: f.uri, name: f.name, mediaType: f.mediaType, created: f.created, owners: f.owners, size: f.bytes.byteLength, sha256: known?.sha256 ?? digest(f.bytes), ...(plan.waiting.has(id) ? { waiting: true as const } : {}) });
      }
      if (!created && !(await exists(this.dir))) await ensurePrivateDir(this.dir, this.log);
      const index = { format: FORMAT, version: 1, files: [...next.values()] };
      await writeFileAtomic(join(this.dir, 'index.json'), `${JSON.stringify(index)}\n`);
      this.entries = next;
      for (const id of gone) await unlink(join(this.dir, blobName(id))).catch(() => {});
    } catch (e) {
      // Tried again with the next change.
      for (const id of ids) this.dirty.add(id);
      throw e;
    }
  }
}
