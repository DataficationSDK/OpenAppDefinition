/**
 * `app_file` for a picture the app carries: named by an asset reference and
 * the part of the node that draws it, or by its digest; answered from the
 * pictures the tools keep for the draft and the drafts it includes, one
 * bounded part at a time; a picture that the draft and its parts do not
 * name is unknown; every refusal in its own words. A page of the earlier
 * kind, which reads only `base64`, never gets a cut picture.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLOOR_ASSET_BYTES, digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import { MAX_DOCUMENT_PART_CHARS, NO_PICTURE, PAGE_INPUT_SCHEMAS, PICTURE_PART_BYTES } from '../src/server-page-tools.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { DRAWS_SCREENS, connectedWith } from './server-helpers.ts';
import { handleOf, pageKeyOf, raw, standInPage, textOf } from './server-page-fixtures.ts';
import type { Raw } from './server-page-fixtures.ts';
import { png } from './assets-fixtures.ts';
import { boardWithBadge, coloredOfLength } from './assets-page-fixtures.ts';
import { link } from './drafts-parts-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;
const BAD_INPUT = 'That could not be done here.';
const CHANGED = 'The picture changed while it was being read. Try again.';

function data(r: Raw): Record<string, unknown> {
  assert.equal(r.isError, undefined, textOf(r));
  assert.ok(r.structuredContent !== undefined);
  assert.equal(r.structuredContent['oadApp'], 1);
  return r.structuredContent;
}

function refused(r: Raw, code: string, message: string): void {
  assert.equal(r.isError, true, textOf(r));
  assert.deepEqual(r.structuredContent, { oadApp: 1, refused: code, message });
  assert.equal(textOf(r), message);
}

/** What a page of the earlier kind made of an answer of `app_file`: a `data:` address from `mediaType` and `base64`, or nothing. */
function earlierPage(r: Raw): string | undefined {
  if (r.isError === true) return undefined;
  const sc = r.structuredContent;
  const type = sc?.['mediaType'];
  const b64 = sc?.['base64'];
  if (typeof type !== 'string' || typeof b64 !== 'string' || b64.length === 0 || b64.length % 4 !== 0) return undefined;
  return `data:${type};base64,${b64}`;
}

async function board(t: Parameters<typeof connectedWith>[0], boardPhoto: Uint8Array, badgePhoto: Uint8Array) {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, sweepPictures: false });
  const key = await pageKeyOf(c.client);
  await boardWithBadge(c.call, boardPhoto, badgePhoto);
  const handle = handleOf(await raw(c.client, 'open_app', { name: 'board' }));
  const file = (args: Record<string, unknown>): Promise<Raw> => raw(c.client, 'app_file', { key, handle, ...args });
  return { c, key, handle, file };
}

test('app_file: the schema names a picture by uri or by digest, a part only with an asset reference, and where a part begins', () => {
  const schema = PAGE_INPUT_SCHEMAS.app_file as { properties: Record<string, Record<string, unknown>>; required: string[] };
  assert.deepEqual(Object.keys(schema.properties), ['key', 'handle', 'uri', 'part', 'digest', 'from']);
  assert.deepEqual(schema.required, ['key', 'handle']);
  assert.deepEqual(schema.properties['from'], { type: 'integer', minimum: 0, maximum: FLOOR_ASSET_BYTES, description: 'For a picture the app carries: where the part begins, in bytes of the whole; 0 by default.' });
  assert.equal(PICTURE_PART_BYTES, 29_250);
});

test('app_file: by reference, with and without a part, and by digest, each picture of its own definition; anything else is unknown', async (t) => {
  const boardPhoto = png(30, 20, [20, 40, 220]);
  const badgePhoto = png(12, 12, [220, 40, 20]);
  const { c, file } = await board(t, boardPhoto, badgePhoto);
  // Another draft's picture: kept by the tools, named by no definition the board reaches.
  const otherPhoto = png(5, 5, [10, 200, 10]);
  assert.equal((await c.call('create_app', { name: 'other', definition: link('com.example.other'), intent: 'Another app' })).isError, false);
  assert.equal((await c.call('add_asset', { name: 'other', asset: 'photo', data: encodeBase64(otherPhoto), intent: 'A photo' })).isError, false);
  const whole = (bytes: Uint8Array) => ({ oadApp: 1, mediaType: 'image/png', digest: digestBytesSync(bytes), size: bytes.length, from: 0, partBase64: encodeBase64(bytes), more: false });
  const boardsOwn = whole(boardPhoto);
  const badgesOwn = whole(badgePhoto);
  assert.deepEqual(data(await file({ uri: 'asset:photo' })), boardsOwn);
  assert.deepEqual(data(await file({ uri: 'asset:photo', part: [] })), boardsOwn);
  assert.deepEqual(data(await file({ uri: 'asset:photo', part: ['inner'] })), badgesOwn);
  assert.deepEqual(data(await file({ digest: digestBytesSync(boardPhoto) })), boardsOwn);
  assert.deepEqual(data(await file({ digest: digestBytesSync(badgePhoto) })), badgesOwn);
  assert.equal(textOf(await file({ uri: 'asset:photo' })), 'A part of a picture the app carries is in the data of this result.');
  // Unknown: a name no definition has, a part that is not there, a digest only another draft names, a digest nobody names.
  for (const args of [{ uri: 'asset:nothing' }, { uri: 'asset:photo', part: ['nowhere'] }, { uri: 'asset:photo', part: ['inner', 'inner'] }, { digest: digestBytesSync(otherPhoto) }, { digest: digestBytesSync(png(3, 3)) }]) {
    refused(await file(args), 'bad-message', NO_PICTURE);
  }
  // Shapes the tool does not take.
  for (const args of [
    {},
    { uri: 'asset:photo', digest: digestBytesSync(boardPhoto) },
    { uri: 'stored-file', part: [] },
    { uri: 'stored-file', from: 0 },
    { digest: digestBytesSync(boardPhoto), part: [] },
    { digest: 'sha256-short' },
    { uri: 'asset:photo', part: Array.from({ length: 9 }, () => 'inner') },
    { uri: 'asset:photo', part: [''] },
    { uri: 'asset:photo', part: 'inner' },
    { uri: 'asset:photo', from: -1 },
    { uri: 'asset:photo', from: FLOOR_ASSET_BYTES + 1 },
    { uri: 'asset:photo', from: 1.5 },
    { uri: 'asset:photo', size: 1 },
  ]) {
    refused(await file(args), 'bad-message', BAD_INPUT);
  }
});

