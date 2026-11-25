/**
 * The handle that names one draft for the tools of the app's page in the
 * chat, and nothing else. A result that carries the app gives the page a
 * handle; each call of a page's tool brings it back, and it is checked
 * before anything is done.
 *
 * A handle is the draft's name, a number that tells this draft from an
 * earlier one of the same name, and a number that rises with every handle
 * made for the draft, followed by an HMAC-SHA-256 of the three under a key of
 * 32 random bytes kept in the drafts folder. So nobody who does not hold the
 * key can make one, and every process on the same drafts folder checks a
 * handle another one made.
 *
 *     <drafts>/.page-handle.key                 the key, 32 bytes, mode 0600, made once
 *     <drafts>/<name>/.oad/page-handles.json    { "draft": <32 hex>, "seq": <n> }
 *
 * `draft` is chosen at random when the draft's first handle is made, and is
 * gone with the draft's folder, so a handle of a draft that was removed does
 * nothing to a later draft of the same name. `seq` is raised under a lock
 * that holds across processes.
 *
 * A key file of another shape or size is never replaced: no handle is made
 * or accepted while it is there, one line says so, and the tools go on
 * without the app's page being able to use the app.
 *
 * Checking a handle reads nothing from disk until its MAC is found right, in
 * constant time: the work a handle that is malformed or forged causes does
 * not depend on its content beyond its bound. A handle is never written to a
 * log, to the record of calls, to a text for the model or to an error.
 *
 * The page key is the second thing a caller of the page's tools needs. It is
 * given only in the document of the page itself, never in a tool's result,
 * so that a model that was shown a handle still cannot call those tools. It
 * is an HMAC-SHA-256 under the same key of a fixed label of its own, so it
 * is no handle and no handle is one, and it is the same for every page
 * served from one drafts folder, by every process on it, for as long as the
 * key file is the same. Like a handle, it is never written to a log, to the
 * record of calls, to a text for the model or to an error.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { draftNameProblem } from './drafts.ts';
import type { Drafts } from './drafts.ts';
import { takeLock } from './drafts-lock.ts';

/** The key's file, in the drafts folder. A name that starts with a dot is never an app. */
export const HANDLE_KEY_FILE = '.page-handle.key';
/** The draft's own record of its handles, in its data folder. */
export const HANDLE_RECORD_FILE = 'page-handles.json';
/** The lock that raises a draft's sequence one process at a time, in its data folder. */
export const HANDLE_LOCK_FILE = 'page-handles.lock';
/** The longest handle, in characters. */
export const MAX_HANDLE_CHARS = 512;
/** The size of the key, in bytes. */
export const HANDLE_KEY_BYTES = 32;
/** The length of the page key, in characters of base64url. */
export const PAGE_KEY_CHARS = 43;
/** The shape of a page key. */
export const PAGE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** What the page key is the MAC of. No handle's MAC is of this text: each of those holds a line for each of its parts. */
const PAGE_KEY_LABEL = 'oad-page-key';
/** The largest record of a draft's handles read, in bytes. */
const MAX_RECORD_BYTES = 1024;
/** How long making a handle waits for another process that raises the same draft's sequence, in milliseconds. */
const LOCK_WAIT_MS = 2000;

const HANDLE = /^([a-z][a-z0-9-]{0,39})\.([0-9a-f]{32})\.([1-9][0-9]{0,14})\.([A-Za-z0-9_-]{43})$/;

/** A handle found right: the draft it names, its sequence number, and whether no later handle was made for the draft. */
export interface CheckedHandle {
  ok: true;
  name: string;
  seq: number;
  newest: boolean;
}

interface HandleRecord {
  draft: string;
  seq: number;
}

type KeyState = { ok: true; key: Buffer; pageKey: Buffer; ino: number; mtimeMs: number } | { ok: false };

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** A small regular file's bytes, read without following a link and never blocking on one that is not regular; undefined when there is none or it is larger than `max`. */
async function readSmall(path: string, max: number): Promise<Buffer | undefined | 'missing' | 'not-a-file'> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return 'missing';
    // A link, among others: never followed.
    return 'not-a-file';
  }
  try {
    const s = await handle.stat();
    if (!s.isFile()) return 'not-a-file';
    if (s.size > max) return undefined;
    const buffer = Buffer.alloc(max + 1);
    const { bytesRead } = await handle.read(buffer, 0, max + 1, 0);
    return bytesRead > max ? undefined : buffer.subarray(0, bytesRead);
  } finally {
    await handle.close().catch(() => {});
  }
}

