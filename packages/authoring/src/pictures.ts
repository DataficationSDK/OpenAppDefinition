/**
 * The pictures these tools keep, for the whole drafts folder:
 *
 *     <drafts>/.pictures/<hex>    the bytes of one picture
 *
 * where `<hex>` is the SHA-256 of the bytes in hexadecimal, the digest of
 * core.md section "Assets" in a form whose letters are all lower case, so
 * that a file system that does not tell upper case from lower keeps one
 * name for one picture. Every picture that comes into a draft through any
 * tool is put here. A draft's own file carries its pictures too; what is
 * kept here is what brings a picture back when a change that removed it is
 * taken back, and what fills in an asset entry an agent wrote by hand for a
 * picture the tools already hold.
 *
 * Each file is readable by its owner only, written in one step, and checked
 * as it is read: bytes whose digest is not the one the name gives are not
 * used, and are removed.
 *
 * The place has bounds: `MAX_KEPT_PICTURES` pictures and `MAX_KEPT_BYTES`
 * bytes in all. A picture is put only within them. When putting one would
 * pass a bound, the place is swept first: every picture that no draft names
 * is removed, once it has been named by nothing for `PICTURE_GRACE_MS`.
 * A server also sweeps it on a schedule (`sweepOnSchedule`): once soon
 * after it starts and then once a day while it runs, so that the pictures
 * of an app the person removed do not wait on their disk for the place to
 * fill.
 * What a draft names is read from the text of every JSON file in each draft's
 * folder (its definition, its history, the document a rolled-over history
 * starts from, the histories kept aside and copies in use) and of every
 * folder a new draft is made in, so a picture any of them names is kept.
 */
