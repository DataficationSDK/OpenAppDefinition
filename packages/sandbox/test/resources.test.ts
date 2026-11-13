import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { CodeError, createCodeRunner } from '../src/index.ts';
import type { CodeModule } from '../src/index.ts';
import { compileEngine, createEngineInstance } from '../src/engine.ts';
import { runnerDiagnostics } from '../src/runner.ts';
import { fn, js } from './helpers.ts';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

describe('handles and memory', () => {
  it('a leaked object handle makes runtime disposal fail, so disposal faults reveal leaks', async () => {
    // Leaked strings and numbers are not caught this way; the next test
    // catches them through memory growth instead.
    const engine = await createEngineInstance(await compileEngine());
    const rt = engine.qjs.newRuntime();
    const ctx = rt.newContext();
    ctx.newObject();
    assert.throws(() => {
      ctx.dispose();
      rt.dispose();
    });
  });

  it('runs thousands of mixed calls without leaking handles or growing memory', async () => {
    const runner = await createCodeRunner();
    type Call = [CodeModule, unknown, object?] | ['validate', CodeModule];
    const calls: Call[] = [
      [fn('(x) => ({ n: x.n + 1, echo: x.payload, list: [x.n, "s", null] })'), { n: 1, payload: 'p'.repeat(32 * 1024) }],
      [fn('() => { throw new Error("e".repeat(400)); }'), { payload: 'q'.repeat(32 * 1024) }],
      [fn('() => { throw "s"; }'), {}],
      [fn('() => ({ f() {} })'), {}],
      [js('export default function ('), {}],
      [fn('async (x) => { await null; return [x]; }'), 1],
      [fn('async () => { throw new TypeError("t"); }'), {}],
      [fn('() => new Promise(() => {})'), {}],
      [fn('function f() { return f(); }'), {}],
      [fn('() => { let s = "x"; for (;;) s += s; }'), {}, { memoryMb: 2 }],
      [fn('() => { for (;;) {} }'), {}, { timeMs: 2 }],
      ['validate', js('export const x = 1;')],
      [fn('() => ({ get a() { throw new Error("g"); } })'), {}],
      [js('import x from "x"; export default () => x;'), {}],
      [fn('(x) => { const o = {}; o.o = o; return o; }'), {}],
    ];
    const outcomes = new Map<string, number>();
    const cycle = async (): Promise<void> => {
      for (const call of calls) {
        let key: string;
        try {
          if (call[0] === 'validate') await runner.validate(call[1]);
          else await runner.run(call[0], call[1], call[2]);
          key = 'ok';
        } catch (e) {
          if (!(e instanceof CodeError)) throw e;
          key = e.code;
        }
        outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
      }
    };
    for (let i = 0; i < 10; i++) await cycle();
    gc();
    const heapBefore = process.memoryUsage().heapUsed;
    const wasmBefore = runnerDiagnostics(runner).memoryBytes;
    const rounds = 200;
    for (let i = 0; i < rounds; i++) await cycle();
    gc();
    const heapGrowth = process.memoryUsage().heapUsed - heapBefore;
    const diagnostics = runnerDiagnostics(runner);
    assert.equal(diagnostics.disposeFaults, 0);
    assert.equal(diagnostics.abandoned, 0);
    assert.equal(diagnostics.instances, 1);
    assert.equal(diagnostics.memoryBytes, wasmBefore, 'engine linear memory grew');
    assert.ok(heapGrowth < 8 * 1024 * 1024, `host heap grew by ${heapGrowth} bytes`);
    assert.deepEqual(Object.fromEntries(outcomes), {
      ok: 2 * (rounds + 10),
      'code.failed': 10 * (rounds + 10),
      'code.limit': 3 * (rounds + 10),
    });
    runner.dispose();
  });

  it('replaces an engine instance whose memory grew large', async () => {
    const runner = await createCodeRunner();
    const big = fn('(mb) => new Uint8Array(mb * 1024 * 1024).length');
    assert.equal(await runner.run(big, 140, { memoryMb: 200, timeMs: 5000 }), 140 * 1024 * 1024);
    assert.equal(runnerDiagnostics(runner).recycled, 1);
    assert.equal(await runner.run(fn('() => 1'), {}), 1);
    assert.ok(runnerDiagnostics(runner).memoryBytes < 64 * 1024 * 1024);
    runner.dispose();
  });
});

describe('engine', () => {
  it('accepts the engine binary as an option', async () => {
    const require = createRequire(import.meta.url);
    const bytes = readFileSync(require.resolve('@jitl/quickjs-wasmfile-release-sync/wasm'));
    const runner = await createCodeRunner({ wasmBinary: bytes });
    assert.equal(await runner.run(fn('(x) => x + 1'), 1), 2);
    runner.dispose();
  });

  it('fails to start with a binary that is not the engine', async () => {
    await assert.rejects(createCodeRunner({ wasmBinary: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]) }));
    // A valid module that instruments cleanly but does not link against the engine's imports.
    const other = Uint8Array.from([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 2, 9, 1, 3, 101, 110, 118, 1, 120, 0, 0, 3, 2, 1, 0, 6, 6, 1,
      0x7f, 1, 0x41, 0, 0x0b, 10, 4, 1, 2, 0, 0x0b,
    ]);
    assert.ok(WebAssembly.validate(other));
    await assert.rejects(createCodeRunner({ wasmBinary: other }));
  });

  it('passes its self-test when the host is in another time zone', async () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = 'Australia/Lord_Howe';
      const runner = await createCodeRunner();
      assert.deepEqual(await runner.run(fn('() => new Date(2021, 9, 3, 2, 30).toISOString()'), {}), '2021-10-03T02:30:00.000Z');
      runner.dispose();
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it('caps stack depth with the stackBytes option', async () => {
    const depth = fn('() => { let d = 0; const f = () => { d++; f(); }; try { f(); } catch (e) {} return d; }');
    const shallow = await createCodeRunner({ stackBytes: 32 * 1024 });
    const normal = await createCodeRunner();
    const a = (await shallow.run(depth, {})) as number;
    const b = (await normal.run(depth, {})) as number;
    assert.ok(a > 10 && a < b, `${a} < ${b}`);
    shallow.dispose();
    normal.dispose();
  });
});

describe('benchmark', () => {
  it('per-run time for a trivial module', async (t) => {
    const runner = await createCodeRunner();
    const scoreWord = js('export default function ({ word }) { return word.length * 2; }');
    for (let i = 0; i < 100; i++) await runner.run(scoreWord, { word: 'warmup' });
    const samples: number[] = [];
    for (let i = 0; i < 500; i++) {
      const start = performance.now();
      await runner.run(scoreWord, { word: 'quartz' });
      samples.push(performance.now() - start);
    }
    samples.sort((x, y) => x - y);
    const mean = samples.reduce((s, x) => s + x, 0) / samples.length;
    const at = (q: number): number => samples[Math.floor(q * (samples.length - 1))]!;
    const line = `trivial module: mean ${(mean * 1000).toFixed(0)} us, median ${(at(0.5) * 1000).toFixed(0)} us, p95 ${(at(0.95) * 1000).toFixed(0)} us over ${samples.length} runs`;
    t.diagnostic(line);
    console.log(line);
    runner.dispose();
  });
});
