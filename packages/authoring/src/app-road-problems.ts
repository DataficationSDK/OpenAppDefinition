/**
 * What could not be evaluated in a draft's app while it ran in the chat, as
 * the road saw it: each screen the app sends the chat's page carries the
 * presenter's diagnostics (in the presenter's own words, which name no value
 * of the app's state), and each `view.expression` among them (a prop, a
 * `when` or a view title that could not be evaluated, and why) is counted
 * here once per distinct problem: where, why, on how many of the screens
 * sent since it was first seen, and when first and last.
 *
 * The page's calls and the model's may be answered by two processes on the
 * same drafts folder, so what is counted is kept in a small file of the
 * drafts folder (`problemsFile`), written by the process whose road sees the
 * screens: at once when a problem is first seen, then at most once a
 * `FLUSH_MS`. The next result of a tool about the draft, in whichever
 * process answers it, ends with a line for each problem it was not told yet
 * (`takeProblems`), and what was told is kept in another file
 * (`toldFile`), written under a lock of its own, so that a problem is told
 * once while it lasts. A problem belongs to one start of the app
 * (`AppStart`): when the start began, as the record of the run says, and
 * the host's number for the start that serves since. A new version or the
 * same version started again in place keeps the moment and takes a new
 * number; a start that is not in place, in this process or in a process
 * started later, takes a new moment, though the host numbers it 1 again;
 * two processes whose roads see the same draft read the same record, so a
 * problem told by one is not told again by the other. A problem that is
 * still there after a new start is told again.
 *
 * Writing never fails a call and never makes one wait: every error is
 * dropped. A file that is not of the shape written here is read as none.
 */
import { join } from 'node:path';
import { readBounded, writeAtomic } from './drafts-files.ts';
import { takeLock } from './drafts-lock.ts';

/** Distinct problems kept for one draft, at most; one more is counted, not kept. */
export const MAX_PROBLEMS_KEPT = 20;
/** Problems told in one result, at most; the rest are told in the results after. */
export const MAX_TOLD_AT_ONCE = 5;
/** How often the counts of a draft's problems are written, at most, in milliseconds. */
export const FLUSH_MS = 1000;
/** Drafts whose problems a process keeps in memory, at most, the one used least recently forgotten first. */
export const MAX_KEPT_DRAFTS = 256;
/** The largest file of problems or of what was told that is read, in bytes. */
const MAX_FILE_BYTES = 64 * 1024;
/** Problems remembered as told, at most: the newest. */
const MAX_TOLD = 200;
/** The longest message and pointer kept, in characters. */
const MAX_MESSAGE = 400;
const MAX_POINTER = 300;
/** The codes of the problems counted. */
const COUNTED: ReadonlySet<string> = new Set(['view.expression']);
const FORMAT = 'oad-chat-problems';
const TOLD_FORMAT = 'oad-chat-problems-told';

/** The file of the drafts folder that holds what the road counted of a draft's problems; no draft name starts with a dot. */
export function problemsFile(folder: string, name: string): string {
  return join(folder, `.${name}.chat-problems.json`);
}

/** The file that holds which of those problems a result told. */
export function toldFile(folder: string, name: string): string {
  return join(folder, `.${name}.chat-told.json`);
}

function toldLock(folder: string, name: string): string {
  return join(folder, `.${name}.chat-told.lock`);
}

/**
 * One start of a draft's app, as the road found it: when it was started
 * (not in place), the host's number of the start that serves since, which
 * rises with each start in place, and the version that runs. Neither the
 * chat's address nor its mark: nothing of it is secret.
 */
export interface AppStart {
  started: string;
  run: number;
  version: string;
}

/** One problem seen while the app ran in the chat. */
export interface RunningProblem extends AppStart {
  code: string;
  /** The pointer of the node (or view) in the definition, as the presenter gives it; empty when it gave none. */
  pointer: string;
  /** The presenter's words, which say what failed and why. */
  message: string;
  /** Screens sent that had it. */
  count: number;
  /** Screens sent since it was first seen, that one included. */
  of: number;
  /** When it was first and last seen, in ms since the epoch. */
  first: number;
  last: number;
}

