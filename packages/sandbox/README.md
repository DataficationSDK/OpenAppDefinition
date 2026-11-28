# @openappdefinition/sandbox

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

Runs OAD code modules (`core.md` section 11) with runtime `js`. A module is an ECMAScript module whose default export is a pure function from JSON input to JSON output. This package is the boundary between that untrusted code and the host.

```ts
import { createCodeRunner, CodeError } from '@openappdefinition/sandbox';

const runner = await createCodeRunner();
const scoreWord = { runtime: 'js', source: 'export default function ({ word }) { return word.length * 2; }' } as const;

await runner.validate(scoreWord);                                  // parses and has a callable default export
await runner.run(scoreWord, { word: 'quartz' });                   // 12
await runner.run(scoreWord, { word: 'quartz' }, { timeMs: 50, memoryMb: 16 });
runner.dispose();
```

Failures are `CodeError`s with `code` set to `code.unsupported` (a runtime other than `js`), `code.limit` (time, memory, stack, or input, output or source size) or `code.failed` (anything else). `detail` says what happened. For an error thrown by module code it is the error's name and message, for example `TypeError: x is not a function`. It never contains host stack traces or host paths.

## Threat model

The module source is untrusted and may be hostile. It is written to escape, to read host state, to make its output depend on something other than its input, to exhaust the host, or to influence a later run. The host process (Node or a browser page) and the host's own input are trusted.

The engine is QuickJS compiled to WebAssembly (`quickjs-emscripten`). Module code runs inside the WebAssembly instance and can only reach the host through the instance's imports, all of which are listed under [Engine](#engine).

## What is guaranteed

**No ambient authority.** The sandbox global object has exactly the properties in `SANDBOX_GLOBALS`: the standard ECMAScript built-ins plus QuickJS's `InternalError`. Anything else a fresh engine context has (in this build, `SharedArrayBuffer`) is deleted before module code runs, so a new global from an engine upgrade is removed rather than exposed. There is no `process`, `require`, `fetch`, timer, console, `WeakRef`, `FinalizationRegistry`, `Atomics` or `WebAssembly`. `import` and `import()` of anything fail, including a module importing itself. `eval` and `Function` exist and reach only the same sandbox global.

**Determinism.** There is no clock and no randomness:

- `Date.now` and `Math.random` do not exist. `Date()`, `new Date()` and `Reflect.construct(Date, [])` throw a `TypeError`. `new Date(...)` with explicit arguments, `Date.UTC` and `Date.parse` work.
- Local time is UTC on every host: `getTimezoneOffset()` is 0, `getHours()` equals `getUTCHours()`, and `toString()` ends in `GMT+0000`.
- Below the JavaScript level, the engine's wall-clock import always returns 0 and its time zone imports report UTC, so no engine path observes the host clock or time zone.

The same module run on the same input with the same limits gives deeply equal output. Floating point follows WebAssembly semantics, which are the same on every host.

