/**
 * The doors of a draft and its pictures: a file a person imports keeps the
 * pictures it carries; what an agent writes with create_app and change_app
 * never carries a picture's data and names only pictures the tools hold;
 * undo_change brings back a picture from the kept ones; and the file on disk
 * after each of them, and after a change that rolls the history over, is the
 * whole app.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import type { History, HistoryEntry } from '@openappdefinition/core';
import { MAX_HISTORY_ENTRIES } from '../src/drafts.ts';
import { pictureFileName } from '../src/pictures.ts';
import { connected } from './server-helpers.ts';
import { counter } from './drafts-fixtures.ts';
import { carried, carrying, digestOfRead, fileIsWholeApp, holdsPicture, png, showing } from './assets-fixtures.ts';

const photo = png(30, 20);
const logo = png(8, 8, [10, 200, 10]);
const entryOf = (bytes: Uint8Array, width: number, height: number) => ({ type: 'image/png', digest: digestBytesSync(bytes), width, height });

async function digestNow(c: Awaited<ReturnType<typeof connected>>, name: string): Promise<string> {
  return digestOfRead((await c.call('read_app', { name })).text);
}

test('import_app keeps the pictures a file carries, and names the assets that came without one', async (t) => {
  const c = await connected(t, { screen: false });
  const file = join(c.root, 'shop.oad.json');
  const app = carrying({ photo, logo });
  // An asset whose picture did not come with the file is allowed: it will not show.
  (app['assets'] as Record<string, unknown>)['missing'] = entryOf(png(3, 3), 3, 3);
  (app['surfaces'] as { visual: { views: { home: { body: { children: unknown[] } } } } }).visual.views.home.body.children.push({ control: 'core:image', props: { source: 'asset:missing', alt: 'Not carried' } });
  writeFileSync(file, JSON.stringify(app, null, 2));
  const imported = await c.call('import_app', { path: file, intent: 'Open the shop the person was sent' });
  assert.equal(imported.isError, false, imported.text);
  assert.match(imported.text, /^These assets came without their picture, so they will not show until one is added with add_asset: "missing"\.$/m);
  assert.equal(holdsPicture(imported.text, [photo, logo]), false);
  await fileIsWholeApp(c.folder, 'shop', ['photo', 'logo'], await digestNow(c, 'shop'));
  for (const bytes of [photo, logo]) assert.deepEqual(new Uint8Array(readFileSync(join(c.folder, '.pictures', pictureFileName(digestBytesSync(bytes))!))), bytes);
  // A change keeps the asset without its picture as it is.
  const changed = await c.call('change_app', { name: 'shop', patch: [{ op: 'replace', path: '/meta/name', value: 'Shop' }], intent: 'Rename it' });
  assert.equal(changed.isError, false, changed.text);
  await fileIsWholeApp(c.folder, 'shop', ['photo', 'logo'], await digestNow(c, 'shop'));
});

test('import_app refuses a file whose picture breaks the rules, by name and without its data', async (t) => {
  const c = await connected(t, { screen: false });
  const file = join(c.root, 'bad.oad.json');
  const app = carrying({ photo });
  (app['assets'] as Record<string, Record<string, unknown>>)['photo']!['digest'] = digestBytesSync(logo);
  writeFileSync(file, JSON.stringify(app));
  const refused = await c.call('import_app', { path: file, intent: 'Open it' });
  assert.deepEqual(refused, { isError: true, text: `The file carries a picture that cannot be used, so nothing was made: the asset "photo" (asset.digestMismatch): the bytes of data have the digest ${digestBytesSync(photo)}, not the one digest gives. Ask the person for a file whose pictures are whole.` });
  assert.equal((await c.call('list_apps')).text, 'There are no apps yet. create_app makes one.');
});

test('create_app takes no picture data, and an entry only for a picture the tools hold', async (t) => {
  const c = await connected(t, { screen: false });
  const withData = await c.call('create_app', { name: 'one', definition: carrying({ photo }), intent: 'A photo' });
  assert.deepEqual(withData, { isError: true, text: 'The asset "photo" carries data, and these tools take a picture\'s bytes only through add_asset, so nothing was made: leave data out of assets and add the picture with add_asset, which takes it by its path on this computer, its https address or its data.' });
  const unheld = await c.call('create_app', { name: 'one', definition: { ...showing(['photo']), assets: { photo: entryOf(photo, 30, 20) } }, intent: 'A photo' });
  assert.deepEqual(unheld, { isError: true, text: 'The asset "photo" names a picture these tools do not hold, so it could never show and nothing was made: add the picture with add_asset, which takes it by its path on this computer, its https address or its data.' });
  // Once held, the same entry recreates the app with its picture in the file.
  const first = await c.call('create_app', { name: 'first', definition: counter(), intent: 'Start' });
  assert.equal(first.isError, false, first.text);
  assert.equal((await c.call('add_asset', { name: 'first', asset: 'photo', data: encodeBase64(photo) })).isError, false);
  const again = await c.call('create_app', { name: 'one', definition: { ...showing(['photo']), assets: { photo: entryOf(photo, 30, 20) } }, intent: 'A photo' });
  assert.equal(again.isError, false, again.text);
  assert.doesNotMatch(again.text, /asset\./);
  await fileIsWholeApp(c.folder, 'one', ['photo'], await digestNow(c, 'one'));
});

test('change_app takes no picture data, names only pictures held, and copies, removes and credits entries as any change', async (t) => {
  const c = await connected(t, { screen: false });
  assert.equal((await c.call('create_app', { name: 'board', definition: counter(), intent: 'Start' })).isError, false);
  assert.equal((await c.call('add_asset', { name: 'board', asset: 'photo', data: encodeBase64(photo) })).isError, false);
  const say = (patch: unknown[]) => c.call('change_app', { name: 'board', patch, intent: 'Change the pictures' });
  assert.deepEqual(await say([{ op: 'add', path: '/assets/photo/data', value: encodeBase64(photo) }]), { isError: true, text: 'The asset "photo" carries data, and these tools take a picture\'s bytes only through add_asset, so nothing was written: leave data out of assets and add the picture with add_asset, which takes it by its path on this computer, its https address or its data.' });
  assert.deepEqual(await say([{ op: 'add', path: '/assets/logo', value: entryOf(logo, 8, 8) }]), { isError: true, text: 'The asset "logo" names a picture these tools do not hold, so it could never show and nothing was written: add the picture with add_asset, which takes it by its path on this computer, its https address or its data.' });
  assert.deepEqual(await say([{ op: 'replace', path: '/assets/photo/digest', value: digestBytesSync(logo) }]), { isError: true, text: 'The asset "photo" names a picture these tools do not hold, so it could never show and nothing was written: add the picture with add_asset, which takes it by its path on this computer, its https address or its data.' });
  const copied = await say([{ op: 'copy', from: '/assets/photo', path: '/assets/banner' }, { op: 'add', path: '/assets/banner/credit', value: 'Photo by Ada Example, CC BY 4.0' }]);
  assert.equal(copied.isError, false, copied.text);
  await fileIsWholeApp(c.folder, 'board', ['photo', 'banner'], await digestNow(c, 'board'));
  const removed = await say([{ op: 'remove', path: '/assets/photo' }]);
  assert.equal(removed.isError, false, removed.text);
  const value = await fileIsWholeApp(c.folder, 'board', ['banner'], await digestNow(c, 'board'));
  assert.deepEqual(Object.keys(value['assets'] as object), ['banner']);
});

test('undo_change brings back a picture a change removed, and says so when it is no longer kept', async (t) => {
  const c = await connected(t, { screen: false });
  assert.equal((await c.call('create_app', { name: 'board', definition: counter(), intent: 'Start' })).isError, false);
  assert.equal((await c.call('add_asset', { name: 'board', asset: 'photo', data: encodeBase64(photo) })).isError, false);
  assert.equal((await c.call('change_app', { name: 'board', patch: [{ op: 'remove', path: '/assets' }], intent: 'No pictures' })).isError, false);
  assert.equal(JSON.parse(readFileSync(join(c.folder, 'board', 'app.oad.json'), 'utf8')).assets, undefined);
  const back = await c.call('undo_change', { name: 'board' });
  assert.equal(back.isError, false, back.text);
  assert.doesNotMatch(back.text, /without their picture/);
  assert.equal(holdsPicture(back.text, [photo]), false);
  await fileIsWholeApp(c.folder, 'board', ['photo'], await digestNow(c, 'board'));

  // Removed again, and the kept picture lost: the entry comes back without it.
  assert.equal((await c.call('change_app', { name: 'board', patch: [{ op: 'remove', path: '/assets' }], intent: 'No pictures' })).isError, false);
  rmSync(join(c.folder, '.pictures', pictureFileName(digestBytesSync(photo))!));
  const bare = await c.call('undo_change', { name: 'board' });
  assert.equal(bare.isError, false, bare.text);
  assert.match(bare.text, /^These assets came back without their picture, which these tools no longer keep, so they will not show until it is added again with add_asset: "photo"\.$/m);
  const value = await fileIsWholeApp(c.folder, 'board', []);
  assert.equal(Object.hasOwn((value['assets'] as Record<string, object>)['photo']!, 'data'), false);
  assert.equal(await digest(value), await digestNow(c, 'board'));
  // A kept picture whose bytes were altered is not used either.
  const altered = join(c.folder, '.pictures', pictureFileName(digestBytesSync(logo))!);
  assert.equal((await c.call('add_asset', { name: 'board', asset: 'logo', data: encodeBase64(logo) })).isError, false);
  assert.equal((await c.call('change_app', { name: 'board', patch: [{ op: 'remove', path: '/assets/logo' }], intent: 'No logo' })).isError, false);
  writeFileSync(altered, png(8, 8, [1, 2, 3]));
  const third = await c.call('undo_change', { name: 'board' });
  assert.match(third.text, /add_asset: "logo"\.$/m);
});

test('a change that rolls the history over leaves the whole app in the file, and the base document without pictures', async (t) => {
  const c = await connected(t, { screen: false });
  assert.equal((await c.call('create_app', { name: 'board', definition: counter(), intent: 'Start' })).isError, false);
  assert.equal((await c.call('add_asset', { name: 'board', asset: 'photo', data: encodeBase64(photo) })).isError, false);
  const head = await digestNow(c, 'board');
  const entries: HistoryEntry[] = Array.from({ length: MAX_HISTORY_ENTRIES }, (_, i) => ({ version: '1.0.0', at: '2026-11-01T00:00:00Z', by: { kind: 'agent', id: 'earlier' }, intent: `${i}`, patch: [], digest: i === MAX_HISTORY_ENTRIES - 1 ? head : `earlier-${i}` }));
  const history: History = { oadHistory: '0.2', id: 'com.example.counter', entries };
  writeFileSync(join(c.folder, 'board', 'app.oad.history.json'), JSON.stringify(history));
  const rolled = await c.call('change_app', { name: 'board', patch: [{ op: 'replace', path: '/meta/name', value: 'Board' }], intent: 'Rename' });
  assert.match(rolled.text, /The history had reached its bounds/);
  await fileIsWholeApp(c.folder, 'board', ['photo'], await digestNow(c, 'board'));
  const base = readFileSync(join(c.folder, 'board', 'app.oad.base.json'), 'utf8');
  assert.equal(holdsPicture(base, [photo]), false);
  assert.match(base, new RegExp(digestBytesSync(photo)));
});

test('a draft file whose picture was altered by hand is refused in words that name the asset, never its data', async (t) => {
  const c = await connected(t, { screen: false });
  assert.equal((await c.call('create_app', { name: 'board', definition: counter(), intent: 'Start' })).isError, false);
  assert.equal((await c.call('add_asset', { name: 'board', asset: 'photo', data: encodeBase64(photo) })).isError, false);
  const path = join(c.folder, 'board', 'app.oad.json');
  const value = JSON.parse(readFileSync(path, 'utf8')) as { assets: Record<string, Record<string, unknown>> };
  value.assets['photo']!['data'] = carried(logo)['data'];
  writeFileSync(path, JSON.stringify(value));
  const read = await c.call('read_app', { name: 'board' });
  assert.deepEqual(read, { isError: true, text: `app.oad.json of "board" carries a picture that cannot be used: the asset "photo" (asset.digestMismatch): the bytes of data have the digest ${digestBytesSync(logo)}, not the one digest gives. The person can fix the file by hand.` });
});
