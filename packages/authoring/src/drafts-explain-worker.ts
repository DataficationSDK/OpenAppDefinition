/**
 * The thread where the work on a draft runs whose length the draft decides:
 * working out what a change does, taking back the last entry of its
 * history, or timing the checks a start of a version runs. The thread is
 * kept for more jobs: it says it is ready once its modules are loaded, then
 * takes one job at a time, each with a number, and posts what the job says
 * under that number. A job reads the files it is given here, in this thread.
 * Each answer says whether the thread may be used again: not after a job
 * that failed in a way a check does not fail. The caller ends the thread at
 * the job's time limit, whatever it is doing then.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { undoLast } from '@openappdefinition/core';
import type { History } from '@openappdefinition/core';
import { checkFiles, explainFiles } from './drafts-explain.ts';
import type { CheckInput, ExplainInput } from './drafts-explain.ts';

/** Posts one message of a job; `reuse: false` in it says the thread is not to be used again. */
export type Post = (m: Record<string, unknown>) => void;

/** Runs one job, posting what it says with `post`; resolves once its last message is posted. */
export async function runJob(job: unknown, input: unknown, post: Post): Promise<void> {
  if (job === 'explain') {
    let troubled = false;
    const result = await explainFiles(
      input as ExplainInput,
      (checkMs, key) => post({ kind: 'loaded', checkMs, ...(key === undefined ? {} : { key }) }),
      () => post({ kind: 'before-loaded' }),
      () => (troubled = true),
    );
    try {
      post({ kind: 'result', result, reuse: !troubled });
    } catch {
      post({ kind: 'result', result: { told: [], toldUnknown: 'working out what the change does gave no result the tools could read' }, reuse: false });
    }
  } else if (job === 'undo') {
    const i = input as { history: History; current: unknown; base?: unknown };
    try {
      const undone = await undoLast(i.history, i.current, i.base);
      post({ kind: 'undone', history: undone.history, document: undone.document });
    } catch {
      post({ kind: 'not-undone', reuse: false });
    }
  } else if (job === 'check') {
    const checked = await checkFiles(input as CheckInput);
    post({ kind: 'checked', checkMs: checked.checkMs, ...(checked.key === undefined ? {} : { key: checked.key }), reuse: checked.clean });
  } else post({ kind: 'unknown-job', reuse: false });
}

/** Takes the jobs of this thread one at a time and runs each with `run`, then says the thread is ready. */
export function serve(run: (job: unknown, input: unknown, post: Post) => Promise<void> = runJob): void {
  const port = parentPort;
  if (port === null) return;
  // What the thread would write is dropped here: the process that runs it does not read it, and must not get it on its own output.
  const quiet = (() => true) as typeof process.stdout.write;
  process.stdout.write = quiet;
  process.stderr.write = quiet;
  port.on('message', (m: unknown) => {
    const message = (m ?? {}) as { kind?: unknown; id?: unknown; job?: unknown; input?: unknown };
    if (message.kind !== 'job' || typeof message.id !== 'number') return;
    const id = message.id;
    const post: Post = (x) => port.postMessage({ reuse: true, ...x, id });
    run(message.job, message.input, post).catch(() => post({ kind: 'failed', reuse: false }));
  });
  port.postMessage({ kind: 'ready' });
}

// Started as the thread's own entry, the thread serves at once; an entry that imports this module serves itself.
if ((workerData as { entry?: unknown } | null)?.entry === import.meta.url) serve();