interface Kept extends AppStart {
  code: string;
  pointer: string;
  message: string;
  count: number;
  /** Screens the draft had sent before this one was first seen. */
  before: number;
  first: number;
  last: number;
}

interface DraftProblems {
  trees: number;
  byKey: Map<string, Kept>;
  /** Problems seen beyond `MAX_PROBLEMS_KEPT`, not kept. */
  beyond: number;
  /** When the counts were last written, and the write that waits. */
  written: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

function keyOf(p: { started: string; run: number; code: string; pointer: string; message: string }): string {
  return `${p.started}\u0000${p.run}\u0000${p.code}\u0000${p.pointer}\u0000${p.message}`;
}

/** The longest moment and version a start keeps, in characters. */
const MAX_STARTED = 40;
const MAX_VERSION = 64;

/** The diagnostics of a screen as the road takes it: the surface's own list, read from the end of its text. */
export function surfaceDiagnostics(tree: string): unknown[] {
  const at = tree.lastIndexOf('"diagnostics":[');
  if (at < 0) return [];
  const from = at + '"diagnostics":'.length;
  let depth = 0;
  let inString = false;
  for (let i = from; i < tree.length; i++) {
    const c = tree.charCodeAt(i);
    if (inString) {
      if (c === 92) i++;
      else if (c === 34) inString = false;
      continue;
    }
    if (c === 34) inString = true;
    else if (c === 91 || c === 123) depth++;
    else if (c === 93 || c === 125) {
      depth--;
      if (depth === 0) {
        try {
          const list = JSON.parse(tree.slice(from, i + 1)) as unknown;
          return Array.isArray(list) ? list : [];
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

function text(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length <= max ? v : undefined;
}

function count(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** What the road of this process counts of the drafts that run in the chat, written to the drafts folder for any process to tell. */
export class RunningProblems {
  private readonly drafts = new Map<string, DraftProblems>();
  private readonly folder: string;
  private readonly now: () => number;

  constructor(folder: string, now: () => number = Date.now) {
    this.folder = folder;
    this.now = now;
  }

  private of(name: string): DraftProblems {
    let d = this.drafts.get(name);
    if (d !== undefined) this.drafts.delete(name);
    d ??= { trees: 0, byKey: new Map(), beyond: 0, written: 0, timer: undefined };
    this.drafts.set(name, d);
    while (this.drafts.size > MAX_KEPT_DRAFTS) {
      const oldest = this.drafts.keys().next().value!;
      const gone = this.drafts.get(oldest);
      if (gone?.timer !== undefined) clearTimeout(gone.timer);
      this.drafts.delete(oldest);
    }
    return d;
  }

  /** Counts one screen the app sent the chat in its start `start`, whole as text: each problem on it is counted once. */
  seen(name: string, start: AppStart, tree: string): void {
    const { started, run, version } = start;
    if (typeof started !== 'string' || started.length > MAX_STARTED || typeof version !== 'string' || version.length > MAX_VERSION || count(run) === undefined) return;
    const d = this.of(name);
    d.trees++;
    const at = this.now();
    const counted = new Set<string>();
    let fresh = false;
    for (const x of surfaceDiagnostics(tree)) {
      if (!isObject(x)) continue;
      const code = text(x['code'], 64);
      const message = text(x['message'], MAX_MESSAGE);
      if (code === undefined || !COUNTED.has(code) || message === undefined) continue;
      const pointer = text(x['pointer'], MAX_POINTER) ?? '';
      const key = keyOf({ started, run, code, pointer, message });
      if (counted.has(key)) continue;
      counted.add(key);
      const p = d.byKey.get(key);
      if (p !== undefined) {
        p.count++;
        p.last = at;
        continue;
      }
      if (d.byKey.size >= MAX_PROBLEMS_KEPT) {
        // The problems of an earlier start make room first.
        const older = [...d.byKey.entries()].find(([, k]) => k.run !== run || k.started !== started);
        if (older === undefined) {
          d.beyond++;
          continue;
        }
        d.byKey.delete(older[0]);
      }
      d.byKey.set(key, { started, run, version, code, pointer, message, count: 1, before: d.trees - 1, first: at, last: at });
      fresh = true;
    }
    // A screen without problems is counted among the screens sent, and written with the next one that has some.
    if (counted.size > 0) this.schedule(name, d, fresh);
  }

  /** Writes the counts of `name` now when a problem is new, else at most once a `FLUSH_MS`. */
  private schedule(name: string, d: DraftProblems, now: boolean): void {
    if (d.timer !== undefined) {
      if (!now) return;
      clearTimeout(d.timer);
    }
    const wait = now ? 0 : Math.max(0, d.written + FLUSH_MS - this.now());
    d.timer = setTimeout(() => {
      d.timer = undefined;
      d.written = this.now();
      void this.write(name, d);
    }, wait);
    d.timer.unref?.();
  }

  private async write(name: string, d: DraftProblems): Promise<void> {
    const problems = [...d.byKey.values()].map((p) => ({ started: p.started, run: p.run, version: p.version, code: p.code, pointer: p.pointer, message: p.message, count: p.count, of: d.trees - p.before, first: p.first, last: p.last }));
    try {
      await writeAtomic(problemsFile(this.folder, name), `${JSON.stringify({ format: FORMAT, version: 2, beyond: d.beyond, problems })}\n`);
    } catch {
      // Counting is a help to the model: a count that cannot be written is given with the next one.
    }
  }

  /** Writes every count that waits now, and stops waiting. */
  async close(): Promise<void> {
    const waiting: Promise<void>[] = [];
    for (const [name, d] of this.drafts) {
      if (d.timer === undefined) continue;
      clearTimeout(d.timer);
      d.timer = undefined;
      waiting.push(this.write(name, d));
    }
    await Promise.all(waiting);
  }
}

/** The problems of a draft as its file holds them, or none. */
async function readProblems(folder: string, name: string): Promise<{ problems: RunningProblem[]; beyond: number }> {
  let v: unknown;
  try {
    const t = await readBounded(problemsFile(folder, name), MAX_FILE_BYTES, 'The problems of the app in the chat');
    if (t === undefined) return { problems: [], beyond: 0 };
    v = JSON.parse(t);
  } catch {
    return { problems: [], beyond: 0 };
  }
  if (!isObject(v) || v['format'] !== FORMAT || v['version'] !== 2 || !Array.isArray(v['problems'])) return { problems: [], beyond: 0 };
  const problems: RunningProblem[] = [];
  for (const x of v['problems'].slice(0, MAX_PROBLEMS_KEPT)) {
    if (!isObject(x)) continue;
    const code = text(x['code'], 64);
    const message = text(x['message'], MAX_MESSAGE);
    const pointer = text(x['pointer'], MAX_POINTER);
    const started = text(x['started'], MAX_STARTED);
    const version = text(x['version'], MAX_VERSION);
    const run = count(x['run']);
    const n = count(x['count']);
    const of = count(x['of']);
    const first = count(x['first']);
    const last = count(x['last']);
    if (code === undefined || !COUNTED.has(code) || message === undefined || pointer === undefined) continue;
    if (started === undefined || version === undefined || run === undefined || n === undefined || of === undefined || first === undefined || last === undefined) continue;
    problems.push({ started, run, version, code, pointer, message, count: n, of: Math.max(of, n), first, last });
  }
  return { problems, beyond: count(v['beyond']) ?? 0 };
}

async function readTold(folder: string, name: string): Promise<string[]> {
  try {
    const t = await readBounded(toldFile(folder, name), MAX_FILE_BYTES * 4, 'What was told of the problems of the app in the chat');
    if (t === undefined) return [];
    const v = JSON.parse(t) as unknown;
    if (!isObject(v) || v['format'] !== TOLD_FORMAT || v['version'] !== 1 || !Array.isArray(v['keys'])) return [];
    return v['keys'].filter((k): k is string => typeof k === 'string' && k.length <= 1024).slice(-MAX_TOLD);
  } catch {
    return [];
  }
}

/**
 * The problems of `name` the model was not told yet, the earliest first, at
 * most `max`, each recorded as told (the rest wait for the next result);
 * and how many more were seen than were kept, when that was not told. When
 * the record of what was told cannot be written (its lock is held too long),
 * nothing is told this time, so that nothing is told twice.
 */
export async function takeProblems(folder: string, name: string, max = MAX_TOLD_AT_ONCE): Promise<{ problems: RunningProblem[]; beyond: number }> {
  const read = await readProblems(folder, name);
  if (read.problems.length === 0 && read.beyond === 0) return { problems: [], beyond: 0 };
  const lock = await takeLock(toldLock(folder, name));
  if (!lock.ok) return { problems: [], beyond: 0 };
  try {
    const told = await readTold(folder, name);
    const seen = new Set(told);
    const beyondKey = `beyond\u0000${read.beyond}`;
    const problems = read.problems.filter((p) => !seen.has(keyOf(p))).sort((a, b) => a.first - b.first).slice(0, max);
    const beyond = read.beyond > 0 && !seen.has(beyondKey) ? read.beyond : 0;
    if (problems.length === 0 && beyond === 0) return { problems: [], beyond: 0 };
    const keys = [...told, ...problems.map(keyOf), ...(beyond > 0 ? [beyondKey] : [])].slice(-MAX_TOLD);
    await writeAtomic(toldFile(folder, name), `${JSON.stringify({ format: TOLD_FORMAT, version: 1, keys })}\n`);
    return { problems, beyond };
  } catch {
    return { problems: [], beyond: 0 };
  } finally {
    await lock.release();
  }
}

/** The label a node of the definition shows, where it has one in plain words, at the pointer the presenter gave. */
function labelAt(definition: unknown, pointer: string): string | undefined {
  let at = definition;
  if (!pointer.startsWith('/')) return undefined;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(at)) at = at[Number(key)];
    else if (isObject(at) && Object.hasOwn(at, key)) at = at[key];
    else return undefined;
  }
  const props = isObject(at) && isObject(at['props']) ? at['props'] : undefined;
  const label = props?.['label'];
  return typeof label === 'string' && !label.startsWith('=') ? label : undefined;
}

function moment(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * The line that tells one problem of the app as it ran in the chat: the
 * version it ran, what failed and why (the presenter's words), where (the
 * pointer, and the label of the part in the draft's definition as it is now,
 * where the pointer leads to one with a label), on how many of the screens
 * sent, and from when to when. When the draft is at another version now
 * (`version`), the line says so in place of asking for a fix. `clean` makes
 * a text fit for the line, cut to a length.
 */
export function runningProblemLine(p: RunningProblem, definition: unknown, version: string | undefined, clean: (text: string, max: number) => string): string {
  const label = p.pointer === '' ? undefined : labelAt(definition, p.pointer);
  const where = p.pointer === '' ? 'the app' : `${label === undefined ? 'the part' : JSON.stringify(clean(label, 80))} at ${clean(p.pointer, 300)}`;
  const screens = p.count === p.of ? `on ${p.count === 1 ? 'the one screen' : `all ${p.count} screens`} the app sent the chat` : `on ${p.count} of the ${p.of} screens the app sent the chat`;
  const when = p.first === p.last ? `at ${moment(p.first)}` : `from ${moment(p.first)} to ${moment(p.last)}`;
  const ran = clean(p.version, MAX_VERSION);
  const now = version === undefined || version === p.version ? undefined : clean(version, MAX_VERSION);
  const ending =
    now === undefined
      ? 'Fix it with change_app; this problem is not told again while it lasts.'
      : `The app has changed since: it is at version ${now} now, which may not have this problem; it is told again if version ${now} shows it too while it runs in the chat.`;
  return `While version ${ran} of the app ran in the chat, ${where} had this problem ${screens} ${when}: ${clean(p.code, 64)}: ${clean(p.message, 400)}. ${ending}`;
}
