/**
 * A stand-in for the thread where a draft's work runs, for the tests of what
 * the store and the server do when that thread does not finish in time. What
 * it does is named by the description of the definition it is given:
 *
 *     STALLS_WORKED_OUT  working out the change says the version before has loaded, then never says more;
 *                        timing the checks of that version runs as the tools' own thread does
 *     STALLS_TIMED       both working it out and timing its checks never say how long the checks took
 *     STALLS_TAKEN_BACK  taking back a change of the app at that definition never finishes
 *     REPORTS_SAMPLE     working it out or timing its checks says they took 7777 ms when a sample document is
 *                        given and 1111 ms when none is, and the change is told as one that widens nothing
 *
 * Any other job runs as the tools' own thread runs it.
 */
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

export const STALLS_WORKED_OUT = 'Stalls when a change to it is worked out.';
export const STALLS_TIMED = 'Stalls when its checks are timed.';
export const STALLS_TAKEN_BACK = 'Stalls when a change of it is taken back.';
export const REPORTS_SAMPLE = 'Says whether its checks were given a sample.';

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

const data = (workerData ?? {}) as { job?: unknown; input?: Record<string, unknown> };
const port = parentPort;
const stall = (): void => {
  setInterval(() => {}, 60_000);
};
if (port !== null && data.job === 'explain' && [STALLS_WORKED_OUT, STALLS_TIMED].includes(describedIn(data.input?.['after']) as string)) {
  port.postMessage({ kind: 'before-loaded' });
  stall();
} else if (port !== null && data.job === 'check' && describedIn(data.input?.['definition']) === STALLS_TIMED) {
  stall();
} else if (port !== null && data.job === 'undo' && descriptionOf(data.input?.['current']) === STALLS_TAKEN_BACK) {
  stall();
} else if (port !== null && data.job === 'explain' && describedIn(data.input?.['after']) === REPORTS_SAMPLE) {
  port.postMessage({ kind: 'before-loaded' });
  port.postMessage({ kind: 'loaded', checkMs: typeof data.input?.['afterSample'] === 'string' ? 7777 : 1111 });
  port.postMessage({ kind: 'result', result: { told: [] } });
} else if (port !== null && data.job === 'check' && describedIn(data.input?.['definition']) === REPORTS_SAMPLE) {
  port.postMessage({ kind: 'checked', checkMs: typeof data.input?.['sample'] === 'string' ? 7777 : 1111 });
} else if (port !== null) {
  await import('../src/drafts-explain-worker.ts');
}
