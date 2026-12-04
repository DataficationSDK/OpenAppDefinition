/**
 * A `CodeRunner` (core.md section 11) that runs the sandbox in a Web Worker,
 * so a slow module never blocks the page.
 *
 * Runs are sent to the worker one at a time, in the order they were asked
 * for, and answers are matched by id. If the worker does not answer within
 * the run's time limit plus a grace period, it is terminated, the run fails
 * with `code.limit`, and a fresh worker serves the runs still waiting. If
 * the worker crashes, the run it was serving fails with `code.failed` and the
 * others move to a fresh worker; if it crashes or cannot load the sandbox
 * before it is ready, every waiting run fails with `code.failed`. Failures
 * keep the `code` and `detail` the sandbox reported.
 *
 * The runner is written against a minimal worker interface so it can be
 * driven by a stand-in.
 */
import type { CodeRunner } from '@openappdefinition/runtime';
import type { WorkerAnswer, WorkerInit, WorkerRequest } from './worker-protocol.ts';

/** Given by the package's build: the worker bundle's address with a stamp of the file's content, `code-worker.js?v=<stamp>`. */
declare const __OAD_WORKER_FILE__: string | undefined;
/** The worker bundle beside the page, when the page names none. */
const WORKER_FILE = typeof __OAD_WORKER_FILE__ === 'string' ? __OAD_WORKER_FILE__ : 'code-worker.js';

/** The parts of a worker the runner uses. A browser `Worker` has all of them. */
export interface WorkerPort {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror?: ((event: unknown) => void) | null;
  onmessageerror?: ((event: unknown) => void) | null;
}

export interface WorkerCodeRunnerOptions {
  /** Creates a worker. Default: a module worker for `workerUrl`. */
  createWorker?: () => WorkerPort;
  /** Address of the worker bundle. Default `code-worker.js` beside the page (in the built `host.js`, `code-worker.js?v=<stamp>`). */
  workerUrl?: string | URL;
  /** Address of the engine binary, relative to the worker. Default `quickjs.wasm` (in the built `code-worker.js`, `quickjs.wasm?v=<stamp>`). */
  wasmUrl?: string;
  /** Extra time allowed beyond a run's time limit before the worker is replaced. Default 1000 ms. */
  graceMs?: number;
  /** Longest wait for a new worker to load the sandbox. Default 30000 ms. */
  startTimeoutMs?: number;
  /** Ceilings on the limits a module may ask for. Default 10000 ms and 256 MB. */
  maxLimits?: { timeMs?: number; memoryMb?: number };
}

export type WorkerCodeErrorCode = 'code.limit' | 'code.failed' | 'code.unsupported';

