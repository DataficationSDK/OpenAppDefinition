import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CodeError, DEFAULT_LIMITS, createCodeRunner } from '../src/index.ts';
import type { CodeModule, CodeRunner } from '../src/index.ts';
import { fn, js, rejectsWith } from './helpers.ts';

let runner: CodeRunner;
before(async () => {
  runner = await createCodeRunner();
});
after(() => runner.dispose());

describe('API', () => {
  it('uses the default limits of the specification', () => {
    assert.deepEqual({ ...DEFAULT_LIMITS }, { timeMs: 100, memoryMb: 32 });
  });

  it('runs the example module from the specification', async () => {
    const scoreWord = js('export default function ({ word }) { return word.length * 2; }');
    assert.equal(await runner.run(scoreWord, { word: 'quartz' }), 12);
  });

  it('returns structured JSON data', async () => {
    const m = fn('(x) => ({ n: x.n + 1, list: [1, "two", true, null, { deep: [] }], s: "\\u00e9\\ud83d\\ude00" })');
    assert.deepEqual(await runner.run(m, { n: 1 }), {
      n: 2,
      list: [1, 'two', true, null, { deep: [] }],
      s: 'é😀',
    });
  });

  it('returns primitives and null', async () => {
    assert.equal(await runner.run(fn('() => "text"'), null), 'text');
    assert.equal(await runner.run(fn('() => -0'), null), 0);
    assert.equal(await runner.run(fn('() => false'), null), false);
    assert.equal(await runner.run(fn('() => null'), null), null);
    assert.equal(await runner.run(fn('(x) => x'), 'input'), 'input');
  });

  it('accepts `export { name as default }` and an object with a null prototype', async () => {
    const m = js('function f(x) { const o = Object.create(null); o.v = x; return o; } export { f as default };');
    assert.deepEqual(await runner.run(m, 3), { v: 3 });
  });

  it('runs concurrent calls independently', async () => {
    const m = fn('(x) => x * x');
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => runner.run(m, i)));
    assert.deepEqual(results, Array.from({ length: 25 }, (_, i) => i * i));
  });
});

describe('unsupported runtimes', () => {
  it('rejects a runtime other than js with code.unsupported', async () => {
    const wasm = { runtime: 'wasm', source: '' } as unknown as CodeModule;
    await rejectsWith(runner.run(wasm, {}), 'code.unsupported', /wasm/);
    await rejectsWith(runner.validate(wasm), 'code.unsupported');
    await rejectsWith(runner.run({ source: 'x' } as unknown as CodeModule, {}), 'code.unsupported');
  });
});

describe('validate', () => {
  it('accepts a module with a callable default export', async () => {
    await runner.validate(js('export default function (x) { return x; }'));
    await runner.validate(js('export default async (x) => x;'));
  });

  it('does not call the function', async () => {
    const start = performance.now();
    await runner.validate(js('export default function () { while (true) {} }'));
    assert.ok(performance.now() - start < DEFAULT_LIMITS.timeMs);
  });

  it('rejects a syntax error', async () => {
    await rejectsWith(runner.validate(js('export default function (')), 'code.failed', /^SyntaxError/);
  });

  it('rejects a module without a default export', async () => {
    await rejectsWith(runner.validate(js('export const x = 1;')), 'code.failed', /no default export/);
  });

  it('rejects a default export that is not a function', async () => {
    await rejectsWith(runner.validate(js('export default 42;')), 'code.failed', /not a function \(it is number\)/);
    await rejectsWith(runner.validate(js('export default null;')), 'code.failed', /it is null/);
    await rejectsWith(runner.validate(js('export default class {}')), 'code.failed', /class/);
  });

  it('rejects a module that imports anything', async () => {
    await rejectsWith(runner.validate(js('import x from "./x.js"; export default () => x;')), 'code.failed', /^ReferenceError: Imports are not available/);
  });

  it('rejects a module whose evaluation throws', async () => {
    await rejectsWith(runner.validate(js('throw new RangeError("bad"); export default () => 1;')), 'code.failed', /^RangeError: bad$/);
  });
});

