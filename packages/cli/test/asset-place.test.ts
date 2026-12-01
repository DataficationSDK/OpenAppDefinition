/**
 * `oad asset` with a picture that names its place in words only, and with a
 * picture turned by its orientation: the place leaves on add and on clean,
 * validate and list warn about it, and every sentence and every entry gives
 * the size a turned picture shows at.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeBase64, encodeBase64, pictureHasLocation } from '@openappdefinition/core';
import { run, tempDir } from './helpers.ts';
import { assertNoPictureData, entryFor, pictureApp, writeApp } from './pictures-app.ts';
import { jpeg } from '../../core/test/pictures.ts';
import { exifTiff, holds, iptcData, jpegHalves, jpegWith, photoshopResource, photoshopSegment, placeXmpPacket, segment, xmpSegment } from '../../core/test/located-pictures.ts';

type Def = Record<string, any>;

function setup(def: Def = pictureApp(undefined)): { dir: string; app: string; oad: (...argv: string[]) => ReturnType<typeof run>; done: () => void } {
  const t = tempDir();
  const app = join(t.dir, 'app.oad.json');
  writeApp(app, def);
  return { dir: t.dir, app, oad: (...argv) => run(argv, { cwd: t.dir }), done: t.done };
}

const SENTENCE = 'The place where the picture was taken was removed from it.';

/** A JPEG that names its city in XMP and its country in IPTC data, and holds no coordinates. */
function placedPhoto(): Uint8Array {
  return jpegWith({ exif: { gps: false } }, [xmpSegment(placeXmpPacket({ places: ['photoshop:City'] })), photoshopSegment([photoshopResource(0x0404, iptcData([101]))])]);
}

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

/** A JPEG of the given stored size whose EXIF orientation is 6: it shows turned a quarter. */
function turnedJpeg(width: number, height: number): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, ...segment(0xe1, [...ascii('Exif'), 0, 0, ...exifTiff({ gps: false, orientation: 6 })]), ...jpeg(width, height).subarray(2)]);
}

test('a picture that names its place only in words: add removes it and says so; validate and list warn; clean removes it', async () => {
  const photo = placedPhoto();
  assert.equal(pictureHasLocation(photo), true);
  const s = setup(pictureApp({ hero: entryFor(photo) }));
  try {
    const v = await s.oad('validate', 'app.oad.json');
    assert.equal(v.code, 0);
    assert.match(v.stdout, /warning asset\.location at \/assets\/hero\/data: the picture of the asset hero tells where it was taken: .*oad asset clean removes it/);
    const l = await s.oad('asset', 'list', 'app.oad.json');
    assert.match(l.stdout, /\n {4}warning: the picture of the asset hero tells where it was taken: .*oad asset clean removes it\n/);
    assertNoPictureData(v.stdout + l.stdout, photo);

    const c = await s.oad('asset', 'clean', 'app.oad.json');
    assert.equal(c.code, 0, c.stderr);
    assert.match(c.stdout, new RegExp(`^hero: ${SENTENCE.replace(/\./g, '\\.')} Its digest is now `));
    const carried = decodeBase64(JSON.parse(readFileSync(s.app, 'utf8')).assets.hero.data)!;
    assert.equal(pictureHasLocation(carried), false);
    assert.equal(holds(carried, 'Placeville'), false);
    assert.equal(holds(carried, 'Countryland'), false);
    assert.ok(holds(carried, 'Evening walk'), 'the title stays');
    assert.ok(!(await s.oad('validate', 'app.oad.json')).stdout.includes('asset.location'));

    writeFileSync(join(s.dir, 'photo.jpg'), photo);
    const a = await s.oad('asset', 'add', 'app.oad.json', 'second', 'photo.jpg');
    assert.equal(a.code, 0, a.stderr);
    assert.equal(a.stdout.split('\n')[1], SENTENCE);
    assert.equal(pictureHasLocation(decodeBase64(JSON.parse(readFileSync(s.app, 'utf8')).assets.second.data)!), false);
  } finally {
    s.done();
  }
});

