/**
 * 64 pictures at the largest total every host accepts in a real chat,
 * carried in a file the person was sent: all shown whole in the frame,
 * through a real process of the tools on its standard input and output.
 * Nothing leaves the page. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_COUNT, FLOOR_ASSETS_DATA_CHARS } from '@openappdefinition/core';
import { CAPTION_LIVE } from '../src/screen/words.ts';
import { PICTURE_PART_BYTES } from '../src/server-page-tools.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { carried } from './assets-fixtures.ts';
import { coloredOfLength } from './assets-page-fixtures.ts';
import { link } from './drafts-parts-fixtures.ts';
import { CHROME, SKIP, load } from './real-chat-checks.ts';
import { withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import { leaving, mostAtOnce, shownWhen, sized } from './real-chat-picture-checks.ts';

type Card = { surfaces: { visual: { views: { card: { body: { children: unknown[] } } } } } };

test('64 pictures at the largest total all show whole in the frame', { skip: SKIP, timeout: 110_000 }, async (t) => {
  const { root, drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  const each = (FLOOR_ASSETS_DATA_CHARS / FLOOR_ASSET_COUNT / 4) * 3;
  const many = Array.from({ length: FLOOR_ASSET_COUNT }, (_, i) => coloredOfLength(each, [i * 3, 250 - i * 3, 100], 3, 2));
  const app = link('com.example.many');
  (app as unknown as Card).surfaces.visual.views.card.body.children.unshift(...many.map((_, i) => ({ control: 'core:image', props: { source: `asset:p${i}`, alt: `Picture ${i}`, size: 'small' } })));
  app['assets'] = Object.fromEntries(many.map((b, i) => [`p${i}`, carried(b)]));
  const file = join(root, 'many.oad.json');
  writeFileSync(file, JSON.stringify(app));
  const imported = await m.call('import_app', { path: file, intent: 'Open the file of 64 pictures' });
  assert.equal(imported.isError, undefined, textOf(imported).slice(0, 400));
  const opened = await m.call('open_app', { name: 'many' });
  assert.equal(opened.isError, undefined, textOf(opened).slice(0, 400));
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(u);
    const drawnAt = Date.now();
    const frame = await page.draw({ tool: 'open_app', args: { name: 'many' }, result: opened });
    await frame.waitText(CAPTION_LIVE, 60_000);
    const shown = await shownWhen(frame, 'all 64 pictures', (s) => many.every((_, i) => sized(s, `Picture ${i}`) !== undefined), 90_000);
    const ms = Date.now() - drawnAt;
    assert.ok(many.every((_, i) => sized(shown, `Picture ${i}`) === '3x2 data'));
    const calls = page.relayed.filter((r) => r.name === 'app_file');
    t.diagnostic(`64 pictures of ${each} bytes (${FLOOR_ASSETS_DATA_CHARS} characters in all) shown ${ms} ms after the frame was drawn: ${calls.length} calls of app_file, at most ${mostAtOnce(calls)} at once (load ${load()})`);
    assert.equal(calls.length, FLOOR_ASSET_COUNT * Math.ceil(each / PICTURE_PART_BYTES));
    assert.deepEqual(leaving(page.requests()), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
