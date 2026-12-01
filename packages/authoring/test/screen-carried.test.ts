/**
 * The page's reading of the pictures an app carries (carried.ts), against a
 * stand-in for `app_file` that gives parts as the tools do: the parts put
 * together and checked whole, never half a picture; read again from the
 * start when the draft changed between parts; at most three calls at once,
 * and one at a time after a call failed on its way; the pictures kept
 * within the bounds every host accepts for one app.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLOOR_ASSET_COUNT, FLOOR_ASSETS_DATA_CHARS, digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import { CALLS_AT_ONCE, MAX_KEPT, MAX_KEPT_CHARS, base64Chars, createCarried } from '../src/screen/carried.ts';
import type { Answer } from '../src/screen/bridge.ts';
import { PICTURE_PART_BYTES } from '../src/server-page-tools.ts';
import { jpeg, png } from './assets-fixtures.ts';
import { coloredOfLength } from './assets-page-fixtures.ts';

type Plain = Record<string, unknown>;

/** The answer of `app_file` for the part of `bytes` that begins at `from`, as the tools give it. */
function part(bytes: Uint8Array, from: number, type = 'image/png', digest = digestBytesSync(bytes)): Answer {
  const end = Math.min(bytes.length, from + PICTURE_PART_BYTES);
  const sc = { oadApp: 1, mediaType: type, digest, size: bytes.length, from, partBase64: encodeBase64(bytes.subarray(from, end)), more: end < bytes.length };
  return { ok: true, result: { content: [{ type: 'text', text: 'A part.' }], structuredContent: sc } };
}

/** A stand-in tool: `answer` gives each call's answer; it records each call and how many were under way at once. */
function standIn(answer: (args: Plain, n: number) => Answer | Promise<Answer>) {
  const calls: Plain[] = [];
  let under = 0;
  let most = 0;
  const call = async (args: Plain): Promise<Answer> => {
    calls.push(args);
    const n = calls.length;
    under++;
    most = Math.max(most, under);
    await new Promise((r) => setTimeout(r, 2));
    try {
      return await answer(args, n);
    } finally {
      under--;
    }
  };
  return { call, calls, most: () => most };
}

const noPause = (): Promise<void> => Promise.resolve();

test('a picture in parts is put together, at most three calls at once, and checked whole', async () => {
  const bytes = coloredOfLength(5 * PICTURE_PART_BYTES + 7, [10, 20, 30]);
  const s = standIn((a) => part(bytes, a['from'] as number));
  const carried = createCarried(s.call, noPause);
  const got = await carried.byReference('asset:photo', ['inner']);
  assert.deepEqual(got && { type: got.type, digest: got.digest, same: Buffer.compare(got.bytes, bytes) === 0 }, { type: 'image/png', digest: digestBytesSync(bytes), same: true });
  assert.equal(s.calls.length, 6);
  assert.deepEqual(s.calls[0], { uri: 'asset:photo', part: ['inner'], from: 0 });
  assert.deepEqual(s.calls.map((c) => c['from']).sort((a, b) => Number(a) - Number(b)), [0, 1, 2, 3, 4, 5].map((i) => i * PICTURE_PART_BYTES));
  assert.equal(s.most(), CALLS_AT_ONCE);
  // Held by digest: the same picture by digest asks nothing more.
  assert.equal((await carried.byDigest(digestBytesSync(bytes)))?.digest, digestBytesSync(bytes));
  assert.equal(s.calls.length, 6);
  // By reference again: one call, whose digest the page holds.
  assert.equal((await carried.byReference('asset:photo', ['inner']))?.digest, digestBytesSync(bytes));
  assert.equal(s.calls.length, 7);
});

test('never half a picture: a missing part, a part of other bytes, another type or a digest not asked for gives nothing', async () => {
  const bytes = coloredOfLength(2 * PICTURE_PART_BYTES + 1, [10, 20, 30]);
  const refused: Answer = { ok: true, result: { isError: true, structuredContent: { oadApp: 1, refused: 'bad-message', message: 'There is no such picture.' } } };
  const cases: [string, (a: Plain) => Answer][] = [
    ['a refused part', (a) => (a['from'] === PICTURE_PART_BYTES ? refused : part(bytes, a['from'] as number))],
    ['a part of other bytes', (a) => (a['from'] === PICTURE_PART_BYTES ? part(coloredOfLength(2 * PICTURE_PART_BYTES + 1, [99, 20, 30]), PICTURE_PART_BYTES, 'image/png', digestBytesSync(bytes)) : part(bytes, a['from'] as number))],
    ['another type', (a) => part(bytes, a['from'] as number, 'image/jpeg')],
    ['a part that begins elsewhere', (a) => part(bytes, a['from'] === 0 ? 0 : (a['from'] as number) - 1)],
  ];
  for (const [what, answer] of cases) {
    const carried = createCarried(standIn(answer).call, noPause);
    assert.equal(await carried.byReference('asset:photo', []), undefined, what);
  }
  const other = png(4, 4);
  const carried = createCarried(standIn((a) => part(other, a['from'] as number)).call, noPause);
  assert.equal(await carried.byDigest(digestBytesSync(bytes)), undefined, 'a digest not asked for');
  // A picture whose bytes are not of the type the tool gave.
  const photo = jpeg(8, 8);
  assert.equal(await createCarried(standIn((a) => part(photo, a['from'] as number, 'image/png')).call, noPause).byDigest(digestBytesSync(photo)), undefined);
});

