/**
 * What a change of a draft does, in plain words, and what of it the person
 * must be told. Working it out loads both versions of the definition (which
 * checks them) and compares them, and the comparison takes time that grows
 * faster than the definition, so it runs in a thread of its own, with a
 * bound on its memory, ended at a time limit whatever it is doing then. So
 * does taking back the last entry of a history, whose replay checks the
 * digest of the document after every entry. The caller's thread only starts
 * the thread and reads its result.
 */
import { Worker } from 'node:worker_threads';
import { digest } from '@openappdefinition/core';
import type { History } from '@openappdefinition/core';
import { loadSource, terminalText } from '@openappdefinition/host';
import { explainChange, renderChange, renderText } from '@openappdefinition/inspect';
import type { Change, ChangeExplanation, Line } from '@openappdefinition/inspect';
import { LOOK_HEAP_MB } from './look-thread.ts';

/** A change the person must be told about: it widens what the app may do, or adds or alters what it does outside itself. */
export interface ToldChange {
  text: string;
  details: string[];
  /** It concerns a permission, which the person allows or declines in the app's page. */
  permission: boolean;
  widens: boolean;
  outside: boolean;
}

/** What a change does, as the tools tell it. */
export interface Explained {
  /** The change in plain words, as `renderChange` gives it, cleaned. */
  explanation?: string;
  told: ToldChange[];
  /** Why what the change widens could not be worked out; the person must then be told to look the app over. */
  toldUnknown?: string;
  /**
   * How long loading the version after the change took in the thread, in
   * milliseconds: its checks and the check of its sample document against
   * it, which the host runs again as it starts it. Undefined when the thread
   * was ended before it could say, or never ran: the version could not be
   * checked in time.
   */
  checkMs?: number;
  /**
   * The change removes something "Versioning, identity and history" in
   * core.md counts as breaking (an action, an action's input, an export or a
   * value agents can read) and the major number of the version did not go up.
   */
  breaking?: boolean;
}

/** What the thread is given: the two definition files, the folder every read must lie in, the data folder, and the digests each file must have. */
export interface ExplainInput {
  before: string;
  after: string;
  within: string;
  data: string;
  beforeDigest: string;
  afterDigest: string;
  /** The version will have its major number raised when the change is breaking: the plain words then leave out the lines on the version. */
  majorIfBreaking?: boolean;
  /** The sample document the version after is started with, checked against it as the host does as it starts it; false for none. */
  afterSample?: string | false;
}

/** What the thread that times a check is given: a definition file, its sample document or false, the folder every read must lie in, and the data folder. */
export interface CheckInput {
  definition: string;
  sample: string | false;
  within: string;
  data: string;
}

/** Heap of the thread that works out a change, in megabytes: as much as a look's. */
export const EXPLAIN_HEAP_MB = LOOK_HEAP_MB;
/** Changes worked out at once in a process, at most; a further one waits its turn, which counts against its time. */
export const MAX_EXPLAINING = 2;
/** The entry of the thread a change is worked out in. */
export const EXPLAIN_WORKER = new URL('./drafts-explain-worker.ts', import.meta.url);

/** One line cleaned for a terminal, its leading indentation kept. */
export function cleanIndented(line: string, max = 1000): string {
  const indent = /^ {0,40}/.exec(line)![0];
  return `${indent}${terminalText(line.slice(indent.length), max)}`;
}

/** Text of several lines, each cleaned with its indentation kept, cut to `maxLines` lines and `maxChars` characters. */
export function cleanLines(text: string, maxLines: number, maxChars: number): string {
  const lines = text.split('\n').map((l) => cleanIndented(l));
  let out = lines.slice(0, maxLines).join('\n');
  if (out.length > maxChars) out = `${out.slice(0, maxChars)}\n[the rest of the explanation was cut]`;
  else if (lines.length > maxLines) out += `\n[${lines.length - maxLines} more lines were cut]`;
  return out;
}