describe('errors from module code', () => {
  it('reports the name and message of a thrown error', async () => {
    const e = await rejectsWith(runner.run(fn('() => { throw new TypeError("nope"); }'), {}), 'code.failed');
    assert.equal(e.detail, 'TypeError: nope');
    assert.ok(e instanceof CodeError);
  });

  it('reports custom error classes', async () => {
    const m = js('class ScoreError extends Error { constructor(m) { super(m); this.name = "ScoreError"; } } export default () => { throw new ScoreError("bad word"); };');
    await rejectsWith(runner.run(m, {}), 'code.failed', /^ScoreError: bad word$/);
  });

  it('reports engine errors', async () => {
    await rejectsWith(runner.run(fn('(x) => x.a.b'), {}), 'code.failed', /^TypeError: /);
  });

  it('reports thrown values that are not errors', async () => {
    await rejectsWith(runner.run(fn('() => { throw "boom"; }'), {}), 'code.failed', /not an Error was thrown: boom$/);
    await rejectsWith(runner.run(fn('() => { throw 7; }'), {}), 'code.failed', /: 7$/);
    await rejectsWith(runner.run(fn('() => { throw { code: 1 }; }'), {}), 'code.failed', /an object$/);
    await rejectsWith(runner.run(fn('() => { throw undefined; }'), {}), 'code.failed', /undefined$/);
  });

  it('truncates long messages', async () => {
    const e = await rejectsWith(runner.run(fn('() => { throw new Error("x".repeat(100000)); }'), {}), 'code.failed');
    assert.ok((e.detail ?? '').length < 600);
  });

  it('copes with an error whose properties throw', async () => {
    const m = fn('() => { const e = new Error("x"); Object.defineProperty(e, "message", { get() { throw new Error("again"); } }); throw e; }');
    await rejectsWith(runner.run(m, {}), 'code.failed', /could not be described/);
  });
});

