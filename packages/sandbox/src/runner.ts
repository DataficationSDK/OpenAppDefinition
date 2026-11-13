import type {
  JSModuleLoader,
  JSModuleNormalizer,
  QuickJSContext,
  QuickJSHandle,
  QuickJSRuntime,
} from 'quickjs-emscripten';
import { encodeInput, fitsUtf8 } from './data.ts';
import { compileEngine, createEngineInstance } from './engine.ts';
import type { EngineInstance } from './engine.ts';
import { CodeError, failedError, limitError } from './errors.ts';
import type { LimitKind } from './errors.ts';

export interface CodeLimits {
  timeMs: number;
  memoryMb: number;
}

/** The limits the specification applies when a module does not set its own. */
export const DEFAULT_LIMITS: CodeLimits = Object.freeze({ timeMs: 100, memoryMb: 32 });

export interface CodeModule {
  runtime: 'js';
  source: string;
}

export interface CodeRunner {
  /** Checks that the module parses and has a callable default export, without running the function. Throws CodeError. */
  validate(module: CodeModule): Promise<void>;
  /** Runs the default export with `input` (JSON data) and returns its JSON result. Throws CodeError. */
  run(module: CodeModule, input: unknown, limits?: Partial<CodeLimits>): Promise<unknown>;
  dispose(): void;
}

export interface CodeRunnerOptions {
  /** Largest input, in bytes of JSON text. Default 1 MiB. */
  maxInputBytes?: number;
  /** Largest result, in bytes of JSON text. Default 1 MiB. */
  maxOutputBytes?: number;
  /** Largest module source, in bytes of UTF-8. Default 1 MiB. */
  maxSourceBytes?: number;
  /**
   * Ceilings on the limits a module may ask for. A module that asks for more
   * runs with the ceiling. Default 10 000 ms and 256 MB.
   */
  maxLimits?: Partial<CodeLimits>;
  /** Stack size available to module code, in bytes. Default 256 KiB. */
  stackBytes?: number;
  /**
   * The QuickJS engine binary (`emscripten-module.wasm` of
   * `@jitl/quickjs-wasmfile-release-sync`). Needed only where it cannot be
   * located automatically, for example in a browser without an import map.
   */
  wasmBinary?: ArrayBuffer | ArrayBufferView;
}

const MiB = 1024 * 1024;

interface ResolvedOptions {
  maxInputBytes: number;
  maxOutputBytes: number;
  maxSourceBytes: number;
  maxLimits: CodeLimits;
  stackBytes: number;
}

function positive(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
  return value;
}

function resolveOptions(options: CodeRunnerOptions): ResolvedOptions {
  return {
    maxInputBytes: Math.floor(positive(options.maxInputBytes ?? MiB, 'maxInputBytes')),
    maxOutputBytes: Math.floor(positive(options.maxOutputBytes ?? MiB, 'maxOutputBytes')),
    maxSourceBytes: Math.floor(positive(options.maxSourceBytes ?? MiB, 'maxSourceBytes')),
    maxLimits: {
      timeMs: positive(options.maxLimits?.timeMs ?? 10_000, 'maxLimits.timeMs'),
      memoryMb: positive(options.maxLimits?.memoryMb ?? 256, 'maxLimits.memoryMb'),
    },
    stackBytes: Math.floor(positive(options.stackBytes ?? 256 * 1024, 'stackBytes')),
  };
}

function resolveLimits(limits: Partial<CodeLimits> | undefined, ceiling: CodeLimits): CodeLimits {
  const timeMs = positive(limits?.timeMs ?? DEFAULT_LIMITS.timeMs, 'limits.timeMs');
  const memoryMb = positive(limits?.memoryMb ?? DEFAULT_LIMITS.memoryMb, 'limits.memoryMb');
  return { timeMs: Math.min(timeMs, ceiling.timeMs), memoryMb: Math.min(memoryMb, ceiling.memoryMb) };
}

/** Extra time the watchdog allows before abandoning a run the interrupt handler did not stop. */
function watchdogGrace(timeMs: number): number {
  return Math.max(10, timeMs * 0.25);
}

/** An engine instance whose linear memory has grown past this is replaced after the run. */
const RECYCLE_MEMORY_BYTES = 128 * MiB;

function limitDetail(kind: LimitKind, limits: CodeLimits, stackBytes: number): string {
  switch (kind) {
    case 'time':
      return `Ran longer than ${limits.timeMs} ms`;
    case 'memory':
      return `Needed more than ${limits.memoryMb} MB`;
    case 'stack':
      return `Needed more than ${stackBytes} bytes of stack`;
    default:
      return kind;
  }
}