/** The details of a change as lines, a nested one indented under its parent, at most 16. */
function detailLines(details: readonly Line[]): string[] {
  const out: string[] = [];
  const walk = (lines: readonly Line[], depth: number): void => {
    for (const d of lines) {
      if (out.length >= 16) return;
      out.push(`${'  '.repeat(depth)}${terminalText(renderText(d.text), 400)}`);
      if (depth < 2 && d.children !== undefined) walk(d.children, depth + 1);
    }
  };
  walk(details, 0);
  return out;
}

function toldOf(change: ChangeExplanation): ToldChange[] {
  return [...change.permissions, ...change.changes]
    .filter((c: Change) => c.widens || c.outside)
    .slice(0, 50)
    .map((c) => ({
      text: terminalText(renderText(c.text), 600),
      details: detailLines(c.details),
      permission: c.permission,
      widens: c.widens,
      outside: c.outside,
    }));
}

/**
 * The work itself, as the thread runs it: loads both definitions confined
 * to `within`, makes sure each is the one the caller looked at, and compares
 * them. Never rejects.
 */
export async function explainFiles(input: ExplainInput, loaded: (checkMs: number) => void = () => {}, beforeLoaded: () => void = () => {}): Promise<Explained> {
  try {
    const source = (definition: string, sample: string | false = false) => ({ definition, sample, confined: true, within: input.within, data: input.data });
    // The version after is loaded and timed even when the version before does not load: the time is what a start costs.
    let was: Awaited<ReturnType<typeof loadSource>> | undefined;
    try {
      was = await loadSource(source(input.before));
    } catch {
      was = undefined;
    }
    beforeLoaded();
    const at = performance.now();
    let now: Awaited<ReturnType<typeof loadSource>> | undefined;
    try {
      now = await loadSource(source(input.after, input.afterSample ?? false));
    } catch {
      now = undefined;
    }
    loaded(Math.ceil(performance.now() - at));
    if (was === undefined || now === undefined) return { told: [], toldUnknown: 'the change could not be compared with the definition before it' };
    if ((await digest(was.definition)) !== input.beforeDigest || (await digest(now.definition)) !== input.afterDigest) {
      return { told: [], toldUnknown: 'the files changed while the change was worked out, so what it widens could not be told' };
    }
    const change = explainChange(was.linked, now.linked);
    const breaking = change.summary.some((l) => l.topic === 'breaking');
    const shown = breaking && input.majorIfBreaking === true ? { ...change, summary: change.summary.filter((l) => l.topic !== 'breaking' && l.topic !== 'version') } : change;
    return { explanation: cleanLines(renderChange(shown), 120, 8000), told: toldOf(change), ...(breaking ? { breaking: true } : {}) };
  } catch {
    return { told: [], toldUnknown: 'the change could not be compared with the definition before it' };
  }
}

let running = 0;
const waiting: (() => void)[] = [];

/** Waits for a turn, until `endsAt` at most, or until `signal` is aborted. True once the turn has come. */
function turn(endsAt: number, signal?: AbortSignal): Promise<boolean> | boolean {
  if (signal?.aborted === true) return false;
  if (running < MAX_EXPLAINING) {
    running++;
    return true;
  }
  return new Promise<boolean>((resolve) => {
    const go = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
      running++;
      resolve(true);
    };
    const leave = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
      const at = waiting.indexOf(go);
      if (at >= 0) waiting.splice(at, 1);
      resolve(false);
    };
    const timer = setTimeout(leave, Math.max(0, endsAt - Date.now()));
    signal?.addEventListener('abort', leave, { once: true });
    waiting.push(go);
  });
}

function done(): void {
  running--;
  waiting.shift()?.();
}

function unknown(why: string): Explained {
  return { told: [], toldUnknown: why };
}

