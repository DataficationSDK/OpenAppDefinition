/**
 * An app that shows pictures it carries, and a check that output never
 * holds picture data. The pictures are made byte by byte by the picture
 * makers of the core tests; none is copied from anywhere.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { encodeBase64, makeAssetEntry } from '@openappdefinition/core';

export { gif, jpeg, png, pngHeaderOnly, pngOfLength, webpExtended, webpLossless, webpLossy } from '../../core/test/pictures.ts';

type Def = Record<string, any>;

/** An entry for a picture, with its data unless `withData` is false. */
export function entryFor(bytes: Uint8Array, withData = true): Def {
  const made = makeAssetEntry(bytes, { withData });
  assert.ok(made.ok, 'the picture makes an entry');
  return { ...made.entry };
}

/** A definition whose one view shows `asset:<shown>` in an image control, with these assets. */
export function pictureApp(assets: Def | undefined, shown = 'hero'): Def {
  return {
    oad: '0.2',
    id: 'com.example.pictures',
    version: '1.0.0',
    meta: { name: 'Pictures', description: 'Shows pictures.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:image', props: { source: `asset:${shown}`, alt: 'A picture.' } } } } } },
    ...(assets !== undefined ? { assets } : {}),
  };
}

/** Writes a definition the way the commands write one: indented by two spaces, with a final line feed. */
export function writeApp(path: string, def: unknown): void {
  writeFileSync(path, `${JSON.stringify(def, null, 2)}\n`);
}

/**
 * Asserts that `text` holds no run of the base64 of `bytes`: no run of 40 or
 * more base64 characters in the text is a piece of it, and none of the
 * windows of 40 characters taken across the base64 is in the text.
 */
export function assertNoPictureData(text: string, bytes: Uint8Array, label = 'output'): void {
  const data = encodeBase64(bytes);
  for (const m of text.matchAll(/[A-Za-z0-9+/]{40,}/g)) {
    for (let k = 0; k + 40 <= m[0].length; k += 10) {
      const run = m[0].slice(k, k + 40);
      assert.ok(!data.includes(run), `${label} holds a piece of the picture data: ${run}`);
    }
  }
  const step = Math.max(1, Math.min(4093, Math.floor(data.length / 64)));
  for (let at = 0; at + 40 <= data.length; at += step) {
    const run = data.slice(at, at + 40);
    assert.ok(!text.includes(run), `${label} holds the picture data at ${at}: ${run}`);
  }
}
