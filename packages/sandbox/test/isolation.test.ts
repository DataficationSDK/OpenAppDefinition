import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { SANDBOX_GLOBALS, createCodeRunner } from '../src/index.ts';
import type { CodeRunner } from '../src/index.ts';
import { fn, js } from './helpers.ts';

let runner: CodeRunner;
before(async () => {
  runner = await createCodeRunner();
});
after(() => runner.dispose());

describe('global object', () => {
  it('has exactly the allowlisted own properties', async () => {
    const keys = (await runner.run(fn('() => Reflect.ownKeys(globalThis).map(String)'), {})) as string[];
    assert.deepEqual([...keys].sort(), [...SANDBOX_GLOBALS].sort());
  });

  it('allowlist is exactly the expected set', () => {
    // Changing this list is a security decision: review any addition.
    assert.deepEqual([...SANDBOX_GLOBALS].sort(), [
      'AggregateError', 'Array', 'ArrayBuffer', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Boolean', 'DataView',
      'Date', 'Error', 'EvalError', 'Float32Array', 'Float64Array', 'Function', 'Infinity', 'Int16Array', 'Int32Array',
      'Int8Array', 'InternalError', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError',
      'ReferenceError', 'Reflect', 'RegExp', 'Set', 'String', 'Symbol', 'Symbol(Symbol.toStringTag)', 'SyntaxError',
      'TypeError', 'URIError', 'Uint16Array', 'Uint32Array', 'Uint8Array', 'Uint8ClampedArray', 'WeakMap', 'WeakSet',
      'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'eval', 'globalThis', 'isFinite',
      'isNaN', 'parseFloat', 'parseInt', 'undefined', 'unescape',
    ].sort());
  });

  it('has no host objects, timers, I/O, threads or garbage collection observers', async () => {
    const names = [
      'process', 'require', 'module', 'exports', 'Buffer', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout',
      'setInterval', 'setImmediate', 'queueMicrotask', 'performance', 'console', 'print', 'std', 'os', 'scriptArgs',
      'crypto', 'navigator', 'window', 'self', 'document', 'location', 'localStorage', 'indexedDB', 'Worker',
      'SharedArrayBuffer', 'Atomics', 'WeakRef', 'FinalizationRegistry', 'WebAssembly', 'Intl', 'structuredClone',
    ];
    const out = await runner.run(fn(`() => ${JSON.stringify(names)}.filter((n) => typeof globalThis[n] !== 'undefined')`), {});
    assert.deepEqual(out, []);
  });
});

