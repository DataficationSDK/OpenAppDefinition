/**
 * Every frame drawn says something: the results of a conversation are
 * drawn again, one right after another, as a chat product draws them when
 * the desktop app is opened again, and a frame far below is scrolled into
 * view; each shows the app or the line that a newer version is shown,
 * within a bound, and none ever asked to be as tall as nothing. A frame
 * starts before the chat product has given it a size often enough that a
 * few rounds meet it. Runs only when OAD_CHROME holds the path of a Chrome
 * binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEWER_SHOWN } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { todo } from './server-page-fixtures.ts';
import { CHROME, SKIP, load, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { DrawnCall, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';

const ROUNDS = 4;
/** How long a frame drawn in view may take to show the app or fold: the first call's own bound and the time to draw. */
const SAYS_WITHIN_MS = 30_000;

const says = (text: string): string | null => (/Tasks: \d+/.test(text) || text.includes(NEWER_SHOWN) ? text : null);

/** The heights a frame asked the chat product for. */
async function heights(f: Frame): Promise<number[]> {
  return (await f.fromPage()).filter((m) => m.method === 'ui/notifications/size-changed').map((m) => m.params?.['height'] as number);
}

test('every frame drawn again, one right after another or far below and scrolled into view, shows the app or says a newer one is shown, and none asks to be as tall as nothing', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  let m: Served = await startServer('M', drafts);
  let u: Served = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const createArgs = { name: 'todo', definition: todo(), intent: 'A to-do list' };
    const created: DrawnCall = { tool: 'create_app', args: createArgs, result: await m.call('create_app', createArgs) };
    assert.equal(created.result.isError, undefined, textOf(created.result));
    const changeArgs = { name: 'todo', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/1/props/label', value: 'New task' }], intent: 'Say new task' };
    const changed: DrawnCall = { tool: 'change_app', args: changeArgs, result: await m.call('change_app', changeArgs) };
    assert.equal(changed.result.isError, undefined, textOf(changed.result));
    const opened: DrawnCall = { tool: 'open_app', args: { name: 'todo' }, result: await m.call('open_app', { name: 'todo' }) };
    assert.equal(opened.result.isError, undefined, textOf(opened.result));
    for (let round = 0; round < ROUNDS; round++) {
      // The desktop app is quit and opened again.
      assert.deepEqual(await Promise.all([m.end(), u.end()]), [0, 0]);
      m = await startServer('M', drafts);
      u = await startServer('U', drafts);
      const since = Date.now();
      const page = await chat.conversation(u);
      const order = round % 2 === 0 ? [changed, opened, created] : [created, changed, opened];
      const timings: string[] = [];
      for (const call of [...order, created]) {
        const far = page.frames.length === order.length;
        const f = await page.draw(call, far ? { top: 5000 } : {});
        if (far) {
          await sleep(1500);
          assert.equal(page.relayed.filter((r) => r.frame === f.index).length, 0, 'a frame out of view made a call');
          await page.onTop(`(() => { document.querySelectorAll('iframe')[${f.index}].scrollIntoView(); return true; })()`);
        }
        const from = Date.now();
        await until(`frame ${f.index} (${call.tool}${far ? ', scrolled into view' : ''}) of round ${round} to show the app or fold`, async () => says(await f.text()), SAYS_WITHIN_MS).catch(async (e: Error) => {
          const parts = [`${e.message} (load ${load()})`];
          for (const g of page.frames) parts.push(await g.explain(since));
          throw new Error(parts.join('\n'));
        });
        timings.push(`${call.tool}${far ? ' far' : ''} ${Date.now() - from} ms`);
        assert.deepEqual((await heights(f)).filter((h) => !(h > 0)), [], `frame ${f.index} of round ${round} asked to be as tall as nothing`);
      }
      t.diagnostic(`round ${round} (load ${load()}): ${timings.join(', ')}`);
    }
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
