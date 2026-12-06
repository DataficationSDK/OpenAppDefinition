/**
 * A look runs in a thread of its own. The checks of a definition run without
 * pause and can take minutes on a document built to make them slow, so
 * nothing that shares a thread with them can keep a promise about time. The
 * caller's thread only starts the look's thread, gathers what it reports,
 * and ends it at the time limit, whatever it is doing then. The thread has a
 * bound on its memory, and at most `MAX_RUNNING` looks run at once in a
 * process, with at most `MAX_WAITING` more waiting their turn.
 */
import { Worker } from 'node:worker_threads';
import { clean } from './look-clean.ts';
import { startWords, timeUpWords } from './look-run.ts';
import type { LookProgress } from './look-run.ts';
import type { LookResult, LookScreen } from './look.ts';

/** Looks that run at once in a process, at most. */
export const MAX_RUNNING = 4;
/** Looks that wait for their turn, at most; a further one is refused. */
export const MAX_WAITING = 16;
/** Heap of a look's thread, in megabytes. */
export const LOOK_HEAP_MB = 512;

/** The entry of the thread a look runs in. */
export const LOOK_WORKER = new URL('./look-worker.ts', import.meta.url);

/** What a look's thread posts. */
export type ThreadMessage =
  | { kind: 'progress'; progress: LookProgress }
  | { kind: 'result'; result: LookResult }
  /** The thread is ready to open the app, `started` milliseconds after the look was asked for. */
  | { kind: 'ready'; started: number };

export interface ThreadLook {
  /** What the thread is given: the source, the options, the moment it must end by and the moment the look was asked for. */
  data: { source: unknown; options: unknown; endsAt: number; startedAt?: number };
  /** The time limit the caller asked for, for the words of a note. */
  timeoutMs: number;
  /** When the look was asked for, on `Date.now()`: waiting for a turn counts against its time. */
  startedAt: number;
  /** Notes the caller has already written. */
  notes: string[];
  /** Which screens the result prints whole, for the words of a note: `all` when not given. */
  show?: 'all' | 'last';
}

let running = 0;
const waiting: (() => void)[] = [];

function emptyResult(notes: string[]): LookResult {
  return { ok: false, asked: [], sections: [], screens: [], notes: [...notes] };
}

function failed(notes: string[], failure: string): LookResult {
  return { ...emptyResult(notes), failure };
}

function timedOut(look: ThreadLook, last: LookProgress | undefined, screens: LookScreen[], waited: boolean, started?: number): LookResult {
  const r = emptyResult(look.notes);
  if (last !== undefined) {
    for (const n of last.notes) if (!r.notes.includes(n)) r.notes.push(n);
    r.asked = last.asked;
    r.sections = last.sections;
    if (last.app !== undefined) r.app = last.app;
    if (last.person !== undefined) r.person = last.person;
    if (last.keeps !== undefined) r.keeps = last.keeps;
    if (last.keepsBeyond !== undefined) r.keepsBeyond = last.keepsBeyond;
    if (last.warnings !== undefined) r.warnings = last.warnings;
    if (last.actsNotTried !== undefined) r.actsNotTried = last.actsNotTried;
    if (last.checks !== undefined) r.checks = last.checks;
    if (last.clock !== undefined) r.clock = last.clock;
    if (last.language !== undefined) r.language = last.language;
  }
  if (screens.length > 0) {
    r.ok = true;
    r.screens = screens;
    // The thread posts a screen as soon as it is read, and goes on to the next act at once: an act after the last screen was under way.
    const w = last?.walk;
    const walk = w === undefined ? undefined : { ...w, started: w.done < w.todo ? w.done + 1 : w.done };
    r.notes.push(timeUpWords({ timeoutMs: look.timeoutMs, ended: 'was stopped', screens: screens.length, show: look.show ?? 'all', ...(walk === undefined ? {} : { walk }) }));
  } else {
    const start = waited ? '' : startWords(started);
    r.failure = `The app did not open within the time limit of ${look.timeoutMs} ms${start}.`;
    r.notes.push(
      waited
        ? `the look reached its time limit of ${look.timeoutMs} ms while it waited for its turn (at most ${MAX_RUNNING} looks run at once)`
        : `the look reached its time limit of ${look.timeoutMs} ms and stopped before the app had opened${start}`,
    );
  }
  return r;
}

