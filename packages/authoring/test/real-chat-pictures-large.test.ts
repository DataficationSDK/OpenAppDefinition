/**
 * The largest picture in a real chat: one picture of the largest size every
 * host accepts, given with add_asset, read through the standard input and
 * output of a real process of the tools one part after another and three at
 * a time, and shown whole in the frame. Nothing leaves the page. Runs only when OAD_CHROME holds the
 * path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLOOR_ASSET_BYTES, encodeBase64 } from '@openappdefinition/core';
import { CAPTION_LIVE } from '../src/screen/words.ts';
import { PICTURE_PART_BYTES } from '../src/server-page-tools.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { coloredOfLength, pictured } from './assets-page-fixtures.ts';
import { link } from './drafts-parts-fixtures.ts';
import { CHROME, SKIP, handleOf, load, servedKey } from './real-chat-checks.ts';
import { readPage, withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import { BLUE, leaving, mostAtOnce, shownWhen, sized } from './real-chat-picture-checks.ts';

const PARTS = Math.ceil(FLOOR_ASSET_BYTES / PICTURE_PART_BYTES);

test('a picture of the largest size, through the standard input and output and in the frame', { skip: SKIP, timeout: 110_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  const largest = coloredOfLength(FLOOR_ASSET_BYTES, BLUE, 7, 5);
  assert.equal((await m.call('create_app', { name: 'large', definition: link('com.example.large'), intent: 'A large photo' })).isError, undefined);
  assert.equal((await m.call('add_asset', { name: 'large', asset: 'photo', data: encodeBase64(largest), intent: 'The photo' })).isError, undefined);
  const image = pictured('photo', 'The large photo', 'Large canvas')[0];
  assert.equal((await m.call('change_app', { name: 'large', patch: [{ op: 'add', path: '/surfaces/visual/views/card/body/children/0', value: image }], intent: 'Show it' })).isError, undefined);
  const opened = await m.call('open_app', { name: 'large' });
  assert.equal(opened.isError, undefined, textOf(opened).slice(0, 400));

  // Through the standard input and output alone, as a chat product passes the page's calls on.
  const key = servedKey(await readPage(u, await u.list()));
  const handle = handleOf(opened);
  const at = async (from: number): Promise<number> => {
    const r = await u.call('app_file', { key, handle, uri: 'asset:photo', from });
    assert.equal(r.isError, undefined, textOf(r));
    return JSON.stringify(r).length;
  };
  let began = Date.now();
  let longest = 0;
  for (let i = 0; i < PARTS; i++) longest = Math.max(longest, await at(i * PICTURE_PART_BYTES));
  const oneByOne = Date.now() - began;
  began = Date.now();
  const starts = Array.from({ length: PARTS }, (_, i) => i * PICTURE_PART_BYTES);
  const lanes = [0, 1, 2].map(async (lane) => {
    for (let i = lane; i < starts.length; i += 3) await at(starts[i]!);
  });
  await Promise.all(lanes);
  const threeAtOnce = Date.now() - began;
  t.diagnostic(`the largest picture (${FLOOR_ASSET_BYTES} bytes, ${PARTS} parts) through standard input and output: ${oneByOne} ms one part after another, ${threeAtOnce} ms three at a time; the longest answer ${longest} characters (load ${load()})`);

  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(u);
    const drawnAt = Date.now();
    const frame = await page.draw({ tool: 'open_app', args: { name: 'large' }, result: opened });
    await frame.waitText(CAPTION_LIVE, 60_000);
    const shown = await shownWhen(frame, 'the largest photo', (s) => sized(s, 'The large photo') !== undefined);
    const ms = Date.now() - drawnAt;
    assert.equal(sized(shown, 'The large photo'), '7x5 data');
    const calls = page.relayed.filter((r) => r.name === 'app_file');
    t.diagnostic(`in the frame: shown ${ms} ms after it was drawn: ${calls.length} calls of app_file, the longest ${Math.max(...calls.map((r) => r.ms))} ms, at most ${mostAtOnce(calls)} at once (load ${load()})`);
    assert.equal(calls.length, PARTS);
    assert.ok(mostAtOnce(calls) <= 3);
    assert.deepEqual(leaving(page.requests()), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
