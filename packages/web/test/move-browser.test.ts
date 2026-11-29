/**
 * Moving items between lists in a real browser: a board drawn by the real
 * shell and painter from a real definition, its lists joined to the moves
 * from the page's own script, and pointer, touch and key input sent through
 * the browser's own input pipeline. Runs only when OAD_CHROME holds the path
 * of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from './move-harness.ts';
import type { Box, Point } from './move-harness.ts';
import { BOARD, BOARD_COLUMNS } from './move-board-fixture.ts';
import type { PageConfig } from './move-page.ts';

let page: MovePage;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const at = MovePage.at;

before(async () => {
  if (SKIP === false) page = await MovePage.start();
});
after(async () => {
  if (SKIP === false) await page.stop();
});

/** The board, with moves held until the test answers them; Ideas may not go straight to Shipped. */
function board(over: Partial<PageConfig> = {}): PageConfig {
  return { definition: BOARD, mode: 'light', columns: BOARD_COLUMNS, cards: 'cards', idField: 'id', columnField: 'column', action: 'moveCard', actionId: 'id', actionTo: 'column', answer: 'hold', forbid: [['ideas', 'shipped']], ...over };
}

async function open(over: Partial<PageConfig> = {}, options: { width?: number; height?: number; touch?: boolean; frame?: number; reduced?: boolean } = {}): Promise<void> {
  await page.size(options.width ?? 1280, options.height ?? 900, { touch: options.touch === true });
  await page.media([{ name: 'prefers-reduced-motion', value: options.reduced === true ? 'reduce' : 'no-preference' }]);
  await page.open(board(over), options.frame === undefined ? {} : { frame: options.frame });
}

const card = (id: string): Promise<Box> => page.box(`window.__card(${JSON.stringify(id)})`);
const list = (column: string): Promise<Box> => page.box(`window.__list(${JSON.stringify(column)})`);
const control = (id: string): Promise<Box> => page.box(`window.__card(${JSON.stringify(id)}).querySelector('.oad-move-control')`);
const calls = (): Promise<{ item: string; to: string }[]> => page.eval<{ item: string; to: string }[]>('window.__calls.map(({ item, to }) => ({ item, to }))');
const columnOf = (id: string): Promise<string> => page.eval<string>(`window.__state().cards.find((c) => c.id === ${JSON.stringify(id)})?.column ?? ''`);
const count = (selector: string): Promise<number> => page.eval<number>(`window.__qa(${JSON.stringify(selector)}).length`);
const inList = (id: string, column: string): Promise<boolean> => page.eval<boolean>(`window.__list(${JSON.stringify(column)}).contains(window.__card(${JSON.stringify(id)}))`);
const activeIs = (expr: string): Promise<boolean> => page.eval<boolean>(`window.__active() === (${expr})`);
const menuOpen = (): Promise<number> => count('.oad-move-menu');
const entries = (): Promise<string[]> => page.eval<string[]>(`window.__qa('.oad-move-menu .oad-move-entry').map((e) => e.textContent)`);
/** Whether the menu's entry is where a press lands at its middle: drawn, and neither cut nor covered. */
const reachable = (index: number): Promise<boolean> => page.eval<boolean>(`(() => { const e = window.__qa('.oad-move-menu .oad-move-entry')[${index}]; if (!e) return false; const r = e.getBoundingClientRect(); const at = e.getRootNode().elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at === e || e.contains(at); })()`);
const focusedEntry = (): Promise<string | null> => page.eval<string | null>(`(() => { const a = window.__active(); return a && a.classList.contains('oad-move-entry') ? a.textContent : null; })()`);

