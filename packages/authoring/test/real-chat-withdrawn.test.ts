/**
 * A question the frame shows that stops waiting takes its sheet with it:
 * answered in the app's own page in the browser instead, or left behind when
 * the model changes the app and so starts it again. A new run that asks
 * again is answered by one press. Runs only when OAD_CHROME holds the path
 * of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEWER_SHOWN, OPEN_BUTTON, PAUSED, SHOW_HERE_BUTTON } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { asking } from './real-chat-apps.ts';
import { CHROME, SKIP, allowHere, approving, checkSent, handleOf, load, servedKey, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Conversation, DrawnCall } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';

const SHEET = 'This computer is asking';

async function create(m: Served, name: string): Promise<DrawnCall> {
  const args = { name, definition: asking(), intent: 'A to-do list that tells me when it is done' };
  const result = await m.call('create_app', args);
  assert.equal(result.isError, undefined, textOf(result));
  return { tool: 'create_app', args, result };
}

/** The ids of the requests U listed to a frame, in the order first listed. */
function listed(page: Conversation, frame: number): string[] {
  const ids: string[] = [];
  for (const r of page.relayed.filter((x) => x.frame === frame)) for (const h of (r.result?.structuredContent?.['host'] ?? []) as { id?: unknown; type?: unknown }[]) if (h.type === 'request' && typeof h.id === 'string' && !ids.includes(h.id)) ids.push(h.id);
  return ids;
}

test('a sheet in the frame goes when its question is answered in the browser instead, and the app is usable in the frame again', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const created = await create(m, 'asks');
    const page = await chat.conversation(u);
    const f = await page.draw(created);
    await approving(f);
    await page.settle();
    // The person opens the app in the browser from the frame, and answers there.
    await f.press(OPEN_BUTTON);
    const address = await until('the frame to ask for an address to be opened', async () => (await f.opened())[0], 15_000);
    const tab = await chat.tab(address);
    const asked = await tab.waitText('Allow', 20_000);
    const label = ['Allow and open', 'Allow'].find((l) => asked.includes(l))!;
    assert.ok(await until('the button in the tab', () => tab.moveTo(label), 10_000));
    await sleep(800);
    await tab.pressHere();
    await tab.waitText('Nothing to do.', 15_000);
    const answeredAt = Date.now();
    await tab.close();
    await chat.backToChat();
    await until('the sheet in the frame to go', async () => !(await f.text()).includes(SHEET), 15_000);
    t.diagnostic(`the frame's sheet went ${Date.now() - answeredAt} ms after the answer in the browser (load ${load()}); the frame shows: ${await f.text()}`);
    await f.waitText('Nothing to do.', 10_000);
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 0, 'the frame answered nothing');
    // Usable there again: a press in the app.
    await page.settle();
    await f.pressAt(`(() => { const walk = (n) => { const hit = n.querySelector('input[type=text]'); if (hit) return hit; for (const c of n.querySelectorAll('*')) if (c.shadowRoot) { const h = walk(c.shadowRoot); if (h) return h; } return null; }; const e = walk(document); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await f.type('Buy milk');
    await f.press('Add');
    await f.waitText('1 left of 1', 10_000);
    await checkSent(f, handleOf(created.result), servedKey(page.served), 'answered in the browser');
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});

test('a sheet in the frame goes when the model changes the app and so starts it again; the new run\'s question is shown and one press answers it', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const created = await create(m, 'asks');
    const page = await chat.conversation(u);
    const f = await page.draw(created);
    await approving(f);
    const first = listed(page, 0);
    assert.equal(first.length, 1);
    const askedAt = Date.now();
    const changed = await m.call('change_app', { name: 'asks', patch: [{ op: 'replace', path: '/meta/name', value: 'Things to do' }], intent: 'Call it things to do' });
    assert.equal(changed.isError, undefined, textOf(changed));
    t.diagnostic(`change_app says of the start: ${textOf(changed).split('\n').filter((l) => /start|shown/i.test(l)).join(' ')}`);
    const changedAt = Date.now();
    await until('the old sheet to go', async () => !(await f.text()).includes(SHEET), 15_000).catch(async (e: Error) => {
      const states = page.relayed.filter((r) => r.frame === 0 && r.sentAt >= askedAt).map((r) => `${r.sentAt - askedAt}:${JSON.stringify(r.result?.structuredContent?.['state'] ?? r.result?.structuredContent?.['refused'] ?? r.error)}${r.result?.structuredContent?.['newest'] === false ? ' not newest' : ''}`);
      throw new Error(`${e.message}; the frame shows: ${await f.text()}; its calls from the change_app call on, ms after it: ${states.join(', ')}`);
    });
    t.diagnostic(`after change_app, the old sheet went in ${Date.now() - changedAt} ms (load ${load()}); the frame shows: ${await f.text()}`);
    assert.ok((await f.text()).includes(NEWER_SHOWN), 'the frame folds: a newer version is shown');
    assert.equal((await f.text()).includes(PAUSED), false, 'the frame says the app is paused after a change');
    // The person shows the app here again: the new run asks again, and its sheet is shown, not the old one.
    await page.settle();
    await f.press(SHOW_HERE_BUTTON);
    const sheet = await approving(f).then(() => f.text());
    t.diagnostic(`after "${SHOW_HERE_BUTTON}": ${sheet}`);
    assert.equal(sheet.includes(PAUSED), false, 'the sheet is shown beside words that say the app is paused');
    // On a busy computer the new run may still be starting when the frame is shown again, with the version before it
    // shown meanwhile: its question is waited for, a while at most.
    const shownAt = Date.now();
    await until('the new run to ask again', () => (listed(page, 0).length >= 2 ? true : null), 60_000).catch(() => {});
    const ids = listed(page, 0);
    t.diagnostic(`requests listed to the frame: ${ids.length} (${ids.map((i) => i.slice(0, 8)).join(', ')}), ${Date.now() - shownAt} ms after the frame was shown again; it shows: ${await f.text()}`);
    assert.ok(ids.length >= 2, 'the new run asked again');
    await approving(f);
    await allowHere(page, f);
    await f.waitText('Nothing to do.', 15_000);
    const answers = page.relayed.filter((r) => r.name === 'app_answer');
    t.diagnostic(`app_answer calls: ${answers.map((a) => `${String(a.args['id']).slice(0, 8)} -> ${a.result?.isError === true ? JSON.stringify(a.result.structuredContent) : a.error ?? 'given'}`).join('; ')}`);
    assert.equal(answers.length, 1, 'one press, one answer');
    assert.equal(answers[0]!.args['id'], ids[ids.length - 1], 'the answer is to the new run\'s question');
    assert.notEqual(answers[0]!.result?.isError, true);
    // The frame of the change, drawn below: the app, with nothing more asked.
    const g = await page.draw({ tool: 'change_app', args: {}, result: changed });
    await g.waitText('Nothing to do.', 30_000);
    assert.equal((await g.text()).includes(SHEET), false);
    t.diagnostic(`the frame of the change shows: ${await g.text()}; list_apps: ${textOf(await m.call('list_apps'))}`);
    await checkSent(f, handleOf(created.result), servedKey(page.served), 'the first frame');
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
