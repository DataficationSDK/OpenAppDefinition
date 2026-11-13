import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveConflict } from '../src/index.ts';

test('when storage still holds the base, ours wins under every policy', () => {
  for (const policy of ['lastWrite', 'merge', 'reject'] as const) {
    assert.deepEqual(resolveConflict({ policy, base: 1, ours: 2, theirs: 1 }), { ok: true, value: 2 });
  }
});

test('lastWrite: ours wins over a concurrent change', () => {
  assert.deepEqual(resolveConflict({ policy: 'lastWrite', base: 1, ours: 2, theirs: 3 }), { ok: true, value: 2 });
});

test('reject: a stale write fails with state.conflict', () => {
  const r = resolveConflict({ policy: 'reject', base: 1, ours: 2, theirs: 3 });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.code, 'state.conflict');
});

test('merge: objects merge by field', () => {
  const r = resolveConflict({ policy: 'merge', base: { a: 1, b: 1, c: 1 }, ours: { a: 2, b: 1, c: 1, d: 4 }, theirs: { a: 1, b: 3 } });
  assert.deepEqual(r, { ok: true, value: { a: 2, b: 3, d: 4 } });
});

test('merge: lists merge by element key', () => {
  const base = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }, { id: 'c', v: 1 }];
  const ours = [{ id: 'a', v: 2 }, { id: 'c', v: 1 }, { id: 'd', v: 1 }];
  const theirs = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }, { id: 'c', v: 9 }, { id: 'e', v: 1 }];
  const r = resolveConflict({ policy: 'merge', base, ours, theirs, key: 'id' });
  assert.deepEqual(r, { ok: true, value: [{ id: 'a', v: 2 }, { id: 'c', v: 9 }, { id: 'e', v: 1 }, { id: 'd', v: 1 }] });
});

test('merge: an element both sides changed merges by field; one they changed survives our removal', () => {
  const base = [{ id: 'a', x: 1, y: 1 }, { id: 'b', v: 1 }];
  const ours = [{ id: 'a', x: 2, y: 1 }];
  const theirs = [{ id: 'a', x: 1, y: 3 }, { id: 'b', v: 2 }];
  assert.deepEqual(resolveConflict({ policy: 'merge', base, ours, theirs, key: 'id' }), { ok: true, value: [{ id: 'a', x: 2, y: 3 }, { id: 'b', v: 2 }] });
});

test('merge: lists without a key and scalars fall back to ours; hostile keys stay data', () => {
  assert.deepEqual(resolveConflict({ policy: 'merge', base: [1], ours: [1, 2], theirs: [1, 3] }), { ok: true, value: [1, 2] });
  assert.deepEqual(resolveConflict({ policy: 'merge', base: 'a', ours: 'b', theirs: 'c' }), { ok: true, value: 'b' });
  const ours = JSON.parse('{"__proto__": {"polluted": true}, "a": 1}');
  const r = resolveConflict({ policy: 'merge', base: {}, ours, theirs: { b: 2 } });
  assert.ok(r.ok);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  assert.equal(Object.getPrototypeOf(r.ok && r.value), Object.prototype);
});