import { lstat, mkdir, opendir, readFile, stat, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { FLOOR_ASSET_BYTES, digestBytesSync } from '@openappdefinition/core';
import { terminalText, writeFileAtomic } from '@openappdefinition/host';

/** The folder of the kept pictures, inside the drafts folder. */
export const PICTURES_FOLDER = '.pictures';
/**
 * The most bytes the kept pictures take in all: 512 MiB. A drafts folder
 * holds at most 200 apps, and each carries at most 1,966,080 bytes of
 * pictures (2,621,440 characters of base64), so this is room for every app
 * at its largest, and for pictures their histories still name besides.
 */
export const MAX_KEPT_BYTES = 512 * 1024 * 1024;
/** The most pictures kept: room for 128 apps that each carry the 64 pictures every host accepts. */
export const MAX_KEPT_PICTURES = 8192;
/** The largest picture kept, in bytes: the most one asset carries within what every host accepts. */
export const MAX_KEPT_PICTURE_BYTES = FLOOR_ASSET_BYTES;
/**
 * How long a picture no draft names is kept all the same, in milliseconds:
 * one hour from when it was last put. A tool that puts a picture names it in
 * a draft within the time limits of its own work, which are seconds; the
 * hour leaves room for a second copy of the tools on the same folder.
 */
export const PICTURE_GRACE_MS = 60 * 60 * 1000;
/** The shortest time between two sweeps of one store, in milliseconds, so that a full place is not read again for every picture refused. */
export const SWEEP_EVERY_MS = 60 * 1000;
/** How long after a server starts its first sweep of the kept pictures runs, in milliseconds. */
export const FIRST_SWEEP_MS = 30 * 1000;
/** How long after a sweep on the schedule the next one runs, in milliseconds: one day. */
export const SCHEDULED_SWEEP_MS = 24 * 60 * 60 * 1000;
/** The largest JSON file a sweep reads for the digests it names, in bytes; a larger one is read no further than this. */
const MAX_SCANNED_FILE_BYTES = 64 * 1024 * 1024;
/** The most entries of one folder a sweep reads. */
const MAX_SCANNED_ENTRIES = 10_000;

const HEX_NAME = /^[0-9a-f]{64}$/;
const DIGEST = /sha256-[A-Za-z0-9_-]{43}/g;
const TEMP_NAME = /^\.[0-9a-f]{64}\.[0-9]+\.[0-9a-f]{12}\.tmp$/;

/** The file name of the picture with this digest: its SHA-256 in hexadecimal; undefined when it is not a digest of that form. */
export function pictureFileName(digest: unknown): string | undefined {
  if (typeof digest !== 'string' || !/^sha256-[A-Za-z0-9_-]{43}$/.test(digest)) return undefined;
  const raw = Buffer.from(digest.slice(7), 'base64url');
  if (raw.length !== 32 || raw.toString('base64url') !== digest.slice(7)) return undefined;
  return raw.toString('hex');
}

/** The digest a file name gives, or undefined when it is not one of the store's names. */
function digestOfName(name: string): string | undefined {
  return HEX_NAME.test(name) ? `sha256-${Buffer.from(name, 'hex').toString('base64url')}` : undefined;
}

/** What `put` says. */
export type Kept = { ok: true; digest: string } | { ok: false; code: 'too-large' | 'full' | 'unwritable'; message: string };

export interface PictureStoreOptions {
  /** See `MAX_KEPT_BYTES`. */
  maxBytes?: number;
  /** See `MAX_KEPT_PICTURES`. */
  maxPictures?: number;
  /** See `PICTURE_GRACE_MS`. */
  graceMs?: number;
  /** The clock, in milliseconds since 1970. Default `Date.now`. */
  now?: () => number;
}

/** The pictures kept in one drafts folder. */
export class PictureStore {
  /** The folder of the pictures. */
  readonly folder: string;
  readonly maxBytes: number;
  readonly maxPictures: number;
  readonly graceMs: number;
  private readonly now: () => number;
  /** One operation on the folder at a time in this process. */
  private tail: Promise<unknown> = Promise.resolve();
  private lastSweep = -Infinity;

  /** The drafts folder. */
  readonly drafts: string;

  constructor(drafts: string, options: PictureStoreOptions = {}) {
    this.drafts = drafts;
    this.folder = join(drafts, PICTURES_FOLDER);
    this.maxBytes = options.maxBytes ?? MAX_KEPT_BYTES;
    this.maxPictures = options.maxPictures ?? MAX_KEPT_PICTURES;
    this.graceMs = options.graceMs ?? PICTURE_GRACE_MS;
    this.now = options.now ?? Date.now;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => {});
    return run;
  }

  /** The path of a picture's file, or undefined for a digest of another form. */
  pathOf(digest: unknown): string | undefined {
    const name = pictureFileName(digest);
    return name === undefined ? undefined : join(this.folder, name);
  }

  /**
   * The bytes kept for `digest`, when there are any and their digest is that
   * one. A file whose bytes have another digest is removed.
   */
  async get(digest: unknown): Promise<Uint8Array | undefined> {
    const path = this.pathOf(digest);
    if (path === undefined) return undefined;
    let bytes: Uint8Array;
    try {
      const kind = await lstat(path);
      if (!kind.isFile() || kind.size > MAX_KEPT_PICTURE_BYTES) return undefined;
      bytes = new Uint8Array(await readFile(path));
    } catch {
      return undefined;
    }
    if (digestBytesSync(bytes) !== digest) {
      await unlink(path).catch(() => {});
      return undefined;
    }
    return bytes;
  }

  /** Whether a picture with this digest is kept. */
  async has(digest: unknown): Promise<boolean> {
    return (await this.get(digest)) !== undefined;
  }

  /**
   * Keeps a picture's bytes. A picture already kept is kept from now on, as
   * if it had just been put. Refused, in words, when it is larger than
   * `MAX_KEPT_PICTURE_BYTES`, when the place would pass a bound and a sweep
   * makes no room, and when the folder cannot be written.
   */
  put(bytes: Uint8Array): Promise<Kept> {
    return this.serial(() => this.putNow(bytes));
  }

  private async putNow(bytes: Uint8Array): Promise<Kept> {
    if (bytes.length > MAX_KEPT_PICTURE_BYTES) {
      return { ok: false, code: 'too-large', message: `The picture is ${bytes.length} bytes, more than the ${MAX_KEPT_PICTURE_BYTES} bytes one picture may have, so it was not kept and nothing was written: these tools do not shrink pictures, so use a smaller version of it.` };
    }
    const digest = digestBytesSync(bytes);
    const path = this.pathOf(digest)!;
    try {
      const old = await readFile(path).catch(() => undefined);
      if (old !== undefined && Buffer.compare(old, bytes) === 0) {
        const at = new Date(this.now());
        await utimes(path, at, at);
        return { ok: true, digest };
      }
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      let used = await this.usage();
      if (!this.fits(used, bytes.length) && this.now() - this.lastSweep >= SWEEP_EVERY_MS) {
        await this.sweepNow();
        used = await this.usage();
      }
      if (!this.fits(used, bytes.length)) {
        return { ok: false, code: 'full', message: `The pictures kept in the drafts folder are at their bounds (${this.maxPictures} pictures, ${this.maxBytes} bytes in all) and each is still named by an app or its history, so the picture was not kept and nothing was written: the person can remove apps they no longer want from the drafts folder.` };
      }
      await writeFileAtomic(path, bytes);
      const at = new Date(this.now());
      await utimes(path, at, at).catch(() => {});
      return { ok: true, digest };
    } catch {
      return { ok: false, code: 'unwritable', message: `The picture could not be kept in the drafts folder (${terminalText(this.drafts, 300)}), so nothing was written: the person can check that the folder can be written to.` };
    }
  }

  private fits(used: { count: number; bytes: number }, more: number): boolean {
    return used.count + 1 <= this.maxPictures && used.bytes + more <= this.maxBytes;
  }

  /** How many pictures are kept, and their bytes in all. */
  async usage(): Promise<{ count: number; bytes: number }> {
    let count = 0;
    let bytes = 0;
    let dir;
    try {
      dir = await opendir(this.folder);
    } catch {
      return { count, bytes };
    }
    for await (const e of dir) {
      if (!e.isFile() || !HEX_NAME.test(e.name)) continue;
      try {
        bytes += (await stat(join(this.folder, e.name))).size;
        count++;
      } catch {
        // Removed meanwhile.
      }
    }
    return { count, bytes };
  }

  /**
   * Removes every kept picture that nothing in the drafts folder names and
   * that was last put more than `graceMs` ago, and leftovers of writes that
   * did not finish. Gives how many pictures were removed.
   */
  sweep(): Promise<{ removed: number }> {
    return this.serial(() => this.sweepNow());
  }

  /**
   * Sweeps the place as `sweep` does, without holding up what this store is
   * asked meanwhile: what the drafts name is read first, outside the store's
   * one operation at a time, and only the removal waits its turn. Since a
   * picture put meanwhile is within its grace, nothing put while the names
   * are read is removed.
   */
  async sweepAside(): Promise<{ removed: number }> {
    const named = await namedDigests(this.drafts);
    return this.serial(() => this.sweepNow(named));
  }

  /**
   * Sweeps the place on a schedule, in the background: the first time
   * `firstMs` after this call (default `FIRST_SWEEP_MS`), then `everyMs`
   * after each sweep ends (default `SCHEDULED_SWEEP_MS`). The timers do not
   * keep a process running. Gives the function that stops the schedule; a
   * sweep under way then ends by itself.
   */
  sweepOnSchedule(options: { firstMs?: number; everyMs?: number; swept?: (result: { removed: number; ms: number }) => void } = {}): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = (ms: number): void => {
      if (stopped) return;
      timer = setTimeout(() => {
        timer = undefined;
        const began = Date.now();
        void this.sweepAside().then(
          (result) => {
            if (!stopped) options.swept?.({ removed: result.removed, ms: Date.now() - began });
          },
          () => {},
        ).finally(() => next(options.everyMs ?? SCHEDULED_SWEEP_MS));
      }, ms);
      timer.unref?.();
    };
    next(options.firstMs ?? FIRST_SWEEP_MS);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }

  private async sweepNow(known?: Set<string>): Promise<{ removed: number }> {
    this.lastSweep = this.now();
    let names: string[];
    try {
      names = [];
      for await (const e of await opendir(this.folder)) if (e.isFile()) names.push(e.name);
    } catch {
      return { removed: 0 };
    }
    const named = known ?? (await namedDigests(this.drafts));
    let removed = 0;
    const old = (path: string): Promise<boolean> => stat(path).then((s) => this.now() - s.mtimeMs > this.graceMs, () => false);
    for (const name of names) {
      const path = join(this.folder, name);
      const digest = digestOfName(name);
      if (digest === undefined) {
        if (TEMP_NAME.test(name) && (await old(path))) await unlink(path).catch(() => {});
        continue;
      }
      if (named.has(digest) || !(await old(path))) continue;
      try {
        await unlink(path);
        removed++;
      } catch {
        // Removed meanwhile.
      }
    }
    return { removed };
  }
}

