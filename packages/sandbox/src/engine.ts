// Loading and instantiating the QuickJS WebAssembly engine.
//
// The engine binary is the one shipped with quickjs-emscripten's release
// build. Before it is compiled it is instrumented (see instrument.ts) so that
// every loop polls a host watchdog. When it is instantiated, the few imports
// through which the engine reads host state are replaced:
//
// - the wall clock reads as 0, so no path inside the engine can observe time;
// - local time is UTC, so `Date` methods that use the local time zone give the
//   same answer on every host.
//
// Those imports are identified by what they do, since the build minifies their
// names, and a self-test runs on every new instance. If anything does not match
// expectations, loading fails rather than running with host state exposed.

import { RELEASE_SYNC, newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten';
import type { QuickJSWASMModule } from 'quickjs-emscripten';
import { instrumentWasm } from './instrument.ts';
import { GLOBAL_KEYS_SOURCE, preludeSource } from './prelude.ts';

const POLL_MODULE = 'sandbox';
const POLL_NAME = 'poll';
const POLL_INTERVAL = 10_000;
const ENGINE_PACKAGE = '@jitl/quickjs-wasmfile-release-sync';
const ENGINE_FILE = 'dist/emscripten-module.wasm';

export class EngineLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineLoadError';
  }
}

/** Thrown by the watchdog to abandon execution inside the engine. */
export class WatchdogInterrupt extends Error {
  constructor() {
    super('watchdog deadline passed');
    this.name = 'WatchdogInterrupt';
  }
}

export interface Watchdog {
  /** performance.now() value after which the next poll abandons execution. */
  deadline: number;
  /** Set once a poll has abandoned execution; the instance is then unusable. */
  fired: boolean;
  /** Number of polls so far. */
  polls: number;
}

export interface EngineInstance {
  readonly qjs: QuickJSWASMModule;
  readonly watchdog: Watchdog;
  /** Current size of the instance's linear memory in bytes. */
  memoryBytes(): number;
  /** The hardening prelude for contexts of this instance. */
  readonly prelude: string;
  /** Set when the instance must not be used again. */
  retired: boolean;
}

type BuiltinLoader = (id: string) => unknown;
interface NodeFs {
  readFileSync(path: URL): Uint8Array;
  existsSync(path: URL): boolean;
}

function nodeFs(): NodeFs | undefined {
  const proc = (globalThis as { process?: { getBuiltinModule?: BuiltinLoader } }).process;
  const load = proc?.getBuiltinModule;
  if (typeof load !== 'function') return undefined;
  return load.call(proc, 'node:fs') as NodeFs | undefined;
}

function engineUrlCandidates(): URL[] {
  const urls: URL[] = [];
  try {
    urls.push(new URL(import.meta.resolve(`${ENGINE_PACKAGE}/wasm`)));
  } catch {
    // Not resolvable from here; try next to quickjs-emscripten below.
  }
  try {
    const qjs = new URL(import.meta.resolve('quickjs-emscripten'));
    // <root>/quickjs-emscripten/dist/index.mjs -> <root>/@jitl/... (hoisted or pnpm layout)
    urls.push(new URL(`../../${ENGINE_PACKAGE}/${ENGINE_FILE}`, qjs));
    // <root>/quickjs-emscripten/node_modules/@jitl/... (nested layout)
    urls.push(new URL(`../node_modules/${ENGINE_PACKAGE}/${ENGINE_FILE}`, qjs));
  } catch {
    // Nothing more to try.
  }
  return urls;
}

async function loadEngineBinary(): Promise<Uint8Array> {
  const candidates = engineUrlCandidates();
  const fs = nodeFs();
  for (const url of candidates) {
    if (url.protocol === 'file:' && fs) {
      if (fs.existsSync(url)) return new Uint8Array(fs.readFileSync(url));
      continue;
    }
    if (url.protocol === 'file:') continue;
    try {
      const response = await fetch(url);
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
    } catch {
      // Try the next location.
    }
  }
  throw new EngineLoadError(
    `Cannot locate the QuickJS engine binary (${ENGINE_PACKAGE}/${ENGINE_FILE}); pass it as the wasmBinary option`,
  );
}

let defaultModule: Promise<WebAssembly.Module> | undefined;

