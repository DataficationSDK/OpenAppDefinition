/**
 * The agent's tools with a picture that names its place only in words, and
 * with a photo turned by its orientation: add_asset removes the place and
 * says so, import_app warns about it, and every size a result gives is the
 * size the photo shows at.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeBase64, encodeBase64, pictureHasLocation } from '@openappdefinition/core';
import { connected } from './server-helpers.ts';
import { counter } from './drafts-fixtures.ts';
import { carrying } from './assets-fixtures.ts';
import { jpeg } from '../../core/test/pictures.ts';
import { exifTiff, holds, iptcData, jpegHalves, jpegWith, photoshopResource, photoshopSegment, placeXmpPacket, segment, xmpSegment } from '../../core/test/located-pictures.ts';

const SENTENCE = 'The place where the picture was taken was removed from it.';

/** A JPEG that names its city in XMP and its country in IPTC data, and holds no coordinates. */
function placedPhoto(): Uint8Array {
  return jpegWith({ exif: { gps: false } }, [xmpSegment(placeXmpPacket({ places: ['photoshop:City'] })), photoshopSegment([photoshopResource(0x0404, iptcData([101]))])]);
}

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

function carried(folder: string, asset: string): { entry: Record<string, unknown>; bytes: Uint8Array } {
  const value = JSON.parse(readFileSync(join(folder, 'board', 'app.oad.json'), 'utf8')) as { assets: Record<string, Record<string, unknown>> };
  const entry = value.assets[asset]!;
  return { entry, bytes: decodeBase64(entry['data'] as string)! };
}

/** Every size a text gives, as "W by H", with any commas taken out. */
function sizesIn(text: string): string[] {
  return [...text.matchAll(/(\d[\d,]*) by (\d[\d,]*)/g)].map((m) => `${m[1]!.replace(/,/g, '')} by ${m[2]!.replace(/,/g, '')}`);
}

test('add_asset removes a place named only in words and says so; import_app warns about such a picture', async (t) => {
  const c = await connected(t, { screen: false });
  const made = await c.call('create_app', { name: 'board', definition: counter(), intent: 'A counter with pictures' });
  assert.equal(made.isError, false, made.text);
  const photo = placedPhoto();
  const path = join(c.root, 'placed.jpg');
  writeFileSync(path, photo);
  const added = await c.call('add_asset', { name: 'board', asset: 'placed', path });
  assert.equal(added.isError, false, added.text);
  assert.equal(added.text.split('\n')[1], SENTENCE);
  const { bytes } = carried(c.folder, 'placed');
  assert.equal(pictureHasLocation(bytes), false);
  assert.equal(holds(bytes, 'Placeville'), false);
  assert.equal(holds(bytes, 'Countryland'), false);
  assert.ok(holds(bytes, 'Evening walk'), 'the title stays');
  const byData = await c.call('add_asset', { name: 'board', asset: 'placedData', data: encodeBase64(photo) });
  assert.equal(byData.text.split('\n')[1], SENTENCE);

  const file = join(c.root, 'trip.oad.json');
  writeFileSync(file, JSON.stringify(carrying({ photo }), null, 2));
  const imported = await c.call('import_app', { path: file, intent: 'Open the trip the person was sent' });
  assert.equal(imported.isError, false, imported.text);
  assert.match(imported.text, /^Warning: the picture of the asset "photo" tells where it was taken: .*oad asset clean removes it\.$/m);
});

test('add_asset of a turned photo: the entry and every size in the result are the size it shows at', async (t) => {
  const c = await connected(t, { screen: false });
  const made = await c.call('create_app', { name: 'board', definition: counter(), intent: 'A counter with pictures' });
  assert.equal(made.isError, false, made.text);
  const upright = Uint8Array.from([0xff, 0xd8, ...segment(0xe1, [...ascii('Exif'), 0, 0, ...exifTiff({ gps: false, orientation: 6 })]), ...jpeg(2048, 1536).subarray(2)]);
  const path = join(c.root, 'upright.jpg');
  writeFileSync(path, upright);
  const added = await c.call('add_asset', { name: 'board', asset: 'hero', path });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /^Added the asset "hero" to "board": a JPEG picture of 1536 by 2048 pixels/);
  assert.ok(sizesIn(added.text).length >= 1);
  assert.deepEqual([...new Set(sizesIn(added.text))], ['1536 by 2048'], added.text);
  const { entry } = carried(c.folder, 'hero');
  assert.deepEqual([entry['width'], entry['height']], [1536, 2048]);

  // Each orientation that turns a quarter, and the plain one, by data.
  for (const orientation of [1, 5, 7, 8]) {
    const r = await c.call('add_asset', { name: 'board', asset: `o${orientation}`, data: encodeBase64(jpegHalves(32, 16, orientation)) });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual([...new Set(sizesIn(r.text))], [orientation === 1 ? '32 by 16' : '16 by 32'], `orientation ${orientation}: ${r.text}`);
  }
});
