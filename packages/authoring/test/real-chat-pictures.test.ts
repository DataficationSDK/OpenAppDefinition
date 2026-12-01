/**
 * The pictures an app carries, in a real chat: a draft given its photo with
 * add_asset shows it in the frame, with no permission question and no
 * request that leaves the page, both while the app runs on this computer
 * and while it runs in the page (when the chat product lost the page's
 * first call); an app and its part with an asset of the same name each show
 * their own, in an image (its natural size is the picture's) and on a
 * canvas (a pixel of the picture's color). Through a
 * real process of the tools on its standard input and output. Runs only
 * when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestBytesSync } from '@openappdefinition/core';
import { near } from '../../web/test/assets-fixture.ts';
import { CAPTION_LIVE, CAPTION_PLAIN } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { png } from './assets-fixtures.ts';
import { boardWithBadge } from './assets-page-fixtures.ts';
import { CHROME, SKIP, load } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import { BLUE, leaving, RED, callOf, shownWhen, sized } from './real-chat-picture-checks.ts';

test('a photo given with add_asset shows in the frame while the app runs on this computer, the app\'s and its part\'s each their own, and while it runs in the page', { skip: SKIP, timeout: 110_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await boardWithBadge(callOf(m), png(30, 20, BLUE), png(12, 12, RED));
  const args = { name: 'board' };
  const opened = await m.call('open_app', args);
  assert.equal(opened.isError, undefined, textOf(opened).slice(0, 400));
  await withChat(CHROME!, async (chat) => {
    // The app runs on this computer: the page reads each picture by reference.
    const page = await chat.conversation(u);
    const drawnAt = Date.now();
    const frame = await page.draw({ tool: 'open_app', args, result: opened });
    await frame.waitText(CAPTION_LIVE, 60_000);
    const shown = await shownWhen(frame, 'both photos', (s) => sized(s, 'The board photo') !== undefined && sized(s, 'The badge photo') !== undefined);
    t.diagnostic(`running on this computer: both photos shown ${Date.now() - drawnAt} ms after the frame was drawn (load ${load()})`);
    assert.equal(sized(shown, 'The board photo'), '30x20 data');
    assert.equal(sized(shown, 'The badge photo'), '12x12 data');
    await until('the canvases', async () => near(await frame.inFrame('window.__pixel("Board canvas", 0.25, 0.5)'), BLUE) && near(await frame.inFrame('window.__pixel("Badge canvas", 0.25, 0.5)'), RED), 30_000);
    const files = page.relayed.filter((r) => r.name === 'app_file');
    assert.ok(files.length >= 2 && files.every((r) => r.result?.isError !== true && typeof r.args['uri'] === 'string' && String(r.args['uri']).startsWith('asset:')), JSON.stringify(files.map((r) => r.args)));
    assert.ok(files.some((r) => JSON.stringify(r.args['part']) === '["inner"]'));
    assert.doesNotMatch(await frame.text(), /permission|asking/i);
    assert.deepEqual(leaving(page.requests()), []);
    assert.deepEqual(page.errors(), []);

    // The chat product lost the page's first call: the app runs in the page, and the page reads each picture by digest.
    const lost = await chat.conversation(u, { loses: ({ name, index }) => name === 'app_view' && index === 0 });
    const inPage = await lost.draw({ tool: 'open_app', args, result: opened });
    await inPage.waitText(CAPTION_PLAIN, 60_000);
    const previewed = await shownWhen(inPage, 'both photos in the page', (s) => sized(s, 'The board photo') !== undefined && sized(s, 'The badge photo') !== undefined);
    assert.equal(sized(previewed, 'The board photo'), '30x20 data');
    assert.equal(sized(previewed, 'The badge photo'), '12x12 data');
    await until('the canvases in the page', async () => near(await inPage.inFrame('window.__pixel("Board canvas", 0.25, 0.5)'), BLUE) && near(await inPage.inFrame('window.__pixel("Badge canvas", 0.25, 0.5)'), RED), 30_000);
    const byDigest = lost.relayed.filter((r) => r.name === 'app_file');
    assert.deepEqual(new Set(byDigest.map((r) => r.args['digest'])), new Set([digestBytesSync(png(30, 20, BLUE)), digestBytesSync(png(12, 12, RED))]));
    assert.deepEqual(leaving(lost.requests()), []);
    assert.deepEqual(lost.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
