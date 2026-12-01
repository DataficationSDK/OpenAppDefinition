/**
 * The pictures the tools keep for a drafts folder: one file for each, named
 * by the hexadecimal digest of its bytes, private to its owner, checked as it
 * is read, held to its bounds, and swept of pictures nothing names once they
 * have been named by nothing for a while.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestBytesSync } from '@openappdefinition/core';
import { openDrafts } from '../src/drafts.ts';
import { MAX_KEPT_PICTURE_BYTES, PICTURE_GRACE_MS, PictureStore, pictureFileName } from '../src/pictures.ts';
import { AGENT, counter, tempRoot } from './drafts-fixtures.ts';
import { png, pngOfLength } from './assets-fixtures.ts';

function clock(start = Date.UTC(2026, 10, 1)): { now: () => number; pass(ms: number): void } {
  let at = start;
  return { now: () => at, pass: (ms) => (at += ms) };
}

test('a picture is kept under the hexadecimal digest of its bytes, readable by its owner only, and found again', async (t) => {
  const { drafts } = tempRoot(t);
  const store = new PictureStore(drafts);
  const bytes = png(5, 5);
  const kept = await store.put(bytes);
  assert.deepEqual(kept, { ok: true, digest: digestBytesSync(bytes) });
  const name = pictureFileName(digestBytesSync(bytes))!;
  assert.match(name, /^[0-9a-f]{64}$/);
  assert.equal(name, Buffer.from(digestBytesSync(bytes).slice(7), 'base64url').toString('hex'));
  assert.deepEqual(readdirSync(join(drafts, '.pictures')), [name]);
  assert.equal(statSync(join(drafts, '.pictures', name)).mode & 0o777, 0o600);
  assert.equal(statSync(join(drafts, '.pictures')).mode & 0o777, 0o700);
  assert.deepEqual(await store.get(digestBytesSync(bytes)), bytes);
  assert.equal(await store.get(digestBytesSync(png(6, 6))), undefined);
  assert.equal(await store.get('sha256-not-a-digest'), undefined);
  assert.equal(pictureFileName('sha256-../../etc'), undefined);
});

test('a kept file whose bytes were altered is not used, and is removed', async (t) => {
  const { drafts } = tempRoot(t);
  const store = new PictureStore(drafts);
  const bytes = png(5, 5);
  await store.put(bytes);
  const path = store.pathOf(digestBytesSync(bytes))!;
  writeFileSync(path, png(5, 6));
  assert.equal(await store.get(digestBytesSync(bytes)), undefined);
  assert.equal(existsSync(path), false);
  // Put again, it is whole again.
  assert.equal((await store.put(bytes)).ok, true);
  assert.deepEqual(await store.get(digestBytesSync(bytes)), bytes);
});

test('the kept pictures hold to their bounds: one picture, their count and their bytes in all', async (t) => {
  const { drafts } = tempRoot(t);
  assert.deepEqual(await new PictureStore(drafts).put(pngOfLength(MAX_KEPT_PICTURE_BYTES + 1)), { ok: false, code: 'too-large', message: `The picture is ${MAX_KEPT_PICTURE_BYTES + 1} bytes, more than the ${MAX_KEPT_PICTURE_BYTES} bytes one picture may have, so it was not kept and nothing was written: these tools do not shrink pictures, so use a smaller version of it.` });
  assert.equal((await new PictureStore(drafts).put(pngOfLength(MAX_KEPT_PICTURE_BYTES))).ok, true);
  const counted = new PictureStore(join(drafts, 'second'), { maxPictures: 2 });
  assert.equal((await counted.put(png(1, 1))).ok, true);
  assert.equal((await counted.put(png(1, 2))).ok, true);
  assert.deepEqual(await counted.put(png(1, 3)), { ok: false, code: 'full', message: 'The pictures kept in the drafts folder are at their bounds (2 pictures, 536870912 bytes in all) and each is still named by an app or its history, so the picture was not kept and nothing was written: the person can remove apps they no longer want from the drafts folder.' });
  // A picture kept already is not counted again.
  assert.equal((await counted.put(png(1, 2))).ok, true);
  const sized = new PictureStore(join(drafts, 'third'), { maxBytes: png(1, 1).length + png(1, 2).length });
  assert.equal((await sized.put(png(1, 1))).ok, true);
  assert.equal((await sized.put(png(1, 2))).ok, true);
  assert.equal((await sized.put(png(1, 3))).ok === false, true);
});

test('a full place is swept of pictures named by nothing for a while, and a picture just put stays', async (t) => {
  const { drafts } = tempRoot(t);
  const time = clock();
  const store = new PictureStore(drafts, { maxPictures: 2, now: time.now });
  const old = png(1, 1);
  await store.put(old);
  time.pass(PICTURE_GRACE_MS + 1);
  const fresh = png(1, 2);
  await store.put(fresh);
  // The old one is named by nothing and past its while; the fresh one is named by nothing but was just put.
  const third = await store.put(png(1, 3));
  assert.equal(third.ok, true);
  assert.equal(await store.has(digestBytesSync(old)), false);
  assert.equal(await store.has(digestBytesSync(fresh)), true);
});

test('the sweep keeps what a draft or its history names, removes what every draft dropped, and undo works after it', async (t) => {
  const { drafts: folder } = tempRoot(t);
  const time = clock();
  const drafts = await openDrafts({ folder, pictures: { now: time.now } });
  t.after(() => drafts.endThreads());
  const photo = png(7, 7);
  const gone = png(9, 9);
  const loose = png(11, 11);
  assert.ok((await drafts.createDraft({ name: 'kept', definition: counter(), intent: 'Start', by: AGENT })).ok);
  assert.ok((await drafts.createDraft({ name: 'dropped', definition: counter({ id: 'com.example.dropped' }), intent: 'Start', by: AGENT })).ok);
  assert.ok((await drafts.addAsset({ name: 'kept', asset: 'photo', bytes: photo, by: AGENT })).ok);
  assert.ok((await drafts.addAsset({ name: 'dropped', asset: 'gone', bytes: gone, by: AGENT })).ok);
  // The picture of "kept" leaves its definition; its history still names it.
  const removed = await drafts.changeDraft({ name: 'kept', patch: [{ op: 'remove', path: '/assets' }], intent: 'No picture', by: AGENT });
  assert.ok(removed.ok, JSON.stringify(removed));
  // The app "dropped" is removed by the person, with its history.
  rmSync(join(folder, 'dropped'), { recursive: true });
  time.pass(PICTURE_GRACE_MS + 1);
  await drafts.pictures.put(loose);
  assert.deepEqual(await drafts.pictures.sweep(), { removed: 1 });
  assert.equal(await drafts.pictures.has(digestBytesSync(gone)), false, 'a picture every draft dropped is removed');
  assert.equal(await drafts.pictures.has(digestBytesSync(photo)), true, 'a picture a history names stays');
  assert.equal(await drafts.pictures.has(digestBytesSync(loose)), true, 'a picture just put stays');
  const undone = await drafts.undoDraft({ name: 'kept', by: AGENT });
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.equal(undone.withoutPicture, undefined);
  time.pass(PICTURE_GRACE_MS + 1);
  assert.deepEqual(await drafts.pictures.sweep(), { removed: 1 });
  assert.equal(await drafts.pictures.has(digestBytesSync(photo)), true);
});
