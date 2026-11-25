/**
 * The whole road, as a chat product runs it: two real processes of the
 * tools on one drafts folder, one (M) answering the model and one (U)
 * answering the page, and the real page in a real browser, in a frame as
 * strict as a chat product gives, driven by the browser's own presses.
 * Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAPTION_LIVE, NEWER_SHOWN, OPEN_BUTTON, OPEN_PAUSED_BUTTON, PAUSED, SHOW_HERE_BUTTON } from '../src/screen/words.ts';
import { addressIn } from './server-helpers.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { stateOnDisk, todo } from './server-page-fixtures.ts';
import { CHROME, SKIP, checkSent, handleOf as handle, load, record, servedKey } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Conversation, DrawnCall, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';

/** Arms a watch in a frame: the time from the next press to the app's text first holding `text`, not followed by a digit. */
const ARM = (text: string) =>
  `(() => { window.__res = undefined; const host = document.querySelector('.oad-screen-app > *'); const root = host && host.shadowRoot ? host.shadowRoot : document; window.__press = undefined; if (!window.__pressWatch) { window.__pressWatch = true; window.addEventListener('pointerdown', () => { if (window.__press === undefined) window.__press = performance.now(); }, true); } const want = new RegExp(${JSON.stringify(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))} + '(?!\\\\d)'); const o = new MutationObserver(() => { if (window.__press !== undefined && want.test(root.textContent || '')) { window.__res = performance.now() - window.__press; o.disconnect(); } }); o.observe(root, { subtree: true, childList: true, characterData: true }); return true; })()`;