/** Instruments and compiles an engine binary. */
export async function compileEngine(binary?: ArrayBuffer | ArrayBufferView): Promise<WebAssembly.Module> {
  if (binary === undefined) {
    defaultModule ??= loadEngineBinary().then((bytes) => compileEngine(bytes));
    const pending = defaultModule;
    pending.catch(() => {
      if (defaultModule === pending) defaultModule = undefined;
    });
    return pending;
  }
  const bytes =
    binary instanceof Uint8Array
      ? binary
      : ArrayBuffer.isView(binary)
        ? new Uint8Array(binary.buffer, binary.byteOffset, binary.byteLength)
        : new Uint8Array(binary);
  let instrumented: Uint8Array<ArrayBuffer>;
  try {
    instrumented = instrumentWasm(bytes, { module: POLL_MODULE, name: POLL_NAME, interval: POLL_INTERVAL }).binary;
  } catch (e) {
    throw new EngineLoadError(`Cannot instrument the engine binary: ${(e as Error).message}`);
  }
  return WebAssembly.compile(instrumented);
}

// struct tm on wasm32 (musl): eleven 32-bit fields.
const TM_SEC = 0;
const TM_MIN = 1;
const TM_HOUR = 2;
const TM_MDAY = 3;
const TM_MON = 4;
const TM_YEAR = 5;
const TM_WDAY = 6;
const TM_YDAY = 7;
const TM_ISDST = 8;
const TM_GMTOFF = 9;

type ImportFunction = (...args: unknown[]) => unknown;

function sourceOf(fn: ImportFunction): string {
  try {
    return Function.prototype.toString.call(fn);
  } catch {
    return '';
  }
}

/**
 * Replaces the engine imports that expose the host clock and time zone.
 * `memory` gives access to the instance's linear memory once it exists.
 */
function neutraliseHostImports(imports: WebAssembly.Imports, memory: () => WebAssembly.Memory): void {
  let localtime = 0;
  let tzset = 0;
  let clock = 0;
  const i32 = (): Int32Array => new Int32Array(memory().buffer);
  const u8 = (): Uint8Array => new Uint8Array(memory().buffer);

  for (const moduleName of Object.keys(imports)) {
    const mod = imports[moduleName] as Record<string, unknown>;
    for (const field of Object.keys(mod)) {
      const value = mod[field];
      if (typeof value !== 'function') continue;
      const original = value as ImportFunction;
      const src = sourceOf(original);
      const readsZone = src.includes('getTimezoneOffset');
      if (readsZone && src.includes('getDay')) {
        // localtime: let the original fill in struct tm, then rewrite it as UTC.
        localtime++;
        mod[field] = (...args: unknown[]): unknown => {
          const result = original(...args);
          const tm = (args[args.length - 1] as number) >> 2;
          const view = i32();
          const local = new Date(0);
          local.setUTCFullYear(view[tm + TM_YEAR]! + 1900, view[tm + TM_MON]!, view[tm + TM_MDAY]!);
          local.setUTCHours(view[tm + TM_HOUR]!, view[tm + TM_MIN]!, view[tm + TM_SEC]!, 0);
          const utc = new Date(local.getTime() - view[tm + TM_GMTOFF]! * 1000);
          const startOfYear = new Date(0);
          startOfYear.setUTCFullYear(utc.getUTCFullYear(), 0, 1);
          view[tm + TM_SEC] = utc.getUTCSeconds();
          view[tm + TM_MIN] = utc.getUTCMinutes();
          view[tm + TM_HOUR] = utc.getUTCHours();
          view[tm + TM_MDAY] = utc.getUTCDate();
          view[tm + TM_MON] = utc.getUTCMonth();
          view[tm + TM_YEAR] = utc.getUTCFullYear() - 1900;
          view[tm + TM_WDAY] = utc.getUTCDay();
          view[tm + TM_YDAY] = Math.floor((utc.getTime() - startOfYear.getTime()) / 86_400_000);
          view[tm + TM_ISDST] = 0;
          view[tm + TM_GMTOFF] = 0;
          return result;
        };
      } else if (readsZone) {
        // tzset: report UTC with no daylight saving time.
        tzset++;
        mod[field] = (...args: unknown[]): unknown => {
          const result = original(...args);
          const view = i32();
          const bytes = u8();
          if (typeof args[0] === 'number') view[args[0] >> 2] = 0;
          if (typeof args[1] === 'number') view[args[1] >> 2] = 0;
          for (const ptr of args.slice(2)) {
            if (typeof ptr === 'number' && ptr > 0) bytes.set([0x55, 0x54, 0x43, 0x00], ptr);
          }
          return result;
        };
      } else if (/\bDate\.now\(\)/.test(src)) {
        // The wall clock: always the epoch.
        clock++;
        mod[field] = (): number => 0;
      } else if (/\bDate\b|performance|setTimeout|setInterval|crypto|getRandomValues/.test(src)) {
        // Timers, entropy or any other use of the clock. QuickJS does not
        // call these; if a build ever does, the call fails instead of
        // reaching the host.
        mod[field] = (): never => {
          throw new EngineLoadError(`The engine called ${moduleName}.${field}, which would reach host state`);
        };
      }
    }
  }
  if (localtime !== 1 || tzset !== 1 || clock !== 1) {
    throw new EngineLoadError('The engine build does not have the expected clock and time zone imports');
  }
}

