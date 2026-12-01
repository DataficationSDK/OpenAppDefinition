/**
 * A picture turned by its EXIF orientation: its entry gives the size it shows
 * at, the sides of a JPEG or a PNG swapped for the orientations 5 to 8, and
 * the check of an entry holds it to that size. Every picture here is built by
 * the tests, byte by byte.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASSET_MAX_SIDE, check, checkAssetData, encodeBase64, makeAssetEntry, pictureShownSize, readPictureHeader } from '../src/index.ts';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectories } from '../src/node.ts';
import { jpeg } from './pictures.ts';
import { exifTiff, jpegHalves, pngWith, segment, webpWith } from './located-pictures.ts';

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

/** A JPEG of the given size with EXIF data that gives `orientation`. */
function turnedJpeg(width: number, height: number, orientation: number): Uint8Array {
  const base = jpeg(width, height);
  return Uint8Array.from([0xff, 0xd8, ...segment(0xe1, [...ascii('Exif'), 0, 0, ...exifTiff({ gps: false, orientation })]), ...base.subarray(2)]);
}

test('a JPEG turned a quarter (orientations 5 to 8) has an entry of the size it shows at; 1 to 4 keep the stored size', () => {
  for (let orientation = 1; orientation <= 8; orientation++) {
    const bytes = jpegHalves(32, 16, orientation);
    assert.deepEqual(readPictureHeader(bytes), { type: 'image/jpeg', width: 32, height: 16 }, 'the header gives the stored size');
    const shown = orientation >= 5 ? { width: 16, height: 32 } : { width: 32, height: 16 };
    assert.deepEqual(pictureShownSize(bytes), { type: 'image/jpeg', ...shown }, `orientation ${orientation}`);
    const made = makeAssetEntry(bytes);
    assert.ok(made.ok);
    assert.equal(made.entry.width, shown.width, `orientation ${orientation}`);
    assert.equal(made.entry.height, shown.height, `orientation ${orientation}`);
  }
  // A photo taken upright on a phone: stored 2048 by 1536, shown 1536 by 2048.
  const photo = makeAssetEntry(turnedJpeg(2048, 1536, 6));
  assert.ok(photo.ok);
  assert.deepEqual([photo.entry.width, photo.entry.height], [1536, 2048]);
});

test('a PNG turns by its eXIf orientation as browsers show it; a WebP shows as it is stored whatever its EXIF says', () => {
  const turnedPng = pngWith({ exif: { gps: false, orientation: 6 } });
  assert.deepEqual(readPictureHeader(turnedPng), { type: 'image/png', width: 3, height: 2 });
  assert.deepEqual(pictureShownSize(turnedPng), { type: 'image/png', width: 2, height: 3 });
  const turnedWebp = webpWith({ exif: { gps: false, orientation: 6 } });
  assert.deepEqual(pictureShownSize(turnedWebp), { type: 'image/webp', width: 5, height: 4 });
  const plainPng = pngWith({ exif: { gps: false, orientation: 1 } });
  assert.deepEqual(pictureShownSize(plainPng), { type: 'image/png', width: 3, height: 2 });
});

test('an entry that gives the stored size of a turned picture is a mismatch, said with the size it shows at; the size it shows at passes', () => {
  const bytes = turnedJpeg(2048, 1536, 6);
  const data = encodeBase64(bytes);
  const made = makeAssetEntry(bytes);
  assert.ok(made.ok);
  const stored = { ...made.entry, data, width: 2048, height: 1536 };
  const checked = checkAssetData(stored);
  assert.deepEqual(checked, { ok: false, problem: { code: 'asset.sizeMismatch', member: 'width', message: 'the picture shows 1536 pixels wide (its EXIF orientation turns it a quarter), which width does not say' } });
  const right = checkAssetData({ ...made.entry, data });
  assert.ok(right?.ok);
  assert.deepEqual(right.ok && [right.asset.picture.width, right.asset.picture.height], [1536, 2048]);
  // A plain picture with a wrong size is said as before.
  const plain = makeAssetEntry(jpeg(40, 30));
  assert.ok(plain.ok);
  const wrong = checkAssetData({ ...plain.entry, data: encodeBase64(jpeg(40, 30)), height: 31 });
  assert.deepEqual(wrong, { ok: false, problem: { code: 'asset.sizeMismatch', member: 'height', message: 'the picture is 30 pixels high, which height does not say' } });
});

test('a definition whose entry gives the stored size of a turned picture is not valid, and is valid with the size it shows at', async () => {
  const bytes = turnedJpeg(64, 48, 8);
  const made = makeAssetEntry(bytes, { withData: true });
  assert.ok(made.ok);
  const app = (entry: Record<string, unknown>) => ({
    oad: '0.2',
    id: 'com.example.turned',
    version: '1.0.0',
    meta: { name: 'Turned', description: 'Carries a turned photo.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    assets: { photo: entry },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:image', props: { source: 'asset:photo', alt: 'A turned photo.' } } } } } },
  });
  const registry = await loadRegistryFromDirectories([CORE_CATALOG_DIRECTORY]);
  const bad = check(app({ ...made.entry, width: 64, height: 48 }), registry);
  assert.ok(bad.diagnostics.some((d) => d.code === 'asset.sizeMismatch' && d.pointer === '/assets/photo/width'), JSON.stringify(bad.diagnostics.map((d) => d.code)));
  const good = check(app({ ...made.entry }), registry);
  assert.deepEqual(good.diagnostics.map((d) => d.code), [], JSON.stringify(good.diagnostics.map((d) => d.code)));
});

test('the limit of 4096 pixels a side holds however the picture is turned, and is said at the size it shows at', () => {
  const tall = turnedJpeg(ASSET_MAX_SIDE + 1, 8, 6);
  const made = makeAssetEntry(tall);
  assert.deepEqual(made, { ok: false, code: 'asset.tooLarge', message: 'the picture is 8 by 4097 pixels; neither side may be more than 4096' });
  const fits = makeAssetEntry(turnedJpeg(ASSET_MAX_SIDE, 8, 6));
  assert.ok(fits.ok);
  assert.deepEqual([fits.entry.width, fits.entry.height], [8, ASSET_MAX_SIDE]);
});
