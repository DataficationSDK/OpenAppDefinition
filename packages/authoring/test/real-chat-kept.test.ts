/**
 * An animated canvas whose scene cannot be drawn on every other frame, in
 * the chat's frame, through a real process of the tools and a real browser:
 * a rule steps a square across the canvas eight times a second, and on every
 * odd frame the scene reads past the end of a list. Once the app is drawn,
 * the canvas keeps its last picture through the failed frames: the frame
 * shows one canvas element throughout and no placeholder, and the page asks
 * the chat for one height, not for two in turn. Runs only when OAD_CHROME
 * holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, load, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import { blink } from '../../web/test/canvas-kept-fixture.ts';

/** How long the app is watched once it is drawn. */
const WATCH_MS = 4000;

/** The heights the frame asked the chat product for. */
async function heights(f: Frame): Promise<number[]> {
  return (await f.fromPage()).filter((m) => m.method === 'ui/notifications/size-changed').map((m) => m.params?.['height'] as number);
}

/** What the frame shows now: its canvas element (numbered the first time it is seen), whether the canvas keeps its picture, and its placeholders. */
const SHOWN = `(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const b = all.find((x) => x.matches('canvas.oad-c-canvas-board')); if (b && b.__oadSeen === undefined) { window.__oadBoards = (window.__oadBoards || 0) + 1; b.__oadSeen = window.__oadBoards; } return { board: b ? b.__oadSeen : null, kept: all.some((x) => x.hasAttribute('data-oad-kept')), placeholders: all.filter((x) => x.matches('.oad-placeholder')).length }; })()`;

test("in the chat's frame, a canvas whose scene fails on every other frame keeps its picture, and the page asks for one height", { skip: SKIP, timeout: 180_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  await withChat(CHROME!, async (chat) => {
    const args = { name: 'blink', definition: blink({ start: 0, layout: 'heard', everyMs: 125 }), intent: 'A square that steps across a canvas' };
    const created = await one.call('create_app', args);
    assert.equal(created.isError, undefined, textOf(created));
    const page = await chat.conversation(one);
    const f = await page.draw({ tool: 'create_app', args, result: created });
    await f.waitText('Heard:', 40_000);
    await until('the canvas to be drawn', async () => ((await f.inFrame<{ board: number | null }>(SHOWN)).board !== null ? true : null), 20_000);
    await sleep(500);
    const from = (await heights(f)).length;
    const boards = new Set<number | null>();
    let keptSeen = 0;
    let placeholdersSeen = 0;
    let samples = 0;
    const end = Date.now() + WATCH_MS;
    while (Date.now() < end) {
      const s = await f.inFrame<{ board: number | null; kept: boolean; placeholders: number }>(SHOWN);
      samples++;
      boards.add(s.board);
      if (s.kept) keptSeen++;
      if (s.placeholders > 0) placeholdersSeen++;
      await sleep(60);
    }
    const all = await heights(f);
    const asked = all.slice(from);
    t.diagnostic(`heights asked before the watch ${JSON.stringify(all.slice(0, from))}; during ${WATCH_MS} ms: ${JSON.stringify(asked)} (load ${load()})`);
    t.diagnostic(`${samples} looks: canvas elements ${JSON.stringify([...boards])}, kept in ${keptSeen}, a placeholder in ${placeholdersSeen}`);
    assert.ok(keptSeen > 0, 'a failed frame was drawn while the app was watched');
    assert.equal(placeholdersSeen, 0);
    assert.deepEqual([...boards], [1]);
    assert.ok(new Set(all.slice(Math.max(0, from - 1))).size <= 1, `the page asked for more than one height once the app was drawn: ${JSON.stringify(all)}`);
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await one.end(), 0);
});
