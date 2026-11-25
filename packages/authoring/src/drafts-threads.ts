/**
 * The threads the work on drafts runs in: timing the checks a start runs,
 * working out what a change does, and taking a change back. At most a few
 * are alive at once in a process, and they are kept warm between jobs, so
 * that a job does not load the modules again: a new thread takes about half
 * a second to load them, a warm one answers at once.
 *
 * Each job is given to one thread with a number of its own, reads the files
 * it is given in that thread, and is ended at its time limit, counted from
 * when its thread begins it, by ending the thread. A thread whose job was
 * ended, failed, ran out of memory or gave an answer that could not be read
 * is never used again; a fresh one takes its place. A thread that had no job
 * for `idleMs` is ended. A job that waits for a thread waits in the order
 * jobs asked, for `waitMs` at most, and is then answered as busy, which is
 * not a result of its own work.
 *
 * What a thread keeps between jobs is what the modules it loaded keep: the
 * schema validators compiled for the standard's own schemas, keyed by those
 * schemas, and caches of parsed expressions, patterns and formats, keyed by
 * their text, bounded, each value a function of its key alone. None of the
 * jobs runs code a definition holds, and every input a job reads comes with
 * the job, so a definition can add to those caches only what the same text
 * gives in any thread.
 */
import { Worker } from 'node:worker_threads';