/** The item is back where it was, whole: drawn in its list, not dimmed, not hidden, with no copy left over. */
async function backHome(id: string, column: string): Promise<void> {
  await page.settle(260);
  assert.equal(await inList(id, column), true, `${id} is in ${column}`);
  assert.equal(await count('.oad-move-lift'), 0, 'no raised copy is left');
  assert.equal(await count('.oad-move-on-way'), 0, 'no copy on its way is left');
  assert.equal(await count('[data-oad-lifted], [data-oad-away], [data-oad-gliding], [data-oad-target]'), 0, 'no mark is left');
  assert.equal(await page.eval(`getComputedStyle(window.__card(${JSON.stringify(id)})).opacity`), '1');
}

test('a mouse drag from one list to another calls back once with the item and the place, and the item is then drawn in its new place', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  const from = await card('c1');
  const to = await list('review');
  await page.drag(at(from, 0.3, 0.2), at(to), { hold: true });
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'a raised copy follows the pointer');
  assert.equal(await count('[data-oad-lifted]'), 1, 'the item stays where it was, dimmed');
  assert.equal(await page.eval(`window.__card('c1').getBoundingClientRect().top`), from.top, 'nothing moved under it');
  assert.equal(await page.eval(`window.__q('[data-oad-target]') === window.__list('review').closest('[data-oad-control="org.openappdefinition.core:group"]')`), true, 'the list under the pointer is marked');
  const lift = await page.box(`window.__q('.oad-move-lift')`);
  assert.ok(lift.width >= from.width && lift.width <= from.width + 24 && lift.height >= from.height && lift.height <= from.height + 12, `the copy is the size of the item, with room around its text: ${lift.width}x${lift.height} for ${from.width}x${from.height}`);
  await page.mouse('up', at(to));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', to: 'review' }]);
  assert.equal(await count('.oad-move-on-way'), 1, 'the item is shown on its way in the place it was let go on');
  assert.equal(await page.eval(`window.__list('review').contains(window.__q('.oad-move-on-way'))`), true);
  await page.eval('window.__answer(0, { ok: true, apply: "before" })');
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', to: 'review' }], 'called back once');
  assert.equal(await columnOf('c1'), 'review');
  await backHome('c1', 'review');
});

test('a mouse drag from the Move control and a pen drag move an item as well', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({ answer: 'auto' });
  await page.mouse('move', at(await card('c4')));
  await page.drag(at(await control('c4')), at(await list('review')));
  await page.settle(300);
  await page.drag(at(await card('c5'), 0.4, 0.2), at(await list('ideas')), { pointerType: 'pen' });
  await page.settle(300);
  assert.deepEqual(await calls(), [{ item: 'c4', to: 'review' }, { item: 'c5', to: 'ideas' }]);
  assert.equal(await columnOf('c4'), 'review');
  assert.equal(await columnOf('c5'), 'ideas');
});

test('a click without moving still picks the item; the click that follows a drag does not', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  const c2 = await card('c2');
  await page.mouse('move', at(c2, 0.4, 0.2));
  await page.mouse('down', at(c2, 0.4, 0.2));
  await page.mouse('move', { x: c2.left + c2.width * 0.4 + 3, y: c2.top + c2.height * 0.2 + 2 });
  await page.mouse('up', { x: c2.left + c2.width * 0.4 + 3, y: c2.top + c2.height * 0.2 + 2 });
  await page.settle(150);
  assert.equal(await page.eval(`window.__state().picked`), 'c2', 'a press that moved less than the threshold is a click');
  await page.eval(`window.__run('pick', { id: '' })`);
  // A drag that ends on the item's own list: the click after it reaches nothing.
  await page.drag(at(c2, 0.4, 0.2), at(c2, 0.4, 0.9));
  await page.settle(300);
  assert.equal(await page.eval(`window.__state().picked`), '');
  assert.deepEqual(await calls(), []);
  assert.equal(await page.eval(`document.getSelection().toString()`), '', 'no text was selected');
});

test('a press on a button inside an item does not drag', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  const flag = await page.box(`window.__card('c1').querySelector('[data-oad-control="org.openappdefinition.core:button"]')`);
  await page.drag(at(flag), at(await list('review')), { hold: true });
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 0);
  assert.equal(await count('[data-oad-target]'), 0);
  await page.mouse('up', at(await list('review')));
  await page.settle();
  assert.deepEqual(await calls(), []);
});