/** Writes `text` to `path` in one step, readable by its owner only: a file of its own, flushed, then renamed over it. */
async function writePrivate(path: string, text: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close().catch(() => {});
  }
  try {
    await rename(temporary, path);
  } catch (e) {
    await unlink(temporary).catch(() => {});
    throw e;
  }
}

function recordOf(bytes: Buffer): HandleRecord | undefined {
  let v: unknown;
  try {
    v = JSON.parse(bytes.toString('utf8'));
  } catch {
    return undefined;
  }
  if (!isObj(v) || Object.keys(v).length !== 2) return undefined;
  const draft = v['draft'];
  const seq = v['seq'];
  if (typeof draft !== 'string' || !/^[0-9a-f]{32}$/.test(draft)) return undefined;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || seq > 999_999_999_999_999) return undefined;
  return { draft, seq };
}

/** The handles of one drafts folder, as one process makes and checks them. */
export class PageHandles {
  private readonly drafts: Drafts;
  private readonly keyPath: string;
  private readonly log: (line: string) => void;
  private key: KeyState | undefined;
  private loading: Promise<KeyState> | undefined;
  private told = false;

  constructor(drafts: Drafts, options: { log?: (line: string) => void } = {}) {
    this.drafts = drafts;
    this.keyPath = join(drafts.folder, HANDLE_KEY_FILE);
    this.log = options.log ?? (() => {});
  }

  /** The MAC of a handle's three parts, as base64url. */
  private mac(key: Buffer, name: string, draft: string, seq: number): string {
    return createHmac('sha256', key).update(`oad-page-handle\n${name}\n${draft}\n${seq}`).digest('base64url');
  }

  /**
   * The key, made once when the drafts folder has none: written whole to a
   * file of its own, then linked in place, so that of two processes that
   * make one at the same moment both end with the one linked first. The file
   * is looked at again on each use, so that a key another process made in
   * place of a removed one is taken up.
   */
  private async currentKey(make: boolean): Promise<KeyState> {
    const now = await lstat(this.keyPath).catch(() => undefined);
    const have = this.key;
    if (have !== undefined && have.ok && now !== undefined && now.ino === have.ino && now.mtimeMs === have.mtimeMs) return have;
    // Only making a handle makes the key; checking one never writes anything.
    if (now === undefined && !make) return { ok: false };
    this.loading ??= this.loadKey().finally(() => (this.loading = undefined));
    this.key = await this.loading;
    return this.key;
  }

