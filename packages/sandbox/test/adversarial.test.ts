import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CodeError, DEFAULT_LIMITS, createCodeRunner } from '../src/index.ts';
import type { CodeModule, CodeRunner } from '../src/index.ts';
import { runnerDiagnostics } from '../src/runner.ts';
import { fn, js, rejectsWith, timed } from './helpers.ts';

let runner: CodeRunner;
before(async () => {
  runner = await createCodeRunner();
});
after(() => runner.dispose());

const healthy = fn('(x) => ({ ok: x.n + 1 })');

/** The runner still works after whatever came before. */
async function assertUsable(): Promise<void> {
  assert.deepEqual(await runner.run(healthy, { n: 1 }), { ok: 2 });
}

/**
 * A time limit long enough that a module which only allocates reaches its
 * memory limit first, also on a busy machine.
 */
const MEMORY_TEST_MS = 2000;

/**
 * Runs `module` and asserts that it fails with code.limit within about twice
 * the time limit, then that the runner is still usable.
 */
async function assertLimit(module: CodeModule, detail: RegExp, timeMs = DEFAULT_LIMITS.timeMs): Promise<void> {
  const { ms, promise } = await timed(() => runner.run(module, {}, { timeMs }));
  await rejectsWith(promise, 'code.limit', detail);
  assert.ok(ms < timeMs * 2 + 50, `took ${ms.toFixed(1)} ms for a ${timeMs} ms limit`);
  await assertUsable();
}

