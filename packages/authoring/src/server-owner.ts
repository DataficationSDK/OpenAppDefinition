/**
 * Who runs a draft's app. More than one process of these tools may serve
 * one drafts folder (a chat product may start two from one entry of its
 * settings), and a draft's data can be open in one process only. The
 * process that starts a draft's app writes a record of it in the draft's
 * private data folder, `<draft>/.oad/run.json`: its pid, when the app
 * started, the owner's address for the browser and the address of the
 * chat's page, what the chat's address proves itself with, the run number
 * of the start, and the digests of the definition and sample that run and
 * of the files on disk the process last looked at. Another process that is
 * asked for the app finds it there instead of starting a second one.
 *
 * A record is believed only when it proves itself: both addresses are
 * exactly `http://127.0.0.1:<port>/<token>/` on one port, the pid is alive
 * and not this process's, and the chat's address answers, within a bounded
 * wait, with the app's page and the mark the record names. The mark is made
 * by the host for each start that is not in place, is never sent by anyone
 * who asks, and is known only to the host and to the record, so neither a
 * reused pid nor a program that later binds the port can pass for the app.
 * Anything else is no record: it is left for the next start to replace.
 *
 * Reading a record never throws: a file that is missing, a link, cut short,
 * of another shape or larger than `MAX_RECORD_BYTES` is no record. A record
 * is written whole to a name of its own and renamed into place, readable by
 * its owner only.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, unlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import type { RunningApp } from '@openappdefinition/host';
import type { Drafts } from './drafts.ts';

/** The record's file in a draft's data folder. */
export const RECORD_FILE = 'run.json';
/** The largest record read, in bytes. A larger file is no record. */
export const MAX_RECORD_BYTES = 4096;
/** The longest wait for a record's address to answer as the running app, in milliseconds. */
export const PROOF_WAIT_MS = 2000;
/** How long a start that found the draft's data in use waits for the other process's record, in milliseconds. */
export const RACE_WAIT_MS = 3000;
/** The largest definition or sample file whose digest is taken; a larger one counts by its size and times alone. */
export const MAX_DIGEST_BYTES = 8 * 1024 * 1024;
/** The device of the owner that the chat's page is, beside the browser. */
export const CHAT_DEVICE = 'chat';
/** The device of the owner that a browser page is: the host's own default. */
export const BROWSER_DEVICE = 'browser';

/** The digests of a draft's definition and sample files; `sample` is null when there is none. */
export interface FileDigests {
  definition: string;
  sample: string | null;
}

/** A record of the process that runs a draft's app. */
export interface RunRecord {
  pid: number;
  /** When the app was started, not in place, as an ISO time. */
  started: string;
  /** The owner's address for a browser page. */
  browser: string;
  /** The address of the chat's page: another device of the owner. Never given to a model, never logged. */
  chat: string;
  /** What the host proves itself with at the chat's address (its `OAD-Mark`). */
  mark: string;
  /** The host's run number of the start that serves now: it changes with each start in place. */
  run: number;
  /** The version that runs, as the definition gives it. */
  version: string;
  /** The definition and sample that run. */
  runs: FileDigests;
  /** The files on disk as the process last looked at them: other than `runs` when that version was held back. */
  seen: FileDigests;
}

const ADDRESS = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/[A-Za-z0-9_-]{43}\/$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MARK = /^[A-Za-z0-9_-]{16,128}$/;

/** The port of an address of the form a record may hold, or undefined. */
export function loopbackPort(address: unknown): number | undefined {
  if (typeof address !== 'string') return undefined;
  const m = ADDRESS.exec(address);
  if (m === null) return undefined;
  const port = Number(m[1]);
  return port <= 65535 ? port : undefined;
}

function isDigests(v: unknown): v is FileDigests {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const d = v as Record<string, unknown>;
  return Object.keys(d).length === 2 && typeof d['definition'] === 'string' && DIGEST.test(d['definition']) && (d['sample'] === null || (typeof d['sample'] === 'string' && DIGEST.test(d['sample'])));
}

