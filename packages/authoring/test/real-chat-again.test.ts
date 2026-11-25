/**
 * Quit and start again, with the page's key: two new processes on the same
 * drafts folder serve the page with the same key at the same address, and
 * the frame of the newest result opens the app with everything in it. Then
 * the folder's key is made anew: a frame drawn from the page the chat
 * product kept from before, with the old key, and one drawn from the new
 * page with an old result, each say what a person then sees. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HANDLE_KEY_FILE } from '../src/page-handle.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { stateOnDisk, todo } from './server-page-fixtures.ts';
import { CHROME, SKIP, checkSent, handleOf, load, servedKey, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { DrawnCall, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';

const addressOf = async (s: Served): Promise<string> => String((await s.list()).find((x) => x.name === 'create_app')?._meta?.ui?.resourceUri);

/** What a frame settles on: the app, or the words it shows instead. */
async function settled(f: Frame, limitMs = 40_000): Promise<string> {
  return until('the frame to show the app or say why not', async () => {
    const text = await f.text();
    return /Tasks: \d/.test(text) || /Ask in the chat|Try again|cannot|could not|can no longer/.test(text) ? text : null;
  }, limitMs);
}

test('quit and start again with the page key: the same key and address, the newest result opens the app with every item; after the key is made anew, an old page and an old result say what a person sees', { skip: SKIP, timeout: 105_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  let m = await startServer('M', drafts);
  let u = await startServer('U', drafts);
  const args = { name: 'todo', definition: todo(), intent: 'A to-do list' };
  const created: DrawnCall = { tool: 'create_app', args, result: await m.call('create_app', args) };
  assert.equal(created.result.isError, undefined, textOf(created.result));
  let oldPage = '';
  let oldAddress = '';
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(u);
    oldPage = page.served;
    oldAddress = await addressOf(u);
    const f = await page.draw(created);
    await f.waitText('Tasks: 0', 40_000);
    for (let i = 1; i <= 3; i++) {
      await f.press('Add a task');
      await f.waitText(`Tasks: ${i}`, 10_000);
    }
    await until('three items on disk', () => (stateOnDisk(drafts, 'todo').split('Buy milk').length - 1 === 3 ? true : null), 10_000);
    const opened: DrawnCall = { tool: 'open_app', args: { name: 'todo' }, result: await m.call('open_app', { name: 'todo' }) };

    // The desktop app is quit and started again.
    assert.deepEqual(await Promise.all([m.end(), u.end()]), [0, 0]);
    const startAt = Date.now();
    m = await startServer('M', drafts);
    u = await startServer('U', drafts);
    const again = await chat.conversation(u);
    t.diagnostic(`two new processes started and the page read in ${Date.now() - startAt} ms (load ${load()})`);
    assert.equal(servedKey(again.served), servedKey(oldPage), 'the same key');
    assert.equal(await addressOf(u), oldAddress, 'the same address');
    assert.equal(await addressOf(m), oldAddress, 'the same address in both');
    const drawnAt = Date.now();
    const g = await again.draw(opened);
    const shown = await g.waitText('Tasks: 3', 40_000);
    t.diagnostic(`the newest result, drawn again: ${shown} (${Date.now() - drawnAt} ms, load ${load()})`);
    await checkSent(g, handleOf(opened.result), servedKey(again.served), 'after the start again');
    assert.deepEqual(again.requests(), []);

    // The key is made anew: its file is removed while nothing runs, and two processes start again.
    assert.deepEqual(await Promise.all([m.end(), u.end()]), [0, 0]);
    const keyFile = join(drafts, HANDLE_KEY_FILE);
    assert.ok(existsSync(keyFile));
    rmSync(keyFile);
    m = await startServer('M', drafts);
    u = await startServer('U', drafts);
    // The chat product kept the page from before, with the old key, and draws the newest result with it.
    const kept = await chat.conversation(u, { page: oldPage });
    const h = await kept.draw(opened);
    const keptSays = await settled(h);
    await sleep(1500);
    t.diagnostic(`with the page kept from before (old key), the newest result says: ${await h.text()}`);
    t.diagnostic(`its calls: ${kept.relayed.map((r) => `${r.name} -> ${JSON.stringify(r.result?.structuredContent?.['refused'] ?? r.result?.structuredContent?.['state'] ?? r.error)}`).join(', ')}`);
    assert.doesNotMatch(keptSays, /Tasks: \d/, 'the old key reaches nothing');
    // The chat product reads the page anew: a new key at a new address, and the old result.
    const fresh = await chat.conversation(u);
    t.diagnostic(`the page read anew: a new key ${servedKey(fresh.served) !== servedKey(oldPage)}, a new address ${(await addressOf(u)) !== oldAddress}`);
    assert.notEqual(servedKey(fresh.served), servedKey(oldPage));
    assert.notEqual(await addressOf(u), oldAddress);
    const k = await fresh.draw(opened);
    const freshSays = await settled(k);
    await sleep(1500);
    t.diagnostic(`with the new page, the old result says: ${await k.text()}`);
    t.diagnostic(`its calls: ${fresh.relayed.map((r) => `${r.name} -> ${JSON.stringify(r.result?.structuredContent?.['refused'] ?? r.result?.structuredContent?.['state'] ?? r.error)}`).join(', ')}`);
    assert.doesNotMatch(freshSays, /Tasks: \d/, 'an old handle reaches nothing');
    // The model opens it again: its new result, drawn, shows every item.
    const reopened: DrawnCall = { tool: 'open_app', args: { name: 'todo' }, result: await m.call('open_app', { name: 'todo' }) };
    const l = await fresh.draw(reopened);
    t.diagnostic(`a new open_app result drawn: ${await l.waitText('Tasks: 3', 40_000)}`);
    assert.deepEqual(fresh.requests(), []);
    assert.deepEqual(fresh.errors(), []);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
