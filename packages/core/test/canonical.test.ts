import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CanonicalizationError, MAX_CANONICAL_DEPTH, canonicalize, digest, sha256Base64url, verifyDigest } from '../src/canonical.ts';

function nodeDigest(text: string): string {
  return `sha256-${createHash('sha256').update(text, 'utf8').digest('base64url')}`;
}

test('canonicalize sorts keys and drops whitespace', () => {
  assert.equal(canonicalize({ b: [1, { d: 1, c: 2 }], a: null }), '{"a":null,"b":[1,{"c":2,"d":1}]}');
});

test('canonicalize serializes numbers as ECMAScript does', () => {
  const samples = [0, -0, 1, -1, 0.1, 1e21, 1e-7, 1e-6, 5e-324, Number.MAX_VALUE, 0.1 + 0.2, 2 ** 53, 123.456e10];
  for (const n of samples) assert.equal(canonicalize(n), Object.is(n, -0) ? '0' : String(n));
});

test('canonicalize keeps own __proto__ and constructor keys as data', () => {
  const value = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":1}}');
  assert.equal(canonicalize(value), '{"__proto__":{"polluted":true},"constructor":{"prototype":1}}');
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  const bare = Object.create(null) as Record<string, unknown>;
  bare['x'] = 1;
  assert.equal(canonicalize(bare), '{"x":1}');
});

test('canonicalize rejects values outside the JSON data model', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic['self'] = cyclic;
  const bad: [unknown, string][] = [
    [undefined, ''],
    [{ a: undefined }, '/a'],
    [[1, () => 1], '/1'],
    [Symbol('s'), ''],
    [10n, ''],
    [Number.NaN, ''],
    [{ x: [Infinity] }, '/x/0'],
    ['\ud800', ''],
    [{ ['a\udc00']: 1 }, '/a\udc00'],
    [cyclic, '/self'],
    [new Date(0), ''],
    [new Map(), ''],
    // eslint-disable-next-line no-sparse-arrays
    [[1, , 3], '/1'],
    [Object.defineProperty({}, 'g', { get: () => 1, enumerable: true }), '/g'],
  ];
  for (const [value, pointer] of bad) {
    assert.throws(() => canonicalize(value), (e: unknown) => e instanceof CanonicalizationError && e.code === 'canonical.invalid' && e.pointer === pointer, String(pointer));
  }
});

test('canonicalize accepts repeated (non-cyclic) references', () => {
  const shared = { a: 1 };
  assert.equal(canonicalize([shared, shared]), '[{"a":1},{"a":1}]');
});

test('canonicalize bounds nesting depth without overflowing the stack', () => {
  let deep: unknown = 0;
  for (let i = 0; i < 100000; i++) deep = [deep];
  assert.throws(() => canonicalize(deep), CanonicalizationError);
  let ok: unknown = 0;
  for (let i = 0; i < MAX_CANONICAL_DEPTH - 1; i++) ok = { a: ok };
  assert.ok(canonicalize(ok).startsWith('{"a":'));
});

test('canonicalize handles huge strings', () => {
  const s = 'x'.repeat(5_000_000);
  assert.equal(canonicalize(s).length, s.length + 2);
});

test('digest matches an independent SHA-256 of the canonical text', async () => {
  const values = [{}, [], '', null, { b: 'é€😀', a: [1.5, -0, 1e21] }, { oad: '0.1', id: 'com.example.x', version: '1.0.0', meta: { name: 'X', description: 'Y' } }];
  for (const v of values) assert.equal(await digest(v), nodeDigest(canonicalize(v)));
});

test('sha256Base64url of no bytes is the well-known empty hash', async () => {
  assert.equal(await sha256Base64url(new Uint8Array(0)), '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU');
  for (let n = 1; n <= 4; n++) {
    const bytes = new Uint8Array(n).map((_, i) => i * 37 + 1);
    assert.equal(await sha256Base64url(bytes), createHash('sha256').update(bytes).digest('base64url'));
  }
});

test('digest rejects non-JSON values', async () => {
  await assert.rejects(digest({ a: undefined }), CanonicalizationError);
});

test('verifyDigest never rejects', async () => {
  const d = await digest({ a: 1 });
  assert.equal(await verifyDigest({ a: 1 }, d), true);
  assert.equal(await verifyDigest({ a: 2 }, d), false);
  assert.equal(await verifyDigest({ a: 1 }, 'sha256-short'), false);
  assert.equal(await verifyDigest({ a: 1 }, 42 as unknown as string), false);
  assert.equal(await verifyDigest({ a: undefined }, d), false);
});
