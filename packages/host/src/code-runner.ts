/**
 * The code runner: the web package's worker-backed runner, driven through a
 * small adapter from `node:worker_threads` to the worker interface it
 * expects. Code modules therefore run off the main thread, and a module that
 * does not answer within its limit plus a grace period costs a fresh worker
 * rather than a stalled server.
 */
import { Worker } from 'node:worker_threads';
import { createWorkerCodeRunner } from '@openappdefinition/web';
import type { WorkerCodeRunner, WorkerPort } from '@openappdefinition/web';

export interface NodeCodeRunnerOptions {
  /** Extra time allowed beyond a run's time limit before the worker is replaced. Default 1000 ms. */
  graceMs?: number;
  /** Ceilings on the limits a module may ask for. Default 10000 ms and 256 MB. */
  maxLimits?: { timeMs?: number; memoryMb?: number };
  /** Heap limit of the worker thread itself, in megabytes. Default 512. */
  workerHeapMb?: number;
}

const ENTRY = new URL('./code-worker.ts', import.meta.url);

/** A `WorkerPort` over a Node worker thread. */
export function nodeWorkerPort(entry: URL = ENTRY, heapMb = 512): WorkerPort {
  // The worker's own output streams are taken and dropped, so nothing it prints reaches this process's stdout.
  const worker = new Worker(entry, { stdout: true, stderr: true, env: {}, resourceLimits: { maxOldGenerationSizeMb: heapMb } });
  worker.stdout.resume();
  worker.stderr.resume();
  worker.unref();
  let ended = false;
  const port: WorkerPort = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(message: unknown) {
      worker.postMessage(message);
    },
    terminate() {
      ended = true;
      void worker.terminate().catch(() => {});
    },
  };
  worker.on('message', (data: unknown) => port.onmessage?.({ data }));
  worker.on('messageerror', (e: unknown) => port.onmessageerror?.(e));
  worker.on('error', (e: unknown) => {
    if (!ended) port.onerror?.(e);
  });
  worker.on('exit', () => {
    if (ended) return;
    ended = true;
    port.onerror?.(new Error('the code worker stopped'));
  });
  return port;
}

/** Creates the code runner. Its worker starts on the first run. */
export function createNodeCodeRunner(options: NodeCodeRunnerOptions = {}): WorkerCodeRunner {
  return createWorkerCodeRunner({
    createWorker: () => nodeWorkerPort(ENTRY, options.workerHeapMb ?? 512),
    ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
    ...(options.maxLimits === undefined ? {} : { maxLimits: options.maxLimits }),
  });
}