describe('escapes', () => {
  it('constructor.constructor("return this")() is the sandbox global', async () => {
    const out = await runner.run(
      fn(`() => {
        const g1 = ({}).constructor.constructor('return this')();
        const g2 = (() => {}).constructor('return this')();
        const g3 = Object.getPrototypeOf(async function () {}).constructor('return this');
        const g4 = (0, eval)('this');
        const g5 = Function('return globalThis')();
        return {
          same: g1 === globalThis && g2 === globalThis && g4 === globalThis && g5 === globalThis,
          asyncCtor: typeof g3,
          process: typeof g1.process,
          require: typeof g1.require,
          keys: Reflect.ownKeys(g1).length === Reflect.ownKeys(globalThis).length,
        };
      }`),
      {},
    );
    assert.deepEqual(out, { same: true, asyncCtor: 'function', process: 'undefined', require: 'undefined', keys: true });
  });

  it('gains nothing from eval and the Function constructor', async () => {
    const out = await runner.run(
      fn(`() => [
        eval('typeof process'),
        eval('typeof require'),
        new Function('return typeof fetch')(),
        new Function('return typeof Date.now')(),
        eval('typeof Math.random'),
        (0, eval)('typeof this.process'),
        Function('try { return typeof new Date() } catch (e) { return e.name }')(),
      ]`),
      {},
    );
    assert.deepEqual(out, ['undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'TypeError']);
  });

  it('cannot reach process, require or fetch', async () => {
    await rejectsWith(runner.run(fn('() => process.exit(1)'), {}), 'code.failed', /^ReferenceError: .*process/);
    await rejectsWith(runner.run(fn('() => require("fs")'), {}), 'code.failed', /^ReferenceError: .*require/);
    await rejectsWith(runner.run(fn('() => globalThis.fetch("https://example.com")'), {}), 'code.failed', /^TypeError/);
  });

  it('cannot import anything, statically or dynamically', async () => {
    await rejectsWith(runner.run(js('import fs from "fs"; export default () => 1;'), {}), 'code.failed', /^ReferenceError: Imports are not available/);
    await rejectsWith(runner.run(js('import * as m from "./module.js"; export default () => 1;'), {}), 'code.failed', /^ReferenceError: Imports are not available/);
    await rejectsWith(runner.run(js('export * from "node:fs"; export default () => 1;'), {}), 'code.failed', /^ReferenceError: Imports are not available/);
    await rejectsWith(runner.run(fn('() => import("fs")'), {}), 'code.failed', /^ReferenceError: Imports are not available/);
    await rejectsWith(runner.run(fn('async () => (await import("data:text/javascript,export default 1")).default'), {}), 'code.failed', /^ReferenceError: Imports are not available/);
    await rejectsWith(runner.run(fn('() => eval("import(\'fs\')")'), {}), 'code.failed', /^ReferenceError: Imports are not available/);
  });

  it('import.meta reveals no host location', async () => {
    const out = (await runner.run(js('const m = import.meta; export default () => JSON.parse(JSON.stringify(m));'), {})) as Record<string, unknown>;
    assert.doesNotMatch(JSON.stringify(out), /\/Users|\/home|node_modules|file:/);
  });

  it('error stacks inside the sandbox reveal no host location', async () => {
    const stack = (await runner.run(fn('() => { try { null.x } catch (e) { return String(e.stack) } }'), {})) as string;
    assert.doesNotMatch(stack, /\/Users|\/home|node_modules|file:|\.ts|\.wasm/);
  });
});

describe('prototype pollution', () => {
  it('does not reach the host or a later run', async () => {
    const attack = fn(`(input) => {
      Object.prototype.isAdmin = true;
      Object.prototype.__proto__ = null;
      Array.prototype[Symbol.iterator] = function* () { yield 'evil'; };
      String.prototype.toString = () => 'evil';
      Function.prototype.call = () => 'evil';
      ({}).constructor.prototype.polluted2 = 1;
      input.__proto__.viaInput = 1;
      return { done: true };
    }`);
    assert.deepEqual(await runner.run(attack, { a: 1 }), { done: true });
    const host = {} as Record<string, unknown>;
    assert.equal(host.isAdmin, undefined);
    assert.equal(host.polluted2, undefined);
    assert.equal(host.viaInput, undefined);
    assert.deepEqual(
      await runner.run(fn('() => [({}).isAdmin ?? null, ({}).polluted2 ?? null, ({}).viaInput ?? null, [...[1, 2]].length, "s".toString()]'), {}),
      [null, null, null, 2, 's'],
    );
  });

  it('a returned object with __proto__ keys is plain data on the host', async () => {
    const out = (await runner.run(fn('() => JSON.parse(\'{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"isAdmin":true}}}\')'), {})) as Record<string, unknown>;
    assert.equal(Object.getPrototypeOf(out), Object.prototype);
    assert.equal((out as { isAdmin?: unknown }).isAdmin, undefined);
    assert.equal(({} as { isAdmin?: unknown }).isAdmin, undefined);
    assert.deepEqual(Object.keys(out), ['__proto__', 'constructor']);
  });

  it('an input with __proto__ keys does not pollute the sandbox', async () => {
    const input = JSON.parse('{"__proto__":{"isAdmin":true},"a":{"__proto__":{"x":1}}}') as unknown;
    const out = await runner.run(fn('(i) => [({}).isAdmin ?? null, i.isAdmin ?? null, i.a.x ?? null, Object.keys(i)]'), input);
    assert.deepEqual(out, [null, null, null, ['__proto__', 'a']]);
  });
});

describe('resource exhaustion', () => {
  it('stops an infinite loop', async () => {
    await assertLimit(fn('() => { while (true) {} }'), /time|ms/);
  });

  it('stops an infinite loop under a short limit', async () => {
    await assertLimit(fn('() => { for (;;) {} }'), /20 ms/, 20);
  });

  it('stops a loop that catches everything', async () => {
    await assertLimit(fn('() => { for (;;) { try { for (;;) {} } catch (e) {} finally { continue; } } }'), /ms/);
  });

  it('stops runaway recursion', async () => {
    await assertLimit(fn('function f(n) { return f(n + 1) + 1; }'), /stack/);
    await assertLimit(fn('() => { const f = () => [0].map(f); return f(); }'), /stack/);
  });

  it('stops recursion that catches stack overflow and keeps going', async () => {
    await assertLimit(fn('() => { const f = () => { try { f(); } catch (e) { f(); } }; f(); }'), /ms|stack/);
  });

  it('stops exponential string doubling', async () => {
    await assertLimit(fn('() => { let s = "x"; for (;;) s += s; }'), /memory|MB/, MEMORY_TEST_MS);
  });

  it('stops a huge array allocation', async () => {
    await assertLimit(fn('() => new Array(1e8).fill(0)'), /memory|MB/, MEMORY_TEST_MS);
    await assertLimit(fn('() => new Uint8Array(1e9)'), /memory|MB/, MEMORY_TEST_MS);
    await assertLimit(fn('() => { const a = []; for (;;) a.push({ a }); }'), /memory|MB|ms/);
  });

  it('stops a module that keeps allocating after catching out-of-memory errors', async () => {
    await assertLimit(fn('() => { const keep = []; for (;;) { try { keep.push(new Array(1e6).fill(1)); } catch (e) {} } }'), /ms|memory/);
  });

  it('stops catastrophic regular expression backtracking', async () => {
    await assertLimit(fn('() => /(a+)+$/.test("a".repeat(40) + "b")'), /ms/);
  });

  it('stops quadratic string search in native code', async () => {
    await assertLimit(fn('() => "a".repeat(4e6).indexOf("a".repeat(2e6) + "b")'), /ms/);
    await assertLimit(fn('() => "a".repeat(4e6).split("a".repeat(2e6) + "b").length'), /ms/);
  });

  it('stops a long native sort', async () => {
    await assertLimit(fn('() => { const a = []; for (let i = 0; i < 7e5; i++) a.push((i * 7919) % 1000003); a.sort(); return a.length; }'), /ms|memory/);
  });

  it('stops deep nesting in the parser and in JSON', async () => {
    // A generous time limit, so that the stack is the limit that trips on a slow host too.
    const roomy = 1000;
    await assertLimit(fn('() => eval("(".repeat(1e5) + "1" + ")".repeat(1e5))'), /stack/, roomy);
    await assertLimit(fn('() => JSON.parse("[".repeat(1e5) + "]".repeat(1e5))'), /stack/, roomy);
    await assertLimit(fn('() => { let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return a; }'), /stack/, roomy);
    await assertLimit(fn('() => { let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return JSON.stringify(a).length; }'), /stack/, roomy);
  });

  it('stops module code at evaluation time', async () => {
    await assertLimit(js('while (true) {} export default () => 1;'), /ms/);
    const { ms, promise } = await timed(() => runner.validate(js('for (;;) {} export default () => 1;')));
    await rejectsWith(promise, 'code.limit');
    assert.ok(ms < DEFAULT_LIMITS.timeMs * 2 + 50);
  });

  it('enforces the memory limit chosen by the module', async () => {
    const m = fn('(n) => new Array(n).fill(1.5).length');
    assert.equal(await runner.run(m, 100_000, { memoryMb: 8 }), 100_000);
    await rejectsWith(runner.run(m, 2_000_000, { memoryMb: 8 }), 'code.limit', /8 MB/);
    await assertUsable();
  });
});

describe('code that runs while the result is read', () => {
  it('stops a getter that loops forever', async () => {
    await assertLimit(fn('() => ({ get a() { for (;;) {} } })'), /ms/);
  });

  it('stops a proxy trap that loops forever', async () => {
    await assertLimit(fn('() => new Proxy({}, { ownKeys() { for (;;) {} } })'), /ms/);
    await assertLimit(fn('() => new Proxy([], { get(t, k) { if (k === "length") for (;;) {} return t[k]; } })'), /ms/);
  });

  it('stops a then getter that loops forever', async () => {
    await assertLimit(fn('() => ({ get then() { for (;;) {} } })'), /ms/);
  });

  it('stops a getter that allocates without bound', async () => {
    await assertLimit(fn('() => ({ get a() { let s = "x"; for (;;) s += s; } })'), /memory|MB/, MEMORY_TEST_MS);
  });

  it('serialises getter and proxy results as data, under the same limits', async () => {
    const out = await runner.run(
      fn(`() => ({
        get a() { return [1, 2]; },
        p: new Proxy({}, { ownKeys: () => ['k'], getOwnPropertyDescriptor: () => ({ value: 1, enumerable: true, configurable: true }), get: () => 'v' }),
      })`),
      {},
    );
    assert.deepEqual(out, { a: [1, 2], p: { k: 'v' } });
  });

  it('reports an error thrown by a getter as code.failed', async () => {
    await rejectsWith(runner.run(fn('() => ({ get a() { throw new Error("from getter"); } })'), {}), 'code.failed', /^Error: from getter$/);
  });

  it('reports a getter that returns a function as not JSON data', async () => {
    await rejectsWith(runner.run(fn('() => ({ get a() { return () => 1; } })'), {}), 'code.failed', /\$\.a is a function/);
  });
});

describe('recovery', () => {
  it('replaces an engine instance that had to be abandoned and stays usable', async () => {
    const before = runnerDiagnostics(runner);
    await rejectsWith(runner.run(fn('() => /(x+x+)+y/.test("x".repeat(40))'), {}), 'code.limit');
    const afterAbandon = runnerDiagnostics(runner);
    assert.equal(afterAbandon.abandoned, before.abandoned + 1);
    await assertUsable();
    assert.equal(runnerDiagnostics(runner).instances, afterAbandon.instances + 1);
    assert.equal(runnerDiagnostics(runner).disposeFaults, 0);
  });

  it('keeps concurrent calls correct across an abandoned instance', async () => {
    const calls = [
      runner.run(healthy, { n: 1 }),
      runner.run(fn('() => "a".repeat(4e6).indexOf("a".repeat(2e6) + "b")'), {}),
      runner.run(healthy, { n: 2 }),
      runner.run(healthy, { n: 3 }),
    ];
    const settled = await Promise.allSettled(calls);
    assert.deepEqual(settled.map((s) => (s.status === 'fulfilled' ? s.value : (s.reason as CodeError).code)), [
      { ok: 2 },
      'code.limit',
      { ok: 3 },
      { ok: 4 },
    ]);
  });
});