/** Waits for a turn to run, until `endsAt` at most. True once the turn has come. */
function turn(endsAt: number): Promise<boolean> | boolean {
  if (running < MAX_RUNNING) {
    running++;
    return true;
  }
  return new Promise<boolean>((resolve) => {
    const go = (): void => {
      clearTimeout(timer);
      running++;
      resolve(true);
    };
    const timer = setTimeout(() => {
      const at = waiting.indexOf(go);
      if (at >= 0) waiting.splice(at, 1);
      resolve(false);
    }, Math.max(0, endsAt - Date.now()));
    waiting.push(go);
  });
}

function done(): void {
  running--;
  waiting.shift()?.();
}

/** Why the thread ended, in plain words. */
function deathWords(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'ERR_WORKER_OUT_OF_MEMORY') return `The look ran out of memory (a look may use ${LOOK_HEAP_MB} MB) and was stopped.`;
  const message = e instanceof Error ? e.message : String(e);
  // The words are the look's own, but they are cut short and kept free of paths of the machine.
  return `The look stopped because something went wrong inside it: ${clean(message.replace(/(?:[A-Za-z]:)?[\\/][^\s'"]*/g, (p) => p.split(/[\\/]/).pop() ?? ''), 300)}`;
}

/**
 * Runs one look in a thread of its own, started from `entry`, and gives its
 * result, or what it had read when its time ran out, or why it could not.
 * Never rejects.
 */
export async function lookInThread(look: ThreadLook, entry: URL = LOOK_WORKER): Promise<LookResult> {
  const endsAt = look.startedAt + look.timeoutMs;
  if (running >= MAX_RUNNING && waiting.length >= MAX_WAITING) {
    return failed(look.notes, `Too many looks are running at once (${MAX_RUNNING} run and ${MAX_WAITING} wait their turn); try again in a moment.`);
  }
  const waitedForTurn = running >= MAX_RUNNING;
  if (!(await turn(endsAt))) return timedOut(look, undefined, [], true);
  try {
    if (Date.now() >= endsAt) return timedOut(look, undefined, [], waitedForTurn);
    return await runThread(look, entry, endsAt);
  } finally {
    done();
  }
}

function runThread(look: ThreadLook, entry: URL, endsAt: number): Promise<LookResult> {
  return new Promise<LookResult>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(entry, {
        workerData: look.data,
        // The thread's own output is taken and dropped, and it is given no environment of the process.
        stdout: true,
        stderr: true,
        env: {},
        resourceLimits: { maxOldGenerationSizeMb: LOOK_HEAP_MB, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 },
      });
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      resolve(failed(look.notes, name === 'DataCloneError' || name === 'RangeError' ? 'The look could not start: the source and the options must be plain data, not nested without end.' : deathWords(e)));
      return;
    }
    worker.stdout.resume();
    worker.stderr.resume();
    let last: LookProgress | undefined;
    let started: number | undefined;
    const screens: LookScreen[] = [];
    let settled = false;
    const finish = (r: LookResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Whatever the thread is doing, it is ended before the look returns.
      worker.terminate().then(
        () => resolve(r),
        () => resolve(r),
      );
    };
    const timer = setTimeout(() => finish(timedOut(look, last, screens, false, started)), Math.max(0, endsAt - Date.now()));
    worker.on('message', (m: ThreadMessage) => {
      if (m === null || typeof m !== 'object') return;
      if (m.kind === 'ready') {
        if (typeof m.started === 'number') started = m.started;
      } else if (m.kind === 'progress') {
        last = m.progress;
        // A screen that is no longer the last is held in its short form only, when the look prints only the last whole.
        if (m.progress.previous !== undefined && screens.length > 0) screens[screens.length - 1] = m.progress.previous;
        screens.push(m.progress.screen);
      } else if (m.kind === 'result') {
        const r = m.result;
        for (const n of [...look.notes].reverse()) if (!r.notes.includes(n)) r.notes.unshift(n);
        finish(r);
      }
    });
    worker.on('messageerror', (e) => finish(failed(look.notes, deathWords(e))));
    worker.on('error', (e) => finish(failed(look.notes, deathWords(e))));
    worker.on('exit', (code) => finish(failed(look.notes, `The look ended before it gave a result (its thread stopped with code ${code}).`)));
  });
}
