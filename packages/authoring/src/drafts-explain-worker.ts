/**
 * The thread where the work on a draft runs whose length the draft decides:
 * working out what a change does, taking back the last entry of its
 * history, or timing the checks a start of a version runs. It is given the
 * job, posts the result, and is ended by the caller once it has the result,
 * or at the time limit, whatever it is doing then.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { undoLast } from '@openappdefinition/core';
import type { History } from '@openappdefinition/core';
import { checkFiles, explainFiles } from './drafts-explain.ts';
import type { CheckInput, ExplainInput } from './drafts-explain.ts';

const port = parentPort;
const data = (workerData ?? {}) as { job?: unknown; input?: unknown };
if (port !== null && data.job === 'explain') {
  void explainFiles(
    data.input as ExplainInput,
    (checkMs) => port.postMessage({ kind: 'loaded', checkMs }),
    () => port.postMessage({ kind: 'before-loaded' }),
  ).then((result) => {
    try {
      port.postMessage({ kind: 'result', result });
    } catch {
      port.postMessage({ kind: 'result', result: { told: [], toldUnknown: 'working out what the change does gave no result the tools could read' } });
    }
  });
} else if (port !== null && data.job === 'undo') {
  const input = data.input as { history: History; current: unknown; base?: unknown };
  undoLast(input.history, input.current, input.base).then(
    (undone) => port.postMessage({ kind: 'undone', history: undone.history, document: undone.document }),
    () => port.postMessage({ kind: 'not-undone' }),
  );
} else if (port !== null && data.job === 'check') {
  // A load that fails took its time too: the host's start fails the same way, after as long.
  const at = performance.now();
  checkFiles(data.input as CheckInput).then(
    (checkMs) => port.postMessage({ kind: 'checked', checkMs }),
    () => port.postMessage({ kind: 'checked', checkMs: Math.ceil(performance.now() - at) }),
  );
}
