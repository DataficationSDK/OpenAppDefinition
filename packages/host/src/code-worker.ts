/**
 * The entry of the code worker thread. It answers the web package's worker
 * protocol with the web package's own `serve`, loading the sandbox runner,
 * which finds its engine binary itself in Node.
 *
 * The web package exports `serve` only from its worker module, not from its
 * package entry, so the module is located beside the entry the package
 * resolves to.
 */
import { parentPort } from 'node:worker_threads';
import { createCodeRunner } from '@openappdefinition/sandbox';
import type { CodeRunner } from '@openappdefinition/sandbox';

interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

type Serve = (scope: WorkerScope, load: (init: { maxLimits?: { timeMs?: number; memoryMb?: number } }) => Promise<CodeRunner>) => void;

const port = parentPort;
if (port !== null) {
  const entry = import.meta.resolve('@openappdefinition/web');
  const { serve } = (await import(new URL('./worker.ts', entry).href)) as { serve: Serve };
  const scope: WorkerScope = {
    postMessage: (message) => port.postMessage(message),
    addEventListener: (_type, listener) => {
      port.on('message', (data: unknown) => listener({ data }));
    },
  };
  serve(scope, (init) => createCodeRunner(init.maxLimits === undefined ? {} : { maxLimits: init.maxLimits }));
}