test('Escape, letting go outside, on the item\'s own list or on a list it may not go to: no call back, and the item is back', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const from = at(await card('c1'), 0.3, 0.2);
  // Escape.
  await page.drag(from, at(await list('review')), { hold: true });
  await page.key('Escape');
  await page.mouse('up', at(await list('review')));
  await backHome('c1', 'ideas');
  // Outside every list: the page's title.
  await page.drag(from, at(await page.box(`window.__q('.oad-view-title, h1')`)));
  await backHome('c1', 'ideas');
  // Its own list.
  await page.drag(from, at(await list('ideas'), 0.5, 0.9));
  await backHome('c1', 'ideas');
  // A list it may not go to is not marked, and letting go there does nothing.
  await page.drag(from, at(await list('shipped'), 0.5, 0.1), { hold: true });
  await page.settle();
  assert.equal(await count('[data-oad-target]'), 0, 'Shipped is not marked for an idea');
  await page.mouse('up', at(await list('shipped'), 0.5, 0.1));
  await backHome('c1', 'ideas');
  assert.deepEqual(await calls(), []);
});

test('a canceled pointer and the window losing the focus put the item back', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.drag(at(await card('c4'), 0.3, 0.2), at(await list('review')), { hold: true });
  await page.eval(`window.dispatchEvent(new Event('blur')), true`);
  await page.mouse('up', at(await list('review')));
  await backHome('c4', 'doing');
  await page.drag(at(await card('c4'), 0.3, 0.2), at(await list('review')), { hold: true });
  await page.eval(`window.__q('.oad-root').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true, composed: true })), true`);
  await page.mouse('up', at(await list('review')));
  await backHome('c4', 'doing');
  assert.deepEqual(await calls(), []);
});

test('touch: a drag from the Move control moves the item; a swipe on the card scrolls the page and does not drag', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({}, { width: 390, height: 700, touch: true });
  assert.equal(await page.eval(`getComputedStyle(window.__card('c1').querySelector('.oad-move-control')).opacity`), '1', 'without hover the control always shows');
  assert.equal(await page.eval(`getComputedStyle(window.__card('c1').querySelector('.oad-move-control')).touchAction`), 'none');
  assert.equal(await page.eval(`getComputedStyle(window.__card('c1')).touchAction`), 'auto', 'the card itself scrolls');
  const c2 = await card('c2');
  const before = await page.eval<number>('document.scrollingElement.scrollTop');
  await page.swipe(at(c2, 0.4, 0.6), { x: c2.left + c2.width * 0.4, y: c2.top + c2.height * 0.6 - 220 });
  await page.settle(400);
  assert.ok((await page.eval<number>('document.scrollingElement.scrollTop')) > before + 50, 'the page scrolled');
  assert.equal(await count('.oad-move-lift'), 0);
  assert.deepEqual(await calls(), []);
  await page.eval('document.scrollingElement.scrollTop = 0');
  await page.settle();
  const grip = at(await control('c1'));
  const to = at(await list('doing'), 0.5, 0.4);
  await page.touch('start', grip);
  for (let i = 1; i <= 12; i++) {
    await page.touch('move', { x: grip.x + ((to.x - grip.x) * i) / 12, y: grip.y + ((to.y - grip.y) * i) / 12 });
    await sleep(16);
  }
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'dragging by touch');
  await page.touch('end', to);
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', to: 'doing' }]);
});

test('a tap on the Move control opens its menu', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({}, { width: 390, height: 700, touch: true });
  await page.tap(at(await control('c2')));
  await page.until('the menu', () => menuOpen());
  await page.settle();
  assert.deepEqual(await entries(), ['Move to Doing', 'Move to Review']);
  assert.equal(await focusedEntry(), 'Move to Doing');
});

