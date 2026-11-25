/**
 * A frame nobody sees asks for nothing: drawn far below the part of the
 * chat in view, it makes no call and nothing is started for it; scrolled
 * into view, it starts its app and shows it. Runs only when OAD_CHROME holds
 * the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_FOLDER } from '../src/drafts.ts';
import { RECORD_FILE } from '../src/server-owner.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { small } from './real-chat-apps.ts';
import { CHROME, SKIP, checkSent, handleOf, load, record, servedKey, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

test('a frame drawn far below the part of the chat in view makes no call and starts nothing; scrolled into view, it starts and shows the app', { skip: SKIP, timeout: 105_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const seenArgs = { name: 'list1', definition: small(1), intent: 'List 1' };
    const seen = await m.call('create_app', seenArgs);
    const unseenArgs = { name: 'list2', definition: small(2), intent: 'List 2' };
    const unseen = await m.call('create_app', unseenArgs);
    assert.equal(unseen.isError, undefined, textOf(unseen));
    const page = await chat.conversation(u);
    const f = await page.draw({ tool: 'create_app', args: seenArgs, result: seen });
    await f.waitText('Tasks: 0', 40_000);
    const drawnAt = Date.now();
    const g = await page.draw({ tool: 'create_app', args: unseenArgs, result: unseen }, { top: 5000 });
    await until('the far frame to be drawn', async () => (await g.text()).includes('This is the app itself'), 15_000);
    const before = await g.text();
    await sleep(5000);
    const fromFar = page.relayed.filter((r) => r.frame === 1);
    const runFile = join(drafts, 'list2', DATA_FOLDER, RECORD_FILE);
    t.diagnostic(`the far frame, ${Date.now() - drawnAt} ms after it was drawn (load ${load()}): ${fromFar.length} calls; it shows: ${before}; the record of a running list2: ${existsSync(runFile)}`);
    assert.deepEqual(fromFar.map((r) => r.name), [], 'no call while out of view');
    assert.equal(existsSync(runFile), false, 'nothing started for it');
    assert.equal(record(drafts).some((l) => l.includes('"app":"list2"') && l.includes('"via":"page"')), false, 'U was asked nothing for it');
    assert.equal(before.includes('Tasks:'), false, 'it shows no app');
    // The person scrolls down to it.
    await page.onTop('(() => { document.querySelectorAll("iframe")[1].scrollIntoView(); return true; })()');
    const scrolledAt = Date.now();
    await g.waitText('Tasks: 0', 40_000);
    t.diagnostic(`scrolled into view, it showed the app ${Date.now() - scrolledAt} ms later (load ${load()}); the record of a running list2: ${existsSync(runFile)}`);
    assert.equal(page.relayed.filter((r) => r.frame === 1)[0]?.name, 'app_view');
    assert.ok(existsSync(runFile), 'its app was started');
    await checkSent(g, handleOf(unseen), servedKey(page.served), 'the far frame');
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
