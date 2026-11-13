import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WasmInstrumentError, instrumentWasm } from '../src/instrument.ts';

// A hand-assembled module:
//   (import "env" "tick" (func))
//   (global (mut i32) (i32.const 0))
//   (func $count (export "count") (param i32) (result i32) (local i32)
//     loop
//       local.get 1  i32.const 1  i32.add  local.set 1
//       local.get 1  local.get 0  i32.lt_s  br_if 0
//     end
//     call $tick
//     local.get 1)
//   (func $twice (export "twice") (param i32) (result i32)
//     local.get 0  call $count  i32.const 2  i32.mul)

const u32 = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
};
const name = (s: string): number[] => [...u32(s.length), ...new TextEncoder().encode(s)];
const section = (id: number, body: number[]): number[] => [id, ...u32(body.length), ...body];
const vec = (items: number[][]): number[] => [...u32(items.length), ...items.flat()];
const body = (locals: number[], code: number[]): number[] => {
  const b = [...locals, ...code];
  return [...u32(b.length), ...b];
};

function buildModule(countCode?: number[]): Uint8Array<ArrayBuffer> {
  const count =
    countCode ??
    [0x03, 0x40, 0x20, 0x01, 0x41, 0x01, 0x6a, 0x21, 0x01, 0x20, 0x01, 0x20, 0x00, 0x48, 0x0d, 0x00, 0x0b, 0x10, 0x00, 0x20, 0x01, 0x0b];
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, vec([[0x60, 0x00, 0x00], [0x60, 0x01, 0x7f, 0x01, 0x7f]])),
    ...section(2, vec([[...name('env'), ...name('tick'), 0x00, 0x00]])),
    ...section(3, vec([[0x01], [0x01]])),
    ...section(6, vec([[0x7f, 0x01, 0x41, 0x00, 0x0b]])),
    ...section(7, vec([[...name('count'), 0x00, 0x01], [...name('twice'), 0x00, 0x02]])),
    ...section(10, vec([
      body([0x01, 0x01, 0x7f], count),
      body([0x00], [0x20, 0x00, 0x10, 0x01, 0x41, 0x02, 0x6c, 0x0b]),
    ])),
  ]);
}

async function instantiate(binary: Uint8Array<ArrayBuffer>, poll: () => void, tick = (): void => {}) {
  const { instance } = await WebAssembly.instantiate(binary, { env: { tick }, sandbox: { poll } });
  return instance.exports as { count: (n: number) => number; twice: (n: number) => number };
}

describe('instrumentWasm', () => {
  it('produces a valid module that behaves like the original', async () => {
    const original = buildModule();
    assert.ok(WebAssembly.validate(original));
    const { binary, loops } = instrumentWasm(original, { module: 'sandbox', name: 'poll', interval: 10 });
    assert.equal(loops, 1);
    assert.ok(WebAssembly.validate(binary));
    let ticks = 0;
    const exports = await instantiate(binary, () => {}, () => ticks++);
    assert.equal(exports.count(25), 25);
    assert.equal(exports.twice(21), 42);
    assert.equal(ticks, 2);
  });

  it('calls the poll function once per interval of loop iterations', async () => {
    const { binary } = instrumentWasm(buildModule(), { module: 'sandbox', name: 'poll', interval: 10 });
    let polls = 0;
    const exports = await instantiate(binary, () => polls++);
    exports.count(100);
    assert.equal(polls, 10);
    exports.count(5);
    assert.equal(polls, 10);
    exports.count(5);
    assert.equal(polls, 11);
  });

  it('lets the poll function abandon a long loop', async () => {
    const { binary } = instrumentWasm(buildModule(), { module: 'sandbox', name: 'poll', interval: 1000 });
    let polls = 0;
    const exports = await instantiate(binary, () => {
      if (++polls === 3) throw new Error('stop');
    });
    assert.throws(() => exports.count(0x7fffffff), /stop/);
    assert.equal(polls, 3);
  });

  it('fails closed on instructions it does not know', () => {
    // A SIMD instruction (0xfd prefix) inside the loop.
    const simd = [0x03, 0x40, 0xfd, 0x0c, ...new Array(16).fill(0), 0x1a, 0x0b, 0x20, 0x01, 0x0b];
    assert.throws(() => instrumentWasm(buildModule(simd), { module: 's', name: 'p', interval: 10 }), WasmInstrumentError);
  });

  it('rejects input that is not WebAssembly', () => {
    assert.throws(() => instrumentWasm(new Uint8Array([1, 2, 3]), { module: 's', name: 'p', interval: 10 }), WasmInstrumentError);
    assert.throws(() => instrumentWasm(buildModule(), { module: 's', name: 'p', interval: 0 }), WasmInstrumentError);
  });
});
