/**
 * Download in the chat saves the whole app: the page's bridge, under a
 * stand-in chat product, reads the definition file from `app_document` and
 * each picture by digest from `app_file`, both answered by a real server of
 * the tools, and saves the file with the pictures put in. The file equals
 * the draft's file on disk, loads again as a draft, and `oad validate`
 * passes on it. A picture that cannot be had leaves its entry without data,
 * and the page counts it. All 64 pictures of an app at the largest total
 * are saved too.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLOOR_ASSET_COUNT, FLOOR_ASSETS_DATA_CHARS, digestBytesSync, encodeBase64, splitAssets, withoutIncluded } from '@openappdefinition/core';
import type { Client } from '@modelcontextprotocol/sdk/client';
import { createBridge, HANDLE_KEY } from '../src/screen/bridge.ts';
import type { Bridge } from '../src/screen/bridge.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { ALL_CAPABILITIES, fakeHost, hostContext, initializeResult, manualClock, settle } from './screen-frame-fakes.ts';
import type { FakeHost } from './screen-frame-fakes.ts';
import { DRAWS_SCREENS, connectedWith } from './server-helpers.ts';
import { handleOf, pageKeyOf, raw, standInPage, textOf } from './server-page-fixtures.ts';
import { carried, png } from './assets-fixtures.ts';
import { boardWithBadge, coloredOfLength } from './assets-page-fixtures.ts';
import { link } from './drafts-parts-fixtures.ts';

type T = { after(fn: () => void | Promise<void>): void };

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;
const CLI = fileURLToPath(new URL('../../cli/bin/oad.js', import.meta.url));
const TRUSTED = { isTrusted: true };

/** A bridge under a stand-in chat product that passes each call of the page's tools on to `client`, as a chat product does. */
async function relayed(t: T, client: Client, key: string, handle: string): Promise<{ host: FakeHost; bridge: Bridge; saved(): string | undefined; calls: Record<string, unknown>[] }> {
  const host = fakeHost({ key });
  t.after(() => host.close());
  const clock = manualClock();
  const calls: Record<string, unknown>[] = [];
  let saved: string | undefined;
  const post = host.parent.postMessage.bind(host.parent);
  host.parent.postMessage = (m: unknown, origin: string): void => {
    post(m, origin);
    const msg = m as { id?: number; method?: string; params?: Record<string, unknown> };
    if (msg.method === 'tools/call') {
      calls.push({ name: msg.params!['name'], ...(msg.params!['arguments'] as Record<string, unknown>) });
      void client.callTool(msg.params as { name: string; arguments: Record<string, unknown> }).then(
        (result) => host.deliver({ jsonrpc: '2.0', id: msg.id, result }),
        () => host.deliver({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'The tool did not answer.' } }),
      );
    }
    if (msg.method === 'ui/download-file') {
      saved = ((msg.params!['contents'] as { resource: { text: string } }[])[0]!.resource.text);
      queueMicrotask(() => host.deliver({ jsonrpc: '2.0', id: msg.id, result: {} }));
    }
  };
  const bridge = createBridge({ window: host.window as unknown as Window, parent: host.parent, clock, key, handlers: { ready() {}, noHost() {}, toolResult() {}, toolCancelled() {}, contextChanged() {}, teardown: async () => {} } });
  host.answer('ui/initialize', initializeResult(ALL_CAPABILITIES, hostContext()));
  await settle();
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: { oadScreen: 1, app: 'x' }, _meta: { [HANDLE_KEY]: handle } } });
  await settle();
  return { host, bridge, saved: () => saved, calls };
}

