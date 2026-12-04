/**
 * A step only the person can take, which the chat cannot: the app asks the
 * person to choose a file. The frame says so, offers the browser and Cancel,
 * and answers nothing by itself while the person waits; meanwhile the app in
 * the frame is held, so that a press on it does nothing and sends nothing,
 * while the notice's buttons still answer. The step is taken in the app's
 * own page in the browser, with a real file chosen there, and the app goes
 * on in both; a step cancelled in the frame frees the app there too. Runs
 * only when OAD_CHROME holds the path of a Chrome binary.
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

/** The centre of the drawn button with this label, shadow roots included, whether or not a press there reaches it; null when there is none. */
const DRAWN_AT = (label: string) =>
  `(() => { const walk = (n) => { for (const c of n.querySelectorAll('*')) { if (c.matches('button') && (c.textContent || '').trim() === ${JSON.stringify(label)} && c.getClientRects().length > 0) return c; if (c.shadowRoot) { const h = walk(c.shadowRoot); if (h) return h; } } return null; }; const b = walk(document); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;

/**
 * How long the person leaves the frame's notice alone, in real time. A person
 * who takes longer than thirty seconds is the second test of
 * real-chat-cancel.test.ts.
 */
const WAIT_MS = 15_000;

/** Whether the app's region in the frame is inert, and dimmed as the page dims what cannot be pressed. */
const HELD = `(() => { const r = document.querySelector('.oad-screen-app'); return r !== null && r.inert === true && r.hasAttribute('data-held') && getComputedStyle(r).opacity !== '1'; })()`;

/** The calls of the frame that carried a message to the app, from `since` on. */
const sentToApp = (page: { relayed: { name: string; args: Record<string, unknown>; sentAt: number }[] }, since: number): string[] =>
  page.relayed.filter((r) => r.name === 'app_view' && r.sentAt >= since && typeof r.args['message'] === 'string').map((r) => String(r.args['message']).slice(0, 120));

test('a step the chat cannot take: the frame waits with its notice, Open in browser and Cancel, answering nothing while the person waits and holding the app, which a press then does not reach; the file is chosen in the browser and the app goes on in both; a step cancelled in the frame frees the app', { skip: SKIP, timeout: 300_000 }, async (t) => {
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
    assert.equal(await f.inFrame<boolean>(HELD), true, 'the app in the frame is held while the step waits');

    // A real press where the app's button is drawn, dimmed, while the step waits does nothing, and nothing is sent to the app.
    // The held app takes no press, so the press is aimed at where the button is drawn, not at a button a press could reach.
    await page.settle();
    const heldPressAt = Date.now();
    assert.equal(await f.pressAt(DRAWN_AT('Choose')), true, 'the app\'s button is drawn in the frame');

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
    const sentWhileHeld = sentToApp(page, heldPressAt);
    t.diagnostic(`sent to the app after the press on the held app: ${sentWhileHeld.length === 0 ? 'nothing' : sentWhileHeld.join(' | ')}`);
    assert.deepEqual(sentWhileHeld, [], 'a press on the held app sends nothing');
    assert.equal(await f.inFrame<boolean>(HELD), true, 'still held');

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

    // Free again: the app's button asks again, and the step's notice holds the app again; Cancel there frees it at once.
    assert.equal(await f.inFrame<boolean>(HELD), false, 'free once the step was taken');
    await page.settle();
    await f.press('Choose');
    await f.waitText(line, 15_000);
    await until('the app to be held again', async () => ((await f.inFrame<boolean>(HELD)) ? true : null), 5000);
    await sleep(1000);
    await page.settle();
    await f.press(CANCEL_BUTTON);
    await until('the notice to go after Cancel', async () => !(await f.text()).includes(line), 10_000);
    await until('the app to be free after Cancel', async () => ((await f.inFrame<boolean>(HELD)) ? null : true), 5000);
    await f.waitText('picked 0', 10_000);
    // A press after Cancel reaches the app: the press goes out, and the app asks for the step again.
    await page.settle();
    const freePressAt = Date.now();
    await f.press('Choose');
    await f.waitText(line, 15_000);
    const sentWhenFree = sentToApp(page, freePressAt);
    t.diagnostic(`sent to the app after the press once the step was cancelled: ${sentWhenFree.join(' | ')}`);
    assert.ok(sentWhenFree.some((m) => m.includes('"press"')), 'the press reached the app');
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, answersBefore + 1, 'the one answer is the Cancel');
    await checkSent(f, handleOf(created), key, 'the step');
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