/** Module loader and normaliser that refuse every request. */
function refuseImport(): { error: Error } {
  const error = new Error('Imports are not available in this sandbox');
  error.name = 'ReferenceError';
  return { error };
}
const refuseLoad: JSModuleLoader = refuseImport;
const refuseNormalize: JSModuleNormalizer = refuseImport;

/** Raised inside a session once its outcome is decided. */
class Outcome {
  readonly error: CodeError;
  constructor(error: CodeError) {
    this.error = error;
  }
}

export interface RunnerDiagnostics {
  /** Sessions started. */
  sessions: number;
  /** Engine instances created. */
  instances: number;
  /** Engine instances abandoned because a run left them unusable (watchdog, host stack overflow, engine fault). */
  abandoned: number;
  /** Engine instances replaced because their memory grew large. */
  recycled: number;
  /** Times disposing a session's runtime failed, which would mean a handle leaked. */
  disposeFaults: number;
  /** Size in bytes of the current engine instance's linear memory, or 0 if there is none. */
  memoryBytes: number;
}

const diagnosticsOf = new WeakMap<CodeRunner, () => RunnerDiagnostics>();

/** Counters describing a runner's engine instances. Intended for tests and monitoring. */
export function runnerDiagnostics(runner: CodeRunner): RunnerDiagnostics {
  const get = diagnosticsOf.get(runner);
  if (!get) throw new TypeError('not a runner created by createCodeRunner');
  return get();
}

class Runner implements CodeRunner {
  private readonly options: ResolvedOptions;
  private readonly module: WebAssembly.Module;
  private engine: EngineInstance | undefined;
  private pending: Promise<EngineInstance> | undefined;
  private disposed = false;
  readonly stats: Omit<RunnerDiagnostics, 'memoryBytes'> = {
    sessions: 0,
    instances: 0,
    abandoned: 0,
    recycled: 0,
    disposeFaults: 0,
  };

  constructor(options: ResolvedOptions, module: WebAssembly.Module) {
    this.options = options;
    this.module = module;
  }

  async start(): Promise<void> {
    await this.acquire();
  }

  private acquire(): Promise<EngineInstance> {
    if (this.disposed) return Promise.reject(new Error('The code runner has been disposed'));
    if (this.engine && !this.engine.retired) return Promise.resolve(this.engine);
    this.pending ??= createEngineInstance(this.module).then(
      (engine) => {
        this.pending = undefined;
        this.engine = engine;
        this.stats.instances++;
        return engine;
      },
      (error: unknown) => {
        this.pending = undefined;
        throw error;
      },
    );
    return this.pending;
  }

  /**
   * Runs `session` on the current engine instance. The check that the
   * instance is current and the session itself happen in one synchronous
   * step, so a session never lands on an instance that an earlier session
   * had to abandon.
   */
  private async withEngine<T>(session: (engine: EngineInstance) => T): Promise<T> {
    for (;;) {
      const engine = await this.acquire();
      if (this.disposed) throw new Error('The code runner has been disposed');
      if (engine === this.engine && !engine.retired) return session(engine);
    }
  }

  private checkModule(module: CodeModule): void {
    if (module === null || typeof module !== 'object') {
      throw new CodeError('code.unsupported', 'The code module is not an object');
    }
    const runtime: unknown = (module as { runtime?: unknown }).runtime;
    if (runtime !== 'js') {
      const shown = typeof runtime === 'string' ? JSON.stringify(runtime.slice(0, 40)) : typeof runtime;
      throw new CodeError('code.unsupported', 'The code runtime is not supported', `Runtime ${shown} is not supported; only "js" is`);
    }
    const source: unknown = (module as { source?: unknown }).source;
    if (typeof source !== 'string') {
      throw failedError('The module source is not a string');
    }
    if (!fitsUtf8(source, this.options.maxSourceBytes)) {
      throw limitError('source', `The source exceeds ${this.options.maxSourceBytes} bytes`);
    }
  }

  async validate(module: CodeModule): Promise<void> {
    this.checkModule(module);
    const limits = resolveLimits(undefined, this.options.maxLimits);
    await this.withEngine((engine) => this.session(engine, module.source, undefined, limits));
  }

  async run(module: CodeModule, input: unknown, limits?: Partial<CodeLimits>): Promise<unknown> {
    this.checkModule(module);
    const resolved = resolveLimits(limits, this.options.maxLimits);
    const inputText = encodeInput(input, this.options.maxInputBytes);
    return this.withEngine((engine) => this.session(engine, module.source, inputText, resolved));
  }

