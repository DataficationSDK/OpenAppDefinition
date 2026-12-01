/**
 * add_asset: a picture added by its path, its address or its data goes into
 * the draft's file and nowhere else in its bytes, by a change like any other;
 * every refusal says what was wrong and what to do instead.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_BYTES, FLOOR_ASSET_DATA_CHARS, digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import { connected } from './server-helpers.ts';
import { counter } from './drafts-fixtures.ts';
import { digestOfRead, fileIsWholeApp, filesUnder, gif, holdsPicture, jpeg, png, pngOfLength, showing, webpLossless } from './assets-fixtures.ts';
import { TEST_CA, httpsServer, leadTo, publicNames } from './fetch-bytes-fixtures.ts';
import type { TestServer } from './fetch-bytes-fixtures.ts';
import type { AuthoringServerOptions } from '../src/server.ts';

async function withApp(t: Parameters<typeof connected>[0], options: Partial<AuthoringServerOptions> = {}) {
  const c = await connected(t, { screen: false, ...options });
  const made = await c.call('create_app', { name: 'board', definition: counter(), intent: 'A counter with a picture' });
  assert.equal(made.isError, false, made.text);
  return c;
}

/** A server of the test's own that answers each path with the bytes `paths` gives, or redirects. */
async function pictureServer(t: { after(fn: () => void | Promise<void>): void }, paths: Record<string, Uint8Array | { redirect: string }>): Promise<TestServer> {
  const server = await httpsServer((req, res) => {
    const answer = paths[req.url ?? ''];
    if (answer === undefined) {
      res.writeHead(404).end();
      return;
    }
    if (answer instanceof Uint8Array) {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(answer.length) }).end(Buffer.from(answer));
      return;
    }
    res.writeHead(302, { location: answer.redirect }).end();
  });
  t.after(() => server.close());
  return server;
}

function leadOptions(server: TestServer, hosts: AuthoringServerOptions['fetchHosts'] = ['pictures.example.com']): Partial<AuthoringServerOptions> {
  const lead = leadTo(server.port);
  return { fetchHosts: hosts, testOnlyFetch: { resolve: publicNames().resolve, connect: lead.connect, ca: TEST_CA } };
}

test('a picture added by its data is in the file of the draft, and in no result', async (t) => {
  const c = await withApp(t);
  const photo = png(40, 30);
  const added = await c.call('add_asset', { name: 'board', asset: 'photo', data: encodeBase64(photo), intent: 'Put a photo on top' });
  assert.equal(added.isError, false, added.text);
  const lines = added.text.split('\n');
  assert.equal(lines[0], `Added the asset "photo" to "board": a PNG picture of 40 by 30 pixels, ${photo.length} bytes (${(Math.ceil((photo.length / 1024) * 10) / 10).toString()} KB).`);
  assert.equal(lines[1], 'Show it with "source": "asset:photo" in a core:image control, or as the source of an image shape in a core:canvas scene or symbol.');
  assert.equal(lines[2], 'If the picture\'s license asks for a credit, give it one: change_app with { "op": "add", "path": "/assets/photo/credit", "value": "<author>, <license>" }.');
  assert.match(added.text, /^Changed "board" to version 1\.0\.1, raised by itself from 1\.0\.0 since the patch left the version as it was\.$/m);
  // The change is explained from the definition without picture data, so the line names the picture without its size; the first line gives the size.
  assert.match(added.text, /^- Added: New picture: photo, a PNG picture of 40 by 30 pixels\.$/m);
  assert.equal(holdsPicture(added.text, [photo]), false);
  const read = await c.call('read_app', { name: 'board' });
  assert.equal(holdsPicture(read.text, [photo]), false);
  assert.deepEqual(JSON.parse(read.text.slice(read.text.indexOf('\n') + 1)).assets, { photo: { type: 'image/png', digest: digestBytesSync(photo), width: 40, height: 30 } });
  await fileIsWholeApp(c.folder, 'board', ['photo'], await digestOfRead(read.text));
  const history = readFileSync(join(c.folder, 'board', 'app.oad.history.json'), 'utf8');
  assert.equal(holdsPicture(history, [photo]), false);
  assert.match(history, /"intent": "Put a photo on top"/);

  // Shown by a change of the app, it opens without asking anything.
  const shown = await c.call('change_app', { name: 'board', patch: [{ op: 'replace', path: '', value: { ...showing(['photo']), version: '1.0.1', assets: { photo: { type: 'image/png', digest: digestBytesSync(photo), width: 40, height: 30 } } } }], intent: 'Show the photo' });
  assert.equal(shown.isError, false, shown.text);
  assert.doesNotMatch(shown.text, /asset\.unknown|asset\.unused/);
  await fileIsWholeApp(c.folder, 'board', ['photo'], await digestOfRead((await c.call('read_app', { name: 'board' })).text));
});