**Isolation between runs.** Every call to `run` or `validate` gets a fresh QuickJS runtime and context, which are freed when the call ends. Globals, module state, prototypes, the job queue and the symbol registry do not survive. Runs share one WebAssembly instance (see [limits of the approach](#known-limits)).

**Data crossing.** Only JSON text crosses the boundary in either direction:

- Input is checked on the host before the engine sees it. It must be JSON data: strings, finite numbers, booleans, `null`, arrays without holes and objects whose prototype is a root prototype, with no cycles, nested at most 1000 levels deep. Its JSON text is limited to `maxInputBytes` (default 1 MiB). Input that is too large or too deep is `code.limit`; input that is not JSON data is `code.failed`. Inside the sandbox it is rebuilt with `JSON.parse`, so a `__proto__` key is an ordinary own property.
- The result is serialised inside the sandbox, under the same limits, by a strict serialiser written against intrinsics captured before module code ran. It never calls `toJSON` and never drops or coerces a value. `undefined`, functions, symbols, BigInts, non-finite numbers, array holes, cycles, symbol-keyed properties and objects whose prototype is not `Object.prototype`, `null` or (for arrays) `Array.prototype` make the run fail with `code.failed` and a path such as `$.items[2] is a function`. The JSON text is limited to `maxOutputBytes` (default 1 MiB) and parsed again on the host.
- Getters, proxy traps and `then` methods on the result run inside the sandbox while the time and memory limits are still enforced.

**Promises.** If the function returns a thenable (any object or function whose `then` is callable, which includes every promise), the sandbox resolves it the way `await` would and then runs pending jobs, under the same limits, until the job queue is empty. If the promise has settled by then, its value is the result (or its rejection is a `code.failed`). If it is still pending, the run fails with `code.failed`, because with no timers or I/O nothing could ever settle it. Top-level `await` in the module follows the same rule.

**Limits.** `timeMs` and `memoryMb` default to the specification's 100 ms and 32 MB, and are capped by `maxLimits` (default 10 000 ms and 256 MB).

- Memory: the QuickJS runtime's memory limit. It covers everything the run allocates, including the sandbox's own setup (about 75 KB).
- Time: QuickJS's interrupt handler checks a monotonic clock (`performance.now()`) while bytecode runs, covering module evaluation, the call, job draining and result serialisation. Builtins written in C do not reach that handler (regular expression backtracking, string search, sorting, building error backtraces), so the engine binary is also instrumented: every loop in it counts down a budget and periodically calls a host watchdog. If the watchdog finds the run more than `max(10 ms, timeMs / 4)` past its deadline, it abandons the run by throwing through the engine, and the runner discards that WebAssembly instance and creates a new one for the next call.
- Stack: QuickJS's stack limit (`stackBytes`, default 256 KiB). Some builtins recurse in C without checking that limit (the parser, `JSON.parse`, `JSON.stringify`); deep enough input to them exhausts the host's own stack instead. That is also reported as `code.limit`, and the instance is discarded.

Every limit failure is `code.limit`, comes back within about `1.25 × timeMs` plus the time to unwind, and leaves the runner usable.

**Resource hygiene.** Every engine handle is released on every path. A runtime that still held an object when freed would fail to free; the tests run thousands of mixed calls and check that this never happens and that neither the engine's linear memory nor the host heap grows. An instance whose linear memory has grown past 128 MB (after a run with a large `memoryMb`) is replaced after the run, so memory does not stay high.

## Known limits

- **Shared WebAssembly instance.** Runs reuse one WebAssembly instance and its heap. JavaScript code cannot read memory it did not write, and every run's runtime is freed, but a memory-safety bug in QuickJS could let one run observe or corrupt heap memory left by another run on the same instance. It still could not leave the instance except through the imports listed below.
- **Synchronous execution.** A run blocks the calling thread for up to about `1.25 × timeMs`. A host that must stay responsive (a UI thread, a server event loop) should call the runner from a worker.
- **Watchdog cost.** A run stopped by the watchdog, rather than by the interrupt handler, costs a new engine instance, about 10 ms.
- **`validate` runs top-level code.** Getting the default export requires evaluating the module, so `validate` runs the module's top-level code (under the default limits). It does not call the function.
- **Engine-specific behaviour.** Results are deterministic for a given engine build. Another QuickJS version may differ in error messages, in where it runs out of memory or stack, and in what it supports.
- **Host-dependent recursion depth.** When module code drives one of the builtins above that recurse without checking QuickJS's stack limit (for example `JSON.parse` of a string nested 20 000 levels deep), the depth at which it fails depends on the host's stack size. It always fails with `code.limit`, but on one host the same call may succeed at a depth where another fails.
- **Per-run overhead.** A trivial module takes about 1.1 ms per run on a recent laptop. About 0.3 ms creates the context and about 0.6 ms compiles the hardening prelude, which QuickJS cannot cache across contexts through the API this package uses.
- **Recognising engine imports.** The build minifies its import names, so the clock and time zone imports are recognised by what their code does. A self-test runs on every new instance and loading fails if the clock, time zone or watchdog are not neutralised.

## Engine

The engine binary is `@jitl/quickjs-wasmfile-release-sync` (a dependency of `quickjs-emscripten`). In Node it is found and read automatically. In a browser, pass its bytes as the `wasmBinary` option unless an import map makes `@jitl/quickjs-wasmfile-release-sync/wasm` resolvable.

The instance's imports, which are everything module code could ever reach on the host:

| Import | Behaviour |
| --- | --- |
| wall clock | returns 0 |
| local time, time zone | report UTC |
| timers | throw if called (QuickJS does not call them) |
| interrupt handler | reports whether the run's deadline has passed |
| watchdog poll | abandons the run once the deadline and grace have passed |
| module loader and normaliser | refuse every request |
| heap growth | grows linear memory, up to the runtime's memory limit |
| standard output and error | writes to the host console (QuickJS does not call this for module code) |
| environment | a fixed, fake environment (QuickJS does not read it) |

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `maxInputBytes` | 1 MiB | Largest input, as UTF-8 JSON text. |
| `maxOutputBytes` | 1 MiB | Largest result, as UTF-8 JSON text. |
| `maxSourceBytes` | 1 MiB | Largest module source, as UTF-8. |
| `maxLimits` | 10 000 ms, 256 MB | Ceiling on the limits a module may ask for. |
| `stackBytes` | 256 KiB | Stack available to module code. |
| `wasmBinary` | located automatically | The engine binary, for hosts where it cannot be located. |