test('near the edge of a list that scrolls in its own box, and near the edge of the page, the drag scrolls them', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({ scrollBox: 'shipped' }, { height: 700 });
  const ul = `window.__list('shipped').querySelector('.oad-c-list-items')`;
  await page.eval(`${ul}.scrollIntoView({ block: 'end' }), true`);
  await page.settle();
  const box = await page.box(ul);
  assert.equal(await page.eval(`${ul}.scrollTop`), 0);
  // The list's own first card, held at the bottom of the list.
  await page.drag(at(await card('s1'), 0.3, 0.2), { x: box.left + box.width / 2, y: box.bottom - 6 }, { hold: true });
  await sleep(500);
  assert.ok((await page.eval<number>(`${ul}.scrollTop`)) > 40, 'the list scrolled');
  // Then at the top of the window, beside the list: the page scrolls back up.
  const top = await page.eval<number>('document.scrollingElement.scrollTop');
  assert.ok(top > 100);
  await page.mouse('move', { x: box.left - 40, y: 4 });
  await sleep(500);
  assert.ok((await page.eval<number>('document.scrollingElement.scrollTop')) < top - 40, 'the page scrolled');
  await page.key('Escape');
  await page.mouse('up', { x: box.left - 40, y: 4 });
  await page.settle(250);
  assert.deepEqual(await calls(), []);
});

test('the menu by pointer: it names the other places in the order of the page, and choosing one moves the item, gives its control the focus where it went, and says so', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.mouse('move', at(await card('c1')));
  await page.settle(150);
  await page.mouse('move', at(await control('c1')));
  await page.mouse('down', at(await control('c1')));
  await page.mouse('up', at(await control('c1')));
  await page.settle();
  assert.deepEqual(await entries(), ['Move to Doing', 'Move to Review']);
  assert.equal(await page.eval(`window.__card('c1').querySelector('.oad-move-control').getAttribute('aria-expanded')`), 'true');
  assert.equal(await page.eval(`window.__card('c1').querySelector('.oad-move-control').getAttribute('aria-label')`), 'Move Write the release notes');
  await page.mouse('move', at(await page.box(`window.__qa('.oad-move-entry')[1]`)));
  await page.mouse('down', at(await page.box(`window.__qa('.oad-move-entry')[1]`)));
  await page.mouse('up', at(await page.box(`window.__qa('.oad-move-entry')[1]`)));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', to: 'review' }]);
  assert.equal(await menuOpen(), 0);
  assert.equal(await count('.oad-move-on-way'), 1, 'on its way');
  await page.eval('window.__answer(0, { ok: true, apply: "before" })');
  await page.settle(120);
  assert.equal(await inList('c1', 'review'), true);
  assert.equal(await activeIs(`window.__card('c1').querySelector('.oad-move-control')`), true, 'the focus is on its control in Review');
  assert.equal(await page.eval('window.__said()'), 'Moved to Review.');
  assert.equal(await page.eval(`window.__q('.oad-move-live').getAttribute('aria-live')`), 'polite');
});