test('a picture added by its path keeps no trace of the path, and a JPEG, a GIF and a WebP are taken too', async (t) => {
  const c = await withApp(t);
  const pictures = { photo: jpeg(64, 48), logo: gif(16, 16), sprite: webpLossless(8, 8) };
  const paths: string[] = [];
  for (const [asset, bytes] of Object.entries(pictures)) {
    const path = join(c.root, `secret-folder-${asset}.${asset === 'photo' ? 'JPG' : asset === 'logo' ? 'gif' : 'webp'}`);
    writeFileSync(path, bytes);
    paths.push(path);
    const added = await c.call('add_asset', { name: 'board', asset, path, credit: 'Made by the tests, CC0' });
    assert.equal(added.isError, false, added.text);
    assert.doesNotMatch(added.text, /If the picture's license asks for a credit/);
  }
  const value = await fileIsWholeApp(c.folder, 'board', Object.keys(pictures));
  const assets = value['assets'] as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(assets), ['photo', 'logo', 'sprite']);
  assert.equal(assets['photo']!['type'], 'image/jpeg');
  assert.equal(assets['logo']!['credit'], 'Made by the tests, CC0');
  for (const entry of Object.values(assets)) assert.equal(Object.hasOwn(entry, 'source'), false);
  // No file of the drafts folder names the path or the folder it was in.
  for (const file of filesUnder(c.folder)) assert.doesNotMatch(readFileSync(file, 'latin1'), /secret-folder/, file);
});

test('a picture fetched by its address records where it came from, and a source given is kept as given', async (t) => {
  const photo = png(20, 10);
  const other = png(21, 10);
  const server = await pictureServer(t, { '/photo.png': photo, '/moved.png': { redirect: 'https://cdn.example.com/final.png' }, '/final.png': other });
  const c = await withApp(t, leadOptions(server, ['pictures.example.com', 'cdn.example.com']));
  const fetched = await c.call('add_asset', { name: 'board', asset: 'photo', address: 'https://pictures.example.com/photo.png' });
  assert.equal(fetched.isError, false, fetched.text);
  const moved = await c.call('add_asset', { name: 'board', asset: 'moved', address: 'https://pictures.example.com/moved.png', credit: 'Photo by Ada Example, CC BY 4.0' });
  assert.equal(moved.isError, false, moved.text);
  const named = await c.call('add_asset', { name: 'board', asset: 'named', address: 'https://pictures.example.com/photo.png', source: 'https://pictures.example.com/page-of-the-photo' });
  assert.equal(named.isError, false, named.text);
  const assets = (await fileIsWholeApp(c.folder, 'board', ['photo', 'moved', 'named']))['assets'] as Record<string, Record<string, unknown>>;
  assert.equal(assets['photo']!['source'], 'https://pictures.example.com/photo.png');
  assert.equal(assets['moved']!['source'], 'https://cdn.example.com/final.png');
  assert.equal(assets['moved']!['credit'], 'Photo by Ada Example, CC BY 4.0');
  assert.equal(assets['named']!['source'], 'https://pictures.example.com/page-of-the-photo');
  assert.equal(assets['named']!['digest'], assets['photo']!['digest']);
});

