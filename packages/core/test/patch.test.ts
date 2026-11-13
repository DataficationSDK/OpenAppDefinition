import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PatchError, applyPatch, deepEqualJson, diff, invertPatch } from '../src/patch.ts';
import type { PatchOperation } from '../src/patch.ts';

function codeOf(fn: () => unknown): { code: string; index: number } {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof PatchError, `expected PatchError, got ${String(e)}`);
    return { code: e.code, index: e.index };
  }
  assert.fail('expected a PatchError');
}

test('applyPatch never mutates its inputs and shares untouched parts', () => {
  const doc = { a: { x: [1, 2] }, b: { y: 1 } };
  const ops: PatchOperation[] = [{ op: 'add', path: '/a/x/-', value: { z: 1 } }];
  const snapshot = JSON.stringify({ doc, ops });
  const out = applyPatch(doc, ops) as typeof doc;
  assert.equal(JSON.stringify({ doc, ops }), snapshot);
  assert.equal(out.b, doc.b, 'untouched members are shared');
  assert.notEqual(out.a, doc.a);
  (out.a.x[2] as unknown as Record<string, number>)['z'] = 99;
  assert.equal((ops[0] as { value: { z: number } }).value.z, 1, 'inserted values are copies');
});

test('error codes', () => {
  assert.deepEqual(codeOf(() => applyPatch({}, [{ op: 'nope' } as unknown as PatchOperation])), { code: 'patch.invalidOperation', index: 0 });
  assert.deepEqual(codeOf(() => applyPatch({}, [{ op: 'remove', path: 'x' }])), { code: 'patch.invalidOperation', index: 0 });
  assert.deepEqual(codeOf(() => applyPatch({}, [{ op: 'add', path: '/a' } as unknown as PatchOperation])), { code: 'patch.invalidOperation', index: 0 });
  assert.deepEqual(codeOf(() => applyPatch({ a: 1 }, [{ op: 'test', path: '/a', value: 1 }, { op: 'remove', path: '/b' }])), { code: 'patch.pathNotFound', index: 1 });
  assert.deepEqual(codeOf(() => applyPatch({ a: 1 }, [{ op: 'test', path: '/a', value: 2 }])), { code: 'patch.testFailed', index: 0 });
  assert.deepEqual(codeOf(() => applyPatch([1], [{ op: 'add', path: '/5', value: 2 }])), { code: 'patch.invalidTarget', index: 0 });
  assert.deepEqual(codeOf(() => applyPatch({ a: {} }, [{ op: 'move', from: '/a', path: '/a/b' }])), { code: 'patch.invalidTarget', index: 0 });
  assert.deepEqual(codeOf(() => applyPatch({}, 'nope' as unknown as PatchOperation[])), { code: 'patch.invalidOperation', index: -1 });
  assert.deepEqual(codeOf(() => applyPatch({}, [null as unknown as PatchOperation])), { code: 'patch.invalidOperation', index: 0 });
});

test('prototype-named keys never reach a prototype', () => {
  const ops = JSON.parse('[{"op":"add","path":"/__proto__","value":{"polluted":true}},{"op":"add","path":"/constructor","value":{"prototype":{"polluted":true}}},{"op":"add","path":"/__proto__/polluted2","value":1}]') as PatchOperation[];
  const out = applyPatch({}, ops) as Record<string, unknown>;
  assert.ok(Object.hasOwn(out, '__proto__'));
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.deepEqual(Object.keys(out), ['__proto__', 'constructor']);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  assert.equal(({} as Record<string, unknown>)['polluted2'], undefined);
  assert.ok(deepEqualJson(out, JSON.parse('{"__proto__":{"polluted":true,"polluted2":1},"constructor":{"prototype":{"polluted":true}}}')));
  // Inherited names are not members.
  assert.equal(codeOf(() => applyPatch({}, [{ op: 'replace', path: '/hasOwnProperty', value: 1 }])).code, 'patch.pathNotFound');
  assert.equal(codeOf(() => applyPatch([], [{ op: 'replace', path: '/length', value: 1 }])).code, 'patch.pathNotFound');
});

test('deepEqualJson', () => {
  assert.ok(deepEqualJson({ a: [1, { b: null }] }, { a: [1, { b: null }] }));
  assert.ok(deepEqualJson(0, -0));
  assert.ok(!deepEqualJson({ a: 1 }, { a: 1, b: 2 }));
  assert.ok(!deepEqualJson([1], { 0: 1 }));
  assert.ok(!deepEqualJson('1', 1));
  assert.ok(!deepEqualJson({ a: undefined }, { b: undefined }));
});

test('hostile depth does not overflow the stack', () => {
  let a: unknown = 0;
  let b: unknown = 1;
  for (let i = 0; i < 200000; i++) {
    a = [a];
    b = [b];
  }
  assert.equal(deepEqualJson(a, b), false);
  assert.equal(deepEqualJson(a, a), true);
  const ops = diff(a, b);
  assert.ok(ops.length >= 1);
  assert.equal(ops[0]!.op, 'replace');
  const out = applyPatch(a, ops);
  assert.ok(deepEqualJson(out, b));
  const deepPath = '/0'.repeat(20000);
  assert.equal(codeOf(() => applyPatch({}, [{ op: 'remove', path: deepPath }])).code, 'patch.invalidOperation');
});

test('huge strings pass through', () => {
  const big = 'y'.repeat(4_000_000);
  const out = applyPatch({}, [{ op: 'add', path: '/s', value: big }]) as { s: string };
  assert.equal(out.s.length, big.length);
  assert.deepEqual(diff({ s: big }, { s: big }), []);
});

test('diff of large arrays of objects stays granular', () => {
  const a = Array.from({ length: 50 }, (_, i) => ({ id: `item${i}`, label: `Item number ${i}`, done: false }));
  const b = a.map((x, i) => (i === 25 ? { ...x, done: true } : x));
  b.push({ id: 'item50', label: 'Item number 50', done: false });
  const ops = diff(a, b);
  assert.deepEqual(ops, [
    { op: 'replace', path: '/25/done', value: true },
    { op: 'add', path: '/50', value: { id: 'item50', label: 'Item number 50', done: false } },
  ]);
});

test('invertPatch round trips and rejects patches that do not apply', () => {
  const doc = { items: [{ id: 1 }, { id: 2 }], name: 'x' };
  const ops: PatchOperation[] = [
    { op: 'remove', path: '/items/0' },
    { op: 'replace', path: '/name', value: 'y' },
    { op: 'copy', from: '/items/0', path: '/first' },
    { op: 'move', from: '/name', path: '/title' },
    { op: 'test', path: '/title', value: 'y' },
  ];
  const after = applyPatch(doc, ops);
  assert.ok(deepEqualJson(applyPatch(after, invertPatch(doc, ops)), doc));
  assert.equal(codeOf(() => invertPatch(doc, [{ op: 'remove', path: '/missing' }])).code, 'patch.pathNotFound');
});
