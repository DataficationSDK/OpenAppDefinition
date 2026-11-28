/**
 * An app that asks the person something before it can go on, through the
 * whole road: created by the model's process (M), drawn in a real browser,
 * its request reached through the page's process (U), and answered only by
 * the person's own press on the sheet in the frame. The person who rests
 * the mouse on Allow is answered by one press; the person who presses the
 * moment the mouse comes in is told to press again. The model's process,
 * given the handle, cannot answer it, with the page's key or without. Runs
 * only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESS_AGAIN } from '../../web/src/approver.ts';
import { CAPTION_LIVE } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { asking } from './real-chat-apps.ts';
import { CHROME, SKIP, checkSent, handleOf, load, servedKey, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Conversation, DrawnCall, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';

/** The input of the to-do app in a frame: its centre, or null. */
const INPUT_AT = `(() => { const walk = (n) => { const hit = n.querySelector('input[type=text]'); if (hit) return hit; for (const c of n.querySelectorAll('*')) if (c.shadowRoot) { const h = walk(c.shadowRoot); if (h) return h; } return null; }; const e = walk(document); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;

/** The label of the sheet's approving button, once the sheet is shown. */
async function approving(frame: Frame): Promise<string> {
  const text = await frame.waitText('This computer is asking', 40_000);
  const label = ['Allow and open', 'Allow'].find((l) => text.includes(l));
  if (label === undefined) throw new Error(`the sheet has no Allow button: ${text}`);
  return label;
}

/** The requests U listed to a frame: those with an id, from every answer it relayed. */
function listedTo(page: Conversation, frame: number): { id: string; type?: string }[] {
  return page.relayed.filter((r) => r.frame === frame).flatMap((r) => ((r.result?.structuredContent?.['host'] ?? []) as { type?: string; id?: string }[]).filter((h): h is { id: string; type?: string } => typeof h.id === 'string'));
}

async function create(m: Served, name: string): Promise<DrawnCall> {
  const args = { name, definition: asking(), intent: 'A to-do list that tells me when it is done' };
  const result = await m.call('create_app', args);
  assert.equal(result.isError, undefined, textOf(result));
  return { tool: 'create_app', args, result };
}

test('a permission the app asks is put to the person in the frame and answered by their own press alone, one press when the mouse rested on it and a second when it came in at once; the model\'s process cannot answer it', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const first = await create(m, 'asks');
    t.diagnostic(`create_app text:\n${textOf(first.result)}`);
    const handle = handleOf(first.result);
    const page = await chat.conversation(u);
    const key = servedKey(page.served);
    const drawnAt = Date.now();
    const frame = await page.draw(first);
    const label = await approving(frame);
    t.diagnostic(`the sheet was shown ${Date.now() - drawnAt} ms after the frame was drawn (load ${load()}): ${await frame.text()}`);
    const views = page.relayed.filter((r) => r.name === 'app_view' && r.result?.structuredContent?.['state'] === 'running');
    t.diagnostic(`where answers are given, as U said in each running view: ${[...new Set(views.map((v) => v.result?.structuredContent?.['answers']))].join(', ')}`);
    assert.ok(views.every((v) => v.result?.structuredContent?.['answers'] === 'here'), 'U says answers are given here');

    const request = listedTo(page, 0)[0];
    assert.ok(request, 'the frame was told of the request');

    // The model's process, given the handle, answers it itself: without the key, as a wrong handle; with the key a model could read in the page, not here.
    const noKey = await m.call('app_answer', { handle, id: request.id, answer: { tellMe: {} } });
    t.diagnostic(`M's app_answer without the key: ${JSON.stringify(noKey.structuredContent)}`);
    assert.equal(noKey.isError, true);
    assert.equal(noKey.structuredContent?.['refused'], 'bad-handle');
    const withKey = await m.call('app_answer', { key, handle, id: request.id, answer: { tellMe: {} } });
    t.diagnostic(`M's app_answer with the page's key: ${JSON.stringify(withKey.structuredContent)}; text: ${textOf(withKey)}`);
    assert.equal(withKey.isError, true);
    assert.equal(withKey.structuredContent?.['refused'], 'not-here');
    await sleep(1500);
    assert.ok((await frame.text()).includes('This computer is asking'), 'the sheet is still there');

    // The person's way: typing in the chat, the mouse goes into the frame onto Allow, rests there longer than the delay, and presses once.
    await page.settle();
    await page.typingInChat();
    assert.ok(await frame.moveTo(label), 'the button is drawn');
    await sleep(800);
    const pressedAt = Date.now();
    await frame.pressHere();
    await until('the sheet to close on one press', async () => !(await frame.text()).includes(label), 5000);
    await frame.waitText('Nothing to do.', 15_000);
    t.diagnostic(`one press on "${label}" after the mouse rested on it: the app went on ${Date.now() - pressedAt} ms after the press (load ${load()})`);
    assert.ok((await frame.state()).caption?.includes(CAPTION_LIVE));
    const answers = page.relayed.filter((r) => r.name === 'app_answer');
    t.diagnostic(`app_answer calls of the frame: ${answers.map((a) => `${JSON.stringify(a.args['answer'])} -> ${a.result?.isError === true ? 'refused' : a.error ?? 'given'}`).join('; ')}`);
    assert.equal(answers.length, 1, 'one answer, from the frame');
    assert.equal(answers[0]!.args['id'], request.id);
    assert.ok(answers[0]!.sentAt >= pressedAt, 'the answer went after the press');
    assert.notEqual(answers[0]!.result?.isError, true);

    // The app works on.
    await page.settle();
    await frame.pressAt(INPUT_AT);
    await frame.type('Buy milk');
    await frame.press('Add');
    await frame.waitText('1 left of 1', 10_000);
    await checkSent(frame, handle, key, 'the person\'s way');

    // The hasty way, in a new frame of the same kind: the sheet has been shown longer than the delay, but the mouse comes in and presses at once.
    const second = await create(m, 'asks2');
    const g = await page.draw(second);
    const label2 = await approving(g);
    await page.settle();
    await page.typingInChat();
    await sleep(1000);
    assert.ok(await g.moveTo(label2));
    const hastyAt = Date.now();
    await g.pressHere();
    await g.waitText(PRESS_AGAIN, 3000);
    t.diagnostic(`a press the moment the mouse came in: the frame says "${PRESS_AGAIN}"; sheet still shown: ${(await g.text()).includes(label2)}`);
    assert.ok((await g.text()).includes(label2), 'the sheet is still shown');
    await sleep(300);
    assert.equal(page.relayed.filter((r) => r.frame === 1 && r.name === 'app_answer').length, 0, 'nothing was answered');
    await sleep(500);
    const againAt = Date.now();
    await g.pressHere();
    await g.waitText('Nothing to do.', 15_000);
    t.diagnostic(`the second press, ${againAt - hastyAt} ms after the first, allowed; the app went on ${Date.now() - againAt} ms after it (load ${load()})`);
    const answers2 = page.relayed.filter((r) => r.frame === 1 && r.name === 'app_answer');
    assert.equal(answers2.length, 1, 'one answer, from the second press');
    assert.ok(answers2[0]!.sentAt >= againAt, 'the answer went after the second press');
    assert.equal(answers2[0]!.args['id'], listedTo(page, 1)[0]?.id);
    await checkSent(g, handleOf(second.result), key, 'the hasty way');
    // Nothing else answered: each frame's own messages carry its one call, and no frame requested anything.
    for (const f of [frame, g]) assert.equal((await f.fromPage()).filter((x) => x.method === 'tools/call' && (x.params as { name?: string }).name === 'app_answer').length, 1);
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
    await until('both processes to end', async () => (await Promise.all([m.end(), u.end()])).every((c) => c === 0), 20_000);
  });
});