/** A failed run, with the code and detail the sandbox reported. */
export class WorkerCodeError extends Error {
  readonly code: WorkerCodeErrorCode;
  readonly detail?: string;
  constructor(code: WorkerCodeErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'CodeError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

const DEFAULT_TIME_MS = 100;
const CODES = new Set<string>(['code.limit', 'code.failed', 'code.unsupported']);

interface Job {
  id: number;
  message: WorkerRequest;
  timeMs: number;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

function positive(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

function fromAnswer(error: unknown): WorkerCodeError {
  const e = (error ?? {}) as { code?: unknown; message?: unknown; detail?: unknown };
  const code = typeof e.code === 'string' && CODES.has(e.code) ? (e.code as WorkerCodeErrorCode) : 'code.failed';
  const message = typeof e.message === 'string' ? e.message.slice(0, 1000) : 'The code module failed';
  const detail = typeof e.detail === 'string' ? e.detail.slice(0, 2000) : undefined;
  return new WorkerCodeError(code, message, detail);
}

export interface WorkerCodeRunner extends CodeRunner {
  validate(module: { runtime: 'js'; source: string }): Promise<void>;
  dispose(): void;
}

/** Creates a code runner backed by a Web Worker. */
export function createWorkerCodeRunner(options: WorkerCodeRunnerOptions = {}): WorkerCodeRunner {
  const graceMs = positive(options.graceMs, 1000);
  const startTimeoutMs = positive(options.startTimeoutMs, 30000);
  const maxTimeMs = positive(options.maxLimits?.timeMs, 10000);
  const create =
    options.createWorker ??
    ((): WorkerPort => {
      const W = (globalThis as { Worker?: new (url: string | URL, init?: { type: 'module'; name?: string }) => WorkerPort }).Worker;
      if (W === undefined) throw new Error('this environment has no Web Workers');
      const base = (globalThis as { location?: { href: string } }).location?.href;
      return new W(new URL(options.workerUrl ?? WORKER_FILE, base), { type: 'module', name: 'oad-code' });
    });

  const queue: Job[] = [];
  let worker: WorkerPort | undefined;
  let ready = false;
  let inFlight: Job | undefined;
  let runTimer: ReturnType<typeof setTimeout> | undefined;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let nextId = 1;
  let disposed = false;

  const clearTimers = (): void => {
    if (runTimer !== undefined) clearTimeout(runTimer);
    if (startTimer !== undefined) clearTimeout(startTimer);
    runTimer = undefined;
    startTimer = undefined;
  };

  const stopWorker = (): void => {
    clearTimers();
    const w = worker;
    worker = undefined;
    ready = false;
    if (w !== undefined) {
      w.onmessage = null;
      if ('onerror' in w) w.onerror = null;
      if ('onmessageerror' in w) w.onmessageerror = null;
      try {
        w.terminate();
      } catch {
        // Already gone.
      }
    }
  };

  const failAll = (error: () => WorkerCodeError): void => {
    const jobs = [...(inFlight === undefined ? [] : [inFlight]), ...queue.splice(0)];
    inFlight = undefined;
    for (const j of jobs) j.reject(error());
  };

  const pump = (): void => {
    if (disposed || inFlight !== undefined || queue.length === 0) return;
    if (worker === undefined) {
      start();
      return;
    }
    if (!ready) return;
    const job = queue.shift() as Job;
    inFlight = job;
    try {
      worker.postMessage(job.message);
    } catch {
      inFlight = undefined;
      job.reject(new WorkerCodeError('code.failed', 'The code module failed', 'the input could not be passed to the code worker'));
      pump();
      return;
    }
    runTimer = setTimeout(() => {
      runTimer = undefined;
      if (inFlight !== job) return;
      inFlight = undefined;
      stopWorker();
      job.reject(new WorkerCodeError('code.limit', 'The code module exceeded its time limit', `no answer within ${job.timeMs} ms and a grace of ${graceMs} ms; the worker was replaced`));
      pump();
    }, job.timeMs + graceMs);
  };

  const onAnswer = (w: WorkerPort, data: unknown): void => {
    if (w !== worker) return;
    const msg = data as WorkerAnswer | null;
    if (msg === null || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      ready = true;
      if (startTimer !== undefined) clearTimeout(startTimer);
      startTimer = undefined;
      pump();
      return;
    }
    if (msg.type === 'unavailable') {
      stopWorker();
      const detail = typeof msg.detail === 'string' ? msg.detail.slice(0, 500) : 'the sandbox could not start';
      failAll(() => new WorkerCodeError('code.failed', 'The code module failed', detail));
      return;
    }
    if (msg.type !== 'result' || inFlight === undefined || msg.id !== inFlight.id) return;
    const job = inFlight;
    inFlight = undefined;
    if (runTimer !== undefined) clearTimeout(runTimer);
    runTimer = undefined;
    if (msg.ok === true) job.resolve(msg.value);
    else job.reject(fromAnswer(msg.error));
    pump();
  };

  const onCrash = (w: WorkerPort): void => {
    if (w !== worker) return;
    const wasReady = ready;
    stopWorker();
    if (!wasReady) {
      failAll(() => new WorkerCodeError('code.failed', 'The code module failed', 'the code worker could not start'));
      return;
    }
    const job = inFlight;
    inFlight = undefined;
    job?.reject(new WorkerCodeError('code.failed', 'The code module failed', 'the code worker stopped unexpectedly; it was replaced'));
    pump();
  };

  function start(): void {
    let w: WorkerPort;
    try {
      w = create();
    } catch {
      failAll(() => new WorkerCodeError('code.failed', 'The code module failed', 'the code worker could not start'));
      return;
    }
    worker = w;
    ready = false;
    w.onmessage = (event) => onAnswer(w, event?.data);
    w.onerror = () => onCrash(w);
    w.onmessageerror = () => onCrash(w);
    const init: WorkerInit = { type: 'init', ...(options.wasmUrl === undefined ? {} : { wasmUrl: options.wasmUrl }), ...(options.maxLimits === undefined ? {} : { maxLimits: options.maxLimits }) };
    try {
      w.postMessage(init);
    } catch {
      stopWorker();
      failAll(() => new WorkerCodeError('code.failed', 'The code module failed', 'the code worker could not start'));
      return;
    }
    startTimer = setTimeout(() => {
      startTimer = undefined;
      if (w !== worker || ready) return;
      stopWorker();
      failAll(() => new WorkerCodeError('code.failed', 'The code module failed', 'the code worker did not start in time'));
    }, startTimeoutMs);
  }

  const submit = (make: (id: number) => WorkerRequest, timeMs: number): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (disposed) {
        reject(new WorkerCodeError('code.failed', 'The code module failed', 'the code runner was disposed'));
        return;
      }
      const id = nextId++;
      queue.push({ id, message: make(id), timeMs, resolve, reject });
      pump();
    });

  return {
    run(module, input, limits) {
      const timeMs = Math.min(positive(limits?.timeMs, DEFAULT_TIME_MS), maxTimeMs);
      return submit(
        (id) => ({ type: 'run', id, module: { runtime: module?.runtime, source: module?.source } as { runtime: 'js'; source: string }, input, ...(limits === undefined ? {} : { limits: { ...limits } }) }),
        timeMs,
      );
    },
    async validate(module) {
      await submit((id) => ({ type: 'validate', id, module: { runtime: module?.runtime, source: module?.source } as { runtime: 'js'; source: string } }), DEFAULT_TIME_MS);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopWorker();
      failAll(() => new WorkerCodeError('code.failed', 'The code module failed', 'the code runner was disposed'));
    },
  };
}
