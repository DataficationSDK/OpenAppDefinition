/**
 * The page in the chat reads the pictures an app carries, and nothing an
 * agent reads grows by them: with a picture near the largest allowed in a
 * draft and in a part it includes, read whole through `app_file` by
 * reference and by digest, no result of a model's tool, no screen data and
 * no line of the record of calls holds a run of a picture's base64. The only
 * messages that hold one are answers of `app_file`, each one part, no longer
 * than a part of `app_document`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { FLOOR_ASSET_BYTES, digestBytesSync } from '@openappdefinition/core';
import { MAX_DOCUMENT_PART_CHARS, PICTURE_PART_BYTES } from '../src/server-page-tools.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { DRAWS_SCREENS, connectedWith } from './server-helpers.ts';
import { handleOf, pageKeyOf, raw, standInPage } from './server-page-fixtures.ts';
import { filesUnder, holdsPicture } from './assets-fixtures.ts';
import { boardWithBadge, coloredOfLength } from './assets-page-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;

test('reading the pictures in the page leaves no picture in a model\'s result, the screen data or the record of calls; each answer of app_file holds one part', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, recordCalls: true, sweepPictures: false });
  const key = await pageKeyOf(c.client);
  const big = coloredOfLength(FLOOR_ASSET_BYTES - 16, [20, 40, 220], 64, 48);
  const part = coloredOfLength(FLOOR_ASSET_BYTES - 40, [220, 40, 20], 48, 64);
  const pictures = [big, part];
  await boardWithBadge(c.call, big, part);
  const opened = await raw(c.client, 'open_app', { name: 'board' });
  const handle = handleOf(opened);
  const looked = await raw(c.client, 'look_at_app', { name: 'board' });
  const read = await raw(c.client, 'read_app', { name: 'board' });
  for (const r of [opened, looked, read]) assert.equal(holdsPicture(JSON.stringify(r), pictures), false, 'a model\'s result and its screen data hold no picture');
  // The page reads both pictures whole: the board's by reference, the badge's by reference within its part and by digest.
  const sentBefore = c.sent.length;
  const reads: [Record<string, unknown>, Uint8Array][] = [[{ uri: 'asset:photo' }, big], [{ uri: 'asset:photo', part: ['inner'] }, part], [{ digest: digestBytesSync(part) }, part]];
  let longest = 0;
  for (const [args, bytes] of reads) {
    const pieces: Buffer[] = [];
    for (let from = 0; from < bytes.length; from += PICTURE_PART_BYTES) {
      const r = await raw(c.client, 'app_file', { key, handle, ...args, from });
      const json = JSON.stringify(r.structuredContent);
      longest = Math.max(longest, json.length);
      assert.ok(json.length <= MAX_DOCUMENT_PART_CHARS, `${json.length} characters`);
      pieces.push(Buffer.from(String(r.structuredContent?.['partBase64']), 'base64'));
    }
    assert.equal(Buffer.compare(Buffer.concat(pieces), bytes), 0);
  }
  t.diagnostic(`the longest answer of app_file: ${longest} characters of structuredContent`);
  // The messages that hold a run of a picture are the answers of app_file, each one part long.
  const holding = c.sent.filter((m) => holdsPicture(m, pictures));
  assert.ok(holding.length > 0, 'the search finds a picture where one is');
  for (const m of holding) {
    assert.ok(c.sent.indexOf(m) >= sentBefore, 'only after the page asked for the pictures');
    assert.match(m, /"partBase64":/);
    assert.ok(m.length <= 2 * MAX_DOCUMENT_PART_CHARS, `${m.length} characters in one message`);
  }
  await c.served.close();
  const record = filesUnder(c.folder, (p) => p.includes(`${sep}.pictures`)).filter((p) => p.endsWith('.calls.jsonl'));
  assert.equal(record.length, 1, 'the record of calls was written');
  const lines = readFileSync(record[0]!, 'latin1');
  assert.match(lines, /"tool":"app_file"/);
  assert.equal(holdsPicture(lines, pictures), false, 'no line of the record of calls holds a picture');
});