test('the menu by keys alone: Enter, Space and the arrows open it, the arrows, Home and End move in it, Escape and Tab close it, one menu at a time', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const focusControl = (id: string): Promise<unknown> => page.eval(`window.__card(${JSON.stringify(id)}).querySelector('.oad-move-control').focus(), true`);
  const ctl = (id: string): string => `window.__card(${JSON.stringify(id)}).querySelector('.oad-move-control')`;
  await focusControl('c4');
  await page.settle(200);
  assert.equal(await page.eval(`getComputedStyle(${ctl('c4')}).opacity`), '1', 'shows while the item holds the focus');
  await page.key('Enter');
  await page.settle();
  assert.deepEqual(await entries(), ['Move to Ideas', 'Move to Review', 'Move to Shipped']);
  assert.equal(await focusedEntry(), 'Move to Ideas');
  await page.key('ArrowDown');
  assert.equal(await focusedEntry(), 'Move to Review');
  await page.key('ArrowDown');
  await page.key('ArrowDown');
  assert.equal(await focusedEntry(), 'Move to Ideas', 'the down arrow wraps');
  await page.key('ArrowUp');
  assert.equal(await focusedEntry(), 'Move to Shipped', 'the up arrow wraps');
  await page.key('Home');
  assert.equal(await focusedEntry(), 'Move to Ideas');
  await page.key('End');
  assert.equal(await focusedEntry(), 'Move to Shipped');
  await page.key('Escape');
  await page.settle();
  assert.equal(await menuOpen(), 0);
  assert.equal(await activeIs(ctl('c4')), true, 'Escape gives the focus back to the control');
  assert.equal(await page.eval(`${ctl('c4')}.getAttribute('aria-expanded')`), 'false');
  await page.key(' ');
  await page.settle();
  assert.equal(await focusedEntry(), 'Move to Ideas', 'Space opens it');
  await page.key('Tab');
  await page.settle();
  assert.equal(await menuOpen(), 0, 'Tab closes it');
  assert.equal(await activeIs(`window.__card('c5')`), true, 'and the focus moves on from the control, to the next item');
  await focusControl('c4');
  await page.key('ArrowDown');
  await page.settle();
  assert.equal(await focusedEntry(), 'Move to Ideas', 'the down arrow opens it at its first entry');
  await page.key('Escape');
  await page.key('ArrowUp');
  await page.settle();
  assert.equal(await focusedEntry(), 'Move to Shipped', 'the up arrow opens it at its last entry');
  // Another control's menu closes this one.
  await focusControl('c5');
  await page.key('Enter');
  await page.settle();
  assert.equal(await menuOpen(), 1);
  assert.equal(await page.eval(`${ctl('c4')}.getAttribute('aria-expanded')`), 'false');
  // A press outside closes it.
  await page.mouse('move', { x: 5, y: 5 });
  await page.mouse('down', { x: 5, y: 5 });
  await page.mouse('up', { x: 5, y: 5 });
  await page.settle();
  assert.equal(await menuOpen(), 0);
  // Enter on an entry moves the item.
  await focusControl('c5');
  await page.key('Enter');
  await page.key('ArrowDown');
  await page.key('Enter');
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c5', to: 'review' }]);
  assert.equal(await activeIs(ctl('c5')), true, 'while on its way the focus stays on its control');
  await page.eval('window.__answer(0, { ok: false, apply: "none" })');
  await page.settle(250);
  assert.equal(await inList('c5', 'doing'), true);
  assert.equal(await activeIs(ctl('c5')), true);
  // The refusal is the caller's to show and say, as for any refused act: the moves add no words of their own.
  assert.equal(await page.eval('window.__said()'), '');
});

test('the menu is placed where it fits: below its control, above it at the bottom of the page, and inside a short window it takes the room there is and scrolls', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({}, { height: 700 });
  await page.eval(`window.__card('c1').querySelector('.oad-move-control').click(), true`);
  await page.settle();
  let c = await control('c1');
  let m = await page.box(`window.__q('.oad-move-menu')`);
  assert.ok(m.top >= c.bottom && m.top - c.bottom <= 8, 'below its control');
  assert.ok(Math.abs(m.right - c.right) <= 1, 'at its trailing edge');
  await page.key('Escape');
  // The last card, at the bottom of the page.
  await page.eval(`document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight, true`);
  await page.settle();
  await page.eval(`window.__card('s14').querySelector('.oad-move-control').click(), true`);
  await page.settle();
  c = await control('s14');
  m = await page.box(`window.__q('.oad-move-menu')`);
  const vh = await page.eval<number>('innerHeight');
  if (vh - c.bottom < m.height + 12) assert.ok(m.bottom <= c.top, 'above its control when there is no room below');
  assert.ok(m.top >= 0 && m.bottom <= vh, 'inside the window');
  await page.key('Escape');
  // A window too short for either side.
  await page.size(1280, 150);
  await page.eval(`window.__card('c4').scrollIntoView({ block: 'center' }), true`);
  await page.settle();
  await page.eval(`window.__card('c4').querySelector('.oad-move-control').click(), true`);
  await page.settle();
  m = await page.box(`window.__q('.oad-move-menu')`);
  assert.ok(m.top >= 0 && m.bottom <= 150, `inside the window: ${m.top} to ${m.bottom}`);
  assert.ok(await page.eval<boolean>(`(() => { const m = window.__q('.oad-move-menu'); return m.scrollHeight > m.clientHeight; })()`), 'it scrolls inside');
  assert.equal(await reachable(0), true, 'not cut, not covered');
  await page.key('End');
  assert.equal(await focusedEntry(), 'Move to Shipped');
});

