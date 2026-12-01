/**
 * Large apps in a real chat: an app of about 150 KB, 1 MiB and one byte
 * under the default limit of 2.5 MiB, each created by the model's server
 * and drawn under its call. None fits the data a tool result carries, so
 * each result carries a marker in its place, and the frame shows the app
 * itself, running on this computer, through the page's tools. The frame
 * shows the app's first screen as it does for a smaller app. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SCREEN_CONTENT_CHARS } from '../src/server-screen.ts';
import { DEFAULT_DEFINITION_BYTES } from '../src/sizes.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, load } from './real-chat-checks.ts';
import { withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import { sizedApp } from './sized-apps.ts';

for (const [label, bytes] of [
  ['about 150 KB', 150 * 1024],
  ['1 MiB', 1024 * 1024],
  ['one byte under 2.5 MiB', DEFAULT_DEFINITION_BYTES - 1],
] as const) {
  test(`an app of ${label} is shown in the frame running on this computer, its first screen as a smaller app's`, { skip: SKIP, timeout: 100_000 }, async (t) => {
    const { drafts } = tempRoot(t);
    t.after(endAll);
    const m = await startServer('M', drafts);
    const u = await startServer('U', drafts);
    await withChat(CHROME!, async (chat) => {
      const args = { name: 'large', definition: sizedApp(bytes), intent: 'A large app' };
      const calledAt = Date.now();
      const made = await m.call('create_app', args);
      const callMs = Date.now() - calledAt;
      assert.equal(made.isError, undefined, textOf(made).slice(0, 400));
      const carried = made.structuredContent ?? {};
      t.diagnostic(`${bytes} bytes: create_app took ${callMs} ms (load ${load()}); its result carries ${JSON.stringify(carried).length} characters: ${JSON.stringify({ ...carried, handle: carried['handle'] === undefined ? undefined : '(handle)' })}`);
      t.diagnostic(`the model reads: ${textOf(made).slice(0, 600)}`);
      // The data would be longer than a result carries: a marker in its place.
      assert.equal(carried['omitted'], 'too-large');
      assert.ok(JSON.stringify(carried).length < MAX_SCREEN_CONTENT_CHARS);
      const page = await chat.conversation(u);
      const drawnAt = Date.now();
      const frame = await page.draw({ tool: 'create_app', args, result: made });
      await frame.waitText('Add from 0.0', 60_000);
      const shownMs = Date.now() - drawnAt;
      const text = await frame.text();
      t.diagnostic(`the frame showed the first screen ${shownMs} ms after it was drawn (load ${load()}): ${text.slice(0, 300)}`);
      assert.match(text, /View 0/);
      assert.doesNotMatch(text, /too large/i);
      assert.deepEqual(page.errors(), []);
    });
    assert.equal(await m.end(), 0);
    assert.equal(await u.end(), 0);
  });
}