test('a turned photo: add and list give the size it shows at, the entry holds it, and a refusal says it too', async () => {
  const s = setup();
  try {
    writeFileSync(join(s.dir, 'upright.jpg'), turnedJpeg(2048, 1536));
    const a = await s.oad('asset', 'add', 'app.oad.json', 'hero', 'upright.jpg');
    assert.equal(a.code, 0, a.stderr);
    assert.match(a.stdout, /^Added the picture hero to app\.oad\.json: a JPEG picture of 1,536 by 2,048 pixels, /);
    const entry = JSON.parse(readFileSync(s.app, 'utf8')).assets.hero;
    assert.deepEqual([entry.width, entry.height], [1536, 2048]);
    const l = await s.oad('asset', 'list', 'app.oad.json');
    assert.match(l.stdout, /hero: a JPEG picture of 1,536 by 2,048 pixels/);
    assert.ok(!l.stdout.includes('2,048 by 1,536'));
    assert.equal((await s.oad('validate', 'app.oad.json')).code, 0);

    // The plain picture keeps its stored size; each of the four other orientations that turn a quarter turns it.
    for (const orientation of [1, 5, 7, 8]) {
      writeFileSync(join(s.dir, `o${orientation}.jpg`), jpegHalves(32, 16, orientation));
      const r = await s.oad('asset', 'add', 'app.oad.json', `o${orientation}`, `o${orientation}.jpg`);
      assert.match(r.stdout, orientation === 1 ? /a JPEG picture of 32 by 16 pixels/ : /a JPEG picture of 16 by 32 pixels/, `orientation ${orientation}`);
    }

    // Too large, and not made to fit here: said at the size it shows at.
    writeFileSync(join(s.dir, 'tall.jpg'), turnedJpeg(4097, 8));
    const refused = await s.oad('asset', 'add', 'app.oad.json', 'tall', 'tall.jpg', '--no-shrink');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^oad: tall\.jpg: the picture is [\d.]+ KB and 8 by 4,097 pixels, more than the 4,096 pixels a side one picture may have; making pictures smaller is turned off for these tools; nothing was written: make it smaller first, such as 2,048 pixels on its longer side as a JPEG, which fits\n$/);
  } finally {
    s.done();
  }
});

test('an entry that gives the stored size of a turned photo is an error of oad validate and of the commands that read pictures; the size it shows at repairs it', async () => {
  const photo = turnedJpeg(64, 48);
  const stored = { type: 'image/jpeg', ...entryFor(photo), width: 64, height: 48, data: encodeBase64(photo) };
  const s = setup(pictureApp({ hero: stored }));
  try {
    const v = await s.oad('validate', 'app.oad.json');
    assert.equal(v.code, 1);
    assert.match(v.stdout, /error asset\.sizeMismatch at \/assets\/hero\/width: the picture shows 48 pixels wide \(its EXIF orientation turns it a quarter\), which width does not say/);
    writeFileSync(join(s.dir, 'photo.jpg'), photo);
    const r = await s.oad('asset', 'add', 'app.oad.json', 'hero', 'photo.jpg', '--replace');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the picture data of the asset hero cannot be used: the picture shows 48 pixels wide \(its EXIF orientation turns it a quarter\), which width does not say \(asset\.sizeMismatch\)/);
    // The width and the height of the entry, set to the size the photo shows at.
    const def = JSON.parse(readFileSync(s.app, 'utf8'));
    writeApp(s.app, { ...def, assets: { hero: { ...def.assets.hero, width: 48, height: 64 } } });
    assert.equal((await s.oad('validate', 'app.oad.json')).code, 0);
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'hero', 'photo.jpg', '--replace')).code, 0);
  } finally {
    s.done();
  }
});