test('fetching is refused when it is off, for a host that is not listed, and for a redirect to one', async (t) => {
  const photo = png(4, 4);
  const server = await pictureServer(t, { '/photo.png': photo, '/away.png': { redirect: 'https://other.example.com/photo.png' } });
  const off = await withApp(t, { ...leadOptions(server), fetch: false });
  const refusedOff = await off.call('add_asset', { name: 'board', asset: 'photo', address: 'https://pictures.example.com/photo.png' });
  assert.deepEqual(refusedOff, { isError: true, text: 'Fetching from the web is switched off for this tool server, so nothing was fetched; the person can instead save the picture on this computer and give its path.' });
  assert.equal(server.received.length, 0);

  const c = await withApp(t, leadOptions(server));
  const elsewhere = await c.call('add_asset', { name: 'board', asset: 'photo', address: 'https://other.example.com/photo.png' });
  assert.deepEqual(elsewhere, { isError: true, text: 'Only these hosts are fetched from: pictures.example.com; this address is on another host, so nothing was fetched; the person can instead save the picture on this computer and give its path.' });
  const away = await c.call('add_asset', { name: 'board', asset: 'photo', address: 'https://pictures.example.com/away.png' });
  assert.deepEqual(away, { isError: true, text: 'The server redirected to a host that is not on the list of hosts fetched from (pictures.example.com), so the redirect was not followed; the person can instead save the picture on this computer and give its path.' });
  // The default list names the libraries of free pictures.
  const plain = await withApp(t);
  const listed = await plain.call('add_asset', { name: 'board', asset: 'photo', address: 'https://pictures.example.com/photo.png' });
  assert.equal(listed.text, 'Only these hosts are fetched from: upload.wikimedia.org, thumb.wikimedia.org, images.unsplash.com, images.pexels.com, cdn.pixabay.com; this address is on another host, so nothing was fetched; the person can instead save the picture on this computer and give its path.');
  const tools = await plain.client.listTools();
  const address = (tools.tools.find((x) => x.name === 'add_asset')!.inputSchema.properties as Record<string, { description: string }>)['address']!.description;
  assert.equal(address, 'The https address of the picture file itself, on a host these tools fetch from: upload.wikimedia.org, thumb.wikimedia.org, images.unsplash.com, images.pexels.com, cdn.pixabay.com.');
  for (const app of [off, c, plain]) assert.equal(JSON.parse(readFileSync(join(app.folder, 'board', 'app.oad.json'), 'utf8')).assets, undefined);
});

test('each refusal of add_asset at its edge, in its own words', async (t) => {
  // Making a picture fit is off here, so a file one byte over is refused on any system.
  const c = await withApp(t, { shrink: false });
  const say = async (args: Record<string, unknown>) => c.call('add_asset', { name: 'board', ...args });
  const at = encodeBase64(pngOfLength(FLOOR_ASSET_BYTES));
  const over = encodeBase64(pngOfLength(FLOOR_ASSET_BYTES + 1));
  assert.equal(at.length, FLOOR_ASSET_DATA_CHARS);
  assert.deepEqual(await say({ asset: 'photo' }), { isError: true, text: 'add_asset takes the picture from one of path (a file on this computer), address (an https address) or data (base64 of the picture), and this call gave none, so nothing was added.' });
  assert.deepEqual(await say({ asset: 'photo', data: at, path: '/x.png' }), { isError: true, text: 'add_asset takes the picture from exactly one of path, address or data, and this call gave path and data, so nothing was added: give one.' });
  assert.deepEqual(await say({ asset: 'Photo', data: at }), { isError: true, text: 'The asset name cannot be used, so nothing was added: an asset name is a lower-case letter followed by letters and digits, at most 64 characters, such as "headerPhoto", and not true, false, null or in.' });
  assert.deepEqual(await say({ asset: 'null', data: at }), { isError: true, text: 'The asset name cannot be used, so nothing was added: an asset name is a lower-case letter followed by letters and digits, at most 64 characters, such as "headerPhoto", and not true, false, null or in.' });
  assert.deepEqual(await say({ asset: 'photo', data: `data:image/png;base64,${at}` }), { isError: true, text: 'data is the base64 of the picture alone, and this one starts with "data:", so nothing was added: give only the text after the comma.' });
  assert.deepEqual(await say({ asset: 'photo', data: `${at.slice(0, -4)}AAA` }), { isError: true, text: 'data is not base64 in its one form (the standard alphabet with padding, no line breaks or other characters), so nothing was added: encode the bytes of the picture again.' });
  assert.deepEqual(await say({ asset: 'photo', data: encodeBase64(new TextEncoder().encode('not a picture at all')) }), { isError: true, text: 'The bytes are not a PNG, JPEG, WebP or GIF picture whose header can be read, so nothing was added: give a picture of one of those four types.' });
  assert.deepEqual(await say({ asset: 'photo', data: encodeBase64(png(4097, 1)) }), { isError: true, text: `The picture is ${(Math.ceil((png(4097, 1).length / 1024) * 10) / 10).toString()} KB and 4097 by 1 pixels, more than the 4096 pixels a side one picture may have; a picture given as data is not made smaller, so nothing was added: make the picture smaller and give its data again, such as 2048 pixels on its longer side as a JPEG.` });
  assert.deepEqual(await say({ asset: 'photo', credit: 'two\nlines', data: at }), { isError: true, text: 'credit is one line of at most 300 characters that credits the author and the license, such as "Photo by Ada Example, CC BY 4.0", and this one is not, so nothing was added.' });
  assert.deepEqual(await say({ asset: 'photo', source: 'ftp://example.com/x.png', data: at }), { isError: true, text: 'source is the absolute http or https address the picture came from, for people, at most 2000 characters, and this one is not, so nothing was added.' });
  // One byte over the largest picture, by its data and by its file; the schema's own bound on data is the same.
  const tooLong = await say({ asset: 'photo', data: over });
  assert.equal(tooLong.isError, true);
  const big = join(c.root, 'big.png');
  writeFileSync(big, pngOfLength(FLOOR_ASSET_BYTES + 1));
  assert.deepEqual(await say({ asset: 'photo', path: big }), { isError: true, text: 'The picture is 768.1 KB, more than the 768 KB (786432 bytes) one picture may have; making pictures smaller is turned off for these tools, so nothing was added: ask the person to make it smaller first, such as 2048 pixels on its longer side as a JPEG, which fits.' });
  const notPicture = join(c.root, 'notes.txt');
  writeFileSync(notPicture, 'hello');
  assert.deepEqual(await say({ asset: 'photo', path: notPicture }), { isError: true, text: 'Only a file whose name ends in .png, .jpg, .jpeg, .webp, .gif, .heic, .heif is read, so nothing was read.' });
  // At the edges: the largest picture and the largest side are taken.
  const largest = await say({ asset: 'photo', data: at });
  assert.equal(largest.isError, false, largest.text);
  const wide = await say({ asset: 'wide', data: encodeBase64(png(4096, 1)) });
  assert.equal(wide.isError, false, wide.text);
  // A name in use, unless the picture takes its place.
  assert.deepEqual(await say({ asset: 'wide', data: encodeBase64(png(2, 2)) }), { isError: true, text: 'The app already has an asset named "wide", so nothing was added: give replace: true to put this picture in its place, or choose another name.' });
  const replaced = await say({ asset: 'wide', data: encodeBase64(png(2, 2)), replace: true });
  assert.equal(replaced.isError, false, replaced.text);
  assert.match(replaced.text, /^Replaced the asset "wide" of "board" with a PNG picture of 2 by 2 pixels, \d+ bytes \(.*\)\.$/m);
  assert.deepEqual(await say({ asset: 'wide', data: encodeBase64(png(2, 2)), replace: true }), { isError: true, text: 'The app already has this picture as "wide", with the same source and credit, so nothing changed.' });
  await fileIsWholeApp(c.folder, 'board', ['photo', 'wide']);
});

