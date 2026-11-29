/**
 * A chat product that does not let a call of the page wait, through a real
 * process of the tools and a real browser: one that ends every call after
 * two seconds, and one that refuses a call of a page while another of its
 * calls is under way. In both the page goes back to asking once a second,
 * says nothing of it, and the app goes on as before: a press is handled,
 * the one refused beside a held question included, which is sent again
 * once that question was answered. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counter, tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, load, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Relayed } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import { BOARD, faller } from './real-chat-pace.ts';
import { OWN_WINDOW, key, line } from '../../web/test/key-burst.ts';
import type { BurstDriver } from '../../web/test/key-burst.ts';

const LATENCY_MS = 15;
const questions = (r: Relayed[]): Relayed[] => r.filter((c) => c.name === 'app_view' && c.args['message'] === undefined);

for (const chatKind of ['cuts each call after two seconds', 'runs one call of a page at a time'] as const) {
  test(`a chat product that ${chatKind}: the page asks once a second from then on, says nothing of it, and the app goes on`, { skip: SKIP, timeout: 120_000 }, async (t) => {
    const { drafts } = tempRoot(t);
    t.after(endAll);
    const one = await startServer('one', drafts);
    const cuts = chatKind.startsWith('cuts');
    await withChat(CHROME!, async (chat) => {
      // A quiet app keeps a question waiting longer than two seconds; the game answers one within a step.
      const args = cuts ? { name: 'counter', definition: counter(), intent: 'Count presses' } : { name: 'faller', definition: faller(), intent: 'Play a small game' };
      const created = await one.call('create_app', args);
      assert.equal(created.isError, undefined, textOf(created));
      const page = await chat.conversation(one, { latencyMs: LATENCY_MS, ...(cuts ? { cutAfterMs: 2000 } : { oneAtATime: true }) });
      const f = await page.draw({ tool: 'create_app', args, result: created });
      await f.waitText(cuts ? 'Count 0' : 'Step: 4 at', 40_000);
      await until('a question that may wait', async () => (questions(page.relayed).some((c) => c.args['wait'] !== undefined) ? true : null), 10_000);
      if (cuts) {
        await until('a call cut by the chat product', async () => (page.relayed.some((c) => c.cutByChat === true) ? true : null), 10_000);
        await f.press('Add one');
        await f.waitText('Count 1', 10_000);
      } else {
        // A key pressed while the question waits is refused by the chat product, and sent again once it was answered.
        assert.equal(await f.pressAt(BOARD), true);
        const d: BurstDriver = {
          send: (method, params) => f.input(method, params),
          value: <T>(expression: string) => f.inFrame<T>(`(() => { const W = ${OWN_WINDOW}; return ${expression}; })()`),
          buttonAt: (label) => f.pointAt(label),
        };
        await until('a question in flight', async () => (questions(page.relayed).some((c) => c.args['wait'] !== undefined && c.result === undefined && c.error === undefined) ? true : null), 10_000);
        await key(d, 'ArrowRight', 'down');
        await key(d, 'ArrowRight', 'up');
        await until('the key to be handled', async () => ((await line(d, 'Count')) === 'Count: 1.' ? true : null), 15_000);
        assert.ok(page.relayed.some((c) => c.refusedByChat && c.args['message'] !== undefined), 'the key was refused once by the chat product');
      }
      t.diagnostic(`calls cut or refused by the chat product: ${page.relayed.filter((c) => c.cutByChat === true || c.refusedByChat).length}; load ${load()}`);
      // From then on: questions without a wait, about once a second.
      await sleep(3000);
      const from = Date.now();
      await sleep(4000);
      const after = questions(page.relayed).filter((c) => c.sentAt >= from);
      t.diagnostic(`questions in 4 s after: ${after.length}, of them with a wait: ${after.filter((c) => c.args['wait'] !== undefined).length}`);
      assert.ok(after.length >= 3 && after.length <= 6, `${after.length} questions in four seconds`);
      assert.equal(after.filter((c) => c.args['wait'] !== undefined).length, 0, 'no question waits any more');
      const text = await f.text();
      assert.doesNotMatch(text, /stopped answering/i, `the frame says nothing of the wait: ${text.slice(0, 300)}`);
      // A chat product that runs one call at a time also refuses a key's release sent while its press is on its way, as
      // it did before any question waited: the frame says so as it always did. One that cuts long calls refuses nothing.
      if (cuts) assert.doesNotMatch(text, /Try again|did not reach|could not/i, `the frame says nothing of it: ${text.slice(0, 300)}`);
    });
  });
}