test('the menu of an item at the bottom of a list that scrolls in its own box reaches past that box, and nothing cuts or covers it', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({ scrollBox: 'shipped' });
  const ul = `window.__list('shipped').querySelector('.oad-c-list-items')`;
  await page.eval(`document.scrollingElement.scrollTop += ${ul}.getBoundingClientRect().bottom - 420, true`);
  // The card's first line shows just above the bottom of the list's box.
  await page.eval(`${ul}.scrollTop += window.__card('s8').getBoundingClientRect().top - (${ul}.getBoundingClientRect().bottom - 40), true`);
  await page.settle();
  const box = await page.box(ul);
  await page.eval(`window.__card('s8').querySelector('.oad-move-control').click(), true`);
  await page.settle();
  const m = await page.box(`window.__q('.oad-move-menu')`);
  assert.ok(m.bottom > box.bottom + 20, `the menu reaches past the list's box: ${m.bottom} against ${box.bottom}`);
  for (const i of [0, 1, 2]) assert.equal(await reachable(i), true, `entry ${i + 1}`);
});

test('right to left, the menu opens at the control\'s left edge and the control sits at the start of the line', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.eval(`window.__q('.oad-root').setAttribute('dir', 'rtl'), true`);
  await page.settle();
  const item = await card('c1');
  const c = await control('c1');
  assert.ok(c.left - item.left < 12, 'the control is at the left, the trailing end');
  await page.eval(`window.__card('c1').querySelector('.oad-move-control').click(), true`);
  await page.settle();
  const m = await page.box(`window.__q('.oad-move-menu')`);
  assert.ok(Math.abs(m.left - c.left) <= 1, 'the menu lines up with the control\'s left edge');
});

for (const answer of ['done', 'refused'] as const) {
  for (const tree of ['before', 'after'] as const) {
    test(`${answer}, with the tree arriving ${tree} the answer: the item never jumps back first, is never seen twice and never gone longer than a frame`, { skip: SKIP, timeout: 60_000 }, async () => {
      await open();
      const title = 'Fix the slow first load';
      await page.drag(at(await card('c4'), 0.3, 0.2), at(await list('review')));
      await page.eval(`window.__watch(${JSON.stringify(title)})`);
      await page.settle(250);
      assert.deepEqual(await calls(), [{ item: 'c4', to: 'review' }]);
      if (answer === 'done') {
        if (tree === 'before') await page.eval('window.__answer(0, { ok: true, apply: "before" })');
        else {
          // The answer first, the tree a while later: the item stays where it was let go meanwhile.
          const answered = page.eval('window.__answer(0, { ok: true, apply: "after", delayMs: 400 })');
          await sleep(200);
          assert.equal(await count('.oad-move-on-way'), 1, 'still shown where it went');
          assert.equal(await count('[data-oad-away]'), 1, 'still hidden where it was');
          await answered;
        }
        await page.settle(250);
        assert.equal(await columnOf('c4'), 'review');
        await backHome('c4', 'review');
      } else {
        // A refusal, with the board drawn again before or after it.
        if (tree === 'before') await page.eval(`window.__run('redraw', {})`);
        await page.eval('window.__answer(0, { ok: false, apply: "none" })');
        if (tree === 'after') await page.eval(`window.__run('redraw', {})`);
        await page.settle(250);
        assert.equal(await columnOf('c4'), 'doing');
        await backHome('c4', 'doing');
      }
      const seen = await page.eval<{ frames: number; twice: number; longestGone: number; where: string[] }>('window.__watched()');
      assert.ok(seen.frames > 10, `watched ${seen.frames} frames`);
      assert.equal(seen.twice, 0, `never seen twice (${seen.where.join(', ')})`);
      assert.ok(seen.longestGone <= 1, `never gone longer than a frame: ${seen.longestGone}`);
      if (answer === 'done') assert.ok(!seen.where.includes('Doing'), `never back in Doing: ${seen.where.join(', ')}`);
      assert.deepEqual(await calls(), [{ item: 'c4', to: 'review' }], 'called back once');
    });
  }
}

