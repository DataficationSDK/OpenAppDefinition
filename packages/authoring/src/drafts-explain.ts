/**
 * What a change of a draft does, in plain words, and what of it the person
 * must be told. Working it out loads both versions of the definition (which
 * checks them) and compares them, and the comparison takes time that grows
 * faster than the definition, so it runs in a thread of the pool in
 * `drafts-threads.ts`, with a bound on its memory, ended at a time limit
 * whatever it is doing then. So do taking back the last entry of a history,
 * whose replay checks the digest of the document after every entry, and
 * timing the checks a start runs. The caller's thread only hands the job to
 * a thread and reads its result.
 */
import { createHash } from 'node:crypto';
import { digest } from '@openappdefinition/core';
import type { History } from '@openappdefinition/core';
import { HostError, loadSource } from '@openappdefinition/host';
import { modelText } from './look-clean-text.ts';
import { explainChange, renderChange, renderText } from '@openappdefinition/inspect';
import type { Change, ChangeExplanation, Line } from '@openappdefinition/inspect';
import { readBounded } from './drafts-files.ts';
import { includedKey } from './drafts-carried.ts';
import { MAX_THREADS, ThreadPool } from './drafts-threads.ts';
import type { Ended, FollowUp, WaitBudget } from './drafts-threads.ts';
import { LOOK_HEAP_MB } from './look-thread.ts';
import { DEFAULT_DEFINITION_BYTES, sizeBounds } from './sizes.ts';

/** A change the person must be told about: it widens what the app may do, or adds or alters what it does outside itself. */
export interface ToldChange {
  text: string;
  details: string[];
  /** It concerns a permission, which the person allows or declines in the app's page. */
  permission: boolean;
  widens: boolean;
  outside: boolean;
  /** Nobody is asked for it: a request the explanation says so of (a code module, a request given by use), or a code module itself. */
  unasked?: boolean;
}

/** What a change does, as the tools tell it. */
export interface Explained {
  /** The change in plain words, as `renderChange` gives it, cleaned. */
  explanation?: string;
  told: ToldChange[];
  /** Why what the change widens could not be worked out; the person must then be told to look the app over. */
  toldUnknown?: string;
  /**
   * How long loading the version after the change took in the thread, with
   * the files it loaded: its checks and the check of its sample document
   * against it, which the host runs again as it starts it. Not a time when
   * the thread was ended before it could say, or never ran.
   */
  timed?: Timed;
  /** The work got no thread in time, since the threads were busy with other work: nothing of it was worked out. */
  busy?: true;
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
  /** The definitions the version before includes, as the drafts folder holds them now; none when it includes none. */
  beforeIncluded?: unknown[];
  /** The definitions the version after includes, and the key of those parts (see `appDigest`). */
  afterIncluded?: unknown[];
  afterParts?: string;
  /** The largest definition, in bytes as compact JSON; the largest definition file and sample document read follow from it. Default `DEFAULT_DEFINITION_BYTES`. */
  maxDefinitionBytes?: number;
  /** The most apps an app includes in all (the setting `maxIncluded`), as the loader takes it. Default `DEFAULT_MAX_INCLUDED`. */
  maxIncluded?: number;
}

/** What the thread that times a check is given: a definition file, its sample document or false, the folder every read must lie in, and the data folder. */
export interface CheckInput {
  definition: string;
  sample: string | false;
  within: string;
  data: string;
  /** The definitions it includes, and the key of those parts (see `appDigest`); none when it includes none. */
  included?: unknown[];
  parts?: string;
  /** The largest definition, in bytes as compact JSON; the largest definition file and sample document read follow from it. Default `DEFAULT_DEFINITION_BYTES`. */
  maxDefinitionBytes?: number;
  /** The most apps an app includes in all (the setting `maxIncluded`), as the loader takes it. Default `DEFAULT_MAX_INCLUDED`. */
  maxIncluded?: number;
}

/** Heap of the thread that works out a change, in megabytes: as much as a look's. */
export const EXPLAIN_HEAP_MB = LOOK_HEAP_MB;
/** Threads that time checks, work out changes or take them back at once in a process, at most; a further job waits its turn, which does not count against its time. */
export const MAX_EXPLAINING = MAX_THREADS;
/** The entry of the thread a change is worked out in. */
export const EXPLAIN_WORKER = new URL('./drafts-explain-worker.ts', import.meta.url);
/** The threads of this process for the work on drafts, kept warm between jobs. */
export const threads = new ThreadPool({ heapMb: EXPLAIN_HEAP_MB });