test('Download saves the whole app: the definition file with every picture put in, equal to the draft\'s file on disk with a copy of the app it includes and its picture, that loads again and passes oad validate alone', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, sweepPictures: false });
  const key = await pageKeyOf(c.client);
  const boardPhoto = coloredOfLength(70_000, [20, 40, 220]);
  const badgePhoto = png(12, 12, [220, 40, 20]);
  await boardWithBadge(c.call, boardPhoto, badgePhoto);
  const handle = handleOf(await raw(c.client, 'open_app', { name: 'board' }));
  const page = await relayed(t, c.client, key, handle);
  assert.equal(page.bridge.canDownload, true);
  assert.equal(page.bridge.allowDownload(TRUSTED), true);
  let gathered = false;
  const began = Date.now();
  assert.equal(await page.bridge.download(() => (gathered = true)), true);
  const ms = Date.now() - began;
  assert.equal(gathered, true);
  const text = page.saved();
  assert.ok(text !== undefined);
  t.diagnostic(`Download of an app with a picture of ${boardPhoto.length} bytes took ${ms} ms: ${page.calls.filter((x) => x['name'] === 'app_document').length} parts of app_document, ${page.calls.filter((x) => x['name'] === 'app_file').length} of app_file`);
  // The file as the drafts keep it, byte for byte, with a copy of the badge it includes last: the same definition, the same pictures.
  const saved = JSON.parse(text) as Record<string, unknown>;
  assert.equal(`${JSON.stringify(withoutIncluded(saved), null, 2)}\n`, readFileSync(join(c.folder, 'board', 'app.oad.json'), 'utf8'));
  assert.equal(Object.keys(saved).at(-1), 'included');
  const copies = saved['included'] as { id: string; assets: Record<string, Record<string, unknown>> }[];
  assert.deepEqual(copies.map((x) => x.id), ['com.example.badge']);
  assert.deepEqual(Object.values(copies[0]!.assets).map((a) => a['data']), [encodeBase64(badgePhoto)]);
  assert.equal(page.bridge.missingPictures, 0);
  assert.equal(page.bridge.savedHolds.included, 1);
  // The board's own picture and the badge's are the ones the page asked for by digest.
  assert.deepEqual(new Set(page.calls.filter((x) => x['name'] === 'app_file').map((x) => x['digest'])), new Set([digestBytesSync(boardPhoto), digestBytesSync(badgePhoto)]));
  // It loads again, as a draft of its own, with its picture.
  const file = join(c.root, 'saved.oad.json');
  writeFileSync(file, text);
  const again = await c.call('import_app', { path: file, name: 'again', intent: 'Open the file the person saved' });
  assert.equal(again.isError, false, again.text);
  const loaded = JSON.parse(readFileSync(join(c.folder, 'again', 'app.oad.json'), 'utf8')) as { assets: Record<string, Record<string, unknown>> };
  assert.equal(loaded.assets['photo']!['data'], encodeBase64(boardPhoto));
  // And it passes oad validate alone: the badge it includes comes with it.
  const v = spawnSync(process.execPath, [CLI, 'validate', file], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(v.status, 0, `${v.stdout}\n${v.stderr}`);
});

test('Download of an app whose picture cannot be had saves its entry without data, and counts it', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, sweepPictures: false });
  const key = await pageKeyOf(c.client);
  const photo = png(9, 9, [10, 200, 10]);
  const app = link('com.example.shop');
  const assets = { photo: carried(photo), lost: { type: 'image/png', digest: digestBytesSync(png(3, 3)) } };
  app['assets'] = assets;
  const file = join(c.root, 'shop.oad.json');
  writeFileSync(file, JSON.stringify(app, null, 2));
  const imported = await c.call('import_app', { path: file, intent: 'Open the shop' });
  assert.equal(imported.isError, false, imported.text);
  const handle = handleOf(await raw(c.client, 'open_app', { name: 'shop' }));
  const page = await relayed(t, c.client, key, handle);
  assert.equal(page.bridge.allowDownload(TRUSTED), true);
  assert.equal(await page.bridge.download(), true);
  assert.equal(page.bridge.missingPictures, 1);
  const saved = JSON.parse(page.saved()!) as { assets: Record<string, Record<string, unknown>> };
  assert.equal(typeof saved.assets['photo']!['data'], 'string');
  assert.equal('data' in saved.assets['lost']!, false);
  assert.deepEqual(splitAssets(saved).problems, []);
  // What the tool said of the picture it does not hold.
  const r = await raw(c.client, 'app_file', { key, handle, digest: digestBytesSync(png(3, 3)) });
  assert.equal(textOf(r), 'The picture is not held here, so it cannot be shown.');
});

test('Download of an app with 64 pictures at the largest total saves them all, equal to the draft\'s file on disk', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, sweepPictures: false });
  const key = await pageKeyOf(c.client);
  const each = (FLOOR_ASSETS_DATA_CHARS / FLOOR_ASSET_COUNT / 4) * 3;
  const app = link('com.example.many');
  app['assets'] = Object.fromEntries(Array.from({ length: FLOOR_ASSET_COUNT }, (_, i) => [`p${i}`, carried(coloredOfLength(each, [i * 3, 250 - i * 3, 100], 3, 2))]));
  const file = join(c.root, 'many.oad.json');
  writeFileSync(file, JSON.stringify(app));
  assert.equal((await c.call('import_app', { path: file, intent: 'Open the file of 64 pictures' })).isError, false);
  const handle = handleOf(await raw(c.client, 'open_app', { name: 'many' }));
  const page = await relayed(t, c.client, key, handle);
  assert.equal(page.bridge.allowDownload(TRUSTED), true);
  const began = Date.now();
  assert.equal(await page.bridge.download(), true);
  const ms = Date.now() - began;
  t.diagnostic(`Download of 64 pictures (${FLOOR_ASSETS_DATA_CHARS} characters of base64) took ${ms} ms: ${page.calls.filter((x) => x['name'] === 'app_document').length} parts of app_document, ${page.calls.filter((x) => x['name'] === 'app_file').length} of app_file`);
  assert.equal(page.saved(), readFileSync(join(c.folder, 'many', 'app.oad.json'), 'utf8'));
  assert.equal(page.bridge.missingPictures, 0);
});
