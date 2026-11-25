/**
 * A step only the person can take, which the chat cannot, ended from the
 * chat: Cancel in the frame, by the person's own press, ends it once. And a
 * person who takes longer than thirty seconds to go and choose the file: the
 * frame keeps saying what waits for them, and the file chosen in the browser
 * then is taken by the app. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CANCEL_BUTTON, LIVE_NOT_SENT, OPEN_BUTTON, stepWaitingLine } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { papers } from './real-chat-apps.ts';
import { CHROME, SKIP, checkSent, handleOf, load, servedKey, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Conversation, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';

const LINE = stepWaitingLine('pickFiles');

/** Creates the app through M, draws its frame, and presses its button: the frame then shows the step's notice. */
async function stepWaiting(m: Served, page: Conversation, name: string): Promise<{ frame: Frame; handle: string; askedAt: number }> {
  const args = { name, definition: papers(), intent: 'Keep a file I choose' };
  const created = await m.call('create_app', args);
  assert.equal(created.isError, undefined, textOf(created));
  const frame = await page.draw({ tool: 'create_app', args, result: created });
  await frame.waitText('picked -1', 40_000);
  await page.settle();
  await frame.press('Choose');
  const askedAt = Date.now();
  await frame.waitText(LINE, 15_000);
  return { frame, handle: handleOf(created), askedAt };
}

test('Cancel in the frame, pressed by the person, ends the step once', { skip: SKIP, timeout: 105_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(u);
    const { frame, handle } = await stepWaiting(m, page, 'papers');
    await sleep(1000);
    await page.settle();
    const pressedAt = Date.now();
    await frame.press(CANCEL_BUTTON);
    await until('the notice to go', async () => !(await frame.text()).includes(LINE), 10_000);
    t.diagnostic(`after Cancel, ${Date.now() - pressedAt} ms (load ${load()}): ${await frame.text()}`);
    await sleep(3000);
    const answers = page.relayed.filter((r) => r.name === 'app_answer');
    t.diagnostic(`app_answer calls: ${answers.map((a) => `${JSON.stringify(a.args['answer'])} -> ${a.result?.isError === true ? JSON.stringify(a.result.structuredContent) : a.error ?? 'given'}`).join('; ')}`);
    assert.equal(answers.length, 1, 'one answer');
    assert.deepEqual(answers[0]!.args['answer'], { done: false });
    assert.ok(answers[0]!.sentAt >= pressedAt, 'it went after the press');
    assert.notEqual(answers[0]!.result?.isError, true);
    assert.ok((await frame.text()).includes('picked 0'), 'the app was given no file');
    assert.equal((await frame.text()).includes(LINE), false, 'the notice stays gone');
    // The app goes on: its button asks again, and the frame says so again.
    await page.settle();
    await frame.press('Choose');
    await frame.waitText(LINE, 15_000);
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 1, 'still the one answer');
    await checkSent(frame, handle, servedKey(page.served), 'Cancel');
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});

test('a person who takes longer than thirty seconds to choose the file: the frame still says what waits for them, shows no refusal and has answered nothing; the file is then chosen in the browser and the app goes on in both', { skip: SKIP, timeout: 105_000 }, async (t) => {
  const { root, drafts } = tempRoot(t);
  t.after(endAll);
  const file = join(root, 'note.txt');
  writeFileSync(file, 'A note to keep.\n');
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(u);
    const { frame, handle, askedAt } = await stepWaiting(m, page, 'papers');
    await until('thirty-five seconds after the press', () => (Date.now() - askedAt >= 35_000 ? true : null), 40_000);
    const shown = await frame.text();
    t.diagnostic(`35 s after the press (load ${load()}), the frame shows: ${shown}`);
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 0, 'the frame answered nothing by itself');
    assert.ok(shown.includes(LINE), `the notice is still there; the frame shows: ${shown}`);
    for (const refusal of ['That did not work', LIVE_NOT_SENT, 'did not answer within', 'stopped answering']) assert.equal(shown.includes(refusal), false, `the frame does not say "${refusal}"; it shows: ${shown}`);
    // What the press was answered: the app as it was, with the step in its listing, and no refusal.
    const press = page.relayed.find((r) => r.name === 'app_view' && typeof r.args['message'] === 'string' && (r.args['message'] as string).includes('"press"'));
    t.diagnostic(`the press was answered ${press?.result === undefined ? 'never' : `with ${JSON.stringify(press.result.structuredContent?.['host'] ?? press.result.structuredContent?.['refused'] ?? press.error ?? '').slice(0, 200)}`}`);
    assert.notEqual(press?.result?.isError, true, 'the press was not refused');

    // The person goes to the browser, as the notice says, and chooses the file there.
    await page.settle();
    await frame.press(OPEN_BUTTON);
    const address = await until('the frame to ask for an address to be opened', async () => (await frame.opened())[0], 15_000);
    const tab = await chat.tab(address);
    await tab.waitText('Choose a file', 20_000).catch(async (e: Error) => {
      throw new Error(`${e.message}; the tab shows: ${await tab.text()}; the frame shows: ${await frame.text()}`);
    });
    await sleep(700);
    await tab.chooseFile('Choose a file…', file);
    await tab.waitText('picked 1', 15_000);
    const took = Date.now() - askedAt;
    await tab.close();
    await chat.backToChat();
    await frame.waitText('picked 1', 20_000);
    await until('the notice to go', async () => !(await frame.text()).includes(LINE), 10_000);
    t.diagnostic(`the file was chosen ${took} ms after the press; the frame then shows: ${await frame.text()}`);
    assert.ok(took > 35_000);
    // Nothing in the frame still waits on the press: it was answered when the step was put.
    const pending = await frame.inFrame<number>(`(() => { let n = 0; const walk = (r) => { for (const c of r.querySelectorAll('*')) { if (c.hasAttribute('data-oad-pending')) n++; if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return n; })()`);
    assert.equal(pending, 0, 'no control of the frame is shown as waiting');
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 0, 'the frame answered nothing: the browser did');
    await checkSent(frame, handle, servedKey(page.served), 'the late step');
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
