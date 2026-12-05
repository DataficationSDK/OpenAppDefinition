/**
 * The record of the calls the tool server answers, kept in the drafts
 * folder to show where the time of a session goes: one line of JSON when a
 * call ends, and one when the server starts. A line says which tool was
 * called, when, for how long, how large its input and its answer were, and
 * whether it was refused, and why: the refusal's code and, for a draft that
 * failed its checks, how many diagnostics of each code it had; and whether
 * it kept a definition unfinished or made the app from one. It holds
 * nothing a caller wrote unless it was checked first: an app's name only
 * when it fits the pattern of a name, a guide topic or example only when the
 * guide has it, a tool only when it is one of the server's own, a code only
 * when it is a plain word. Never a message, a pointer or a path: those can
 * carry the person's words.
 *
 * A call of a tool of the app's page in the chat is written with
 * `"via": "page"`: the tool, the app its handle named once it was found
 * right, how long it took, its sizes, and what the page said of its own
 * time and of where it found its handle; never the handle and never what a
 * message held. A poll of the page that sends nothing and gets nothing new
 * is not written line by line: such polls are counted for each app and
 * written as one line a minute at most, and once more as the server closes.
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
/** The most codes of diagnostics one line names. */
export const MAX_DIAGNOSTIC_CODES = 20;
/** A code a line may hold: a plain word, or words joined by a dot, colon, dash or underscore, of at most 64 characters. */
const CODE = /^(?=.{1,64}$)[A-Za-z][A-Za-z0-9]*(?:[._:-][A-Za-z0-9]+)*$/;

/** Why a call was refused, as the server knows it: the refusal's code, and the diagnostics of a draft that failed its checks. */
export interface Refusal {
  code: string;
  diagnostics?: readonly unknown[];
}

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
  /** The refusal's code, when the call was refused. */
  refused?: string;
  /** For a draft that failed its checks: how many diagnostics of each code, for at most `MAX_DIAGNOSTIC_CODES` codes, the most frequent first. */
  diagnostics?: Record<string, number>;
  /** Diagnostics not counted in `diagnostics`: of a code past the ones named, or of no plain code. */
  otherDiagnostics?: number;
  /**
   * For a definition kept unfinished: `kept` when the call kept it (a
   * create_app refused by its checks, or a change_app whose patch was kept
   * while the app was not made), `made` when a change_app mended it and made
   * the app.
   */
  unfinished?: 'kept' | 'made';
}

/** The line written when a call of a tool of the app's page ends. */
export interface PageCallRecord {
  at: string;
  pid: number;
  via: 'page';
  tool: string;
  /** The app the call's handle names, when the handle was found right. */
  app?: string;
  ms: number;
  /** Bytes of the arguments as JSON. */
  in: number;
  /** Characters of the text answered. */
  out: number;
  /** Characters of the data answered, as JSON. */
  data: number;
  ok: boolean;
  /** The refusal's code, when it was refused. */
  refused?: string;
  /** Whole milliseconds the page measured for its call before this one, as it said. */
  pageMs?: number;
  /** Where the page found its handle, as it said on its first call: in the result's `_meta` or in its data. */
  from?: 'meta' | 'content';
  /** What the page said the chat product declared it can do, on its first `app_view`: names of a fixed list only. */
  can?: string[];
}

/** The line that counts a page's polls of one app that sent nothing and got nothing new. */
export interface IdleRecord {
  /** When the first of them arrived. */
  at: string;
  pid: number;
  event: 'idle';
  app: string;
  calls: number;
  /** Whole milliseconds they took, together. */
  ms: number;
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
  /** Why the call was refused, when it was. */
  refusal?: Refusal;
  /** What the call did with a definition kept unfinished, when it did something. */
  unfinished?: 'kept' | 'made';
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
  const refusal = call.refusal;
  if (!line.ok && refusal !== undefined && typeof refusal.code === 'string' && CODE.test(refusal.code)) {
    line.refused = refusal.code;
    if (Array.isArray(refusal.diagnostics) && refusal.diagnostics.length > 0) Object.assign(line, diagnosticCounts(refusal.diagnostics));
  }
  // A word of a fixed pair, never anything of the app.
  if (call.unfinished === 'kept' || call.unfinished === 'made') line.unfinished = call.unfinished;
  return line as CallRecord;
}

/** How many diagnostics of each code: the codes that are plain words, the most frequent first, and the count of the rest. */
export function diagnosticCounts(diagnostics: readonly unknown[]): { diagnostics: Record<string, number>; otherDiagnostics?: number } {
  const counts = new Map<string, number>();
  let other = 0;
  for (const d of diagnostics) {
    const code = isObj(d) ? d['code'] : undefined;
    if (typeof code === 'string' && CODE.test(code)) counts.set(code, (counts.get(code) ?? 0) + 1);
    else other++;
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [, n] of ranked.slice(MAX_DIAGNOSTIC_CODES)) other += n;
  const named: Record<string, number> = {};
  for (const [code, n] of ranked.slice(0, MAX_DIAGNOSTIC_CODES)) Object.defineProperty(named, code, { value: n, enumerable: true, writable: true, configurable: true });
  return { diagnostics: named, ...(other > 0 ? { otherDiagnostics: other } : {}) };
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
  add(make: () => CallRecord | StartRecord | PageCallRecord | IdleRecord): void {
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

/** How often the counted polls of each app are written, at most, in milliseconds. */
export const IDLE_LINE_MS = 60_000;

/**
 * The page's polls that sent nothing and got nothing new, counted for each
 * app and written to `journal` as one line a minute at most. At most
 * `MAX_IDLE_APPS` apps are counted at once; a poll of another is written
 * when the next line is.
 */
export class IdleCalls {
  private readonly journal: CallJournal;
  private readonly counts = new Map<string, { at: number; calls: number; ms: number }>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(journal: CallJournal) {
    this.journal = journal;
  }

  /** Counts one poll of `app` that arrived at `at` and took `ms`. */
  count(app: string, at: number, ms: number): void {
    let c = this.counts.get(app);
    if (c === undefined) {
      if (this.counts.size >= MAX_IDLE_APPS) return;
      c = { at, calls: 0, ms: 0 };
      this.counts.set(app, c);
    }
    c.calls++;
    c.ms += ms;
    if (this.timer === undefined) {
      this.timer = setInterval(() => this.flush(), IDLE_LINE_MS);
      this.timer.unref();
    }
  }

  /** Writes a line for each app counted since the last one, and stops the timer when there was none. */
  flush(): void {
    if (this.counts.size === 0) {
      if (this.timer !== undefined) clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    for (const [app, c] of this.counts) this.journal.add(() => ({ at: new Date(c.at).toISOString(), pid: process.pid, event: 'idle', app, calls: c.calls, ms: Math.max(0, Math.round(c.ms)) }));
    this.counts.clear();
  }

  /** Writes what is counted and stops counting. */
  close(): void {
    this.flush();
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Apps whose polls are counted at once, at most. */
export const MAX_IDLE_APPS = 64;