/**
 * The processor time this thread has used, in milliseconds. A check is
 * timed by it, not by the clock on the wall: what a check costs is the work
 * it does, and a computer busy with other work only makes the wall clock
 * run on while the thread waits for its turn.
 */
export function threadMs(): number {
  const used = process.threadCpuUsage();
  return (used.user + used.system) / 1000;
}

/**
 * What a timing of the checks a start runs gave: how long they took, in
 * milliseconds, with the key of the files it loaded (see `timeKey`);
 * 'not-in-time' when the thread was ended before it said, or failed;
 * 'busy' when it got no thread in time; 'closed' when its store closed;
 * 'changed' when the files it was given changed while it loaded them.
 */
export type Timed = { ms: number; key: string } | 'not-in-time' | 'busy' | 'closed' | 'changed';

/**
 * The key a time of a start's checks is kept under: the digest of the
 * definition and the digest of the sample document's text, or that there is
 * none. Two loads with the same key read the same definition and the same
 * sample document.
 */
export function timeKey(definitionDigest: string, sampleText: string | undefined): string {
  return `${definitionDigest} ${sampleText === undefined ? 'no-sample' : `sha256-${createHash('sha256').update(sampleText, 'utf8').digest('base64url')}`}`;
}

/** The definition's digest and the key of a definition file and sample document as they are read now; undefined when either cannot be read as one. */
/** The largest definition file and sample document read for a limit of a definition. */
function fileBound(maxDefinitionBytes: number | undefined): number {
  return sizeBounds(maxDefinitionBytes ?? DEFAULT_DEFINITION_BYTES).definitionFileBytes;
}

async function filesKey(definition: string, sample: string | false, parts: string | undefined, maxBytes: number): Promise<{ digest: string; included: string; sample: unknown; key: string } | undefined> {
  try {
    const text = await readBounded(definition, maxBytes, 'definition');
    if (text === undefined) return undefined;
    const sampleText = sample === false ? undefined : await readBounded(sample, maxBytes, 'sample');
    if (sample !== false && sampleText === undefined) return undefined;
    const value = JSON.parse(text) as unknown;
    const d = await digest(value);
    // The digest leaves the copies the file carries out; the key of its parts names them, so a file that carries copies is only read as one with parts.
    const included = includedKey(value);
    if (included !== '' && (parts === undefined || parts === '')) return undefined;
    // The key of an app with parts names them too, so that a time is kept for the parts it was taken with.
    return { digest: d, included, sample: sampleText === undefined ? undefined : JSON.parse(sampleText), key: timeKey(parts === undefined || parts === '' ? d : `${d}+${parts}`, sampleText) };
  } catch {
    return undefined;
  }
}

/** Whether a load read the files as `read` found them: the same definition, and the same sample document or none. */
async function loadedAsRead(read: { digest: string; included: string; sample: unknown }, loaded: { definition: unknown; sample: unknown }): Promise<boolean> {
  try {
    if ((await digest(loaded.definition)) !== read.digest || includedKey(loaded.definition) !== read.included) return false;
    if (read.sample === undefined || loaded.sample === undefined) return read.sample === loaded.sample;
    return (await digest(loaded.sample)) === (await digest(read.sample));
  } catch {
    return false;
  }
}

/** One line cleaned for a terminal, its leading indentation kept. */
export function cleanIndented(line: string, max = 1000): string {
  const indent = /^ {0,40}/.exec(line)![0];
  return `${indent}${modelText(line.slice(indent.length), max)}`;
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
      out.push(`${'  '.repeat(depth)}${modelText(renderText(d.text), 400)}`);
      if (depth < 2 && d.children !== undefined) walk(d.children, depth + 1);
    }
  };
  walk(details, 0);
  return out;
}

/** How the explanation begins its line about a request no host asks anyone for (a code module, a request given by use). */
const NOBODY_ASKED = /^Nobody is asked for it\b/;