describe('determinism', () => {
  it('has no clock', async () => {
    const out = await runner.run(
      fn(`() => {
        const tryIt = (f) => { try { f(); return 'allowed'; } catch (e) { return e.name; } };
        return {
          now: typeof Date.now,
          call: tryIt(() => Date()),
          construct: tryIt(() => new Date()),
          reflect: tryIt(() => Reflect.construct(Date, [])),
          viaConstructor: tryIt(() => new (new Date(0).constructor)()),
          subclass: tryIt(() => new (class extends Date {})()),
          explicit: new Date(Date.UTC(2024, 1, 29, 12)).toISOString(),
          parsed: Date.parse('2024-02-29T12:00:00Z'),
          sameConstructor: new Date(0).constructor === Date && Date.prototype.constructor === Date,
          dateKeys: Object.getOwnPropertyNames(Date).sort(),
        };
      }`),
      {},
    );
    assert.deepEqual(out, {
      now: 'undefined',
      call: 'TypeError',
      construct: 'TypeError',
      reflect: 'TypeError',
      viaConstructor: 'TypeError',
      subclass: 'TypeError',
      explicit: '2024-02-29T12:00:00.000Z',
      parsed: Date.UTC(2024, 1, 29, 12),
      sameConstructor: true,
      dateKeys: ['UTC', 'length', 'name', 'parse', 'prototype'],
    });
  });

  it('has no randomness', async () => {
    assert.deepEqual(await runner.run(fn('() => [typeof Math.random, "random" in Math]'), {}), ['undefined', false]);
  });

  it('uses UTC as local time whatever the host time zone is', async () => {
    const previous = process.env.TZ;
    const probe = fn(`() => [
      new Date(0).getHours(),
      new Date(0).getTimezoneOffset(),
      new Date(2020, 6, 1, 12).getTime() === Date.UTC(2020, 6, 1, 12),
      new Date(Date.UTC(2020, 6, 1, 12)).toString(),
      Date.parse('2020-07-01T12:00:00'),
    ]`);
    const expected = [0, 0, true, 'Wed Jul 01 2020 12:00:00 GMT+0000', Date.UTC(2020, 6, 1, 12)];
    try {
      for (const zone of ['America/New_York', 'Asia/Kolkata', 'Pacific/Chatham', 'UTC']) {
        process.env.TZ = zone;
        assert.deepEqual(await runner.run(probe, {}), expected, zone);
      }
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it('gives deeply equal output for the same module and input', async () => {
    const m = js(`
      export default function ({ words }) {
        const seen = new Map();
        for (const w of words) seen.set(w, (seen.get(w) ?? 0) + 1);
        const scored = words.map((w) => ({ w, s: Math.round(Math.sin(w.length) * 1e6) / 1e6, h: [...w].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7) }));
        scored.sort((a, b) => a.s - b.s || a.w.localeCompare(b.w));
        return {
          scored,
          counts: Object.fromEntries(seen),
          date: new Date(2024, 0, 31).toString(),
          local: new Date(1e12).toLocaleString(),
          sym: String(Symbol('x')),
          fmt: (1234.5678).toFixed(2) + ' ' + (0.1 + 0.2) + ' ' + Math.exp(1) + ' ' + (255).toString(16),
          collator: ['b', 'a', 'C'].sort((x, y) => x.localeCompare(y)),
        };
      }`);
    const input = { words: ['quartz', 'jinx', 'fjord', 'jinx', 'zephyr'] };
    const first = await runner.run(m, input);
    for (let i = 0; i < 5; i++) assert.deepEqual(await runner.run(m, input), first);
  });
});

describe('isolation between runs', () => {
  it('does not keep module state', async () => {
    const m = js('let calls = 0; export default () => ++calls;');
    assert.equal(await runner.run(m, {}), 1);
    assert.equal(await runner.run(m, {}), 1);
  });

  it('does not keep globals or prototype changes', async () => {
    const polluter = fn(`() => {
      globalThis.leak = 'secret';
      Object.prototype.polluted = 'yes';
      Array.prototype.push = function () { return -1; };
      JSON.stringify = () => '"tampered"';
      Object.defineProperty(Object.prototype, 'then', { get() { return (r) => r('hijacked'); }, configurable: true });
      return 1;
    }`);
    const observer = fn(`() => ({
      leak: typeof leak,
      polluted: ({}).polluted ?? null,
      push: [].push(1),
      json: JSON.stringify(1),
      then: typeof ({}).then,
    })`);
    assert.equal(await runner.run(polluter, {}), 1);
    assert.deepEqual(await runner.run(observer, {}), { leak: 'undefined', polluted: null, push: 1, json: '1', then: 'undefined' });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(typeof (globalThis as Record<string, unknown>).leak, 'undefined');
  });

  it('keeps tampering within a run from corrupting its own result channel', async () => {
    const m = fn(`() => {
      Object.prototype.toJSON = () => 'tampered';
      Array.isArray = () => false;
      JSON.stringify = () => 'not json';
      Object.keys = () => [];
      Set.prototype.has = () => true;
      return { a: [1, 2], b: 'ok' };
    }`);
    assert.deepEqual(await runner.run(m, {}), { a: [1, 2], b: 'ok' });
    const m2 = fn(`() => {
      Array.isArray = () => false;
      JSON.stringify = () => 'not json';
      Object.keys = () => [];
      Set.prototype.has = () => true;
      Object.getPrototypeOf = () => null;
      return { a: [1, 2], b: 'ok' };
    }`);
    assert.deepEqual(await runner.run(m2, {}), { a: [1, 2], b: 'ok' });
  });

  it('does not share Symbol registry identity across runs in an observable way', async () => {
    const m = fn('() => { const s = Symbol.for("shared"); return [Symbol.keyFor(s), typeof s]; }');
    assert.deepEqual(await runner.run(m, {}), ['shared', 'symbol']);
    assert.deepEqual(await runner.run(m, {}), ['shared', 'symbol']);
  });
});