test('the draft changes between two parts: the picture is read again from the start, once', async () => {
  const before = coloredOfLength(2 * PICTURE_PART_BYTES + 1, [10, 20, 30]);
  const after = coloredOfLength(3 * PICTURE_PART_BYTES + 1, [30, 20, 10]);
  // The first reading gets the first part of the earlier picture and the rest of the later one.
  const once = standIn((a, n) => (n === 1 ? part(before, 0) : part(after, a['from'] as number)));
  const got = await createCarried(once.call, noPause).byReference('asset:photo', []);
  assert.equal(got?.digest, digestBytesSync(after));
  assert.equal(Buffer.compare(got!.bytes, after), 0);
  // A draft that changes at every reading gives nothing.
  const pictures = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => coloredOfLength(2 * PICTURE_PART_BYTES + 1, [i, 20, 30]));
  const always = standIn((a, n) => part(pictures[Math.min(n - 1, 7)]!, a['from'] as number));
  assert.equal(await createCarried(always.call, noPause).byReference('asset:photo', []), undefined);
});

test('a call that fails on its way is made again after a pause, and from then on one part at a time', async () => {
  const bytes = coloredOfLength(4 * PICTURE_PART_BYTES, [10, 20, 30]);
  let failed = 0;
  const s = standIn((a, n) => {
    if (n === 2) {
      failed++;
      return { ok: false };
    }
    return part(bytes, a['from'] as number);
  });
  const pauses: number[] = [];
  const got = await createCarried(s.call, async (ms) => void pauses.push(ms)).byReference('asset:photo', []);
  assert.equal(got?.digest, digestBytesSync(bytes));
  assert.equal(failed, 1);
  assert.deepEqual(pauses, [300]);
  // A part asked for with nothing ever answered gives nothing, after its tries.
  const none = standIn(() => ({ ok: false }));
  assert.equal(await createCarried(none.call, noPause).byReference('asset:photo', []), undefined);
  assert.equal(none.calls.length, 4);
  // A call the bridge did not send is not made again.
  const unsent = standIn(() => ({ ok: false, unsent: true }));
  assert.equal(await createCarried(unsent.call, noPause).byReference('asset:photo', []), undefined);
  assert.equal(unsent.calls.length, 1);
});

test('the pictures kept: 64 at the largest total fit, and nothing more does', async () => {
  assert.equal(MAX_KEPT, FLOOR_ASSET_COUNT);
  assert.equal(MAX_KEPT_CHARS, FLOOR_ASSETS_DATA_CHARS);
  const size = (FLOOR_ASSETS_DATA_CHARS / FLOOR_ASSET_COUNT / 4) * 3;
  const pictures = Array.from({ length: FLOOR_ASSET_COUNT + 1 }, (_, i) => coloredOfLength(size, [i, 255 - i, 7]));
  assert.equal(pictures.slice(0, 64).reduce((n, p) => n + base64Chars(p.length), 0), FLOOR_ASSETS_DATA_CHARS);
  const byDigest = new Map(pictures.map((p) => [digestBytesSync(p), p]));
  const s = standIn((a) => part(byDigest.get(a['digest'] as string)!, a['from'] as number));
  const carried = createCarried(s.call, noPause);
  for (const p of pictures.slice(0, 64)) assert.ok(await carried.byDigest(digestBytesSync(p)));
  assert.ok(pictures.slice(0, 64).every((p) => carried.held(digestBytesSync(p)) !== undefined), 'all 64 are kept');
  await carried.byDigest(digestBytesSync(pictures[64]!));
  assert.equal(carried.held(digestBytesSync(pictures[0]!)), undefined, 'the one used longest ago is given up');
  assert.ok(carried.held(digestBytesSync(pictures[64]!)));
  // One picture one byte longer than its share passes the characters with 63 others: the oldest goes.
  const longer = coloredOfLength(size + 3, [1, 2, 3]);
  byDigest.set(digestBytesSync(longer), longer);
  await carried.byDigest(digestBytesSync(longer));
  const kept = pictures.filter((p) => carried.held(digestBytesSync(p)) !== undefined).length;
  assert.equal(kept, 62);
});