test('while on its way an item cannot be picked up again; other items can', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.drag(at(await card('c4'), 0.3, 0.2), at(await list('review')));
  await page.settle();
  await page.drag(at(await page.box(`window.__q('.oad-move-on-way')`), 0.3, 0.3), at(await list('ideas')));
  await page.settle();
  await page.drag(at(await card('c5'), 0.3, 0.2), at(await list('ideas')));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c4', to: 'review' }, { item: 'c5', to: 'ideas' }]);
});

test('a redraw during a drag that keeps the item goes on; one that takes the item away ends the drag quietly; one that takes the place under the pointer away unmarks it', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  await page.drag(at(await card('c4'), 0.3, 0.2), at(await list('review')), { hold: true });
  await page.eval(`window.__run('redraw', {})`);
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'still dragging');
  assert.equal(await count('[data-oad-lifted]'), 1);
  assert.equal(await count('[data-oad-target]'), 1);
  await page.mouse('up', at(await list('review')));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c4', to: 'review' }]);
  await page.eval('window.__answer(0, { ok: false, apply: "none" })');
  await page.settle(250);

  await page.drag(at(await card('c5'), 0.3, 0.2), at(await list('review')), { hold: true });
  await page.eval(`window.__run('removeCard', { id: 'c5' })`);
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 0, 'the drag ended');
  assert.equal(await count('[data-oad-target], [data-oad-lifted]'), 0);
  await page.mouse('up', at(await list('review')));
  await page.settle();
  assert.equal(await calls().then((c) => c.length), 1, 'no call back');

  // Shipped is the last list: nothing takes its place under the pointer when it goes.
  const shipped = at(await list('shipped'), 0.5, 0.1);
  await page.drag(at(await card('c4'), 0.3, 0.2), shipped, { hold: true });
  await page.settle();
  assert.equal(await count('[data-oad-target]'), 1);
  await page.eval(`window.__run('removeColumn', { id: 'shipped' })`);
  await page.settle();
  assert.equal(await count('[data-oad-target]'), 0, 'a place that is gone is not marked');
  assert.equal(await count('.oad-move-lift'), 1, 'the drag goes on');
  await page.mouse('up', shipped);
  await backHome('c4', 'doing');
  assert.equal(await calls().then((c) => c.length), 1, 'no call back');
});

test('a menu whose item is drawn again stays open; a menu whose item is gone closes', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.eval(`window.__card('c1').querySelector('.oad-move-control').focus(), true`);
  await page.key('Enter');
  await page.key('ArrowDown');
  await page.eval(`window.__run('flag', { id: 'c1' })`);
  await page.settle();
  assert.equal(await menuOpen(), 1, 'still open');
  assert.equal(await focusedEntry(), 'Move to Review', 'the focus stays on its entry');
  await page.eval(`window.__run('removeCard', { id: 'c1' })`);
  await page.settle();
  assert.equal(await menuOpen(), 0, 'closed with its item');
});

