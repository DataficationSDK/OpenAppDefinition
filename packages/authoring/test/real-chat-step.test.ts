/**
 * A step only the person can take, which the chat cannot: the app asks the
 * person to choose a file. The frame says so, offers the browser and Cancel,
 * and answers nothing by itself while the person waits; the step is taken in
 * the app's own page in the browser, with a real file chosen there, and the
 * app goes on in both. Runs only when OAD_CHROME holds the path of a Chrome
 * binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CANCEL_BUTTON, OPEN_BUTTON, stepWaitingLine } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { papers } from './real-chat-apps.ts';
import { CHROME, SKIP, allowHere, checkSent, handleOf, load, servedKey, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

/**
 * How long the person leaves the frame's notice alone, in real time. A person
 * who takes longer than thirty seconds is the second test of
 * real-chat-cancel.test.ts.
 */
const WAIT_MS = 15_000;

test('a step the chat cannot take: the frame waits with its notice, Open in browser and Cancel, answering nothing while the person waits; the file is chosen in the browser and the app goes on in both', { skip: SKIP, timeout: 105_000 }, async (t) => {
  const { root, drafts } = tempRoot(t);
  t.after(endAll);
  const file = join(root, 'note.txt');
  writeFileSync(file, 'A note to keep.\n');
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const args = { name: 'papers', definition: papers(), intent: 'Keep a file I choose' };
    const created = await m.call('create_app', args);
    assert.equal(created.isError, undefined, textOf(created));
    const page = await chat.conversation(u);
    const key = servedKey(page.served);
    const f = await page.draw({ tool: 'create_app', args, result: created });
    // The app opens, and asks for the person's files when its button is first pressed: the person allows that in the frame.
    const opened = await until('the app or its question', async () => {
      const text = await f.text();
      return text.includes('picked -1') || text.includes('This computer is asking') ? text : null;
    }, 40_000);
    t.diagnostic(`the frame first shows: ${opened.slice(0, 300)}`);
    if (opened.includes('This computer is asking')) await allowHere(page, f);
    await f.waitText('picked -1', 15_000);
    await page.settle();
    await f.press('Choose');
    const sheetOrStep = await until('the question or the step', async () => {
      const text = await f.text();
      return text.includes('This computer is asking') || text.includes('That cannot be done in the chat') ? text : null;
    }, 15_000);
    t.diagnostic(`after the press: ${sheetOrStep.slice(0, 600)}`);
    if (sheetOrStep.includes('This computer is asking')) await allowHere(page, f);
    const line = stepWaitingLine('pickFiles');
    const asked = Date.now();
    const notice = await f.waitText(line, 15_000);
    t.diagnostic(`the frame says, ${Date.now() - asked} ms after the press (load ${load()}): ${notice}`);
    const buttons = await f.inFrame<string[]>(`(() => { const out = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { if (c.matches('button') && c.getClientRects().length > 0) out.push((c.textContent || '').trim()); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return out; })()`);
    t.diagnostic(`the frame's buttons: ${buttons.join(' | ')}`);
    assert.ok(buttons.includes(CANCEL_BUTTON), 'Cancel is offered');
    assert.ok(buttons.includes(OPEN_BUTTON), 'Open in browser is offered');

    // The person leaves it for thirty seconds: the frame answers nothing, and the notice stays.
    const answersBefore = page.relayed.filter((r) => r.name === 'app_answer').length;
    // What the frame shows over the wait, and what it was told, each time it changes.
    let shown = await f.text();
    const changes: string[] = [];
    while (Date.now() - asked < WAIT_MS) {
      await sleep(1000);
      const now = await f.text();
      if (now !== shown) changes.push(`${Date.now() - asked} ms: ${now.slice(0, 300)}`);
      shown = now;
    }
    const told = page.relayed.filter((r) => r.sentAt >= asked).map((r) => `${r.sentAt - asked}:${r.name}:${JSON.stringify(r.args['message'] ?? '').slice(0, 120)}->${JSON.stringify(r.result?.structuredContent?.['host'] ?? r.result?.structuredContent?.['refused'] ?? r.error ?? '').slice(0, 300)}`).filter((x) => !x.endsWith('->""') && !x.endsWith('->[]'));
    if (changes.length > 0) t.diagnostic(`the frame changed while the person waited:\n${changes.join('\n')}\nwhat the frame was told:\n${told.join('\n')}`);
    const views = page.relayed.filter((r) => r.name === 'app_view' && r.sentAt >= asked).length;
    t.diagnostic(`after ${WAIT_MS / 1000} s: ${page.relayed.filter((r) => r.name === 'app_answer').length - answersBefore} answers, ${views} app_view calls, the notice still there: ${(await f.text()).includes(line)} (load ${load()})`);
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, answersBefore, 'the frame answered nothing by itself');
    assert.ok((await f.text()).includes(line), 'the notice stays');
    assert.ok((await f.text()).includes('picked -1'));

    // Open in browser, as the notice says: the app's page there asks the person to choose a file, and they choose one.
    await page.settle();
    // The notice's own button when it is there, else the strip's: the first visible one with the label.
    await f.press(OPEN_BUTTON);
    const address = await until('the frame to ask for an address to be opened', async () => (await f.opened())[0], 15_000);
    const tab = await chat.tab(address);
    const there = await tab.waitText('Choose a file', 20_000).catch(async (e: Error) => {
      throw new Error(`${e.message}; the tab shows: ${await tab.text()}; the frame shows: ${await f.text()}`);
    });
    t.diagnostic(`the app's page in the browser shows: ${there.slice(0, 400)}`);
    await sleep(700);
    await tab.chooseFile('Choose a file…', file);
    await tab.waitText('picked 1', 15_000);
    t.diagnostic(`after the file was chosen, the browser page shows: ${(await tab.text()).slice(0, 200)}`);
    await tab.close();
    await chat.backToChat();
    const back = Date.now();
    await f.waitText('picked 1', 20_000);
    await until('the notice to go', async () => !(await f.text()).includes(line), 10_000);
    t.diagnostic(`the frame shows "picked 1" and its notice went ${Date.now() - back} ms after the person came back to the chat (load ${load()}): ${await f.text()}`);
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, answersBefore, 'the frame answered nothing: the browser did');
    await checkSent(f, handleOf(created), key, 'the step');
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
