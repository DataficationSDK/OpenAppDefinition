import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalize, digest, digestBytes, verifyDigest, verifyDigestBytes } from '../src/canonical.ts';
import { digestBytesSync } from '../src/sha256.ts';
import { PatchError, applyPatch, deepEqualJson, diff, invertPatch } from '../src/patch.ts';
import type { PatchOperation } from '../src/patch.ts';

const conformance = new URL('../../../conformance/0.2/', import.meta.url);

function load<T>(path: string): T[] {
  const vectors = JSON.parse(readFileSync(new URL(path, conformance), 'utf8')) as T[];
  assert.ok(Array.isArray(vectors) && vectors.length > 0, `${path} must be a non-empty array`);
  return vectors;
}

interface CanonicalVector { name: string; input: unknown; canonical: string }
interface DigestVector { name: string; input: unknown; digest: string }
interface BytesVector { name: string; utf8?: string; base64?: string; digest: string }
interface ApplyVector { name: string; doc: unknown; patch: PatchOperation[]; expect?: unknown; error?: { index: number } }
interface DiffVector { name: string; a: unknown; b: unknown }
interface InverseVector { name: string; doc: unknown; patch: PatchOperation[] }

for (const v of load<CanonicalVector>('digest/canonical.json')) {
  test(`canonical: ${v.name}`, () => {
    assert.equal(canonicalize(v.input), v.canonical);
  });
}

for (const v of load<DigestVector>('digest/digest.json')) {
  test(`digest: ${v.name}`, async () => {
    assert.equal(await digest(v.input), v.digest);
    assert.equal(await verifyDigest(v.input, v.digest), true);
  });
}

for (const v of load<BytesVector>('digest/bytes.json')) {
  test(`digest of bytes: ${v.name}`, async () => {
    const resource = v.utf8 ?? new Uint8Array(Buffer.from(v.base64 ?? '', 'base64'));
    assert.equal(await digestBytes(resource), v.digest);
    assert.equal(digestBytesSync(resource), v.digest);
    assert.equal(await verifyDigestBytes(resource, v.digest), true);
    if (typeof resource !== 'string') assert.equal(await digestBytes(resource.buffer.slice(resource.byteOffset, resource.byteOffset + resource.byteLength) as ArrayBuffer), v.digest);
  });
}

for (const v of load<ApplyVector>('patch/apply.json')) {
  test(`patch apply: ${v.name}`, () => {
    const before = JSON.stringify(v.doc);
    if (v.error !== undefined) {
      assert.throws(() => applyPatch(v.doc, v.patch), (e: unknown) => e instanceof PatchError && e.index === v.error!.index);
    } else {
      const result = applyPatch(v.doc, v.patch);
      assert.ok(deepEqualJson(result, v.expect), `got ${JSON.stringify(result)}`);
    }
    assert.equal(JSON.stringify(v.doc), before, 'the input document must not change');
    assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  });
}

for (const v of load<DiffVector>('patch/diff.json')) {
  test(`patch diff: ${v.name}`, () => {
    const ops = diff(v.a, v.b);
    assert.ok(deepEqualJson(applyPatch(v.a, ops), v.b), `diff ${JSON.stringify(ops)} does not reach b`);
    if (deepEqualJson(v.a, v.b)) assert.deepEqual(ops, []);
    const back = invertPatch(v.a, ops);
    assert.ok(deepEqualJson(applyPatch(v.b, back), v.a), 'the inverse of the diff must return to a');
  });
}

for (const v of load<InverseVector>('patch/inverse.json')) {
  test(`patch inverse: ${v.name}`, () => {
    const after = applyPatch(v.doc, v.patch);
    const inverse = invertPatch(v.doc, v.patch);
    assert.ok(deepEqualJson(applyPatch(after, inverse), v.doc), `inverse ${JSON.stringify(inverse)} does not restore the document`);
  });
}
