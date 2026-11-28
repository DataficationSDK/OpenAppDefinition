/**
 * Results as the tools gave them before the page could show the app that
 * runs: the screen's data with no handle. A chat product keeps them and
 * draws their pages again with the page the tools give now. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { loadavg } from 'node:os';
import { CAPTION_LIVE, OPEN_BUTTON } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { todo } from './server-page-fixtures.ts';
import { until, withChat } from './real-chat-host.ts';
import type { DrawnCall } from './real-chat-host.ts';
import { endAll, startServer } from './real-chat-server.ts';

const CHROME = process.env['OAD_CHROME'];
const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the page in a real browser' : false;
const load = () => loadavg().map((x) => x.toFixed(2)).join(' ');

/** A port on 127.0.0.1 that nothing listens on now, as the port of a process that has ended. */
async function deadPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

test('a result from before the app could be shown running: the page runs its preview, says nothing entered is kept, and its button says what to do', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const u = await startServer('U', drafts);
  const def = todo();
  // As create_app gave it to a client that is shown apps: the data, no address, no handle.
  const created: DrawnCall = {
    tool: 'create_app',
    args: { name: 'todo', definition: def, intent: 'A to-do list' },
    result: { content: [{ type: 'text', text: 'Created "todo": To-do, version 1.0.0.' }], structuredContent: { oadScreen: 1, app: 'todo', definition: def, version: '1.0.0' } },
  };
  // As open_app gave it: the data and the address of a process that has since ended.
  const old = `http://127.0.0.1:${await deadPort()}/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/`;
  const opened: DrawnCall = {
    tool: 'open_app',
    args: { name: 'todo' },
    result: { content: [{ type: 'text', text: `"todo" runs at ${old}` }], structuredContent: { oadScreen: 1, app: 'todo', definition: def, version: '1.0.0', address: old } },
  };
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(u);
    const drawnAt = Date.now();
    const f = await page.draw(created);
    await f.waitText('Tasks: 0', 30_000);
    t.diagnostic(`the preview painted ${Date.now() - drawnAt} ms after the frame was drawn (load ${load()})`);
    const caption = (await f.state()).caption ?? '';
    t.diagnostic(`the caption: ${caption}`);
    assert.ok(!caption.includes(CAPTION_LIVE));
    assert.match(caption, /nothing entered here is kept/);
    await f.press('Add a task');
    await f.waitText('Tasks: 1', 10_000);
    await f.press(OPEN_BUTTON);
    const said = await until('the page to say what to do', async () => {
      const text = await f.text();
      return /Ask in the chat|could not|did not answer/.test(text) ? text : null;
    }, 10_000);
    t.diagnostic(`after "${OPEN_BUTTON}" the frame says: ${said}`);
    assert.deepEqual(page.relayed.map((r) => r.name), [], 'no tool was called');
    assert.deepEqual(await f.opened(), []);

    const g = await page.draw(opened);
    await g.waitText('Tasks: 0', 30_000);
    t.diagnostic(`the old open_app result: caption ${(await g.state()).caption}`);
    await page.settle();
    await g.press(OPEN_BUTTON);
    await new Promise((r) => setTimeout(r, 1500));
    const asked = await g.opened();
    t.diagnostic(`after "${OPEN_BUTTON}" on the old open_app result: asked to open ${JSON.stringify(asked)}; the frame says: ${await g.text()}`);
    const status = await fetch(old).then((r) => r.status, () => 0);
    t.diagnostic(`that address answers with ${status === 0 ? 'nothing' : status}`);
    assert.deepEqual(page.requests(), []);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await u.end(), 0);
});