  diagnostics(): RunnerDiagnostics {
    return { ...this.stats, memoryBytes: this.engine && !this.engine.retired ? this.engine.memoryBytes() : 0 };
  }

  dispose(): void {
    this.disposed = true;
    if (this.engine) this.engine.retired = true;
    this.engine = undefined;
  }

  /**
   * One isolated execution: a fresh QuickJS runtime and context, hardened by
   * the prelude, used once and freed. Synchronous from start to end, so no
   * other session can interleave with it.
   */
  private session(
    engine: EngineInstance,
    source: string,
    inputText: string | undefined,
    limits: CodeLimits,
  ): unknown {
    this.stats.sessions++;
    const { stackBytes, maxOutputBytes } = this.options;
    const handles: QuickJSHandle[] = [];
    const own = (h: QuickJSHandle): QuickJSHandle => {
      handles.push(h);
      return h;
    };
    let rt: QuickJSRuntime | undefined;
    let ctx: QuickJSContext | undefined;
    let interrupted = false;
    let unusable = false;
    const deadline = performance.now() + limits.timeMs;
    const limit = (kind: LimitKind): Outcome =>
      new Outcome(limitError(kind, limitDetail(kind, limits, stackBytes)));

    // Turns a helper's tagged string into a value or an outcome.
    const fromTag = (tag: string): string => {
      switch (tag[0]) {
        case 'O':
          return tag.slice(1);
        case 'L': {
          const kind = tag.slice(1);
          if (kind === 'output') {
            throw new Outcome(limitError('output', `The result exceeds ${maxOutputBytes} bytes of JSON text`));
          }
          throw limit(kind === 'stack' ? 'stack' : 'memory');
        }
        case 'F':
          throw new Outcome(failedError(tag.slice(1)));
        default:
          throw new Outcome(failedError('The sandbox returned an unexpected result'));
      }
    };

    engine.watchdog.deadline = deadline + watchdogGrace(limits.timeMs);
    try {
      rt = engine.qjs.newRuntime();
      rt.setMemoryLimit(Math.floor(limits.memoryMb * MiB));
      rt.setMaxStackSize(stackBytes);
      rt.setInterruptHandler(() => {
        if (interrupted || performance.now() > deadline) {
          interrupted = true;
          return true;
        }
        return false;
      });
      // There is no module loader: every import, including a module
      // importing itself by name, fails before anything is looked up.
      rt.setModuleLoader(refuseLoad, refuseNormalize);
      const runtime = rt;
      const context = (ctx = rt.newContext());

      // Everything below runs with the interrupt handler, memory limit and
      // stack limit in force, including any module code reached through
      // getters, proxies or promise jobs while reading results.
      const prelude = context.evalCode(engine.prelude, 'sandbox.js', { type: 'global', strict: true });
      if (prelude.error) {
        own(prelude.error);
        if (interrupted) throw limit('time');
        throw new Outcome(this.engineError(context, prelude.error, limits));
      }
      const helpers = own(prelude.value);
      const helper = (name: string): QuickJSHandle => own(context.getProp(helpers, name));
      const prepare = helper('prepare');
      const invoke = helper('invoke');
      const settle = helper('settle');
      const failure = helper('failure');

      // Calls a helper; any exception that escapes it is described by the failure helper.
      const call = (fn: QuickJSHandle, ...args: QuickJSHandle[]): QuickJSHandle => {
        const result = context.callFunction(fn, context.undefined, ...args);
        if (!result.error) return own(result.value);
        own(result.error);
        if (interrupted) throw limit('time');
        return describe(result.error);
      };
      const describe = (error: QuickJSHandle): QuickJSHandle => {
        const result = context.callFunction(failure, context.undefined, error);
        if (!result.error) return own(result.value);
        own(result.error);
        if (interrupted) throw limit('time');
        throw new Outcome(failedError('An exception was thrown that could not be described'));
      };
      const tagOf = (h: QuickJSHandle): string => {
        if (context.typeof(h) !== 'string') throw new Outcome(failedError('The sandbox returned an unexpected result'));
        return context.getString(h);
      };
      // Ends the session with the outcome described by a failure tag.
      const raise: (h: QuickJSHandle) => never = (h) => {
        fromTag(tagOf(h));
        throw new Outcome(failedError('The sandbox returned an unexpected result'));
      };

      // Runs promise jobs until none are left, under the same limits.
      const drain = (): void => {
        while (runtime.hasPendingJob()) {
          if (performance.now() > deadline) {
            interrupted = true;
            throw limit('time');
          }
          const done = runtime.executePendingJobs(256);
          if (done.error) {
            own(done.error);
            if (interrupted) throw limit('time');
            raise(describe(done.error));
          }
        }
      };

      // Evaluate the module.
      const evaluated = context.evalCode(source, 'module.js', { type: 'module' });
      if (evaluated.error) {
        own(evaluated.error);
        if (interrupted) throw limit('time');
        raise(describe(evaluated.error));
      }
      let namespace = own(evaluated.value);
      let state = context.getPromiseState(namespace);
      if (state.type === 'pending') {
        drain();
        state = context.getPromiseState(namespace);
      }
      if (state.type === 'pending') throw new Outcome(failedError('The module evaluation did not settle'));
      if (state.type === 'rejected') {
        own(state.error);
        raise(describe(state.error));
      }
      if (state.type === 'fulfilled' && !state.notAPromise) namespace = own(state.value);

      const prepared = call(prepare, namespace);
      if (context.typeof(prepared) !== 'function') raise(prepared);
      if (inputText === undefined) return undefined;

      // Call the function.
      const inputHandle = own(context.newString(inputText));
      const maxChars = own(context.newNumber(maxOutputBytes));
      let tag = tagOf(call(invoke, prepared, inputHandle, maxChars));
      if (tag === 'P') {
        drain();
        tag = tagOf(call(settle, maxChars));
      }
      const text = fromTag(tag);
      if (!fitsUtf8(text, maxOutputBytes)) {
        throw new Outcome(limitError('output', `The result exceeds ${maxOutputBytes} bytes of JSON text`));
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new Outcome(failedError('The result is not JSON data'));
      }
    } catch (error) {
      if (error instanceof Outcome) throw error.error;
      // An exception that is not an outcome came out of the engine itself: the
      // watchdog abandoned a run, the host stack overflowed inside the engine,
      // or the engine faulted. Its state cannot be trusted any more.
      unusable = true;
      if (engine.watchdog.fired || interrupted) throw limit('time').error;
      // Host stack exhaustion: RangeError in V8 and JavaScriptCore,
      // InternalError ("too much recursion") in SpiderMonkey.
      if (error instanceof RangeError || (error instanceof Error && error.name === 'InternalError')) {
        throw limit('stack').error;
      }
      throw failedError('The sandbox engine failed while running the module');
    } finally {
      // Freeing runs no module code and takes time bounded by the memory
      // limit, so the watchdog is disarmed first.
      engine.watchdog.deadline = Number.POSITIVE_INFINITY;
      if (!unusable && !engine.watchdog.fired) {
        try {
          for (let i = handles.length - 1; i >= 0; i--) {
            const h = handles[i]!;
            if (h.alive) h.dispose();
          }
          ctx?.dispose();
          rt?.dispose();
        } catch {
          // A runtime refuses to free while objects are still referenced, so
          // this means a handle leaked.
          this.stats.disposeFaults++;
          unusable = true;
        }
      }
      if (unusable || engine.watchdog.fired) {
        this.retire(engine, 'abandoned');
      } else if (engine.memoryBytes() > RECYCLE_MEMORY_BYTES) {
        this.retire(engine, 'recycled');
      }
    }
  }

