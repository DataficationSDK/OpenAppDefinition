/**
 * A list a person puts in order, in the chat's frame, through a real
 * process of the tools and a real browser, with a chat that takes a moment
 * to carry each call: a move by "Move down" and a move by dragging each
 * reach the app as one message with the place the item takes; the frame's
 * height does not jump while an item is lifted or on its way; the line and
 * the menu are never cut off by the frame; and the item is never seen
 * twice or back where it was once it stands at its new place. Runs only
 * when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Conversation, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

const LATENCY_MS = Number(process.env['OAD_TEST_LATENCY'] ?? 300);

const GOALS = ['Plan the launch', 'Hire a designer', 'Write the handbook', 'Move the servers', 'Close the books'];

function goals(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.chat-goals',
    version: '1.0.0',
    meta: { name: 'Chat goals', description: 'Goals in the order a person keeps them.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    types: { Goal: { type: 'object', additionalProperties: false, required: ['id', 'title'], properties: { id: { type: 'string' }, title: { type: 'string' } } } },
    state: {
      goals: { type: 'Goal[]', key: 'id', conflict: 'merge', initial: GOALS.map((title, i) => ({ id: `g${i + 1}`, title })) },
      moves: { type: 'integer', initial: 0 },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Goals',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Moved ${state.moves} times.`' } },
                {
                  control: 'core:list',
                  props: { label: 'Priorities', reorderable: true, items: '=state.goals' },
                  on: {
                    move: [
                      { set: 'state.goals', to: '=state.goals.sortBy(g, indexOf(event.order, g.id))' },
                      { set: 'state.moves', to: '=state.moves + 1' },
                    ],
                  },
                  slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
                },
              ],
            },
          },
        },
      },
    },
  };
}

/** Finds elements in the frame through its shadow roots, and watches where a card can be seen, frame by frame. */
const HELPER = `(() => {
  const all = () => { const out = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { out.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return out; };
  const labelOf = (l) => l?.querySelector(':scope > .oad-c-list-items')?.getAttribute('aria-label') ?? '?';
  const card = (t) => all().find((e) => e.matches('li.oad-c-list-item:not(.oad-move-on-way):not([data-oad-away])') && e.querySelector('.oad-c-text')?.textContent === t) ?? null;
  const list = (l) => all().find((e) => e.matches('.oad-c-list') && labelOf(e) === l) ?? null;
  const mid = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const watch = (t) => { const w = { seq: [], on: true }; const look = () => { if (!w.on) return; const where = []; for (const e of all()) { if (!e.matches('li.oad-c-list-item, .oad-move-lift, .oad-move-on-way') || !(e.textContent || '').includes(t) || e.closest('[data-oad-away], [data-oad-gliding], [data-oad-lifted]')) continue; if (Number(getComputedStyle(e).opacity) === 0) continue; where.push(e.classList.contains('oad-move-lift') ? 'raised' : e.classList.contains('oad-move-on-way') ? 'on its way' : labelOf(e.closest('.oad-c-list'))); } const now = where.sort().join('+') || 'nowhere'; if (w.seq[w.seq.length - 1] !== now) w.seq.push(now); requestAnimationFrame(look); }; requestAnimationFrame(look); return w; };
  window.__mv = { all, card, list, mid, watch, labelOf, count: (s) => all().filter((e) => e.matches(s)).length, titles: (l) => Array.from(list(l)?.querySelectorAll(':scope > .oad-c-list-items > li.oad-c-list-item:not(.oad-move-on-way):not([data-oad-away])') ?? []).map((li) => li.querySelector('.oad-c-text')?.textContent ?? '') };
  return true;
})()`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));