/** A result as the thread posted it, kept only when it has the shape of one, its texts cut to their bounds. */
function fromThread(m: unknown): Explained | undefined {
  if (m === null || typeof m !== 'object') return undefined;
  const r = m as Record<string, unknown>;
  if (!Array.isArray(r['told'])) return undefined;
  const out: Explained = { told: [] };
  for (const c of (r['told'] as unknown[]).slice(0, 50)) {
    if (c === null || typeof c !== 'object') return undefined;
    const t = c as Record<string, unknown>;
    if (typeof t['text'] !== 'string' || !Array.isArray(t['details'])) return undefined;
    out.told.push({ text: terminalText(t['text'], 600), details: (t['details'] as unknown[]).slice(0, 16).map((d) => cleanIndented(String(d), 400)), permission: t['permission'] === true, widens: t['widens'] === true, outside: t['outside'] === true });
  }
  if (typeof r['explanation'] === 'string') out.explanation = cleanLines(r['explanation'], 121, 8100);
  if (typeof r['toldUnknown'] === 'string') out.toldUnknown = terminalText(r['toldUnknown'], 400);
  if (r['breaking'] === true) out.breaking = true;
  return out;
}

/** Why a thread gave no result: 'closed' when the store that started it was closed. */
type Ended = 'limit' | 'memory' | 'failed' | 'unreadable' | 'closed';

/** Why the work of a change was not worked out when its store was closed. */
const CLOSED_WORDS = 'working out what the change does was stopped because the server is closing';

/**
 * Runs one job in a thread of its own, started from `entry`, with a bound
 * on its memory, and ends the thread at `endsAt` or once `handle` takes a
 * message as the result, whatever the thread is doing then, or at once
 * when `signal` is aborted. Never rejects.
 */
function runWorker<T>(entry: URL, data: unknown, endsAt: number, handle: (m: Record<string, unknown>) => T | undefined, ended: (why: Ended) => T, started?: () => void, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve) => {
    if (signal?.aborted === true) {
      resolve(ended('closed'));
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(entry, {
        workerData: data,
        // The thread's own output is taken and dropped, and it is given no environment of the process.
        stdout: true,
        stderr: true,
        env: {},
        resourceLimits: { maxOldGenerationSizeMb: EXPLAIN_HEAP_MB, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 },
      });
    } catch {
      resolve(ended('failed'));
      return;
    }
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const finish = (r: T): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', close);
      worker.terminate().then(
        () => resolve(r),
        () => resolve(r),
      );
    };
    const timer = setTimeout(() => finish(ended('limit')), Math.max(0, endsAt - Date.now()));
    const close = (): void => finish(ended('closed'));
    signal?.addEventListener('abort', close, { once: true });
    worker.on('online', () => started?.());
    worker.on('message', (m: unknown) => {
      const r = handle(m !== null && typeof m === 'object' ? (m as Record<string, unknown>) : {});
      if (r !== undefined) finish(r);
    });
    worker.on('messageerror', () => finish(ended('unreadable')));
    worker.on('error', (e) => finish(ended((e as { code?: unknown } | null)?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'memory' : 'failed')));
    worker.on('exit', () => finish(ended('failed')));
  });
}

/**
 * Works out what a change does in a thread of its own, started from
 * `entry`, and ends the thread at `timeoutMs`, counted from the call, or
 * when it fails. Never rejects: when no result comes, the result says why in
 * `toldUnknown`. `started` is told once the thread runs. A thread still
 * running when `signal` is aborted is ended at once.
 */