  /** Classifies an error raised while setting up the sandbox, before any module code ran. */
  private engineError(context: QuickJSContext, error: QuickJSHandle, limits: CodeLimits): CodeError {
    let message = '';
    try {
      const m = context.getProp(error, 'message');
      message = context.typeof(m) === 'string' ? context.getString(m) : '';
      m.dispose();
    } catch {
      message = '';
    }
    if (message === 'out of memory') return limitError('memory', limitDetail('memory', limits, this.options.stackBytes));
    if (message === 'stack overflow') return limitError('stack', limitDetail('stack', limits, this.options.stackBytes));
    return failedError('The sandbox could not be set up');
  }

  private retire(engine: EngineInstance, reason: 'abandoned' | 'recycled'): void {
    if (engine.retired) return;
    engine.retired = true;
    this.stats[reason]++;
    if (this.engine === engine) this.engine = undefined;
  }
}

/**
 * Creates a runner for `js` code modules. Each run gets a fresh QuickJS
 * runtime and context inside a shared WebAssembly instance; see the package
 * README for the isolation and determinism guarantees.
 */
export async function createCodeRunner(options: CodeRunnerOptions = {}): Promise<CodeRunner> {
  const resolved = resolveOptions(options);
  const module = await compileEngine(options.wasmBinary);
  const runner = new Runner(resolved, module);
  await runner.start();
  diagnosticsOf.set(runner, () => runner.diagnostics());
  return runner;
}
