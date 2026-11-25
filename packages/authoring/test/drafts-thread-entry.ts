/**
 * A stand-in for the thread where a draft's work runs, for the tests of what
 * the store and the server do when that thread does not finish in time. What
 * it does is named by the description of the definition it is given:
 *
 *     STALLS_WORKED_OUT  working out the change says the version before has loaded, then never says more;
 *                        timing the checks of that version runs as the tools' own thread does
 *     STALLS_TIMED       both working it out and timing its checks never say how long the checks took
 *     STALLS_TAKEN_BACK  taking back a change of the app at that definition never finishes
 *     REPORTS_SAMPLE     working it out or timing its checks runs as the tools' own thread does, but says they
 *                        took 7777 ms when a sample document is given and 1111 ms when none is
 *     STALLS_HELD        timing its checks waits until a file named "released" is in the app's folder, then runs as
 *                        the tools' own thread does
 *     SLOW_WHEN_COLD     working it out or timing its checks says they took 7777 ms in the first job the thread
 *                        runs, and runs as the tools' own thread does in any later job
 *     SLOW_EVERY_TIME    working it out or timing its checks says they took 7000 ms plus the number of jobs the
 *                        thread has run, this one included
 *
 * Any other job runs as the tools' own thread runs it. Four jobs of its own
 * are for the tests of the threads themselves:
 *
 *     count     says how many times this module was loaded in this thread, and how many jobs the thread ran
 *     hold      never answers
 *     describe  says the description of the definition file it is given
 *     late      says "late" as its answer, then posts that answer again, under its own number, as the next
 *               job begins
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runJob, serve } from '../src/drafts-explain-worker.ts';
import type { Post } from '../src/drafts-explain-worker.ts';

export const STALLS_WORKED_OUT = 'Stalls when a change to it is worked out.';
export const STALLS_TIMED = 'Stalls when its checks are timed.';
export const STALLS_TAKEN_BACK = 'Stalls when a change of it is taken back.';
export const REPORTS_SAMPLE = 'Says whether its checks were given a sample.';
export const STALLS_HELD = 'Waits to be released when its checks are timed.';
export const SLOW_WHEN_COLD = 'Is slow only in the first job of a thread.';
export const SLOW_EVERY_TIME = 'Is slow in every job of a thread.';
/** The file that releases the timing of an app described as STALLS_HELD, in its folder. */
export const RELEASED_FILE = 'released';

function descriptionOf(value: unknown): unknown {
  return (value as { meta?: { description?: unknown } } | null)?.meta?.description;
}

function describedIn(path: unknown): unknown {
  try {
    return descriptionOf(JSON.parse(readFileSync(String(path), 'utf8')));
  } catch {
    return undefined;
  }
}

const shared = globalThis as { standInLoads?: number };
shared.standInLoads = (shared.standInLoads ?? 0) + 1;
let ran = 0;
let stale: (() => void) | undefined;
const never = (): Promise<void> => new Promise<void>(() => {});

async function standIn(job: unknown, data: unknown, post: Post): Promise<void> {
  stale?.();
  stale = undefined;
  ran++;
  const input = (data ?? {}) as Record<string, unknown>;
  if (job === 'count') return post({ kind: 'counted', loads: shared.standInLoads, ran });
  if (job === 'hold') return never();
  if (job === 'describe') return post({ kind: 'described', description: describedIn(input['definition']) });
  if (job === 'late') {
    post({ kind: 'described', description: 'late' });
    stale = () => post({ kind: 'described', description: 'late' });
    return;
  }
  if (job === 'explain' && [STALLS_WORKED_OUT, STALLS_TIMED].includes(describedIn(input['after']) as string)) {
    post({ kind: 'before-loaded' });
    return never();
  }
  if (job === 'check' && describedIn(input['definition']) === STALLS_TIMED) return never();
  if (job === 'check' && describedIn(input['definition']) === STALLS_HELD) {
    const released = join(dirname(String(input['definition'])), RELEASED_FILE);
    while (!existsSync(released)) await new Promise((r) => setTimeout(r, 20));
  }
  if (job === 'undo' && descriptionOf(input['current']) === STALLS_TAKEN_BACK) return never();
  const reports = (job === 'explain' && describedIn(input['after']) === REPORTS_SAMPLE) || (job === 'check' && describedIn(input['definition']) === REPORTS_SAMPLE);
  const described = job === 'explain' ? describedIn(input['after']) : job === 'check' ? describedIn(input['definition']) : undefined;
  const slow = described === SLOW_EVERY_TIME ? 7000 + ran : described === SLOW_WHEN_COLD && ran === 1 ? 7777 : undefined;
  if (slow !== undefined) return runJob(job, data, (m) => post(m['kind'] === 'loaded' || m['kind'] === 'checked' ? { ...m, checkMs: slow } : m));
  if (reports) {
    const ms = typeof (job === 'explain' ? input['afterSample'] : input['sample']) === 'string' ? 7777 : 1111;
    return runJob(job, data, (m) => post(m['kind'] === 'loaded' || m['kind'] === 'checked' ? { ...m, checkMs: ms } : m));
  }
  return runJob(job, data, post);
}

serve(standIn);