function toldOf(change: ChangeExplanation): ToldChange[] {
  return [...change.permissions, ...change.changes]
    .filter((c: Change) => c.widens || c.outside)
    .slice(0, 50)
    .map((c) => ({
      text: modelText(renderText(c.text), 600),
      details: detailLines(c.details),
      permission: c.permission,
      widens: c.widens,
      outside: c.outside,
      // A change to a code module itself is under the same request: nobody is asked for code that runs in the sandbox.
      ...(c.section === 'code' || c.details.some((d) => d.topic === 'answeredBy' && NOBODY_ASKED.test(renderText(d.text))) ? { unasked: true } : {}),
    }));
}

/**
 * The work itself, as the thread runs it: loads both definitions confined
 * to `within`, makes sure each is the one the caller looked at, and compares
 * them. `loaded` is told the processor time the version after took to load, with the
 * key of the files it loaded, or none when they changed meanwhile.
 * `troubled` is told when something failed in a way a check does not fail.
 * Never rejects.
 */
export async function explainFiles(input: ExplainInput, loaded: (checkMs: number, key: string | undefined) => void = () => {}, beforeLoaded: () => void = () => {}, troubled: () => void = () => {}): Promise<Explained> {
  try {
    const bounds = { definitionBytes: input.maxDefinitionBytes ?? DEFAULT_DEFINITION_BYTES };
    const source = (definition: string, sample: string | false, included: unknown[] | undefined) => ({ definition, sample, confined: true, within: input.within, data: input.data, ...(included === undefined || included.length === 0 ? {} : { included }), ...(input.maxIncluded === undefined ? {} : { maxIncluded: input.maxIncluded }) });
    // The version after is loaded and timed even when the version before does not load: the time is what a start costs.
    let was: Awaited<ReturnType<typeof loadSource>> | undefined;
    try {
      was = await loadSource(source(input.before, false, input.beforeIncluded), bounds);
    } catch (e) {
      if (!expected(e)) troubled();
      was = undefined;
    }
    beforeLoaded();
    const read = await filesKey(input.after, input.afterSample ?? false, input.afterParts, fileBound(input.maxDefinitionBytes));
    const at = threadMs();
    let now: Awaited<ReturnType<typeof loadSource>> | undefined;
    try {
      now = await loadSource(source(input.after, input.afterSample ?? false, input.afterIncluded), bounds);
    } catch (e) {
      if (!expected(e)) troubled();
      now = undefined;
    }
    const checkMs = Math.ceil(threadMs() - at);
    const kept = read !== undefined && (now === undefined ? (await filesKey(input.after, input.afterSample ?? false, input.afterParts, fileBound(input.maxDefinitionBytes)))?.key === read.key : await loadedAsRead(read, now));
    loaded(checkMs, kept ? read.key : undefined);
    if (was === undefined || now === undefined) return { told: [], toldUnknown: 'the change could not be compared with the definition before it' };
    if ((await digest(was.definition)) !== input.beforeDigest || (await digest(now.definition)) !== input.afterDigest) {
      return { told: [], toldUnknown: 'the files changed while the change was worked out, so what it widens could not be told' };
    }
    const change = explainChange(was.linked, now.linked);
    const breaking = change.summary.some((l) => l.topic === 'breaking');
    const shown = breaking && input.majorIfBreaking === true ? { ...change, summary: change.summary.filter((l) => l.topic !== 'breaking' && l.topic !== 'version') } : change;
    return { explanation: cleanLines(renderChange(shown), 120, 8000), told: toldOf(change), ...(breaking ? { breaking: true } : {}) };
  } catch {
    troubled();
    return { told: [], toldUnknown: 'the change could not be compared with the definition before it' };
  }
}

/** Whether an error is one a load gives for a definition or a file it refuses: the thread that gave it may be used again. */
function expected(e: unknown): boolean {
  return e instanceof HostError;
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
    out.told.push({ text: modelText(t['text'], 600), details: (t['details'] as unknown[]).slice(0, 16).map((d) => cleanIndented(String(d), 400)), permission: t['permission'] === true, widens: t['widens'] === true, outside: t['outside'] === true, ...(t['unasked'] === true ? { unasked: true } : {}) });
  }
  if (typeof r['explanation'] === 'string') out.explanation = cleanLines(r['explanation'], 121, 8100);
  if (typeof r['toldUnknown'] === 'string') out.toldUnknown = modelText(r['toldUnknown'], 400);
  if (r['breaking'] === true) out.breaking = true;
  return out;
}