/**
 * Every digest named in the text of the JSON files of the drafts folder's
 * folders: each draft's folder, and each folder a draft is made in. The
 * folder of the kept pictures and each draft's data folder are not read.
 */
async function namedDigests(drafts: string): Promise<Set<string>> {
  const out = new Set<string>();
  const scan = async (file: string): Promise<void> => {
    try {
      const s = await lstat(file);
      if (!s.isFile()) return;
      const handle = await readFile(file, 'latin1').catch(() => undefined);
      if (handle === undefined) return;
      const text = handle.length > MAX_SCANNED_FILE_BYTES ? handle.slice(0, MAX_SCANNED_FILE_BYTES) : handle;
      for (const m of text.matchAll(DIGEST)) out.add(m[0]);
    } catch {
      // Gone meanwhile.
    }
  };
  let top;
  try {
    top = await opendir(drafts);
  } catch {
    return out;
  }
  let seen = 0;
  for await (const e of top) {
    if (++seen > MAX_SCANNED_ENTRIES) break;
    if (!e.isDirectory() || e.name === PICTURES_FOLDER) continue;
    const folder = join(drafts, e.name);
    let inner;
    try {
      inner = await opendir(folder);
    } catch {
      continue;
    }
    let n = 0;
    for await (const f of inner) {
      if (++n > MAX_SCANNED_ENTRIES) break;
      if (f.isFile() && f.name.endsWith('.json')) await scan(join(folder, f.name));
    }
  }
  return out;
}
