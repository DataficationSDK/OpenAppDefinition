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
 * not something the host can tell with certainty.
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
  return {
    id: e['id'] as string,
    uri: e['uri'] as string,
    name: e['name'] as string,
    mediaType: e['mediaType'] as string,
    created: e['created'] as string,
    owners: (e['owners'] as { id: string; instance: string }[]).map((o) => ({ id: o.id, instance: o.instance })),
    size: e['size'],
    sha256: e['sha256'] as string,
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

  private constructor(dir: string, log: (line: string) => void, entries: Map<string, IndexEntry>, restored: StoredFileRecord[]) {
    this.dir = dir;
    this.log = log;
    this.entries = entries;
    this.restored = restored;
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
    for (const e of [...entries.values()]) {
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
    return new FileFolder(dir, log, entries, restored);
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

  /** Writes what changed: new content first, then the index, then removes content the index no longer names. */
  async write(): Promise<void> {
    if (this.dirty.size === 0 || this.store === undefined) return;
    const ids = [...this.dirty];
    this.dirty.clear();
    try {
      const next = new Map(this.entries);
      const gone: string[] = [];
      let created = false;
      for (const id of ids) {
        const f = this.store.exportFile(id);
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
        next.set(id, { id: f.id, uri: f.uri, name: f.name, mediaType: f.mediaType, created: f.created, owners: f.owners, size: f.bytes.byteLength, sha256: known?.sha256 ?? digest(f.bytes) });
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