/** The frame's mouse, at points of the frame's own viewport. */
function mouseOf(page: Conversation, f: Frame) {
  let pressed = false;
  const toPage = async (p: { x: number; y: number }): Promise<{ x: number; y: number }> => {
    const r = await page.onTop<{ left: number; top: number }>(`(() => { const r = document.querySelectorAll('iframe')[${f.index}].getBoundingClientRect(); return { left: r.left, top: r.top }; })()`);
    return { x: r.left + p.x, y: r.top + p.y };
  };
  const send = async (type: 'move' | 'down' | 'up', p: { x: number; y: number }): Promise<void> => {
    const a = await toPage(p);
    if (type === 'down') pressed = true;
    if (type === 'up') pressed = false;
    await f.input('Input.dispatchMouseEvent', { type: type === 'move' ? 'mouseMoved' : type === 'down' ? 'mousePressed' : 'mouseReleased', x: a.x, y: a.y, button: type === 'move' && !pressed ? 'none' : 'left', buttons: pressed ? 1 : 0, clickCount: type === 'move' ? 0 : 1 });
  };
  const at = async (expression: string): Promise<{ x: number; y: number }> => until(`a point for ${expression}`, () => f.inFrame<{ x: number; y: number } | null>(`window.__mv.mid(${expression})`), 8000);
  return {
    send,
    at,
    async click(p: { x: number; y: number }): Promise<void> {
      await send('move', p);
      await send('down', p);
      await send('up', p);
    },
    async drag(from: { x: number; y: number }, to: { x: number; y: number }, hold = false): Promise<void> {
      await send('move', from);
      await send('down', from);
      for (let i = 1; i <= 12; i++) {
        await send('move', { x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 });
        await sleep(16);
      }
      await sleep(40);
      if (!hold) await send('up', to);
    },
  };
}

/** Where an item stands, frame by frame, among what its list shows (its element or the copy on its way), and in how many places it is seen. */
const TRACK = (title: string): string => `(() => {
  const w = { seq: [], twice: 0, on: true };
  const look = () => {
    if (!w.on) return;
    const ul = window.__mv.list('Priorities')?.querySelector(':scope > .oad-c-list-items');
    const shown = ul ? Array.from(ul.children).filter((el) => el.matches('li') && !el.hasAttribute('data-oad-away') && !el.classList.contains('oad-move-lift')) : [];
    const hits = shown.filter((el) => (el.querySelector('.oad-c-text')?.textContent ?? '') === ${JSON.stringify(title)});
    if (hits.length > 1) w.twice++;
    const i = hits.length === 0 ? -1 : shown.indexOf(hits[0]);
    if (w.seq[w.seq.length - 1] !== i) w.seq.push(i);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  window.__t = w;
  return true;
})()`;