test('with less motion asked for, an item put back returns at once; otherwise it glides back', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.drag(at(await card('c1'), 0.3, 0.2), at(await list('review')), { hold: true });
  await page.key('Escape');
  assert.equal(await count('.oad-move-lift'), 1, 'gliding back');
  assert.equal(await count('[data-oad-gliding]'), 1);
  await backHome('c1', 'ideas');
  await page.mouse('up', at(await list('review')));
  await open({}, { reduced: true });
  await page.drag(at(await card('c1'), 0.3, 0.2), at(await list('review')), { hold: true });
  await page.key('Escape');
  assert.equal(await count('.oad-move-lift'), 0, 'back at once');
  assert.equal(await count('[data-oad-gliding], [data-oad-lifted]'), 0);
  await page.mouse('up', at(await list('review')));
  await page.drag(at(await card('c1'), 0.3, 0.2), at(await list('review')));
  assert.equal(await count('.oad-move-lift'), 0, 'lands at once');
  assert.equal(await count('.oad-move-on-way'), 1);
});

test('a page with no movable item has none of the marks', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({ columns: [] });
  assert.equal(await count('[data-oad-movable], [data-oad-place], .oad-move-control, .oad-move-live'), 0);
});

test('inside a sandboxed frame: a drag, a drag whose pointer leaves the frame while pressed, the frame\'s region scrolling at its edge, and the menu', { skip: SKIP, timeout: 90_000 }, async () => {
  await open({}, { frame: 420 });
  assert.equal(await page.top('document.querySelector("iframe").getAttribute("sandbox")'), 'allow-scripts');
  assert.equal(await page.eval('window.origin'), 'null', 'the frame has an origin of its own');
  // A drag to a list in view.
  await page.drag(at(await card('c1'), 0.3, 0.2), at(await list('doing'), 0.5, 0.3));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', to: 'doing' }]);
  await page.eval('window.__answer(0, { ok: true, apply: "before" })');
  await page.settle(250);
  // Out of the frame and back while pressed.
  const from = at(await card('c2'), 0.3, 0.2);
  await page.mouse('move', from);
  await page.mouse('down', from);
  for (const p of [{ x: from.x + 10, y: from.y }, { x: from.x + 20, y: -40 }, { x: from.x + 60, y: -60 }, at(await list('doing'), 0.5, 0.3)]) {
    await page.mouse('move', p);
    await sleep(30);
  }
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'still dragging after the pointer came back');
  await page.mouse('up', at(await list('doing'), 0.5, 0.3));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', to: 'doing' }, { item: 'c2', to: 'doing' }]);
  await page.eval('window.__answer(1, { ok: false, apply: "none" })');
  await page.settle(250);
  // Held below the frame: the app's region scrolls.
  const region = 'document.getElementById("stage")';
  const top = await page.eval<number>(`${region}.scrollTop`);
  await page.drag(at(await card('c2'), 0.3, 0.2), { x: 300, y: 380 }, { hold: true });
  await page.mouse('move', { x: 300, y: 440 });
  await sleep(500);
  assert.ok((await page.eval<number>(`${region}.scrollTop`)) > top + 40, 'the region scrolled');
  await page.key('Escape');
  await page.mouse('up', { x: 300, y: 440 });
  await page.settle(250);
  // The menu, inside the frame's window and the region that contains what the app draws.
  await page.eval(`${region}.scrollTop = 0, true`);
  await page.eval(`window.__card('c3').scrollIntoView({ block: 'end' }), true`);
  await page.settle();
  await page.eval(`window.__card('c3').querySelector('.oad-move-control').click(), true`);
  await page.settle();
  const m = await page.box(`window.__q('.oad-move-menu')`);
  assert.ok(m.top >= 0 && m.bottom <= 420, `inside the frame: ${m.top} to ${m.bottom}`);
  assert.equal(await reachable(0), true);
  assert.equal(await reachable(1), true);
  await page.key('ArrowDown');
  await page.key('Enter');
  await page.settle();
  assert.deepEqual((await calls())[2], { item: 'c3', to: 'review' });
});
