/**
 * The thread a look runs in. It is given the source, the options and the
 * moment it must have ended by, runs the look, posts each screen as it is
 * read and then the result. The caller ends the thread once it has the
 * result, or at the time limit, whatever the thread is doing then.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { runLook } from './look-run.ts';
import type { LookResult } from './look.ts';

const port = parentPort;
if (port !== null) {
  // Measured on the clock the time limit is kept on, as soon as the thread can run the look.
  const readyAt = Date.now();
  const data = (workerData ?? {}) as { source?: unknown; options?: unknown; endsAt?: unknown; startedAt?: unknown };
  const started = typeof data.startedAt === 'number' && Number.isFinite(data.startedAt) ? Math.max(0, Math.round(readyAt - data.startedAt)) : undefined;
  const failure = (words: string): LookResult => ({ ok: false, failure: words, asked: [], sections: [], screens: [], notes: [] });
  const send = (message: unknown): void => {
    try {
      port.postMessage(message);
    } catch {
      port.postMessage({ kind: 'result', result: failure('The look could not give its result.') });
    }
  };
  if (started !== undefined) send({ kind: 'ready', started });
  runLook(data.source as never, data.options as never, {
    ...(typeof data.endsAt === 'number' ? { endsAt: data.endsAt } : {}),
    ...(started === undefined ? {} : { started }),
    progress: (progress) => send({ kind: 'progress', progress }),
  }).then(
    (result) => send({ kind: 'result', result }),
    () => send({ kind: 'result', result: failure('The look stopped because something went wrong inside it.') }),
  );
}