/** The record in `value`, when it has exactly the shape of one; undefined otherwise. */
export function recordOf(value: unknown): RunRecord | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const r = value as Record<string, unknown>;
  const keys = ['pid', 'started', 'browser', 'chat', 'mark', 'run', 'version', 'runs', 'seen'];
  if (Object.keys(r).length !== keys.length || !keys.every((k) => Object.hasOwn(r, k))) return undefined;
  const { pid, started, browser, chat, mark, run, version, runs, seen } = r;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 1) return undefined;
  if (typeof started !== 'string' || started.length > 40 || Number.isNaN(Date.parse(started))) return undefined;
  const port = loopbackPort(browser);
  if (port === undefined || loopbackPort(chat) !== port || browser === chat) return undefined;
  if (typeof mark !== 'string' || !MARK.test(mark)) return undefined;
  if (typeof run !== 'number' || !Number.isSafeInteger(run) || run < 1) return undefined;
  if (typeof version !== 'string' || version.length > 200) return undefined;
  if (!isDigests(runs) || !isDigests(seen)) return undefined;
  return { pid, started, browser: browser as string, chat: chat as string, mark, run, version, runs, seen };
}

/** Whether a process with this pid is alive (one of another user's counts). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function sameDigests(a: FileDigests | undefined, b: FileDigests | undefined): boolean {
  return a !== undefined && b !== undefined && a.definition === b.definition && a.sample === b.sample;
}

/**
 * What the app at a loopback address proves itself with: a GET of its page
 * answered 200 within `waitMs`, with its mark and run number. Only the head
 * of the answer is read. Undefined when it does not answer so.
 */
export function pageProof(address: string, waitMs = PROOF_WAIT_MS): Promise<{ mark: string; run: number } | undefined> {
  if (loopbackPort(address) === undefined) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: { mark: string; run: number } | undefined): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.destroy();
      resolve(v);
    };
    const req = request(address, { method: 'GET', agent: false, headers: { connection: 'close' } }, (res) => {
      const mark = res.headers['oad-mark'];
      const run = Number(res.headers['oad-run']);
      res.destroy();
      finish(res.statusCode === 200 && typeof mark === 'string' && MARK.test(mark) && Number.isSafeInteger(run) && run >= 1 ? { mark, run } : undefined);
    });
    const timer = setTimeout(() => finish(undefined), waitMs);
    req.on('error', () => finish(undefined));
    req.end();
  });
}