/** A time a thread posted: whole milliseconds and the key of what it loaded, or 'changed' when it loaded files that changed meanwhile. */
function timedOf(m: Record<string, unknown>): Timed | undefined {
  const ms = m['checkMs'];
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return undefined;
  const key = m['key'];
  return typeof key === 'string' && key.length <= 200 ? { ms: Math.ceil(ms), key } : 'changed';
}

/** A time from why a thread gave none. */
function untimed(why: Ended): Timed {
  return why === 'busy' ? 'busy' : why === 'closed' ? 'closed' : 'not-in-time';
}

/** Why the work of a change was not worked out when its store was closed. */
const CLOSED_WORDS = 'working out what the change does was stopped because the server is closing';

/** Where a job of a draft runs, and how long it may wait for its thread. */
export interface ThreadOptions {
  /** The entry of the thread; for a test that stands in for it. Default the tools' own. */
  entry?: URL;
  /** Ends the job at once when aborted. */
  signal?: AbortSignal;
  /** How long the job waits for a thread, at most, in milliseconds. Default the pool's. */
  waitMs?: number;
  /** A budget of waiting for a thread the job shares with the other jobs of one call. */
  budget?: WaitBudget;
  /**
   * A time over this, in milliseconds, taken in the first job a thread ran,
   * is taken once more in the same thread, and only that second time is
   * given: a new thread is many times slower at its first job than a warm
   * one. Default none.
   */
  retimeOverMs?: number;
  /** Told once the thread has begun the job. */
  started?: () => void;
}

/** The options of a job for the pool, as far as the job's kind does not decide them. */
function poolOptions(options: ThreadOptions): { waitMs?: number; signal?: AbortSignal; budget?: WaitBudget } {
  return {
    ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.budget === undefined ? {} : { budget: options.budget }),
  };
}

/** Whether a time is one to take again by `retimeOverMs`. */
function overBound(timed: Timed | undefined, options: ThreadOptions): boolean {
  return options.retimeOverMs !== undefined && typeof timed === 'object' && timed.ms > options.retimeOverMs;
}

/** A check job of the files given, as a follow-up whose time is given to `withTime`. */
function retime<T>(input: CheckInput, withTime: (timed: Timed) => T): FollowUp<T> {
  return {
    job: 'check',
    input,
    handle: (m) => {
      const timed = m['kind'] === 'checked' ? timedOf(m) : undefined;
      return { result: withTime(timed ?? 'not-in-time'), clean: timed !== undefined };
    },
    ended: (why) => withTime(untimed(why)),
  };
}

/**
 * Works out what a change does in a thread of the pool, ended at
 * `timeoutMs`, counted from when the thread begins it, or when it fails.
 * Never rejects: when no result comes, the result says why in
 * `toldUnknown`, or that it got no thread in time in `busy`.
 */
export async function explainInThread(input: ExplainInput, timeoutMs: number, options: ThreadOptions = {}): Promise<Explained> {
  let timed: Timed | undefined;
  const withTime = (r: Explained): Explained => (timed === undefined ? r : { ...r, timed });
  const words: Record<Exclude<Ended, 'busy'>, string> = {
    limit: `working out what the change does reached its time limit of ${timeoutMs} ms and was stopped`,
    memory: `working out what the change does ran out of memory (it may use ${EXPLAIN_HEAP_MB} MB) and was stopped`,
    failed: 'working out what the change does stopped because something went wrong inside it',
    unreadable: 'working out what the change does gave no result the tools could read',
    closed: CLOSED_WORDS,
  };
  return threads.run<Explained>({
    entry: options.entry ?? EXPLAIN_WORKER,
    job: 'explain',
    input,
    timeoutMs,
    ...poolOptions(options),
    ...(options.started === undefined ? {} : { started: options.started }),
    // The version after is timed once more when its time from a new thread is over the bound: what was worked out is kept, and the second time is given.
    again: (r) => (overBound(r.timed, options) ? retime({ definition: input.after, sample: input.afterSample ?? false, within: input.within, data: input.data, ...(input.afterIncluded === undefined ? {} : { included: input.afterIncluded }), ...(input.maxIncluded === undefined ? {} : { maxIncluded: input.maxIncluded }), ...(input.afterParts === undefined ? {} : { parts: input.afterParts }) }, (t) => ({ ...r, timed: t })) : undefined),
    handle: (m) => {
      // The thread says when the version before has loaded, then how long the version after took to load and check.
      if (m['kind'] === 'before-loaded') return undefined;
      if (m['kind'] === 'loaded') {
        timed = timedOf(m);
        return undefined;
      }
      const result = m['kind'] === 'result' ? fromThread(m['result']) : undefined;
      return { result: withTime(result ?? unknown(words.unreadable)), clean: result !== undefined };
    },
    ended: (why) => (why === 'busy' ? { told: [], busy: true } : withTime(unknown(words[why]))),
  });
}

