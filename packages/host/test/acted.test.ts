/**
 * When the person last acted in the app, as the host saw it on any of its
 * pages: a press or an edit moves it; a greeting, a page that connects, a
 * second page, a read of App info, and what a page says by itself (how much
 * of the app it shows, its colour mode) do not.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runApp } from '../src/index.ts';
import { HeadlessPage, byId, counterDefinition, countText, logger, tempDir, writeApp } from './helpers.ts';

test('lastActed is 0 until the person acts: a greeting, a page that connects, a read and what a page says by itself leave it; a press and an edit move it on the host\'s clock', async (t) => {
  const dir = tempDir(t);
  const { log } = logger();
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), log });
  t.after(() => running.close());
  assert.equal(running.lastActed, 0);
  // The page greets the app and is shown its tree: not the person's doing.
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const session = await page.ready();
  await page.treeWhere((tree) => countText(tree) === 'Count 0');
  assert.equal(running.lastActed, 0);
  // A second page that connects and greets, and a read of App info, leave it too.
  const other = await HeadlessPage.open(running.url);
  t.after(() => other.close());
  await other.ready();
  await other.treeWhere((tree) => countText(tree) === 'Count 0');
  assert.equal((await page.info('permissions')).status, 200);
  assert.equal(running.lastActed, 0);
  // What a page says by itself, as it mounts or follows the system's look: how much it shows, and its colour mode.
  await saysByItself(session);
  assert.equal(running.lastActed, 0);
  // A press.
  const before = Date.now();
  assert.deepEqual(await session.event(byId(page.tree(), 'bump').key, 'press', {}), { ok: true });
  const pressed = running.lastActed;
  assert.ok(pressed >= before && pressed <= Date.now(), String(pressed));
  // An edit, a moment later, moves it again.
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await session.input(byId(page.tree(), 'note').key, 'value', 'hello'), { ok: true });
  assert.ok(running.lastActed > pressed);
  // What a page says by itself leaves it where the person's last act put it.
  const after = running.lastActed;
  await new Promise((r) => setTimeout(r, 5));
  await saysByItself(session);
  assert.equal(running.lastActed, after);
  // Greeting again, as a page that reconnects does, leaves it.
  const again = await HeadlessPage.open(running.url);
  t.after(() => again.close());
  await again.ready();
  await again.treeWhere((tree) => countText(tree) === 'Count 1');
  assert.equal(running.lastActed, after);
});

/** The messages a page sends by itself: how many views it shows, and its colour mode, each answered by the app. */
async function saysByItself(session: { setShown(count: number): Promise<{ ok: boolean }>; setMode(mode: string | null): Promise<{ ok: boolean }> }): Promise<void> {
  await session.setShown(1);
  await session.setMode('dark');
  await session.setMode(null);
}