test('in the chat\'s frame a list a person orders moves its items by "Move down" and by dragging, each move one message with its place, with the frame steady and the line and the menu whole', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  await withChat(CHROME!, async (chat) => {
    const args = { name: 'goals', definition: goals(), intent: 'My goals in order' };
    const created = await one.call('create_app', args);
    assert.equal(created.isError, undefined, textOf(created));
    const page = await chat.conversation(one, { latencyMs: LATENCY_MS });
    const f = await page.draw({ tool: 'create_app', args, result: created });
    await f.waitText('Moved 0 times.', 40_000);
    await page.settle();
    assert.equal(await f.inFrame(HELPER), true);
    await page.onTop(`document.querySelectorAll('iframe')[${f.index}].scrollIntoView({ block: 'start' }), true`);
    const m = mouseOf(page, f);
    const moves = () => page.relayed.filter((c) => c.name === 'app_view' && /"type":"event"/.test(String(c.args['message'] ?? '')) && /"move"/.test(String(c.args['message'] ?? '')));
    const places = () => moves().map((c) => (JSON.parse(String(c.args['message'])) as { payload?: { index?: number } }).payload?.index);
    await page.onTop(`(() => { window.__hs = []; const s = () => { window.__hs.push(Math.round(document.querySelectorAll('iframe')[${f.index}].getBoundingClientRect().height)); requestAnimationFrame(s); }; requestAnimationFrame(s); return true; })()`);
    const heights = async (from: number): Promise<number[]> => page.onTop<number[]>(`window.__hs.slice(${from})`);
    const mark = (): Promise<number> => page.onTop<number>('window.__hs.length');
    const inside = (what: string) => f.inFrame<{ top: number; bottom: number; left: number; right: number; w: number; h: number } | null>(`(() => { const e = window.__mv.all().find((e) => e.matches(${JSON.stringify(what)})); if (!e) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: innerWidth, h: innerHeight }; })()`);
    const whole = (r: { top: number; bottom: number; left: number; right: number; w: number; h: number } | null): boolean => r !== null && r.top >= 0 && r.bottom <= r.h && r.left >= 0 && r.right <= r.w;

    // By the menu: "Move down" on "Hire a designer", the second of five.
    const h0 = await mark();
    const start = (await heights(h0 - 1))[0];
    await f.inFrame(TRACK('Hire a designer'));
    await m.send('move', await m.at(`window.__mv.card('Hire a designer')`));
    await sleep(200);
    await m.click(await m.at(`window.__mv.card('Hire a designer').querySelector(':scope > .oad-move-control')`));
    await until('the menu', () => f.inFrame<boolean>(`window.__mv.count('.oad-move-menu:not([hidden])') === 1`), 8000);
    const menu = await inside('.oad-move-menu');
    assert.ok(whole(menu), `the menu is whole inside the frame: ${JSON.stringify(menu)}`);
    assert.deepEqual(await f.inFrame(`window.__mv.all().filter((e) => e.matches('.oad-move-entry')).map((e) => e.textContent)`), ['Move up', 'Move down', 'Move to bottom']);
    await m.click(await m.at(`window.__mv.all().find((e) => e.matches('.oad-move-entry') && e.textContent === 'Move down')`));
    await f.waitText('Moved 1 times.', 20_000);
    await page.settle();
    assert.equal(moves().length, 1, 'one message for the move by the menu');
    assert.deepEqual(places(), [2]);
    assert.deepEqual(await f.inFrame(`window.__mv.titles('Priorities')`), ['Plan the launch', 'Write the handbook', 'Hire a designer', 'Move the servers', 'Close the books']);
    const t1 = await f.inFrame<{ seq: number[]; twice: number }>(`(window.__t.on = false, window.__t)`);
    assert.equal(t1.twice, 0, 'never seen twice');
    assert.deepEqual(t1.seq.filter((i) => i !== -1), [1, 2], `seen at its old place, then at its new one only: ${t1.seq.join(' ')}`);

    // By dragging: "Close the books" by its control to the gap before "Write the handbook", held there.
    await f.inFrame(TRACK('Close the books'));
    await m.send('move', await m.at(`window.__mv.card('Close the books')`));
    await sleep(200);
    const h1 = await mark();
    const to = await f.inFrame<{ x: number; y: number }>(`(() => { const r = window.__mv.card('Write the handbook').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.1 }; })()`);
    await m.drag(await m.at(`window.__mv.card('Close the books').querySelector(':scope > .oad-move-control')`), to, true);
    await sleep(150);
    assert.equal(await f.inFrame(`window.__mv.count('.oad-move-lift')`), 1, 'lifted');
    const line = await inside('.oad-move-line:not([hidden])');
    assert.ok(whole(line), `the line is whole inside the frame: ${JSON.stringify(line)}`);
    const lifted = await heights(h1);
    await m.send('up', to);
    await f.waitText('Moved 2 times.', 20_000);
    await page.settle();
    assert.equal(moves().length, 2, 'one message for the move by dragging');
    assert.deepEqual(places(), [2, 1]);
    assert.deepEqual(await f.inFrame(`window.__mv.titles('Priorities')`), ['Plan the launch', 'Close the books', 'Write the handbook', 'Hire a designer', 'Move the servers']);
    const t2 = await f.inFrame<{ seq: number[]; twice: number }>(`(window.__t.on = false, window.__t)`);
    assert.equal(t2.twice, 0, 'never seen twice');
    assert.deepEqual(t2.seq.filter((i) => i !== -1), [4, 1], `seen at its old place, then at its new one only: ${t2.seq.join(' ')}`);
    const all = await heights(h0);
    assert.ok(lifted.every((h) => Math.abs(h - start!) <= 1), `the frame kept its height while the item was lifted: ${[...new Set(lifted)].join(', ')}`);
    assert.ok(all.every((h) => Math.abs(h - start!) <= 1), `the frame kept its height through both moves: ${[...new Set(all)].join(', ')}`);
    t.diagnostic(`in the frame: menu move seen at ${t1.seq.join(' > ')}, drag seen at ${t2.seq.join(' > ')}; heights ${[...new Set(all)].join(', ')}`);
    assert.deepEqual(page.errors(), []);
  });
});