  private async loadKey(): Promise<KeyState> {
    let read = await readSmall(this.keyPath, HANDLE_KEY_BYTES);
    if (read === 'missing') {
      const temporary = `${this.keyPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try {
          await handle.writeFile(randomBytes(HANDLE_KEY_BYTES));
          await handle.sync();
        } finally {
          await handle.close().catch(() => {});
        }
        // A key another process linked first is kept, and this one dropped.
        await link(temporary, this.keyPath).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'EEXIST') throw e;
        });
      } catch {
        await unlink(temporary).catch(() => {});
        return { ok: false };
      }
      await unlink(temporary).catch(() => {});
      read = await readSmall(this.keyPath, HANDLE_KEY_BYTES);
    }
    if (read === 'missing') return { ok: false };
    if (read === undefined || read === 'not-a-file' || read.length !== HANDLE_KEY_BYTES) {
      if (!this.told) {
        this.told = true;
        this.log(`The key for the app's page in the chat, ${this.keyPath}, is not a file of ${HANDLE_KEY_BYTES} bytes as these tools make it, so it was left as it is. Until it is removed, the app shown in the chat cannot be used there; the tools work otherwise as before, and remove nothing.`);
      }
      return { ok: false };
    }
    const s = await lstat(this.keyPath).catch(() => undefined);
    if (s === undefined || !s.isFile()) return { ok: false };
    if ((s.mode & 0o077) !== 0) await chmod(this.keyPath, 0o600).catch(() => {});
    const key = Buffer.from(read);
    return { ok: true, key, pageKey: Buffer.from(createHmac('sha256', key).update(PAGE_KEY_LABEL).digest('base64url'), 'ascii'), ino: s.ino, mtimeMs: s.mtimeMs };
  }

  /** The draft's record of its handles; undefined when it has none or it cannot be read as one. */
  private async record(name: string): Promise<HandleRecord | undefined> {
    const read = await readSmall(join(this.drafts.files(name).data, HANDLE_RECORD_FILE), MAX_RECORD_BYTES);
    return Buffer.isBuffer(read) ? recordOf(read) : undefined;
  }

  /**
   * A new handle for the draft `name`, its sequence one above every handle
   * made for it before in any process; undefined when none can be made (no
   * key, the draft is gone, or its data folder cannot be written).
   */
  async mint(name: string): Promise<string | undefined> {
    try {
      if (draftNameProblem(name) !== undefined || !(await this.drafts.check(name)).ok) return undefined;
      const key = await this.currentKey(true);
      if (!key.ok) return undefined;
      const data = this.drafts.files(name).data;
      await mkdir(data, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e;
      });
      const kind = await lstat(data);
      if (!kind.isDirectory()) return undefined;
      const lock = await takeLock(join(data, HANDLE_LOCK_FILE), { waitMs: LOCK_WAIT_MS });
      if (!lock.ok) return undefined;
      let made: HandleRecord;
      try {
        const before = await this.record(name);
        // A record that cannot be read is begun again as a new draft: every handle made before it stops working.
        made = before === undefined ? { draft: randomBytes(16).toString('hex'), seq: 1 } : { draft: before.draft, seq: before.seq + 1 };
        await writePrivate(join(data, HANDLE_RECORD_FILE), JSON.stringify(made));
      } finally {
        await lock.release();
      }
      return `${name}.${made.draft}.${made.seq}.${this.mac(key.key, name, made.draft, made.seq)}`;
    } catch {
      return undefined;
    }
  }

  /**
   * The page key of this drafts folder, made from the folder's key, which is
   * made first when there is none, as for a handle; undefined while the key
   * file is of another shape or size, or cannot be made.
   */
  async pageKey(): Promise<string | undefined> {
    try {
      const key = await this.currentKey(true);
      return key.ok ? key.pageKey.toString('ascii') : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether `given` is the page key of this drafts folder. A text of another
   * shape is refused before anything is read; otherwise the key file is
   * looked at as for a handle, and the two keys, of one fixed length, are
   * compared in constant time. Checking never makes a key.
   */
  async checkKey(given: unknown): Promise<boolean> {
    if (typeof given !== 'string' || !PAGE_KEY_PATTERN.test(given)) return false;
    const key = await this.currentKey(false).catch((): KeyState => ({ ok: false }));
    if (!key.ok) return false;
    return timingSafeEqual(key.pageKey, Buffer.from(given, 'ascii'));
  }

  /**
   * Whether `handle` is one these tools made for a draft that is still the
   * one it was made for. Nothing is read from disk before its MAC is found
   * right, and that is compared in constant time.
   */
  async check(handle: unknown): Promise<CheckedHandle | { ok: false }> {
    if (typeof handle !== 'string' || handle.length > MAX_HANDLE_CHARS) return { ok: false };
    const m = HANDLE.exec(handle);
    if (m === null) return { ok: false };
    const [, name, draft, seqText, mac] = m as unknown as [string, string, string, string, string];
    const seq = Number(seqText);
    const key = await this.currentKey(false).catch((): KeyState => ({ ok: false }));
    if (!key.ok) return { ok: false };
    const expected = Buffer.from(this.mac(key.key, name, draft, seq), 'ascii');
    const given = Buffer.from(mac, 'ascii');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false };
    try {
      if (draftNameProblem(name) !== undefined || !(await this.drafts.check(name)).ok) return { ok: false };
      const record = await this.record(name);
      if (record === undefined || record.draft !== draft || seq > record.seq) return { ok: false };
      return { ok: true, name, seq, newest: seq === record.seq };
    } catch {
      return { ok: false };
    }
  }
}
