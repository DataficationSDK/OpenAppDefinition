/**
 * The place where a picture was taken: add_asset removes it whichever way the
 * picture comes (a path, an address, data) before the digest is taken, and
 * says so in one sentence; import_app keeps a file's pictures as they are and
 * warns about each one that tells where it was taken.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeBase64, digestBytesSync, encodeBase64, pictureHasLocation, removePictureLocation } from '@openappdefinition/core';
import { connected } from './server-helpers.ts';
import { counter } from './drafts-fixtures.ts';
import { carrying, holdsPicture } from './assets-fixtures.ts';
import { TEST_CA, httpsServer, leadTo, publicNames } from './fetch-bytes-fixtures.ts';
import { jpegWith, pngWith, webpWith } from '../../core/test/located-pictures.ts';

const SENTENCE = 'The place where the picture was taken was removed from it.';
const LOCATED = { exif: { gps: 'full' as const }, xmp: true, profile: true };

/** The picture an asset carries in the file of a draft. */
function carriedBytes(folder: string, name: string, asset: string): Uint8Array {
  const value = JSON.parse(readFileSync(join(folder, name, 'app.oad.json'), 'utf8')) as { assets: Record<string, { data: string; digest: string }> };
  const entry = value.assets[asset]!;
  const bytes = decodeBase64(entry.data)!;
  assert.equal(entry.digest, digestBytesSync(bytes), 'the digest is of the bytes the file carries');
  return bytes;
}

/** True when the text holds a run of base64 of the picture: any 40 characters of it. */
function holdsBase64(text: string, bytes: Uint8Array): boolean {
  const b64 = encodeBase64(bytes);
  for (let at = 0; at + 40 <= b64.length; at += 40) if (text.includes(b64.slice(at, at + 40))) return true;
  return false;
}

test('add_asset removes the place where the picture was taken, by path, by address and by data, and says so', async (t) => {
  const photo = jpegWith(LOCATED);
  const server = await httpsServer((req, res) => {
    if (req.url === '/photo.webp') {
      const webp = webpWith(LOCATED);
      res.writeHead(200, { 'content-type': 'image/webp', 'content-length': String(webp.length) }).end(Buffer.from(webp));
    } else res.writeHead(404).end();
  });
  t.after(() => server.close());
  const lead = leadTo(server.port);
  const c = await connected(t, { screen: false, fetchHosts: ['pictures.example.com'], testOnlyFetch: { resolve: publicNames().resolve, connect: lead.connect, ca: TEST_CA } });
  const made = await c.call('create_app', { name: 'board', definition: counter(), intent: 'A counter with pictures' });
  assert.equal(made.isError, false, made.text);

  const path = join(c.root, 'photo.jpg');
  writeFileSync(path, photo);
  const byPath = await c.call('add_asset', { name: 'board', asset: 'byPath', path });
  assert.equal(byPath.isError, false, byPath.text);
  const lines = byPath.text.split('\n');
  assert.match(lines[0]!, /^Added the asset "byPath" to "board": a JPEG picture of 9 by 7 pixels/);
  assert.equal(lines[1], SENTENCE);
  const fromPath = carriedBytes(c.folder, 'board', 'byPath');
  assert.equal(pictureHasLocation(fromPath), false);
  assert.deepEqual(fromPath, removePictureLocation(photo).bytes);
  assert.deepEqual(new Uint8Array(readFileSync(path)), photo, 'the person\'s file is not changed');

  const byAddress = await c.call('add_asset', { name: 'board', asset: 'byAddress', address: 'https://pictures.example.com/photo.webp' });
  assert.equal(byAddress.isError, false, byAddress.text);
  assert.equal(byAddress.text.split('\n')[1], SENTENCE);
  assert.equal(pictureHasLocation(carriedBytes(c.folder, 'board', 'byAddress')), false);

  const png = pngWith(LOCATED);
  const byData = await c.call('add_asset', { name: 'board', asset: 'byData', data: encodeBase64(png) });
  assert.equal(byData.isError, false, byData.text);
  assert.equal(byData.text.split('\n')[1], SENTENCE);
  assert.deepEqual(carriedBytes(c.folder, 'board', 'byData'), removePictureLocation(png).bytes);

  // A picture without a location goes in byte for byte, and nothing is said of it.
  const plain = pngWith({ exif: { gps: false }, xmp: false });
  const quiet = await c.call('add_asset', { name: 'board', asset: 'plain', data: encodeBase64(plain) });
  assert.equal(quiet.isError, false, quiet.text);
  assert.doesNotMatch(quiet.text, /taken/);
  assert.deepEqual(carriedBytes(c.folder, 'board', 'plain'), plain);

  for (const r of [byPath, byAddress, byData, quiet]) {
    assert.equal(holdsPicture(r.text, [photo, png, plain]), false);
    for (const bytes of [photo, png, plain, fromPath]) assert.equal(holdsBase64(r.text, bytes), false, 'no result holds a run of a picture\'s base64');
  }
});

test('import_app keeps the pictures of the file as they are and warns about each that tells where it was taken', async (t) => {
  const c = await connected(t, { screen: false });
  const photo = jpegWith(LOCATED);
  const logo = pngWith({ exif: { gps: false }, xmp: false });
  const file = join(c.root, 'trip.oad.json');
  writeFileSync(file, JSON.stringify(carrying({ photo, logo }), null, 2));
  const imported = await c.call('import_app', { path: file, intent: 'Open the trip the person was sent' });
  assert.equal(imported.isError, false, imported.text);
  assert.match(imported.text, /^Warning: the picture of the asset "photo" tells where it was taken: its hidden data holds the location, which anyone who has the app's file can read; oad asset clean removes it\.$/m);
  assert.equal(imported.text.match(/^Warning: the picture of the asset/gm)?.length, 1);
  assert.deepEqual(carriedBytes(c.folder, 'trip', 'photo'), photo, 'their document: not changed');
  assert.equal(holdsBase64(imported.text, photo), false);
});
