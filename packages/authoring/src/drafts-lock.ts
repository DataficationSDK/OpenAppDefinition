/**
 * A lock for each draft that holds across processes: two servers on one
 * drafts folder, as two chat apps configured alike would start, never change
 * one draft at the same time. The lock is a file in the drafts folder whose
 * name the code fixes (`.<name>.lock`, which no draft name can be), made
 * with an exclusive create, holding the process id, the time and a value of
 * its own. A lock whose process no longer exists, or that is older than any
 * operation lasts, is taken over; a lock of a live process is waited for a
 * short while and then refused.
 */
import { constants } from 'node:fs';
import { link, lstat, open, rename, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

/** A lock older than this, in milliseconds, is taken over: longer than the longest operation (two looks and the working out of a change, each at most a minute). */
export const LOCK_STALE_MS = 10 * 60_000;
/** How long an operation waits for a lock another live process holds, in milliseconds, before it is refused. */
export const LOCK_WAIT_MS = 2000;
const POLL_MS = 50;
const MAX_LOCK_BYTES = 1024;

/** The lock file of a draft, in the drafts folder. The name must have been checked. */
export function lockPath(folder: string, name: string): string {
  return join(folder, `.${name}.lock`);
}

/** Who holds a lock, as far as its file says. */
export interface LockHolder {
  pid?: number;
  at?: string;
}

export type Locked = { ok: true; release(): Promise<void>; held(): Promise<boolean> } | { ok: false; why: 'held'; holder: LockHolder } | { ok: false; why: 'unwritable' };

interface Read {
  ino: number;
  ageMs: number;
  pid?: number;
  at?: string;
  nonce?: string;
}

/** Whether a process with this id exists on this machine. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The lock file as it is, read without following a link; undefined when there is none. */
async function readLock(path: string): Promise<Read | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  try {
    const s = await handle.stat();
    const buffer = Buffer.alloc(MAX_LOCK_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_LOCK_BYTES, 0);
    const out: Read = { ino: s.ino, ageMs: Date.now() - s.mtimeMs };
    try {
      const v = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8')) as Record<string, unknown>;
      if (Number.isInteger(v['pid']) && (v['pid'] as number) > 0) out.pid = v['pid'] as number;
      if (typeof v['at'] === 'string' && Number.isFinite(Date.parse(v['at']))) {
        out.at = v['at'];
        out.ageMs = Date.now() - Date.parse(v['at']);
      }
      if (typeof v['nonce'] === 'string') out.nonce = v['nonce'];
    } catch {
      // A lock being written right now reads as empty: it counts as held until it is old.
    }
    return out;
  } finally {
    await handle.close().catch(() => {});
  }
}

function stale(read: Read, staleMs: number): boolean {
  if (read.ageMs > staleMs) return true;
  return read.pid !== undefined && !alive(read.pid);
}

/**
 * Takes the lock at `path`, waiting at most `waitMs` for a live holder.
 * `release` removes it when it is still this one; `held` says whether it is.
 */
export async function takeLock(path: string, options: { waitMs?: number; staleMs?: number } = {}): Promise<Locked> {
  const waitMs = options.waitMs ?? LOCK_WAIT_MS;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const nonce = randomBytes(12).toString('hex');
  const until = Date.now() + waitMs;
  // Each turn that does not wait makes progress or meets a folder that refuses; a few dozen are enough.
  for (let quick = 0; quick < 32; ) {
    let handle;
    try {
      handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') return { ok: false, why: 'unwritable' };
    }
    if (handle !== undefined) {
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString(), nonce }));
      } catch {
        await handle.close().catch(() => {});
        await unlink(path).catch(() => {});
        return { ok: false, why: 'unwritable' };
      }
      await handle.close().catch(() => {});
      const mine = async (): Promise<boolean> => (await readLock(path).catch(() => undefined))?.nonce === nonce;
      return {
        ok: true,
        held: mine,
        release: async () => {
          if (await mine()) await unlink(path).catch(() => {});
        },
      };
    }
    let read: Read | undefined;
    try {
      read = await readLock(path);
    } catch {
      return { ok: false, why: 'unwritable' };
    }
    if (read === undefined) {
      quick++;
      continue;
    }
    if (stale(read, staleMs)) {
      quick++;
      // Moved aside, then checked to be the very file judged stale; another one moved by mistake is put back.
      const aside = `${path}.stale-${randomBytes(6).toString('hex')}`;
      try {
        await rename(path, aside);
      } catch {
        continue;
      }
      const moved = await lstat(aside).catch(() => undefined);
      if (moved !== undefined && moved.ino !== read.ino) await link(aside, path).catch(() => {});
      await unlink(aside).catch(() => {});
      continue;
    }
    if (Date.now() >= until) return { ok: false, why: 'held', holder: { ...(read.pid === undefined ? {} : { pid: read.pid }), ...(read.at === undefined ? {} : { at: read.at }) } };
    await new Promise((r) => setTimeout(r, Math.min(POLL_MS, Math.max(1, until - Date.now()))));
  }
  return { ok: false, why: 'unwritable' };
}