function findImportedMemory(imports: WebAssembly.Imports): WebAssembly.Memory | undefined {
  for (const moduleName of Object.keys(imports)) {
    const mod = imports[moduleName] as Record<string, unknown>;
    for (const field of Object.keys(mod)) {
      const value = mod[field];
      if (value instanceof WebAssembly.Memory) return value;
    }
  }
  return undefined;
}

function findExportedMemory(instance: WebAssembly.Instance): WebAssembly.Memory | undefined {
  for (const value of Object.values(instance.exports)) {
    if (value instanceof WebAssembly.Memory) return value;
  }
  return undefined;
}

const SELF_TEST = `[
  Date.now(),
  new Date(2020, 0, 1, 12, 30).getTime() === Date.UTC(2020, 0, 1, 12, 30),
  new Date(Date.UTC(2020, 6, 1)).getTimezoneOffset(),
  new Date(Date.UTC(2020, 0, 1)).getTimezoneOffset(),
  new Date(Date.UTC(1969, 6, 20, 20, 17)).getHours(),
  Date.parse('2020-03-29T01:30:00') === Date.UTC(2020, 2, 29, 1, 30),
  new Date(Date.UTC(2024, 11, 31)).toString(),
  (() => { let n = 0; for (let i = 0; i < 100000; i++) n += i; return n; })(),
].join('|')`;
const SELF_TEST_EXPECTED = '0|true|0|0|20|true|Tue Dec 31 2024 00:00:00 GMT+0000|4999950000';

/**
 * Checks that the clock, time zone and watchdog are neutralised, and returns
 * the global keys of a fresh context.
 */
function selfTest(qjs: QuickJSWASMModule, watchdog: Watchdog): string[] {
  const rt = qjs.newRuntime();
  const ctx = rt.newContext();
  let text = '';
  let globals: unknown;
  try {
    const before = watchdog.polls;
    const result = ctx.evalCode(`JSON.stringify([${SELF_TEST}, ${GLOBAL_KEYS_SOURCE}])`, 'self-test.js');
    if (result.error) {
      result.error.dispose();
    } else {
      [text, globals] = JSON.parse(ctx.getString(result.value)) as [string, unknown];
      result.value.dispose();
    }
    if (watchdog.polls === before) text += '|no polls';
  } finally {
    ctx.dispose();
    rt.dispose();
  }
  if (text !== SELF_TEST_EXPECTED || !Array.isArray(globals) || !globals.every((k) => typeof k === 'string')) {
    throw new EngineLoadError('The engine failed its self-test: the clock, time zone or watchdog is not neutralised');
  }
  return globals as string[];
}

/** Creates a fresh engine instance from a compiled, instrumented module. */
export async function createEngineInstance(module: WebAssembly.Module): Promise<EngineInstance> {
  const watchdog: Watchdog = { deadline: Number.POSITIVE_INFINITY, fired: false, polls: 0 };
  let memory: WebAssembly.Memory | undefined;
  const getMemory = (): WebAssembly.Memory => {
    if (!memory) throw new EngineLoadError('The engine memory is not available');
    return memory;
  };
  const poll = (): void => {
    watchdog.polls++;
    if (watchdog.fired || performance.now() > watchdog.deadline) {
      watchdog.fired = true;
      throw new WatchdogInterrupt();
    }
  };
  // Emscripten neither reports a rejected instantiation nor settles its own
  // promise in that case, so failures are reported through this one.
  let fail: (error: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const never = new Promise<never>(() => {});
  const variant = newVariant(RELEASE_SYNC, {
    emscriptenModule: {
      instantiateWasm(imports, onSuccess) {
        try {
          memory = findImportedMemory(imports);
          neutraliseHostImports(imports, getMemory);
          imports[POLL_MODULE] = { [POLL_NAME]: poll };
        } catch (error) {
          fail(error);
          return never;
        }
        return WebAssembly.instantiate(module, imports).then(
          (instance) => {
            memory ??= findExportedMemory(instance);
            onSuccess(instance);
            return instance.exports;
          },
          (error: unknown) => {
            fail(error);
            return never;
          },
        );
      },
    },
  });
  const qjs = await Promise.race([newQuickJSWASMModuleFromVariant(variant), failed]);
  const globals = selfTest(qjs, watchdog);
  return {
    qjs,
    watchdog,
    prelude: preludeSource(globals),
    memoryBytes: () => memory?.buffer.byteLength ?? 0,
    retired: false,
  };
}