export async function explainInThread(input: ExplainInput, timeoutMs: number, options: { entry?: URL; started?: () => void; signal?: AbortSignal } = {}): Promise<Explained> {
  const endsAt = Date.now() + timeoutMs;
  const limit = `working out what the change does reached its time limit of ${timeoutMs} ms and was stopped`;
  if (!(await turn(endsAt, options.signal))) return unknown(options.signal?.aborted === true ? CLOSED_WORDS : `${limit} while it waited for its turn (at most ${MAX_EXPLAINING} changes are worked out at once)`);
  let checkMs: number | undefined;
  const withCheck = (r: Explained): Explained => (checkMs === undefined ? r : { ...r, checkMs });
  const words: Record<Ended, string> = {
    limit,
    memory: `working out what the change does ran out of memory (it may use ${EXPLAIN_HEAP_MB} MB) and was stopped`,
    failed: 'working out what the change does stopped because something went wrong inside it',
    unreadable: 'working out what the change does gave no result the tools could read',
    closed: CLOSED_WORDS,
  };
  try {
    return await runWorker<Explained>(
      options.entry ?? EXPLAIN_WORKER,
      { job: 'explain', input },
      endsAt,
      (m) => {
        // The thread says when the version before has loaded, then how long the version after took to load and check.
        if (m['kind'] === 'before-loaded') return undefined;
        if (m['kind'] === 'loaded') {
          const ms = m['checkMs'];
          if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) checkMs = Math.ceil(ms);
          return undefined;
        }
        return withCheck((m['kind'] === 'result' ? fromThread(m['result']) : undefined) ?? unknown(words.unreadable));
      },
      (why) => withCheck(unknown(words[why])),
      options.started,
      options.signal,
    );
  } finally {
    done();
  }
}

/** Loads a definition with its sample document, as the host does as it starts it, and gives how long that took in milliseconds. Throws what the load throws. */
export async function checkFiles(input: CheckInput): Promise<number> {
  const at = performance.now();
  await loadSource({ definition: input.definition, sample: input.sample, confined: true, within: input.within, data: input.data });
  return Math.ceil(performance.now() - at);
}

/**
 * How long the checks a start runs take for a definition and its sample
 * document, timed in a thread of its own ended at `timeoutMs`: a number of
 * milliseconds, or undefined when the thread could not say in time. Never
 * rejects. A thread still running when `signal` is aborted is ended at once.
 */
export async function checkInThread(input: CheckInput, timeoutMs: number, entry: URL = EXPLAIN_WORKER, signal?: AbortSignal): Promise<number | undefined> {
  const endsAt = Date.now() + timeoutMs;
  if (!(await turn(endsAt, signal))) return undefined;
  try {
    return await runWorker<number | undefined>(
      entry,
      { job: 'check', input },
      endsAt,
      (m) => {
        const ms = m['checkMs'];
        return m['kind'] === 'checked' && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.ceil(ms) : undefined;
      },
      () => undefined,
      undefined,
      signal,
    );
  } finally {
    done();
  }
}

/** What taking back the last entry of a history gives, as `undoLast` gives it, or why it could not be worked out. */
export type Undone = { ok: true; history: History; document: unknown } | { ok: false; why: 'replay' | Ended };

/**
 * Takes back the last entry of a history with core's `undoLast`, in a thread
 * of its own ended at `timeoutMs`: replaying a history checks the digest of
 * the document after every entry, which takes time that grows with the
 * entries and the size of the document. Never rejects. A thread still
 * running when `signal` is aborted is ended at once.
 */
export async function undoInThread(input: { history: History; current: unknown; base?: unknown }, timeoutMs: number, entry: URL = EXPLAIN_WORKER, signal?: AbortSignal): Promise<Undone> {
  const endsAt = Date.now() + timeoutMs;
  if (!(await turn(endsAt, signal))) return { ok: false, why: signal?.aborted === true ? 'closed' : 'limit' };
  try {
    return await runWorker<Undone>(
      entry,
      { job: 'undo', input },
      endsAt,
      (m) => (m['kind'] === 'undone' && isHistory(m['history']) ? { ok: true, history: m['history'], document: m['document'] } : m['kind'] === 'not-undone' ? { ok: false, why: 'replay' } : { ok: false, why: 'unreadable' }),
      (why) => ({ ok: false, why }),
      undefined,
      signal,
    );
  } finally {
    done();
  }
}

function isHistory(v: unknown): v is History {
  return v !== null && typeof v === 'object' && Array.isArray((v as { entries?: unknown }).entries);
}
