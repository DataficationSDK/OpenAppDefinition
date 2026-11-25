/**
 * The chat products that start one process of the tools for both the model
 * and the page: the frame shows the app and presses work, but a permission
 * the app asks is not answered in the chat, since the connection also
 * carries the model's calls. The frame says so and offers the browser; the
 * app's own page there asks it, the person answers it there, and the app in
 * the frame goes on by itself. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASK_IN_BROWSER, CANCEL_BUTTON, OPEN_BUTTON } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { stateOnDisk, todo } from './server-page-fixtures.ts';
import { asking } from './real-chat-apps.ts';
import { CHROME, SKIP, checkSent, handleOf, load, servedKey, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

test('one process for the model and the page: the app works in the frame, and a permission it asks is answered in the browser, where the frame sends the person', { skip: SKIP, timeout: 105_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  await withChat(CHROME!, async (chat) => {
    const listArgs = { name: 'todo', definition: todo(), intent: 'A to-do list' };
    const list = await one.call('create_app', listArgs);
    assert.equal(list.isError, undefined, textOf(list));
    const page = await chat.conversation(one);
    const key = servedKey(page.served);
    const drawnAt = Date.now();
    const f = await page.draw({ tool: 'create_app', args: listArgs, result: list });
    await f.waitText('Tasks: 0', 40_000);
    t.diagnostic(`the frame showed the app ${Date.now() - drawnAt} ms after it was drawn (load ${load()})`);
    const answers = new Set(page.relayed.map((r) => r.result?.structuredContent?.['answers']).filter((a) => a !== undefined));
    t.diagnostic(`where answers are given, as the process said: ${[...answers].join(', ')}`);
    assert.deepEqual([...answers], ['browser']);
    await f.press('Add a task');
    await f.waitText('Tasks: 1', 10_000);
    await until('the item on disk', () => (stateOnDisk(drafts, 'todo').includes('Buy milk') ? true : null), 10_000);

    // The app that asks a permission.
    const askArgs = { name: 'asks', definition: asking(), intent: 'A to-do list that tells me when it is done' };
    const asks = await one.call('create_app', askArgs);
    assert.equal(asks.isError, undefined, textOf(asks));
    const g = await page.draw({ tool: 'create_app', args: askArgs, result: asks });
    const shownAt = Date.now();
    const notice = await g.waitText(ASK_IN_BROWSER, 40_000);
    t.diagnostic(`the frame of the asking app says: ${notice}`);
    assert.equal(notice.includes('This computer is asking'), false, 'no sheet in the frame');
    assert.equal(notice.includes(CANCEL_BUTTON), false, 'no Cancel');
    assert.ok(notice.includes(OPEN_BUTTON));
    await sleep(1500);
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 0, 'the frame answered nothing');
    await page.settle();
    const before = page.relayed.length;
    // The notice's own button, not the strip's: the first visible one with that label in the notice is pressed.
    await g.press(OPEN_BUTTON);
    const address = await until('the frame to ask for an address to be opened', async () => (await g.opened())[0], 15_000);
    t.diagnostic(`the press called ${page.relayed.slice(before).map((r) => r.name).filter((n) => n !== 'app_view').join(', ')} and asked to open ${address.replace(/[A-Za-z0-9_-]{20,}/, '<token>')}`);
    assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/$/);

    // The address opened in the person's browser: the app's own page asks there, and the person allows as a person does.
    const tab = await chat.tab(address);
    const asked = await tab.waitText('Allow', 20_000);
    t.diagnostic(`the app's page in the browser shows: ${asked.slice(0, 400)}`);
    const label = ['Allow and open', 'Allow'].find((l) => asked.includes(l))!;
    assert.ok(await until('the button in the tab', () => tab.moveTo(label), 10_000));
    await sleep(800);
    await tab.pressHere();
    await tab.waitText('Nothing to do.', 15_000);
    await tab.close();
    await chat.backToChat();
    const goneAt = Date.now();
    await g.waitText('Nothing to do.', 20_000);
    t.diagnostic(`the frame went on by itself ${Date.now() - goneAt} ms after the answer in the browser (${Date.now() - shownAt} ms after the notice was first seen; load ${load()}): ${(await g.text()).slice(0, 200)}`);
    assert.equal((await g.text()).includes(ASK_IN_BROWSER), false, 'the notice is gone');
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 0, 'the frame answered nothing');
    await checkSent(f, handleOf(list), key, 'the to-do frame');
    await checkSent(g, handleOf(asks), key, 'the asking frame');
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await one.end(), 0);
});
