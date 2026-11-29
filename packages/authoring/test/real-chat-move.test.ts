/**
 * A board in the chat's frame, through a real process of the tools and a
 * real browser, with a chat that takes a moment to carry each call: a move
 * by the Move menu and a move by dragging each reach the app as one
 * message; the frame's height does not jump while a card is lifted or on
 * its way; the menu is never cut off by the frame; a drag goes on when the
 * chat's page takes the focus; and a pointer that leaves the frame while
 * pressed and is let go there ends the drag with nothing moved. Runs only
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

const card = (id: string, title: string, column: string): Record<string, unknown> => ({ id, title, column });

function board(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.chat-board',
    version: '1.0.0',
    meta: { name: 'Chat board', description: 'A small team board.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    types: {
      Card: { type: 'object', additionalProperties: false, required: ['id', 'title', 'column'], properties: { id: { type: 'string' }, title: { type: 'string' }, column: { type: 'string' } } },
      Column: { type: 'object', additionalProperties: false, required: ['id', 'label'], properties: { id: { type: 'string' }, label: { type: 'string' } } },
    },
    state: {
      cards: {
        type: 'Card[]',
        key: 'id',
        conflict: 'merge',
        initial: [card('c1', 'Write the notes', 'todo'), card('c2', 'Pick a date', 'todo'), card('c3', 'Book the room', 'todo'), card('c4', 'Fix the load', 'doing'), card('c5', 'Ship the beta', 'done')],
      },
      columns: { type: 'Column[]', key: 'id', conflict: 'merge', initial: [{ id: 'todo', label: 'To do' }, { id: 'doing', label: 'Doing' }, { id: 'done', label: 'Done' }] },
      moves: { type: 'integer', initial: 0 },
    },
    actions: {
      moveCard: {
        description: 'Move a card to another list.',
        input: { id: { type: 'string', description: 'Which card.' }, column: { type: 'string', description: 'Where it goes.' } },
        steps: [
          { set: 'state.cards[id=input.id].column', to: '=input.column' },
          { set: 'state.moves', to: '=state.moves + 1' },
        ],
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Board',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Moved ${state.moves} times.`' } },
                {
                  control: 'core:grid',
                  props: { columns: 3 },
                  children: [
                    {
                      control: 'core:list',
                      each: { as: 'col', in: 'state.columns', key: 'col.id' },
                      props: { label: '=col.label', moveGroup: 'cards', items: '=state.cards.filter(c, c.column == col.id)' },
                      on: { move: { run: 'moveCard', with: { id: '=event.item.id', column: '=col.id' } } },
                      slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
                    },
                  ],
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

test('in the chat\'s frame a board moves its cards by the Move menu and by dragging, each move reaching the app as one message, with the frame steady and the menu whole', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  await withChat(CHROME!, async (chat) => {
    const args = { name: 'board', definition: board(), intent: 'A board for my team' };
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
    // The frame's height, after every frame of the chat's page.
    await page.onTop(`(() => { window.__hs = []; const s = () => { window.__hs.push(Math.round(document.querySelectorAll('iframe')[${f.index}].getBoundingClientRect().height)); requestAnimationFrame(s); }; requestAnimationFrame(s); return true; })()`);
    const heights = async (from: number): Promise<number[]> => page.onTop<number[]>(`window.__hs.slice(${from})`);
    const mark = (): Promise<number> => page.onTop<number>('window.__hs.length');

    // By the menu: the control of "Write the notes", then "Move to Done".
    await m.send('move', await m.at(`window.__mv.card('Write the notes')`));
    await sleep(200);
    await m.click(await m.at(`window.__mv.card('Write the notes').querySelector(':scope > .oad-move-control')`));
    await until('the menu', () => f.inFrame<boolean>(`window.__mv.count('.oad-move-menu:not([hidden])') === 1`), 8000);
    const fits = await f.inFrame<{ top: number; bottom: number; left: number; right: number; w: number; h: number }>(`(() => { const r = window.__mv.all().find((e) => e.matches('.oad-move-menu')).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: innerWidth, h: innerHeight }; })()`);
    assert.ok(fits.top >= 0 && fits.bottom <= fits.h && fits.left >= 0 && fits.right <= fits.w, `the menu is whole inside the frame: ${JSON.stringify(fits)}`);
    const before = await mark();
    await m.click(await m.at(`window.__mv.all().find((e) => e.matches('.oad-move-entry') && e.textContent === 'Move to Done')`));
    await f.waitText('Moved 1 times.', 20_000);
    await page.settle();
    assert.equal(moves().length, 1, 'one message for the move by the menu');
    assert.deepEqual(await f.inFrame(`window.__mv.titles('Done')`), ['Write the notes', 'Ship the beta']);

    // By dragging: "Pick a date" onto Doing, the height of the frame watched from the press to rest.
    const h0 = await mark();
    const start = (await heights(h0 - 1))[0];
    await f.inFrame(`(window.__w = window.__mv.watch('Pick a date'), true)`);
    await m.drag(await m.at(`window.__mv.card('Pick a date')`), await m.at(`window.__mv.list('Doing')`), true);
    await sleep(150);
    assert.equal(await f.inFrame(`window.__mv.count('.oad-move-lift')`), 1, 'lifted');
    const lifted = await heights(h0);
    await m.send('up', await m.at(`window.__mv.list('Doing')`));
    await f.waitText('Moved 2 times.', 20_000);
    await page.settle();
    const end = (await heights(h0)).at(-1);
    assert.equal(moves().length, 2, 'one message for the move by dragging');
    assert.ok(lifted.every((h) => Math.abs(h - start!) <= 1), `the frame kept its height while the card was lifted: ${[...new Set(lifted)].join(', ')}`);
    const all = await heights(h0);
    assert.ok(all.every((h) => Math.abs(h - start!) <= 1 || Math.abs(h - end!) <= 1), `no height but the one before and the one after: ${[...new Set(all)].join(', ')}`);
    const seq = await f.inFrame<string[]>(`(window.__w.on = false, window.__w.seq)`);
    const left = seq.indexOf('raised');
    assert.deepEqual([...new Set(seq.slice(left + 1))].filter((x) => x !== 'raised' && x !== 'on its way' && x !== 'nowhere'), ['Doing'], `after it was lifted it is seen only in Doing: ${seq.join(' > ')}`);
    t.diagnostic(`a drag in the frame, where the card was seen: ${seq.join(' > ')}; heights ${[...new Set(all)].join(', ')} (before the menu move: ${(await heights(before - 1))[0]})`);

    // The chat's page takes the focus during a drag: the drag goes on.
    await m.drag(await m.at(`window.__mv.card('Book the room')`), await m.at(`window.__mv.list('Done')`), true);
    await page.onTop(`(() => { let i = document.getElementById('chat'); if (!i) { i = document.createElement('input'); i.id = 'chat'; i.style.cssText = 'position:fixed;left:8px;bottom:8px;width:300px;height:24px;z-index:1'; document.body.appendChild(i); } i.focus(); return document.activeElement === i; })()`);
    await sleep(150);
    assert.equal(await f.inFrame(`window.__mv.count('.oad-move-lift')`), 1, 'the drag goes on when the chat takes the focus');
    await m.send('up', await m.at(`window.__mv.list('Done')`));
    await f.waitText('Moved 3 times.', 20_000);
    await page.settle();
    assert.equal(moves().length, 3);

    // Pressed, out of the frame and let go there: the card goes back, and nothing is sent.
    const from = await m.at(`window.__mv.card('Fix the load')`);
    await m.drag(from, { x: from.x, y: -60 }, true);
    await m.send('up', { x: from.x, y: -60 });
    await m.send('move', { x: from.x, y: from.y + 10 });
    await sleep(500);
    assert.equal(await f.inFrame(`window.__mv.count('.oad-move-lift, .oad-move-on-way, [data-oad-lifted]')`), 0, 'the drag ended');
    assert.equal(moves().length, 3, 'nothing was sent');
    assert.deepEqual(await f.inFrame(`window.__mv.titles('Doing')`), ['Pick a date', 'Fix the load']);
    assert.deepEqual(page.errors(), []);
  });
});