describe('data crossing', () => {
  const notJson = async (body: string, detail: RegExp): Promise<void> => {
    await rejectsWith(runner.run(fn(body), {}), 'code.failed', detail);
  };

  it('rejects results that are not JSON data', async () => {
    await notJson('() => undefined', /\$ is undefined/);
    await notJson('() => {}', /\$ is undefined/);
    await notJson('() => () => 1', /\$ is a function/);
    await notJson('() => Symbol("s")', /\$ is a symbol/);
    await notJson('() => 10n', /\$ is a BigInt/);
    await notJson('() => NaN', /non-finite/);
    await notJson('() => ({ a: Infinity })', /\$\.a is a non-finite/);
    await notJson('() => ({ a: [1, undefined] })', /\$\.a\[1\] is undefined/);
    await notJson('() => ({ f() {} })', /\$\.f is a function/);
    await notJson('() => [1, , 3]', /\$\[1\] is a hole/);
    await notJson('() => new Date(0)', /not plain data/);
    await notJson('() => new Map()', /not plain data/);
    await notJson('() => new Uint8Array(2)', /not plain data/);
    await notJson('() => new (class Point { constructor() { this.x = 1; } })()', /not plain data/);
    await notJson('() => Object("boxed")', /not plain data/);
    await notJson('() => ({ [Symbol("k")]: 1 })', /symbol-keyed/);
  });

  it('rejects cycles', async () => {
    await notJson('() => { const a = { b: {} }; a.b.a = a; return a; }', /\$\.b\.a is part of a cycle/);
    await notJson('() => { const a = []; a.push(a); return a; }', /cycle/);
  });

  it('accepts shared references that are not cycles', async () => {
    assert.deepEqual(await runner.run(fn('() => { const s = { v: 1 }; return [s, s]; }'), {}), [{ v: 1 }, { v: 1 }]);
  });

  it('does not call toJSON', async () => {
    await notJson('() => ({ toJSON() { return 1; } })', /\$\.toJSON is a function/);
  });

  it('copies input by value', async () => {
    const input = { list: [1, 2], nested: { x: 1 } };
    const out = await runner.run(fn('(x) => { x.list.push(3); x.nested.x = 2; return x; }'), input);
    assert.deepEqual(input, { list: [1, 2], nested: { x: 1 } });
    assert.deepEqual(out, { list: [1, 2, 3], nested: { x: 2 } });
  });

  it('rejects input that is not JSON data without running the module', async () => {
    const m = fn('() => 1');
    await rejectsWith(runner.run(m, undefined), 'code.failed', /\$ is undefined/);
    await rejectsWith(runner.run(m, { f: () => 1 }), 'code.failed', /\$\.f is a function/);
    await rejectsWith(runner.run(m, { n: 1n }), 'code.failed', /bigint/);
    await rejectsWith(runner.run(m, { n: Number.NaN }), 'code.failed', /non-finite/);
    await rejectsWith(runner.run(m, { d: new Date(0) }), 'code.failed', /not a plain object/);
    await rejectsWith(runner.run(m, [1, , 2]), 'code.failed', /hole/);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    await rejectsWith(runner.run(m, cyclic), 'code.failed', /cycle/);
  });

  it('accepts input nested up to the fixed depth cap and rejects deeper input as a limit', async () => {
    const nest = (depth: number): unknown => {
      let v: unknown = [];
      for (let i = 1; i < depth; i++) v = [v];
      return v;
    };
    const depth = fn('(x) => { let d = 1; while (x.length) { x = x[0]; d++; } return d; }');
    assert.equal(await runner.run(depth, nest(1000)), 1000);
    assert.equal(await runner.run(fn('() => "ok"'), { a: nest(999) }), 'ok');
    await rejectsWith(runner.run(fn('() => "ok"'), { a: nest(1000) }), 'code.limit', /1000 levels/);
    await rejectsWith(runner.run(depth, nest(1001)), 'code.limit', /1000 levels/);
    await rejectsWith(runner.run(depth, nest(100_000)), 'code.limit', /1000 levels/);
  });

  it('carries every string unchanged, including lone surrogates', async () => {
    const odd = '\udc00a\u0000\u2028\ud83d\ude00\ud800';
    assert.deepEqual(await runner.run(fn('(x) => [x, x.length, "\\ud800"]'), odd), [odd, odd.length, '\ud800']);
  });

  it('passes __proto__ keys as plain data', async () => {
    const input = JSON.parse('{"__proto__": {"admin": true}, "name": "x"}') as unknown;
    const out = await runner.run(
      fn('(x) => ({ keys: Object.keys(x), admin: x.admin ?? null, own: Object.getOwnPropertyNames(x.__proto__), clean: ({}).admin === undefined })'),
      input,
    );
    assert.deepEqual(out, { keys: ['__proto__', 'name'], admin: null, own: ['admin'], clean: true });
    assert.equal(({} as Record<string, unknown>).admin, undefined);
  });

  it('returns __proto__ keys as own data without touching host prototypes', async () => {
    const out = (await runner.run(fn('() => JSON.parse(\'{"__proto__": {"polluted": "yes"}}\')'), {})) as Record<string, unknown>;
    assert.deepEqual(Object.keys(out), ['__proto__']);
    assert.equal(Object.getPrototypeOf(out), Object.prototype);
    assert.equal((out as { polluted?: unknown }).polluted, undefined);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});

describe('promises', () => {
  it('awaits a promise that settles through microtasks', async () => {
    assert.equal(await runner.run(fn('async (x) => { for (let i = 0; i < 1000; i++) await null; return x + 1; }'), 1), 2);
    assert.deepEqual(await runner.run(fn('(x) => Promise.resolve([x])'), 5), [5]);
  });

  it('resolves thenables the way await does', async () => {
    assert.equal(await runner.run(fn('() => ({ then(resolve) { resolve(7); } })'), {}), 7);
  });

  it('reports a rejected promise as code.failed', async () => {
    await rejectsWith(runner.run(fn('async () => { throw new RangeError("late"); }'), {}), 'code.failed', /^RangeError: late$/);
  });

  it('reports a promise that never settles as code.failed', async () => {
    await rejectsWith(runner.run(fn('() => new Promise(() => {})'), {}), 'code.failed', /did not settle/);
  });

  it('validates the settled value as JSON data', async () => {
    await rejectsWith(runner.run(fn('async () => () => 1'), {}), 'code.failed', /\$ is a function/);
  });

  it('runs jobs under the time limit', async () => {
    const m = fn('() => { const spin = () => Promise.resolve().then(spin); spin(); return new Promise(() => {}); }');
    await rejectsWith(runner.run(m, {}, { timeMs: 50 }), 'code.limit', /50 ms/);
  });

  it('supports top-level await that settles', async () => {
    assert.equal(await runner.run(js('const k = await Promise.resolve(3); export default (x) => x * k;'), 2), 6);
  });

  it('reports top-level await that never settles as code.failed', async () => {
    await rejectsWith(runner.run(js('await new Promise(() => {}); export default () => 1;'), {}), 'code.failed', /did not settle/);
  });
});

describe('limits and sizes', () => {
  it('rejects invalid limits as a host error', async () => {
    await assert.rejects(runner.run(fn('() => 1'), {}, { timeMs: 0 }), RangeError);
    await assert.rejects(runner.run(fn('() => 1'), {}, { memoryMb: Number.NaN }), RangeError);
  });

  it('runs within a small memory limit', async () => {
    assert.equal(await runner.run(fn('() => 1'), {}, { memoryMb: 1 }), 1);
  });

  it('rejects oversize input without running the module', async () => {
    const small = await createCodeRunner({ maxInputBytes: 64 });
    try {
      await rejectsWith(small.run(fn('() => 1'), { s: 'x'.repeat(100) }), 'code.limit', /64 bytes/);
      await rejectsWith(small.run(fn('() => 1'), { s: 'é'.repeat(30) }), 'code.limit');
      assert.equal(await small.run(fn('() => 1'), { s: 'x'.repeat(10) }), 1);
    } finally {
      small.dispose();
    }
  });

  it('rejects oversize output', async () => {
    const small = await createCodeRunner({ maxOutputBytes: 100 });
    try {
      await rejectsWith(small.run(fn('() => "x".repeat(200)'), {}), 'code.limit', /100 bytes/);
      await rejectsWith(small.run(fn('() => "é".repeat(60)'), {}), 'code.limit');
      assert.equal(await small.run(fn('() => "x".repeat(50)'), {}), 'x'.repeat(50));
    } finally {
      small.dispose();
    }
    await rejectsWith(runner.run(fn('() => "x".repeat(2 * 1024 * 1024)'), {}), 'code.limit', /bytes/);
  });

  it('rejects oversize source', async () => {
    const small = await createCodeRunner({ maxSourceBytes: 100 });
    try {
      await rejectsWith(small.run(js(`export default () => 1; // ${'x'.repeat(200)}`), {}), 'code.limit', /100 bytes/);
      await rejectsWith(small.validate(js(`export default () => 1; // ${'x'.repeat(200)}`)), 'code.limit');
    } finally {
      small.dispose();
    }
  });

  it('caps the limits a module may ask for', async () => {
    const capped = await createCodeRunner({ maxLimits: { timeMs: 50 } });
    try {
      const start = performance.now();
      await rejectsWith(capped.run(fn('() => { while (true) {} }'), {}, { timeMs: 60_000 }), 'code.limit', /50 ms/);
      assert.ok(performance.now() - start < 1000);
    } finally {
      capped.dispose();
    }
  });

  it('rejects calls after dispose', async () => {
    const r = await createCodeRunner();
    r.dispose();
    await assert.rejects(r.run(fn('() => 1'), {}), /disposed/);
  });
});