/** The times a pool counts in, for a test that moves time by hand. */
export interface ThreadClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The system's timers, which never keep the process alive by themselves. */
export const SYSTEM_CLOCK: ThreadClock = {
  setTimeout: (fn, ms) => setTimeout(fn, Math.max(0, ms)).unref(),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** Threads alive at once in a process, at most. */
export const MAX_THREADS = 2;
/** How long a thread without a job is kept, in milliseconds: five minutes. */
export const THREAD_IDLE_MS = 5 * 60_000;
/** How long a job waits for a thread, at most, in milliseconds. */
export const MAX_THREAD_WAIT_MS = 5000;
/** The young generation and stack of each thread, in megabytes; the old generation is the pool's `heapMb`. */
const YOUNG_MB = 64;
const STACK_MB = 4;

/**
 * Why a job gave no result of its own: it reached its time limit, ran out
 * of memory, failed, gave an answer that could not be read, was stopped
 * because its store closed, or got no thread in time.
 */
export type Ended = 'limit' | 'memory' | 'failed' | 'unreadable' | 'closed' | 'busy';

/** One job for a thread. */
export interface ThreadJob<T> {
  /** The module the thread is started from. Threads are kept for the entry they were started from. */
  entry: URL;
  job: string;
  input: unknown;
  /** The time limit, in milliseconds, counted from when the thread begins the job. */
  timeoutMs: number;
  /** How long the job waits for a thread, at most, in milliseconds. Default `MAX_THREAD_WAIT_MS`. */
  waitMs?: number;
  /** Ends the job at once, and its thread, when aborted. */
  signal?: AbortSignal;
  /** Takes a message the job's thread posted: the job's result once it is the last one, and whether the thread may be used again. */
  handle(m: Record<string, unknown>): { result: T; clean: boolean } | undefined;
  /** The result of a job that gave none of its own. */
  ended(why: Ended): T;
  /** Told once the thread has begun the job. */
  started?(): void;
}

interface Thread {
  worker: Worker;
  entry: string;
  state: 'starting' | 'busy' | 'idle' | 'ending';
  /** True once the thread has loaded its modules, false when it ended before. */
  ready: Promise<boolean>;
  idle?: unknown;
  /** The handler of the job the thread runs now. */
  listener?: (m: Record<string, unknown>) => void;
  /** Called when the thread fails or ends while it runs a job. */
  trouble?: (why: Ended) => void;
  ended: Promise<void>;
}

interface Waiter {
  entry: URL;
  give(thread: Thread | 'failed'): void;
}

export interface ThreadPoolOptions {
  /** Threads alive at once, at most. Default `MAX_THREADS`. */
  max?: number;
  /** How long a thread without a job is kept, in milliseconds. Default `THREAD_IDLE_MS`. */
  idleMs?: number;
  /** The old generation of each thread, in megabytes. */
  heapMb: number;
  clock?: ThreadClock;
}

/** The threads of one process. */
export class ThreadPool {
  private readonly max: number;
  private readonly idleMs: number;
  private readonly heapMb: number;
  private readonly clock: ThreadClock;
  private readonly threads = new Set<Thread>();
  private readonly queue: Waiter[] = [];
  private ids = 0;
  private made = 0;
  private most = 0;

  constructor(options: ThreadPoolOptions) {
    this.max = options.max ?? MAX_THREADS;
    this.idleMs = options.idleMs ?? THREAD_IDLE_MS;
    this.heapMb = options.heapMb;
    this.clock = options.clock ?? SYSTEM_CLOCK;
  }

  /** Threads alive now, with or without a job. */
  get alive(): number {
    return this.threads.size;
  }

  /** Threads started since the pool was made. */
  get started(): number {
    return this.made;
  }

  /** The most threads that were alive at once. */
  get mostAlive(): number {
    return this.most;
  }

  /** Threads with a job now. */
  get working(): number {
    let n = 0;
    for (const t of this.threads) if (t.state === 'starting' || t.state === 'busy') n++;
    return n;
  }

  /** Jobs waiting for a thread now. */
  get waiting(): number {
    return this.queue.length;
  }

  /** Runs one job in a thread of the pool. Never rejects. */
  async run<T>(job: ThreadJob<T>): Promise<T> {
    if (job.signal?.aborted === true) return job.ended('closed');
    const thread = await this.acquire(job.entry, job.waitMs ?? MAX_THREAD_WAIT_MS, job.signal);
    if (typeof thread === 'string') return job.ended(thread);
    return this.runOn(thread, job);
  }

  /** Ends every thread that has no job now. */
  endIdle(): void {
    for (const t of [...this.threads]) if (t.state === 'idle') void this.end(t);
  }

  private acquire(entry: URL, waitMs: number, signal?: AbortSignal): Promise<Thread | 'busy' | 'closed' | 'failed'> | Thread | 'failed' {
    // A job is never given a thread before one that asked earlier.
    if (this.queue.length === 0) {
      const now = this.take(entry);
      if (now !== undefined) return now;
    }
    return new Promise((resolve) => {
      let settled = false;
      const settle = (r: Thread | 'busy' | 'closed' | 'failed'): void => {
        if (settled) return;
        settled = true;
        this.clock.clearTimeout(timer);
        signal?.removeEventListener('abort', closed);
        const at = this.queue.indexOf(waiter);
        if (at >= 0) this.queue.splice(at, 1);
        resolve(r);
      };
      const waiter: Waiter = { entry, give: (t) => settle(t) };
      const closed = (): void => settle('closed');
      const timer = this.clock.setTimeout(() => settle('busy'), waitMs);
      signal?.addEventListener('abort', closed, { once: true });
      this.queue.push(waiter);
      this.dispatch();
    });
  }

  /** A thread for a job from `entry` now: a warm one, or a new one while there is room. Undefined when there is none; 'failed' when a new one could not be made. */
  private take(entry: URL): Thread | 'failed' | undefined {
    for (const t of this.threads) {
      if (t.state === 'idle' && t.entry === entry.href) {
        this.clock.clearTimeout(t.idle);
        t.idle = undefined;
        t.state = 'busy';
        t.worker.ref();
        return t;
      }
    }
    if (this.threads.size < this.max) return this.create(entry);
    // A warm thread of another entry makes room once it has ended.
    for (const t of this.threads) {
      if (t.state === 'idle') {
        void this.end(t);
        break;
      }
    }
    return undefined;
  }

  /** Gives threads to the jobs that wait, the first that asked first. */
  private dispatch(): void {
    while (this.queue.length > 0) {
      const t = this.take(this.queue[0]!.entry);
      if (t === undefined) return;
      this.queue[0]!.give(t);
    }
  }

  private create(entry: URL): Thread | 'failed' {
    let worker: Worker;
    try {
      worker = new Worker(entry, {
        workerData: { entry: entry.href },
        // The thread's own output is taken from the process's own, and it is given no environment of the process. The thread drops what
        // it would write (see `serve`), so nothing is read here: a stream read here would keep the process alive for a warm thread.
        stdout: true,
        stderr: true,
        env: {},
        resourceLimits: { maxOldGenerationSizeMb: this.heapMb, maxYoungGenerationSizeMb: YOUNG_MB, stackSizeMb: STACK_MB },
      });
    } catch {
      return 'failed';
    }
    let ready!: (ok: boolean) => void;
    let ended!: () => void;
    const thread: Thread = { worker, entry: entry.href, state: 'starting', ready: new Promise<boolean>((r) => (ready = r)), ended: new Promise<void>((r) => (ended = r)) };
    this.threads.add(thread);
    this.made++;
    this.most = Math.max(this.most, this.threads.size);
    worker.on('message', (m: unknown) => {
      const message = m !== null && typeof m === 'object' ? (m as Record<string, unknown>) : {};
      if (thread.state === 'starting' && message['kind'] === 'ready') {
        ready(true);
        return;
      }
      thread.listener?.(message);
    });
    worker.on('messageerror', () => (thread.trouble === undefined ? void this.end(thread) : thread.trouble('unreadable')));
    worker.on('error', (e) => {
      const why: Ended = (e as { code?: unknown } | null)?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'memory' : 'failed';
      if (thread.trouble === undefined) void this.end(thread);
      else thread.trouble(why);
    });
    worker.on('exit', () => {
      ready(false);
      thread.state = 'ending';
      this.clock.clearTimeout(thread.idle);
      this.threads.delete(thread);
      thread.trouble?.('failed');
      ended();
      this.dispatch();
    });
    return thread;
  }

  /** Ends a thread; resolves once it has exited. */
  private end(thread: Thread): Promise<void> {
    if (thread.state !== 'ending') {
      thread.state = 'ending';
      this.clock.clearTimeout(thread.idle);
      thread.worker.terminate().catch(() => {});
    }
    return thread.ended;
  }

  /** A thread whose job ended well waits for the next job, warm, or is ended after a while without one. */
  private release(thread: Thread): void {
    thread.listener = undefined;
    thread.trouble = undefined;
    thread.state = 'idle';
    thread.worker.unref();
    this.dispatch();
    if (thread.state === 'idle') thread.idle = this.clock.setTimeout(() => void (thread.state === 'idle' ? this.end(thread) : undefined), this.idleMs);
  }

  private runOn<T>(thread: Thread, job: ThreadJob<T>): Promise<T> {
    return new Promise<T>((resolve) => {
      let settled = false;
      let timer: unknown;
      const finish = (result: T, clean: boolean): void => {
        if (settled) return;
        settled = true;
        this.clock.clearTimeout(timer);
        job.signal?.removeEventListener('abort', closed);
        thread.listener = undefined;
        thread.trouble = undefined;
        if (clean && thread.state === 'busy') {
          this.release(thread);
          resolve(result);
        } else void this.end(thread).then(() => resolve(result));
      };
      const closed = (): void => finish(job.ended('closed'), false);
      job.signal?.addEventListener('abort', closed, { once: true });
      thread.trouble = (why) => finish(job.ended(why), false);
      const begin = (): void => {
        if (settled) return;
        thread.state = 'busy';
        const id = ++this.ids;
        // Only a message of this job is taken: one a thread posts for an earlier job is not this job's answer.
        thread.listener = (m) => {
          if (m['id'] !== id) return;
          const r = job.handle(m);
          if (r !== undefined) finish(r.result, r.clean && m['reuse'] === true);
        };
        timer = this.clock.setTimeout(() => finish(job.ended('limit'), false), job.timeoutMs);
        try {
          thread.worker.postMessage({ kind: 'job', id, job: job.job, input: job.input });
        } catch {
          finish(job.ended('failed'), false);
          return;
        }
        job.started?.();
      };
      if (thread.state !== 'starting') {
        begin();
        return;
      }
      // A new thread loads its modules first, within the job's time limit too, which counts from the job's beginning after.
      timer = this.clock.setTimeout(() => finish(job.ended('limit'), false), job.timeoutMs);
      void thread.ready.then((ok) => {
        if (settled) return;
        this.clock.clearTimeout(timer);
        if (ok) begin();
        else finish(job.ended('failed'), false);
      });
    });
  }
}