test('an app holds at most 64 pictures, and at most the pictures every host accepts together', async (t) => {
  const c = await withApp(t);
  // Three pictures near the largest fill all that every host accepts together, and a fourth small one passes it.
  const near = FLOOR_ASSET_BYTES - 64;
  for (const asset of ['one', 'two']) {
    const r = await c.call('add_asset', { name: 'board', asset, data: encodeBase64(pngOfLength(near, 3, 3)) });
    assert.equal(r.isError, false, r.text);
  }
  const third = await c.call('add_asset', { name: 'board', asset: 'three', data: encodeBase64(pngOfLength(near, 4, 4)) });
  assert.deepEqual(third, { isError: true, text: `With this picture the pictures of the app would come to ${3 * Math.ceil(near / 3) * 4} characters of base64, more than the 2621440 (1966080 bytes of pictures) every host accepts for all of them together, so nothing was added: use a smaller version of it, or remove a picture the app does not use.` });
  const fits = 1966080 - 2 * Math.ceil(near / 3) * 3;
  const last = await c.call('add_asset', { name: 'board', asset: 'three', data: encodeBase64(pngOfLength(fits, 4, 4)) });
  assert.equal(last.isError, false, last.text);
  await fileIsWholeApp(c.folder, 'board', ['one', 'two', 'three']);

  const many = await withApp(t);
  const entries: Record<string, unknown> = {};
  for (let i = 0; i < 64; i++) {
    const r = await many.served.drafts.pictures.put(png(1, i + 1));
    assert.equal(r.ok, true);
    entries[`p${i}`] = { type: 'image/png', digest: digestBytesSync(png(1, i + 1)), width: 1, height: i + 1 };
  }
  const filled = await many.call('change_app', { name: 'board', patch: [{ op: 'add', path: '/assets', value: entries }], intent: 'Sixty-four pictures' });
  assert.equal(filled.isError, false, filled.text);
  assert.deepEqual(await many.call('add_asset', { name: 'board', asset: 'more', data: encodeBase64(png(2, 2)) }), { isError: true, text: 'The app has 64 assets, the most every host accepts, so nothing was added: remove one it does not use with change_app, or replace one.' });
  const swap = await many.call('add_asset', { name: 'board', asset: 'p0', data: encodeBase64(png(2, 2)), replace: true });
  assert.equal(swap.isError, false, swap.text);
});
