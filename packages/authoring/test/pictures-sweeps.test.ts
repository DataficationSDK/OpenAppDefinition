/**
 * The kept pictures swept on a schedule: soon after a server starts and
 * then once a day, in the background, by the rules a sweep always keeps;
 * what the drafts name read without holding up the store; the schedule
 * stopped when the server closes; and what a sweep of a drafts folder of
 * 200 apps costs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import { FIRST_SWEEP_MS, PICTURE_GRACE_MS, PictureStore, SCHEDULED_SWEEP_MS, pictureFileName } from '../src/pictures.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { connected } from './server-helpers.ts';
import { png } from './assets-fixtures.ts';
import { coloredOfLength } from './assets-page-fixtures.ts';

/** A clock that can be moved past the grace of every picture put before. */
function movable(): { now: () => number; pastGrace(): void } {
  let offset = 0;
  return { now: () => Date.now() + offset, pastGrace: () => (offset += 2 * PICTURE_GRACE_MS) };
}

const until = async (what: string, done: () => boolean, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('the schedule: soon after it starts, then once a day; each sweep removes what a sweep removes, and stopping it stops it', async (t) => {
  assert.equal(FIRST_SWEEP_MS, 30_000);
  assert.equal(SCHEDULED_SWEEP_MS, 24 * 60 * 60 * 1000);
  const { drafts } = tempRoot(t);
  const clock = movable();
  const store = new PictureStore(drafts, { now: clock.now });
  const unnamed = png(5, 5);
  const named = png(6, 6);
  await store.put(unnamed);
  await store.put(named);
  clock.pastGrace();
  mkdirSync(join(drafts, 'shop'), { recursive: true });
  writeFileSync(join(drafts, 'shop', 'app.oad.json'), JSON.stringify({ assets: { photo: { type: 'image/png', digest: digestBytesSync(named) } } }));
  const swept: number[] = [];
  const stop = store.sweepOnSchedule({ firstMs: 20, everyMs: 60, swept: (r) => swept.push(r.removed) });
  await until('the first sweep', () => swept.length >= 1);
  assert.deepEqual(swept, [1]);
  assert.equal(await store.has(digestBytesSync(unnamed)), false);
  assert.equal(await store.has(digestBytesSync(named)), true);
  // The next one, after the time between them.
  await store.put(png(7, 7));
  clock.pastGrace();
  await until('the second sweep', () => swept.length >= 2);
  assert.deepEqual(swept, [1, 1]);
  stop();
  const count = swept.length;
  await store.put(png(8, 8));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(swept.length, count, 'no sweep after the schedule stopped');
  assert.equal(await store.has(digestBytesSync(png(8, 8))), true);
});

test('a picture put while a sweep reads what the drafts name is kept, and waits for no reading', async (t) => {
  const { drafts } = tempRoot(t);
  const store = new PictureStore(drafts);
  // Many large files to read: the names take a while.
  const text = JSON.stringify({ filler: 'x'.repeat(2_000_000) });
  for (let i = 0; i < 40; i++) {
    mkdirSync(join(drafts, `app-${i}`), { recursive: true });
    writeFileSync(join(drafts, `app-${i}`, 'app.oad.json'), text);
  }
  const sweeping = store.sweepAside();
  const began = Date.now();
  const put = await store.put(png(9, 9));
  const putMs = Date.now() - began;
  const result = await sweeping;
  const sweepMs = Date.now() - began;
  t.diagnostic(`a put took ${putMs} ms while a sweep of 80 MB of definitions took ${sweepMs} ms`);
  assert.equal(put.ok, true);
  assert.ok(putMs < sweepMs, 'the put did not wait for the reading');
  assert.equal(result.removed, 0);
  assert.equal(await store.has(digestBytesSync(png(9, 9))), true, 'within its grace, it is kept');
});

test('a server sweeps the kept pictures soon after it starts, answering calls meanwhile, and stops at close', async (t) => {
  const swept: number[] = [];
  const c = await connected(t, { screen: false, sweepPictures: { firstMs: 50, everyMs: 100_000, swept: (r) => swept.push(r.removed) } });
  assert.equal((await c.call('list_apps')).isError, false);
  await until('the first sweep', () => swept.length === 1);
  assert.deepEqual(swept, [0]);
  await c.served.close();
  // The default: a sweep 30 seconds after the start; false: none.
  const quiet = await connected(t, { screen: false, sweepPictures: false });
  await quiet.served.close();
});

test('what a sweep costs: a drafts folder of 200 apps, each with its definition and history', async (t) => {
  const { drafts } = tempRoot(t);
  const store = new PictureStore(drafts);
  const kept = join(drafts, '.pictures');
  mkdirSync(kept, { recursive: true });
  // 200 apps that each carry one picture of 30 KB and name it in their history, and 400 pictures kept, half of them named by no app, all put long ago.
  const long = new Date(Date.now() - 2 * PICTURE_GRACE_MS);
  let read = 0;
  for (let i = 0; i < 200; i++) {
    const own = coloredOfLength(30_720, [i % 256, 7, 9]);
    const digest = digestBytesSync(own);
    const app = { oad: '0.2', id: `com.example.app${i}`, version: '1.0.0', meta: { name: `App ${i}` }, surfaces: { visual: { views: { home: { body: { control: 'core:text', props: { value: 'x'.repeat(40_000) } } } } } }, assets: { photo: { type: 'image/png', digest, data: encodeBase64(own) } } };
    const history = { entries: Array.from({ length: 20 }, (_, n) => ({ n, patch: [{ op: 'add', path: '/assets/photo', value: { type: 'image/png', digest } }], filler: 'y'.repeat(5_000) })) };
    mkdirSync(join(drafts, `app-${i}`), { recursive: true });
    const files: [string, string][] = [['app.oad.json', JSON.stringify(app, null, 2)], ['app.oad.history.json', JSON.stringify(history)]];
    for (const [name, text] of files) {
      writeFileSync(join(drafts, `app-${i}`, name), text);
      read += text.length;
    }
    for (const bytes of [own, coloredOfLength(30_720, [i % 256, 99, 9])]) {
      const path = join(kept, pictureFileName(digestBytesSync(bytes))!);
      writeFileSync(path, bytes);
      utimesSync(path, long, long);
    }
  }
  const began = Date.now();
  const result = await store.sweepAside();
  const ms = Date.now() - began;
  t.diagnostic(`a sweep of 200 apps (${(read / 1e6).toFixed(1)} MB of definitions and histories read) and 400 kept pictures took ${ms} ms and removed ${result.removed}`);
  assert.equal(result.removed, 200);
  assert.equal((await store.usage()).count, 200);
});
