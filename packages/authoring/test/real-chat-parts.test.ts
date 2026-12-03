/**
 * An app that includes another as a part, through the whole road: both
 * created by the model's process (M), the parent drawn in a real browser
 * and reached through the page's process (U). The frame draws the part's
 * view inside the parent's screen; a press on the parent runs the part's
 * action, the part's state changes, and its event reaches the parent's
 * rule. A part that reads a web address asks its permission in the frame,
 * named as the part's, and the person's own press allows it. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { guideExamples } from '../src/guide.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, load, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { DrawnCall } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';
import { morning, quotePart, quoteSample } from './drafts-parts-fixtures.ts';

/** Every state file the host saved below `dir`, the part's and the app's, one after the other. */
function savedState(dir: string): string {
  try {
    return readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('state.json'))
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n');
  } catch {
    return '';
  }
}

const example = (name: string): Record<string, unknown> => JSON.parse(guideExamples().find((e) => e.name === name)!.definition) as Record<string, unknown>;

/** How long each `create_app` of the model's process took, in order, for a test that gave up waiting on a frame. */
const took: string[] = [];

async function create(m: Served, name: string, definition: Record<string, unknown>, sample?: Record<string, unknown>): Promise<DrawnCall> {
  const args = { name, definition, ...(sample === undefined ? {} : { sample }), intent: `The app ${name}` };
  const started = Date.now();
  const result = await m.call('create_app', args);
  took.push(`create_app ${name} took ${Date.now() - started} ms`);
  assert.equal(result.isError, undefined, textOf(result));
  return { tool: 'create_app', args, result };
}

test('a part in the chat: the frame draws the part\'s view inside the parent, a press on the parent changes the part and its event reaches the parent\'s rule, and a part\'s permission is asked as the part\'s and allowed by the person\'s press', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    // The guide's pair, with a price two weeks of saving reach.
    await create(m, 'savings-jar', example('jar'));
    const gift = example('gift');
    (gift['state'] as Record<string, Record<string, unknown>>)['price']!['initial'] = 40;
    const drawn = await create(m, 'gift-fund', gift);
    assert.ok((drawn.result.structuredContent?.['included'] as unknown[] | undefined)?.length === 1, 'the part travels with the parent');
    const page = await chat.conversation(u);
    const drawnAt = Date.now();
    const f = await page.draw(drawn);
    try {
      await f.waitText('40 dollars to go.', 40_000);
    } catch (e) {
      // What the frame held and sent, and how long each call took, says which step did not happen: a frame that starts late, or one that never asks.
      t.diagnostic(`the first frame did not show the app (load ${load()}); the model's process: ${took.join(', ')}; ms from a mark 1000 ms before the frame was drawn:\n${await f.explain(drawnAt - 1000)}`);
      throw e;
    }
    t.diagnostic(`the frame shows, ${Date.now() - drawnAt} ms after it was drawn (load ${load()}; ${took.join(', ')}): ${(await f.text()).slice(0, 300)}`);
    assert.ok((await f.text()).includes('2 weeks to go at 20 dollars a week.'), 'the parent reads the part\'s state');
    await page.settle();
    await f.press("Save this week's 20 dollars");
    await f.waitText('20 dollars to go.', 15_000);
    await f.press("Save this week's 20 dollars");
    // The jar reached its goal, emitted goalReached, and the gift fund's rule noted the day.
    const reached = await f.waitText('Enough was saved on', 15_000);
    assert.ok(reached.includes('The goal is reached.'), reached);
    await until('the day on disk', () => (/"savedOn"\],"value":"\d{4}-\d{2}-\d{2}"/.test(savedState(join(drafts, 'gift-fund', '.oad'))) ? true : null), 10_000);

    // A part that reads a web address: its permission is put to the person in the frame as the part's.
    await create(m, 'quote', quotePart());
    const second = await create(m, 'morning', morning(), quoteSample());
    const g = await page.draw(second);
    const sheet = await g.waitText('This computer is asking', 40_000);
    t.diagnostic(`the sheet says: ${sheet.slice(0, 700)}`);
    assert.ok(sheet.includes('Send notifications to other people on your behalf'), sheet);
    const label = ['Allow and open', 'Allow'].find((l) => sheet.includes(l));
    assert.ok(label !== undefined, sheet);
    // Its details, a press away, name the part that asks, as the runtime attributes the request.
    const ids = await g.inFrame<string>(`(() => { const out = []; const walk = (n) => { for (const c of n.querySelectorAll('.oad-request-ids')) out.push(c.textContent); for (const c of n.querySelectorAll('*')) if (c.shadowRoot) walk(c.shadowRoot); }; walk(document); return out.join(' | '); })()`);
    t.diagnostic(`the details say: ${ids}`);
    assert.match(ids, /Request shareQuote for tell \([a-z.]*core:notify\), asked by the included part quote,/);
    await page.settle();
    await page.typingInChat();
    assert.ok(await g.moveTo(label), 'the button is drawn');
    await sleep(800);
    await g.pressHere();
    await g.waitText('Well begun is half done.', 20_000);
    assert.ok((await g.text()).includes("Today's quote is by Aristotle."));
    // The frame grew once the app opened: the person scrolls the chat to see all of it.
    await page.onTop(`document.querySelectorAll('iframe')[1].scrollIntoView({ block: 'end' })`);
    await page.settle();
    assert.ok(await g.moveTo('New quote for the morning'), 'the parent\'s button is drawn');
    await sleep(800);
    const pressed = Date.now();
    await g.pressHere();
    try {
      await g.waitText('Quotes read: 2', 15_000);
    } catch (e) {
      // Seen now and then on a busy computer: what the frame held and what it sent says which step did not happen.
      t.diagnostic(`the press did not show (load ${load()}):\n${await g.explain(pressed - 5000)}`);
      throw e;
    }
    assert.deepEqual(page.errors(), []);
  });
});
