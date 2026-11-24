/**
 * The record of the calls the tool server answers, kept in the drafts
 * folder to show where the time of a session goes: one line of JSON when a
 * call ends, and one when the server starts. A line says which tool was
 * called, when, for how long, how large its input and its answer were, and
 * whether it was refused. It holds nothing a caller wrote unless it was
 * checked first: an app's name only when it fits the pattern of a name, a
 * guide topic or example only when the guide has it, a tool only when it is
 * one of the server's own.
 *
 * Writing the record never fails a call and never makes one wait: a line is
 * written after the answer is on its way, one append for each line, and
 * every error is dropped. When the file is larger than its bound before a
 * write, it is moved to `.calls.1.jsonl` (replacing the one before) and
 * begun again, so the two hold about twice the bound at most.
 */
import { constants } from 'node:fs';
import { lstat, open, rename } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { draftNameProblem } from './drafts.ts';

/** The record of calls, in the drafts folder. A name that starts with a dot is never an app. */
export const CALLS_FILE = '.calls.jsonl';
/** The record before the last turn-over, in the drafts folder. */
export const KEPT_CALLS_FILE = '.calls.1.jsonl';
/** The size of the record, in bytes, past which it is moved aside and begun again. */
export const MAX_CALLS_FILE_BYTES = 1024 * 1024;
/** Lines waiting to be written, at most; a line past it is dropped. */
const MAX_WAITING = 256;

/** The line written when a call ends. */
export interface CallRecord {
  /** When the call arrived, in ISO 8601. */
  at: string;
  pid: number;
  /** One of the server's tools; left out when the call named another. */
  tool?: string;
  /** The name input, when it fits the pattern of an app's name. */
  app?: string;
  /** The guide topic asked for, when the guide has it. */
  topic?: string;
  /** The guide example asked for, when the guide has it. */
  example?: string;
  /** Whole milliseconds from arrival to answer. */
  ms: number;
  /** Bytes of the arguments as JSON. */
  in: number;
  /** Characters of the text answered. */
  out: number;
  /** False when the answer is an error. */
  ok: boolean;
}

/** The line written when the server starts. */
export interface StartRecord {
  at: string;
  pid: number;
  event: 'start';
  version: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * The line for a call that ended: every value a caller chose is kept only
 * when it is one of `tools`, `topics` or `examples`, or a name that fits the
 * pattern of an app's name.
 */
export function callRecord(call: {
  tool: unknown;
  args: unknown;
  arrived: number;
  ended: number;
  result: { content?: unknown; isError?: unknown };
  tools: readonly string[];
  topics: () => readonly string[];
  examples: () => readonly string[];
}): CallRecord {
  const line: Partial<CallRecord> = { at: new Date(call.arrived).toISOString(), pid: process.pid };
  const tool = typeof call.tool === 'string' && call.tools.includes(call.tool) ? call.tool : undefined;
  if (tool !== undefined) line.tool = tool;
  const args = isObj(call.args) ? call.args : {};
  const name = Object.hasOwn(args, 'name') ? args['name'] : undefined;
  if (typeof name === 'string' && draftNameProblem(name) === undefined) line.app = name;
  if (tool === 'guide') {
    const topic = args['topic'];
    if (typeof topic === 'string' && call.topics().includes(topic)) line.topic = topic;
    const example = args['example'];
    if (typeof example === 'string' && call.examples().includes(example)) line.example = example;
  }
  line.ms = Math.max(0, Math.round(call.ended - call.arrived));
  let bytes = 0;
  if (call.args !== undefined) {
    try {
      bytes = Buffer.byteLength(JSON.stringify(call.args) ?? '', 'utf8');
    } catch {
      bytes = 0;
    }
  }
  line.in = bytes;
  let chars = 0;
  if (Array.isArray(call.result.content)) for (const c of call.result.content) if (isObj(c) && typeof c['text'] === 'string') chars += c['text'].length;
  line.out = chars;
  line.ok = call.result.isError !== true;
  return line as CallRecord;
}

/** The record of calls in one drafts folder. */
export class CallJournal {
  readonly path: string;
  readonly keptPath: string;
  private readonly maxBytes: number;
  private chain: Promise<void> = Promise.resolve();
  private last: Promise<void> = Promise.resolve();
  private waiting = 0;

  constructor(folder: string, options: { maxBytes?: number } = {}) {
    this.path = join(folder, CALLS_FILE);
    this.keptPath = join(folder, KEPT_CALLS_FILE);
    this.maxBytes = options.maxBytes ?? MAX_CALLS_FILE_BYTES;
  }

  /**
   * Writes the line `make` gives, after the turn of the event loop in which
   * the caller answers; returns at once and never throws. Lines are written
   * in the order they were added.
   */
  add(make: () => CallRecord | StartRecord): void {
    if (this.waiting >= MAX_WAITING) return;
    this.waiting++;
    this.last = new Promise<void>((resolve) => {
      setImmediate(() => {
        let text: string | undefined;
        try {
          text = `${JSON.stringify(make())}\n`;
        } catch {
          text = undefined;
        }
        this.chain = this.chain
          .then(() => (text === undefined ? undefined : this.append(text)))
          .catch(() => {})
          .finally(() => {
            this.waiting--;
            resolve();
          });
      });
    });
  }

  /** Resolves once every line added so far is written or dropped. */
  settled(): Promise<void> {
    return this.last;
  }

  /** Opens the record to append to it, never through a link and never blocking on a file that is not a regular one. */
  private async openFile(): Promise<{ handle: FileHandle; size: number; ino: number; mode: number } | undefined> {
    const handle = await open(this.path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const s = await handle.stat();
      if (!s.isFile()) {
        await handle.close().catch(() => {});
        return undefined;
      }
      return { handle, size: s.size, ino: s.ino, mode: s.mode };
    } catch {
      await handle.close().catch(() => {});
      return undefined;
    }
  }

  private async append(text: string): Promise<void> {
    let file = await this.openFile();
    if (file === undefined) return;
    try {
      if (file.size > this.maxBytes) {
        // Moved aside only when it is still the file just measured: another server on the folder may have begun a new one.
        const now = await lstat(this.path).catch(() => undefined);
        if (now !== undefined && now.ino === file.ino) {
          try {
            await rename(this.path, this.keptPath);
          } catch {
            return;
          }
        }
        await file.handle.close().catch(() => {});
        file = await this.openFile();
        if (file === undefined || file.size > this.maxBytes) return;
      }
      if ((file.mode & 0o077) !== 0) await file.handle.chmod(0o600).catch(() => {});
      const bytes = Buffer.from(text, 'utf8');
      const { bytesWritten } = await file.handle.write(bytes, 0, bytes.length);
      // A line cut short (a full disk) is ended, so that the lines after it stay whole.
      if (bytesWritten < bytes.length) await file.handle.write('\n').catch(() => {});
    } finally {
      await file?.handle.close().catch(() => {});
    }
  }
}