/** Loads a definition with its sample document, as the host does as it starts it, and gives the processor time that took in milliseconds, with the key of the files it loaded. */
export async function checkFiles(input: CheckInput): Promise<{ checkMs: number; key: string | undefined; clean: boolean }> {
  const read = await filesKey(input.definition, input.sample, input.parts, fileBound(input.maxDefinitionBytes));
  const at = threadMs();
  let loaded: Awaited<ReturnType<typeof loadSource>> | undefined;
  let clean = true;
  try {
    loaded = await loadSource({ definition: input.definition, sample: input.sample, confined: true, within: input.within, data: input.data, ...(input.included === undefined || input.included.length === 0 ? {} : { included: input.included }), ...(input.maxIncluded === undefined ? {} : { maxIncluded: input.maxIncluded }) }, { definitionBytes: input.maxDefinitionBytes ?? DEFAULT_DEFINITION_BYTES });
  } catch (e) {
    // A load that fails took its time too: the host's start fails the same way, after as long.
    clean = expected(e);
  }
  const checkMs = Math.ceil(threadMs() - at);
  const kept = read !== undefined && (loaded === undefined ? (await filesKey(input.definition, input.sample, input.parts, fileBound(input.maxDefinitionBytes)))?.key === read.key : await loadedAsRead(read, loaded));
  return { checkMs, key: kept ? read.key : undefined, clean };
}

/**
 * How long the checks a start runs take for a definition and its sample
 * document, timed in a thread of the pool ended at `timeoutMs`, counted
 * from when the thread begins it, with the key of the files it loaded.
 * Never rejects.
 */
export function checkInThread(input: CheckInput, timeoutMs: number, options: ThreadOptions = {}): Promise<Timed> {
  return threads.run<Timed>({
    entry: options.entry ?? EXPLAIN_WORKER,
    job: 'check',
    input,
    timeoutMs,
    ...poolOptions(options),
    handle: (m) => {
      const timed = m['kind'] === 'checked' ? timedOf(m) : undefined;
      return { result: timed ?? 'not-in-time', clean: timed !== undefined };
    },
    ended: untimed,
    again: (r) => (overBound(r, options) ? retime(input, (t) => t) : undefined),
  });
}

/** What taking back the last entry of a history gives, as `undoLast` gives it, or why it could not be worked out. */
export type Undone = { ok: true; history: History; document: unknown } | { ok: false; why: 'replay' | Ended };

/**
 * Takes back the last entry of a history with core's `undoLast`, in a thread
 * of the pool ended at `timeoutMs`, counted from when the thread begins it:
 * replaying a history checks the digest of the document after every entry,
 * which takes time that grows with the entries and the size of the
 * document. Never rejects.
 */
export function undoInThread(input: { history: History; current: unknown; base?: unknown }, timeoutMs: number, options: ThreadOptions = {}): Promise<Undone> {
  return threads.run<Undone>({
    entry: options.entry ?? EXPLAIN_WORKER,
    job: 'undo',
    input,
    timeoutMs,
    ...poolOptions(options),
    handle: (m) =>
      m['kind'] === 'undone' && isHistory(m['history'])
        ? { result: { ok: true, history: m['history'], document: m['document'] }, clean: true }
        : m['kind'] === 'not-undone'
          ? { result: { ok: false, why: 'replay' }, clean: true }
          : { result: { ok: false, why: 'unreadable' }, clean: false },
    ended: (why) => ({ ok: false, why }),
  });
}

function isHistory(v: unknown): v is History {
  return v !== null && typeof v === 'object' && Array.isArray((v as { entries?: unknown }).entries);
}
