/**
 * The code worker's entry module: wraps the sandbox package's runner so
 * code modules run off the page's main thread. The page sends `init` once,
 * then `run` and `validate` requests; each answer names the request's id.
 *
 * Only the code, message and detail of a failure cross back. A failure that
 * is not the sandbox's own `CodeError` is reported as `code.failed` with a
 * fixed message, so nothing about the worker's internals reaches the page.
 */
import { CodeError, createCodeRunner } from '@openappdefinition/sandbox';
import type { CodeRunner } from '@openappdefinition/sandbox';
import type { WorkerAnswer, WorkerInit, WorkerRequest } from './worker-protocol.ts';

interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

const CODES = new Set(['code.limit', 'code.failed', 'code.unsupported']);

/** Given by the package's build: the engine binary's address with a stamp of the file's content, `quickjs.wasm?v=<stamp>`. */
declare const __OAD_ENGINE_FILE__: string | undefined;
/** The engine binary beside the worker, when the page names none. */
const ENGINE_FILE = typeof __OAD_ENGINE_FILE__ === 'string' ? __OAD_ENGINE_FILE__ : './quickjs.wasm';

function errorOf(e: unknown): { code: string; message: string; detail?: string } {
  if (e instanceof CodeError && CODES.has(e.code)) {
    return { code: e.code, message: e.message, ...(e.detail === undefined ? {} : { detail: e.detail }) };
  }
  return { code: 'code.failed', message: 'The code module failed' };
}

/** Starts answering requests on a worker scope. Exported so it can be driven in tests. */
export function serve(scope: WorkerScope, load: (init: WorkerInit) => Promise<CodeRunner> = defaultLoad): void {
  let runner: Promise<CodeRunner> | undefined;
  const post = (answer: WorkerAnswer): void => scope.postMessage(answer);
  scope.addEventListener('message', (event) => {
    const msg = event.data as WorkerInit | WorkerRequest | null;
    if (msg === null || typeof msg !== 'object') return;
    if (msg.type === 'init') {
      if (runner !== undefined) return;
      runner = load(msg);
      runner.then(
        () => post({ type: 'ready' }),
        (e: unknown) => post({ type: 'unavailable', detail: e instanceof Error ? e.message.slice(0, 500) : 'the sandbox could not start' }),
      );
      return;
    }
    if ((msg.type !== 'run' && msg.type !== 'validate') || typeof msg.id !== 'number') return;
    const id = msg.id;
    const work = runner ?? Promise.reject(new Error('not initialised'));
    work
      .then((r) => (msg.type === 'run' ? r.run(msg.module, msg.input, msg.limits) : r.validate(msg.module).then(() => null)))
      .then(
        (value) => post({ type: 'result', id, ok: true, value }),
        (e: unknown) => post({ type: 'result', id, ok: false, error: errorOf(e) }),
      );
  });
}

async function defaultLoad(init: WorkerInit): Promise<CodeRunner> {
  const base = (globalThis as { location?: { href: string } }).location?.href;
  const url = new URL(init.wasmUrl ?? ENGINE_FILE, base);
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'blob:' && url.protocol !== 'file:') throw new Error('the engine address is not usable');
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the engine binary could not be loaded (${response.status})`);
  const wasmBinary = await response.arrayBuffer();
  return createCodeRunner({ wasmBinary, ...(init.maxLimits === undefined ? {} : { maxLimits: init.maxLimits }) });
}

// Running as a worker: answer on the worker's own scope.
const self = globalThis as unknown as WorkerScope & { importScripts?: unknown; WorkerGlobalScope?: unknown };
if (typeof self.WorkerGlobalScope === 'function' && typeof self.postMessage === 'function') serve(self);
