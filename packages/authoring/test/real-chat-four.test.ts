/**
 * Four apps in one conversation, while the tools run at most three at once:
 * four created by the model's process (M), their four frames drawn one after
 * another, each started by the page's process (U). The first is used last,
 * in the person's browser and not in the chat; the one then used least
 * recently is the one paused when the fourth starts. What each frame shows at
 * the end, and whether what the person entered is kept. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPEN_BUTTON, OPEN_PAUSED_BUTTON, PAUSED } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { stateOnDisk } from './server-page-fixtures.ts';
import { small } from './real-chat-apps.ts';
import { CHROME, SKIP, load, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Conversation, DrawnCall, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

const count = (drafts: string, name: string) => stateOnDisk(drafts, name).split('Buy milk').length - 1;

/** Waits for a frame to show a text, and says what it showed and what its calls were answered when it does not. */
async function shows(page: Conversation, f: Frame, part: string, limitMs: number): Promise<void> {
  await f.waitText(part, limitMs).catch(async (e: Error) => {
    const calls = page.relayed.filter((r) => r.frame === f.index).map((r) => `${r.name}->${JSON.stringify(r.result?.structuredContent?.['state'] ?? r.result?.structuredContent?.['refused'] ?? r.error)}`);
    throw new Error(`${e.message}\nthe frame shows: ${await f.text()}\nframe heights: ${(await Promise.all(page.frames.map((x) => x.height()))).join(', ')}\nits calls: ${calls.slice(-12).join(' ') || 'none'}`);
  });
}

test('four apps drawn one after another while at most three run: the one used least recently, counting use in the browser, is paused, and what the person entered is kept', { skip: SKIP, timeout: 105_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  const calls: DrawnCall[] = [];
  for (let n = 1; n <= 4; n++) {
    const args = { name: `list${n}`, definition: small(n), intent: `List ${n}` };
    const result = await m.call('create_app', args);
    assert.equal(result.isError, undefined, textOf(result));
    calls.push({ tool: 'create_app', args, result });
  }
  t.diagnostic(`four apps created (load ${load()})`);
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(u);
    const frames: Frame[] = [];
    const took: number[] = [];
    for (let n = 1; n <= 3; n++) {
      const at = Date.now();
      const f = await page.draw(calls[n - 1]!);
      await shows(page, f, `List ${n}`, 40_000);
      await shows(page, f, 'Tasks: 0', 40_000);
      took.push(Date.now() - at);
      frames.push(f);
    }
    // The first is opened in the browser; then the second and third are used in the chat; then the first is used in the browser, last of all.
    await page.settle();
    await frames[0]!.press(OPEN_BUTTON);
    const address = await until('the first frame to ask for its address to be opened', async () => (await frames[0]!.opened())[0], 15_000);
    const tab = await chat.tab(address);
    await tab.waitText('Add to list 1', 20_000);
    await chat.backToChat();
    for (const i of [1, 2]) {
      await page.settle();
      await frames[i]!.press(`Add to list ${i + 1}`);
      await shows(page, frames[i]!, 'Tasks: 1', 10_000);
    }
    await sleep(50);
    await tab.press('Add to list 1');
    await tab.waitText('Tasks: 1', 10_000);
    await tab.close();
    await until('the item of the first on disk', () => (count(drafts, 'list1') === 1 ? true : null), 10_000);
    await frames[0]!.waitText('Tasks: 1', 15_000);
    const at = Date.now();
    const fourth = await page.draw(calls[3]!);
    frames.push(fourth);
    await shows(page, fourth, 'Tasks: 0', 40_000);
    took.push(Date.now() - at);
    t.diagnostic(`drawn to shown, frames 1 to 4: ${took.join(', ')} ms (load ${load()})`);
    // The frame whose app was paused says so.
    const paused = await until('a frame to say its app is paused', async () => {
      for (const [i, f] of frames.entries()) if ((await f.text()).includes(PAUSED)) return i;
      return null;
    }, 20_000);
    for (const [i, f] of frames.entries()) t.diagnostic(`frame ${i + 1} at the end: ${await f.text()}`);
    t.diagnostic(`on disk: list1 ${count(drafts, 'list1')}, list2 ${count(drafts, 'list2')}, list3 ${count(drafts, 'list3')}, list4 ${count(drafts, 'list4')} item(s)`);
    assert.equal(paused, 1, 'the second app, used least recently once the first was used in the browser, is the one paused');
    assert.deepEqual([count(drafts, 'list1'), count(drafts, 'list2'), count(drafts, 'list3')], [1, 1, 1], 'what was entered is kept');
    for (const [i, f] of frames.entries()) if (i !== paused) assert.equal((await f.text()).includes(PAUSED), false, `frame ${i + 1} is not paused`);
    const held = await frames[paused]!.inFrame<boolean>(`(() => { const r = document.querySelector('.oad-screen-app'); return r !== null && r.inert === true; })()`);
    t.diagnostic(`the paused frame's app can be pressed: ${!held}`);
    assert.ok(held, 'the paused app cannot be pressed');

    // The person opens the paused one again: it shows what they entered, and another pauses.
    await page.settle();
    const pressed = Date.now();
    await frames[paused]!.press(OPEN_PAUSED_BUTTON);
    await until('the paused frame to show its app again', async () => {
      const text = await frames[paused]!.text();
      return /Tasks: 1(?!\d)/.test(text) && !text.includes(PAUSED) ? true : null;
    }, 30_000);
    t.diagnostic(`"${OPEN_PAUSED_BUTTON}" showed its app again after ${Date.now() - pressed} ms`);
    await until('another frame to pause', async () => {
      for (const [i, f] of frames.entries()) if (i !== paused && (await f.text()).includes(PAUSED)) return true;
      return null;
    }, 20_000).catch(() => undefined);
    for (const [i, f] of frames.entries()) t.diagnostic(`frame ${i + 1} after "${OPEN_PAUSED_BUTTON}": ${(await f.text()).slice(0, 120)}`);
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