/** What a `stat` of a file says of it, which changes with every write; null when it is missing, undefined when it is not a file. */
async function signature(path: string): Promise<string | null | undefined> {
  let st;
  try {
    st = await lstat(path, { bigint: true });
  } catch {
    return null;
  }
  if (!st.isFile()) return undefined;
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

/**
 * Records of who runs each draft, and the digests of each draft's files as
 * they are on disk, taken with a `stat` of each file and read again only
 * when a `stat` changed.
 */
export class OwnerRecords {
  private readonly drafts: Drafts;
  private readonly known = new Map<string, { sig: string; digest: string }>();

  constructor(drafts: Drafts) {
    this.drafts = drafts;
  }

  private path(name: string): string {
    return join(this.drafts.files(name).data, RECORD_FILE);
  }

  /** The digest of one file, read again only when its `stat` changed; null when there is no such file. */
  private async digestOf(path: string): Promise<string | null | undefined> {
    const sig = await signature(path);
    if (sig === null) {
      this.known.delete(path);
      return null;
    }
    if (sig === undefined) return undefined;
    const was = this.known.get(path);
    if (was !== undefined && was.sig === sig) return was.digest;
    let digest: string;
    try {
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const st = await handle.stat();
        if (st.size > MAX_DIGEST_BYTES) {
          // Too large to read here: it counts by what its stat says, which changes with every write.
          digest = createHash('sha256').update(`large:${sig}`).digest('hex');
        } else {
          digest = createHash('sha256').update(await handle.readFile()).digest('hex');
        }
      } finally {
        await handle.close();
      }
    } catch {
      return undefined;
    }
    // Kept only when the file did not change while it was read.
    if ((await signature(path)) === sig) this.known.set(path, { sig, digest });
    return digest;
  }

  /** The digests of the draft's definition and sample as they are on disk now; undefined when the definition cannot be read. */
  async digests(name: string): Promise<FileDigests | undefined> {
    const files = this.drafts.files(name);
    const definition = await this.digestOf(files.definition);
    if (typeof definition !== 'string') return undefined;
    const sample = await this.digestOf(files.sample);
    if (sample === undefined) return undefined;
    return { definition, sample };
  }

  /** The record of the draft as it is on disk, checked for shape; never throws. */
  async read(name: string): Promise<RunRecord | undefined> {
    try {
      const handle = await open(this.path(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = await handle.stat();
        if (!st.isFile() || st.size > MAX_RECORD_BYTES) return undefined;
        const buf = Buffer.alloc(MAX_RECORD_BYTES + 1);
        const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        if (bytesRead > MAX_RECORD_BYTES) return undefined;
        return recordOf(JSON.parse(buf.subarray(0, bytesRead).toString('utf8')));
      } finally {
        await handle.close();
      }
    } catch {
      return undefined;
    }
  }

  /** Writes the draft's record whole, under a name of its own, then renames it into place. False when it could not be written. */
  async write(name: string, record: RunRecord): Promise<boolean> {
    const path = this.path(name);
    const temporary = join(this.drafts.files(name).data, `.run.${process.pid}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path);
      return true;
    } catch {
      await unlink(temporary).catch(() => {});
      return false;
    }
  }

  /** Removes the draft's record when it is still this process's, for the app at `chat`. */
  async remove(name: string, chat: string): Promise<void> {
    const r = await this.read(name);
    if (r === undefined || r.pid !== process.pid || r.chat !== chat) return;
    await unlink(this.path(name)).catch(() => {});
  }

  /**
   * The record of another process that runs the draft, when it proves
   * itself (see the module's head); undefined for none, for a stale one,
   * and for one of this process, which knows its own apps.
   */
  async live(name: string, waitMs = PROOF_WAIT_MS): Promise<RunRecord | undefined> {
    const r = await this.read(name);
    if (r === undefined || r.pid === process.pid || !pidAlive(r.pid)) return undefined;
    const proof = await pageProof(r.chat, waitMs);
    if (proof === undefined || proof.mark !== r.mark) return undefined;
    // A start in place since the record was read: the record is read again for what runs now.
    if (proof.run !== r.run) {
      const again = await this.read(name);
      return again !== undefined && again.chat === r.chat && again.mark === r.mark && again.run === proof.run ? again : undefined;
    }
    return r;
  }

  /** Waits at most `ms` for another process's record of the draft to prove itself. */
  async waitForLive(name: string, ms = RACE_WAIT_MS): Promise<RunRecord | undefined> {
    const end = Date.now() + ms;
    for (;;) {
      const r = await this.live(name, Math.max(100, Math.min(PROOF_WAIT_MS, end - Date.now())));
      if (r !== undefined || Date.now() >= end) return r;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * Waits at most `ms` for another process that runs the draft to have
   * looked at the files as they are on disk now (its record's `seen`), and
   * gives its record then; the last record that proved itself when the time
   * ran out, or undefined when none is live.
   */
  async caughtUp(name: string, ms = RACE_WAIT_MS): Promise<RunRecord | undefined> {
    const end = Date.now() + ms;
    let r = await this.live(name);
    while (r !== undefined && Date.now() < end) {
      const disk = await this.digests(name);
      if (disk === undefined || sameDigests(disk, r.seen)) return r;
      await new Promise((resolve) => setTimeout(resolve, 50));
      const again = await this.read(name);
      if (again === undefined || again.chat !== r.chat || again.mark !== r.mark) r = await this.live(name);
      else r = again;
    }
    return r;
  }

  /** A record for an app this process started, with its proof read from its own chat address. Undefined when that address did not answer. */
  async recordFor(running: RunningApp, started: string, runs: FileDigests, seen: FileDigests): Promise<RunRecord | undefined> {
    const owner = running.people[0];
    const chat = owner?.urls[CHAT_DEVICE];
    const browser = owner?.urls[BROWSER_DEVICE];
    if (chat === undefined || browser === undefined) return undefined;
    const proof = await pageProof(chat);
    if (proof === undefined) return undefined;
    return { pid: process.pid, started, browser, chat, mark: proof.mark, run: proof.run, version: running.version.slice(0, 200), runs, seen };
  }
}