test('the real page in a real browser, against two real processes of the tools on one drafts folder', { skip: SKIP, timeout: 105_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  let m: Served = await startServer('M', drafts);
  let u: Served = await startServer('U', drafts);
  t.diagnostic(`load ${load()}`);

  await withChat(CHROME!, async (chat) => {
    let chatPage: Conversation | undefined;
    let created: DrawnCall | undefined;
    let first: Frame | undefined;
    const marks: Record<string, number> = {};

    await t.test('1. create: M creates the to-do app; its result tells the model the truth and carries the screen and a handle', async () => {
      const args = { name: 'todo', definition: todo(), intent: 'A to-do list' };
      const result = await m.call('create_app', args);
      assert.equal(result.isError, undefined, textOf(result));
      t.diagnostic(`create_app text:\n${textOf(result)}`);
      const sc = result.structuredContent!;
      assert.equal(sc['oadScreen'], 1);
      assert.ok('definition' in sc, 'the screen data is carried');
      assert.equal(typeof handle(result), 'string');
      assert.equal(sc['handle'], handle(result));
      assert.equal(textOf(result).includes(handle(result)), false, 'the handle is not in the text');
      created = { tool: 'create_app', args, result };
      marks['1'] = record(drafts).length;
    });

    await t.test('2. the app opens in the frame, with the caption that it is the app itself and what it saves is kept', async () => {
      assert.ok(created, 'step 1 gave a result');
      chatPage = await chat.conversation(u);
      first = await chatPage.draw(created);
      const before = await until('the frame to show something', async () => (await first!.text()) || null, 20_000);
      t.diagnostic(`what the frame shows before the app: ${before}`);
      const painted = await until('the first screen', async () => ((await first!.text()).includes('Tasks: 0') ? Date.now() : null), 40_000);
      const given = await first.givenAt();
      t.diagnostic(`given the result to the first screen painted: ${painted - given!} ms (load ${load()})`);
      const st = await first.state();
      assert.equal(st.caption?.includes(CAPTION_LIVE), true, `the caption: ${st.caption}`);
      t.diagnostic(`frame text: ${await first.text()}`);
      const view = chatPage.relayed.find((r) => r.name === 'app_view');
      t.diagnostic(`the first app_view through the chat product took ${view?.ms} ms`);
      marks['2'] = record(drafts).length;
    });

    await t.test('3. a press is real: the item is shown, on disk within about a second, and nothing but the closed list left the frame', async () => {
      assert.ok(first && chatPage && created);
      const pressedAt = Date.now();
      await first.press('Add a task');
      await first.waitText('Tasks: 1', 10_000);
      const shownAt = Date.now();
      const onDiskAt = await until('the item on disk', () => (stateOnDisk(drafts, 'todo').includes('Buy milk') ? Date.now() : null), 10_000);
      t.diagnostic(`press to shown ${shownAt - pressedAt} ms, press to on disk ${onDiskAt - pressedAt} ms (load ${load()})`);
      assert.ok(onDiskAt - pressedAt < 10_000);
      const times: number[] = [];
      for (let i = 0; i < 50; i++) {
        await first.inFrame(ARM(`Tasks: ${i + 2}`));
        await first.press('Add a task');
        times.push(await until(`press ${i} painted`, () => first!.inFrame<number | null>('window.__res === undefined ? null : window.__res'), 15_000));
      }
      times.sort((a, b) => a - b);
      t.diagnostic(`50 presses, press to painted: median ${((times[24]! + times[25]!) / 2).toFixed(1)} ms, slowest ${times[49]!.toFixed(1)} ms, fastest ${times[0]!.toFixed(1)} ms (load ${load()})`);
      const onDisk = await until('51 items on disk', () => (stateOnDisk(drafts, 'todo').split('Buy milk').length - 1 === 51 ? true : null), 10_000);
      assert.ok(onDisk);
      await checkSent(first, handle(created.result), servedKey(chatPage.served), 'step 3');
      assert.deepEqual(chatPage.requests(), [], 'a frame\'s document requested something');
      assert.deepEqual(chatPage.windows(), []);
      assert.deepEqual(chatPage.errors(), []);
      assert.deepEqual(chatPage.relayed.filter((r) => r.refusedByChat).map((r) => r.name), []);
      marks['3'] = record(drafts).length;
    });

    let changed: DrawnCall | undefined;
    await t.test('4. a change follows: M renames the button, and the frame shows the new version by itself, or folds to the line that says a newer one is shown in this chat', async () => {
      assert.ok(first);
      const args = { name: 'todo', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/1/props/label', value: 'New task' }], intent: 'Say new task' };
      const askedAt = Date.now();
      const result = await m.call('change_app', args);
      const answeredAt = Date.now();
      assert.equal(result.isError, undefined, textOf(result));
      t.diagnostic(`change_app text:\n${textOf(result)}`);
      changed = { tool: 'change_app', args, result };
      // What the older frame does once the change is made, and when: shows it, or folds.
      const seen: Record<string, number> = {};
      await until('the frame to show the change or fold', async () => {
        const text = await first!.text();
        if (text.includes('New task') && seen['shown'] === undefined) seen['shown'] = Date.now() - answeredAt;
        if (text.includes(NEWER_SHOWN) && seen['folded'] === undefined) seen['folded'] = Date.now() - answeredAt;
        if (text.includes(PAUSED) && seen['paused'] === undefined) seen['paused'] = Date.now() - answeredAt;
        return seen['shown'] !== undefined && seen['folded'] !== undefined ? true : Date.now() - answeredAt > 8000 ? true : null;
      }, 15_000);
      t.diagnostic(`after the change_app answer: shown ${seen['shown'] ?? 'never'} ms, folded ${seen['folded'] ?? 'never'} ms, said paused ${seen['paused'] ?? 'never'} ms (load ${load()}); frame text now: ${await first.text()}`);
      const states = chatPage!.relayed.filter((r) => r.frame === 0 && r.sentAt >= askedAt).map((r) => `${r.sentAt - askedAt}:${JSON.stringify(r.result?.structuredContent?.['state'] ?? r.result?.structuredContent?.['refused'] ?? r.error)}${r.result?.structuredContent?.['newest'] === false ? ' not newest' : ''}`);
      t.diagnostic(`the frame's calls from the change_app call on, ms after it: ${states.join(', ')}`);
      // Presses of "Open" made because the frame said the app is paused, though nothing paused it: there must be none.
      let openPresses = 0;
      const paused = (await first.text()).includes(PAUSED);
      if (paused) {
        // The person does what the frame offers, so that the steps after this one go on.
        openPresses++;
        await chatPage!.settle();
        await first.press(OPEN_PAUSED_BUTTON);
        await until('the frame to show the change or fold after Open', async () => {
          const text = await first!.text();
          return text.includes('New task') || text.includes(NEWER_SHOWN) ? text : null;
        }, 15_000);
        t.diagnostic(`after "${OPEN_PAUSED_BUTTON}": ${await first.text()}`);
      }
      t.diagnostic(`presses of "${OPEN_PAUSED_BUTTON}" after the change: ${openPresses}`);
      assert.equal(openPresses, 0, 'the frame says the app is paused after a change');
      assert.equal(seen['paused'], undefined, 'the frame said the app is paused while it followed the change');
      // The frame of the older result folds once a newer result names the app: the change is then shown under the newer call (step 5) and here on "Show here".
      assert.ok(seen['shown'] !== undefined || seen['folded'] !== undefined, 'the frame neither showed the change nor said where it is');
      if (seen['shown'] !== undefined && seen['folded'] === undefined) assert.match(await first.text(), /Tasks: 51(?!\d)/, 'the items are still there');
      marks['4'] = record(drafts).length;
    });

    let newer: Frame | undefined;
    await t.test('5. a second frame folds the first: the newer result is drawn below and shows the app, the older one is one line, and "Show here" brings the app back there', async () => {
      assert.ok(chatPage && changed && first);
      const drawnAt = Date.now();
      newer = await chatPage.draw(changed);
      await newer.waitText('New task', 30_000);
      t.diagnostic(`the newer frame showed the change ${Date.now() - drawnAt} ms after it was drawn (load ${load()})`);
      assert.match(await newer.text(), /Tasks: 51(?!\d)/, 'the items are still there');
      assert.ok((await newer.state()).caption?.includes(CAPTION_LIVE));
      await first.waitText(NEWER_SHOWN, 10_000);
      const folded = await first.text();
      t.diagnostic(`the older frame: ${folded}; its height ${await first.height()} px`);
      assert.doesNotMatch(folded, /Tasks:/, 'the older frame shows no app while folded');
      const pressed = Date.now();
      await first.press(SHOW_HERE_BUTTON);
      await first.waitText('New task', 15_000);
      t.diagnostic(`"Show here" to the app shown again: ${Date.now() - pressed} ms`);
      assert.match(await first.text(), /Tasks: 51(?!\d)/);
      // The newer frame goes on: a press in it is shown in both.
      await chatPage.settle();
      await newer.press('New task');
      await newer.waitText('Tasks: 52', 10_000).catch(async (e: Error) => {
        const calls = chatPage!.relayed.filter((r) => r.frame === 1).slice(-6).map((r) => `${r.name} ${JSON.stringify(r.args).slice(0, 300)} -> ${JSON.stringify(r.result?.structuredContent ?? r.error).slice(0, 300)}`);
        const pos = await chatPage!.frames[1]!.inFrame<string>(`JSON.stringify({ y: scrollY, h: innerHeight })`);
        throw new Error(`${e.message}\nTEXT ${await newer!.text()}\nPOS ${pos}\n${calls.join('\n')}`);
      });
      const both = Date.now();
      await first.waitText('Tasks: 52', 15_000);
      t.diagnostic(`a press in the newer frame reached the older one after ${Date.now() - both} ms; newer frame now: ${await newer.text()}`);
      await checkSent(first, handle(created!.result), servedKey(chatPage.served), 'step 5, older frame');
      await checkSent(newer, handle(changed.result), servedKey(chatPage.served), 'step 5, newer frame');
      assert.deepEqual(chatPage.requests(), []);
      marks['5'] = record(drafts).length;
    });

    let openedCall: DrawnCall | undefined;
    await t.test('7. the browser button: the frame asks the chat product to open an address on this computer that answers and shows the same items, and open_app in M gives it in words', async () => {
      assert.ok(chatPage && newer && changed);
      await chatPage.settle();
      const before = chatPage.relayed.length;
      await newer.press(OPEN_BUTTON);
      const address = await until('the frame to ask for an address to be opened', async () => (await newer!.opened())[0], 15_000);
      t.diagnostic(`the frame asked to open ${address.replace(/[A-Za-z0-9_-]{20,}/, '<token>')}`);
      t.diagnostic(`tools the press called: ${chatPage.relayed.slice(before).map((r) => r.name).filter((n) => n !== 'app_view').join(', ')}`);
      assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/$/);
      const got = await fetch(address);
      assert.equal(got.status, 200);
      const tab = await chat.tab(address);
      const shown = await tab.waitText('Tasks: 52', 20_000);
      t.diagnostic(`the address in a browser tab shows: ${shown.slice(0, 300)}`);
      assert.match(shown, /New task/);
      await tab.close();
      const opened = await m.call('open_app', { name: 'todo' });
      assert.equal(opened.isError, undefined, textOf(opened));
      t.diagnostic(`open_app text:\n${textOf(opened)}`);
      assert.equal(addressIn(textOf(opened)), address, 'open_app gives the address the frame opened');
      openedCall = { tool: 'open_app', args: { name: 'todo' }, result: opened };
      t.diagnostic(`list_apps in M: ${textOf(await m.call('list_apps'))}`);
      await checkSent(newer, handle(changed.result), servedKey(chatPage.served), 'step 7');
      assert.deepEqual(chatPage.requests(), [], 'a frame requested something');
      assert.deepEqual(chatPage.windows(), [], 'a frame opened a window');
      // The chat product draws the page under open_app's call as well: it shows the app, and the frames above fold.
      const third = await chatPage.draw(openedCall);
      await third.waitText('Tasks: 52', 30_000);
      await newer.waitText(NEWER_SHOWN, 10_000);
      t.diagnostic(`after open_app's frame is drawn: the frame of change_app says "${(await newer.text()).slice(0, 80)}", the frame of create_app says "${(await first!.text()).slice(0, 80)}"`);
      marks['7'] = record(drafts).length;
    });

    await t.test('11. the record: the lines of steps 1 to 4, and the lines ten idle seconds add', async () => {
      const lines = record(drafts);
      const short = (l: string) => l.replace(/"at":"[^"]*T/, '"at":"').replace(/"pid":\d+/, (p) => (p.endsWith(String(m.pid)) ? '"pid":M' : p.endsWith(String(u.pid)) ? '"pid":U' : p));
      t.diagnostic(`the record, steps 1 to 4 (${marks['4']} lines):\n${lines.slice(0, marks['4']).map(short).join('\n')}`);
      t.diagnostic(`lines of steps 5 and 7: ${lines.length - marks['4']!}`);
      const before = record(drafts).length;
      const at = Date.now();
      const viewsBefore = chatPage!.relayed.length;
      // Ten seconds in which nobody does anything; the frames that show the app keep asking.
      await new Promise((r) => setTimeout(r, 10_000));
      const added = record(drafts).slice(before);
      t.diagnostic(`ten idle seconds (${Date.now() - at} ms, load ${load()}): ${chatPage!.relayed.length - viewsBefore} calls of the frames, ${added.length} lines added to the record${added.length > 0 ? `:\n${added.map(short).join('\n')}` : ''}`);
      assert.ok(added.length <= 4, `ten idle seconds added ${added.length} lines`);
    });

    await t.test('8. the desktop app is quit and started again: two new processes on the same folder, the frames drawn again, every item there', async () => {
      assert.ok(changed && openedCall && created);
      const quitAt = Date.now();
      const codes = await Promise.all([m.end(), u.end()]);
      t.diagnostic(`both processes ended ${Date.now() - quitAt} ms after their input ended, with ${codes.join(' and ')}`);
      assert.deepEqual(codes, [0, 0]);
      assert.equal(stateOnDisk(drafts, 'todo').split('Buy milk').length - 1, 52, 'every item is on disk');
      const startAt = Date.now();
      m = await startServer('M', drafts);
      u = await startServer('U', drafts);
      const again = await chat.conversation(u);
      t.diagnostic(`two new processes started and the page read in ${Date.now() - startAt} ms (load ${load()})`);
      const recordAt = record(drafts).length;
      const drawn: Frame[] = [];
      // A wait that runs out says what every frame of the conversation drawn again shows and did, and what the two processes recorded meanwhile.
      const explained = async <T>(waiting: Promise<T>): Promise<T> =>
        waiting.catch(async (e: Error) => {
          const parts = [`${e.message} (load ${load()})`];
          for (const f of drawn) parts.push(await f.explain(startAt));
          parts.push(`the record since the processes started again:\n${record(drafts).slice(recordAt).join('\n')}`);
          throw new Error(parts.join('\n'));
        });
      // The newest result of step 5, drawn again.
      const drawnAt = Date.now();
      const f5 = await again.draw(changed);
      drawn.push(f5);
      const what = await explained(until('the frame of step 5 to show something', async () => {
        const text = await f5.text();
        return /Tasks: \d+/.test(text) || text.includes(NEWER_SHOWN) || text.includes('Try again') ? text : null;
      }, 40_000));
      t.diagnostic(`step 5's result drawn again, after ${Date.now() - drawnAt} ms: ${what}`);
      // The newest result of all, open_app's.
      const drawn2 = Date.now();
      const f7 = await again.draw(openedCall);
      drawn.push(f7);
      const shown7 = await explained(f7.waitText('Tasks: 52', 40_000));
      t.diagnostic(`open_app's result drawn again, after ${Date.now() - drawn2} ms: ${shown7}`);
      assert.match(shown7, /New task/);
      // The oldest result, create_app's.
      const drawn1 = Date.now();
      const f1 = await again.draw(created);
      drawn.push(f1);
      const what1 = await explained(until('the frame of step 1 to show something', async () => {
        const text = await f1.text();
        return /Tasks: \d+/.test(text) || text.includes(NEWER_SHOWN) || text.includes('Try again') ? text : null;
      }, 30_000));
      t.diagnostic(`step 1's result drawn again, after ${Date.now() - drawn1} ms: ${what1}`);
      await new Promise((r) => setTimeout(r, 2500));
      t.diagnostic(`2.5 s later: step 5's frame says "${(await f5.text()).slice(0, 120)}"; step 1's frame says "${(await f1.text()).slice(0, 120)}"`);
      assert.ok(/Tasks: 52(?!\d)/.test(await f5.text()) || (await f5.text()).includes(NEWER_SHOWN));
      assert.ok(/Tasks: 52(?!\d)/.test(await f1.text()) || (await f1.text()).includes(NEWER_SHOWN));
      for (const f of drawn) {
        const heights = (await f.fromPage()).filter((msg) => msg.method === 'ui/notifications/size-changed').map((msg) => msg.params?.['height'] as number);
        assert.deepEqual(heights.filter((h) => !(h > 0)), [], `frame ${f.index} drawn again asked to be as tall as nothing`);
      }
      await checkSent(f7, handle(openedCall.result), servedKey(again.served), 'step 8');
      t.diagnostic(`list_apps in the new M: ${textOf(await m.call('list_apps'))}`);
      const again7 = await m.call('open_app', { name: 'todo' });
      const viaPage = again.relayed.filter((r) => r.name === 'app_view' && r.frame === 1).length;
      t.diagnostic(`open_app in the new M: ${textOf(again7).split('\n')[0]!.replace(/[A-Za-z0-9_-]{20,}/, '<token>')} (the new U answered ${viaPage} app_view calls of that frame)`);
      assert.deepEqual(again.requests(), []);
    });
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