test('app_file: a picture in parts, from every edge; the draft changing between two parts gives another digest, or a refusal past the end', async (t) => {
  const P = PICTURE_PART_BYTES;
  const large = coloredOfLength(2 * P + 5, [30, 160, 90]);
  const { c, file } = await board(t, large, png(12, 12));
  const digest = digestBytesSync(large);
  const at = async (from: number): Promise<{ bytes: Buffer; more: unknown; json: number }> => {
    const r = await file({ uri: 'asset:photo', from });
    const d = data(r);
    assert.equal(d['digest'], digest);
    assert.equal(d['size'], large.length);
    assert.equal(d['from'], from);
    assert.equal(d['base64'], undefined);
    return { bytes: Buffer.from(String(d['partBase64']), 'base64'), more: d['more'], json: JSON.stringify(r.structuredContent).length };
  };
  const parts = [await at(0), await at(P), await at(2 * P)];
  assert.deepEqual(parts.map((p) => [p.bytes.length, p.more]), [[P, true], [P, true], [5, false]]);
  assert.deepEqual(new Uint8Array(Buffer.concat(parts.map((p) => p.bytes))), large);
  for (const p of parts) assert.ok(p.json <= MAX_DOCUMENT_PART_CHARS, `${p.json} characters`);
  // A part may begin anywhere within the picture.
  assert.deepEqual(new Uint8Array((await at(1)).bytes), large.subarray(1, 1 + P));
  const last = await at(large.length - 1);
  assert.deepEqual([[...last.bytes], last.more], [[large[large.length - 1]], false]);
  const end = await at(large.length);
  assert.deepEqual([end.bytes.length, end.more], [0, false]);
  refused(await file({ uri: 'asset:photo', from: large.length + 1 }), 'bad-message', CHANGED);
  // The draft changes between two parts: the next part says another digest, and the page starts again.
  const smaller = coloredOfLength(P + 1, [200, 200, 20]);
  assert.equal((await c.call('add_asset', { name: 'board', asset: 'photo', data: encodeBase64(smaller), replace: true, intent: 'Another photo' })).isError, false);
  const after = data(await file({ uri: 'asset:photo', from: P }));
  assert.deepEqual([after['digest'], after['size'], after['more']], [digestBytesSync(smaller), P + 1, false]);
  refused(await file({ uri: 'asset:photo', from: 2 * P }), 'bad-message', CHANGED);
  // By digest, the picture the draft no longer names is unknown.
  refused(await file({ digest, from: 0 }), 'bad-message', NO_PICTURE);
});

test('app_file: a model that calls it gets one bounded part of the largest picture, never the whole; a page of the earlier kind shows no picture rather than a cut one', async (t) => {
  const largest = coloredOfLength(FLOOR_ASSET_BYTES, [90, 30, 160]);
  const { file } = await board(t, largest, png(12, 12));
  const r = await file({ uri: 'asset:photo' });
  const json = JSON.stringify(r).length;
  t.diagnostic(`the longest result of app_file for a carried picture: ${json} characters as JSON (${JSON.stringify(r.structuredContent).length} of structuredContent); the largest picture takes ${Math.ceil(FLOOR_ASSET_BYTES / PICTURE_PART_BYTES)} parts`);
  assert.ok(JSON.stringify(r.structuredContent).length <= MAX_DOCUMENT_PART_CHARS);
  assert.equal(data(r)['more'], true);
  assert.equal(Buffer.from(String(data(r)['partBase64']), 'base64').length, PICTURE_PART_BYTES);
  // The earlier page read `mediaType` and `base64`; the part's text is under another member, so it shows the alternative.
  assert.equal(earlierPage(r), undefined);
  for (const from of [0, PICTURE_PART_BYTES, FLOOR_ASSET_BYTES - 1]) assert.equal(earlierPage(await file({ uri: 'asset:photo', from })), undefined);
});
