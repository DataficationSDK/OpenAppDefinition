/**
 * Putting an item at a position in a real browser: lists that take an item
 * at a position (`reorder`), on the board of `move-page.ts` drawn by the real
 * shell and painter from a real definition, with pointer, touch and key
 * input sent through the browser's own input pipeline. The position is
 * counted from 0 among the items of the list the item lands in, without the
 * item. Runs only when OAD_CHROME holds the path of a Chrome binary.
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

/** The board, every list taking a position, moves held until the test answers them; Ideas may not go straight to Shipped. */
function board(over: Partial<PageConfig> = {}): PageConfig {
  return { definition: BOARD, mode: 'light', columns: BOARD_COLUMNS, cards: 'cards', idField: 'id', columnField: 'column', action: 'moveCard', actionId: 'id', actionTo: 'column', placeAction: 'placeCard', placeIndex: 'index', answer: 'hold', forbid: [['ideas', 'shipped']], reorder: ['ideas', 'doing', 'review', 'shipped'], ...over };
}

async function open(over: Partial<PageConfig> = {}, options: { width?: number; height?: number; touch?: boolean; frame?: number; reduced?: boolean } = {}): Promise<void> {
  await page.size(options.width ?? 1280, options.height ?? 900, { touch: options.touch === true });
  await page.media([{ name: 'prefers-reduced-motion', value: options.reduced === true ? 'reduce' : 'no-preference' }]);
  await page.open(board(over), options.frame === undefined ? {} : { frame: options.frame });
  await page.settle();
}

type Call = { item: string; from: string; to: string; index?: number };
const card = (id: string): Promise<Box> => page.box(`window.__card(${JSON.stringify(id)})`);
const list = (column: string): Promise<Box> => page.box(`window.__list(${JSON.stringify(column)})`);
const items = (column: string): Promise<Box> => page.box(`window.__list(${JSON.stringify(column)}).querySelector('.oad-c-list-items')`);
const ctl = (id: string): string => `window.__card(${JSON.stringify(id)}).querySelector(':scope > .oad-move-control')`;
const ids = (column: string): Promise<string[]> => page.eval<string[]>(`window.__ids(${JSON.stringify(column)})`);
const order = (column: string): Promise<string[]> => page.eval<string[]>(`window.__state().cards.filter((c) => c.column === ${JSON.stringify(column)}).map((c) => c.id)`);
const calls = (): Promise<Call[]> => page.eval<Call[]>(`window.__calls.map((c) => { const o = { item: c.item, from: c.from, to: c.to }; if ('index' in c) o.index = c.index; return o; })`);
const count = (selector: string): Promise<number> => page.eval<number>(`window.__qa(${JSON.stringify(selector)}).length`);
const line = (): Promise<Box | null> => page.eval<Box | null>(`window.__box(window.__q('.oad-move-line:not([hidden])'))`);
const activeIs = (expr: string): Promise<boolean> => page.eval<boolean>(`window.__active() === (${expr})`);
const menuOpen = (): Promise<number> => count('.oad-move-menu');
const entries = (): Promise<string[]> => page.eval<string[]>(`window.__qa('.oad-move-menu .oad-move-entry').map((e) => e.textContent)`);
const said = (words: string): Promise<boolean> => page.until(`the words ${words}`, async () => (await page.eval<string>('window.__said()')) === words);
const tops = async (column: string): Promise<number[]> => Promise.all((await ids(column)).map(async (id) => (await card(id)).top));

/** A point over the gap before the card at `gap` in a list, or after its last card. */
async function gapPoint(column: string, gap: number): Promise<Point> {
  const all = await ids(column);
  const last = all[all.length - 1];
  if (last === undefined) return at(await list(column));
  const before = all[gap];
  return before === undefined ? at(await card(last), 0.5, 0.9) : at(await card(before), 0.5, 0.15);
}

/** The middle of the line drawn over the gap before the card at `gap`, or after the last card. */
async function gapLine(column: string, gap: number): Promise<number> {
  const all = await ids(column);
  if (gap >= all.length) return (await card(all[all.length - 1] as string)).bottom;
  const next = await card(all[gap] as string);
  return gap === 0 ? next.top : ((await card(all[gap - 1] as string)).bottom + next.top) / 2;
}

/** Held over a point, by the mouse, from the middle of a card's title line. */
async function hold(id: string, to: Point): Promise<void> {
  await page.drag(at(await card(id), 0.3, 0.2), to, { hold: true });
  await page.settle();
}

/** The item is back where it was, whole, with nothing of the moves left over. */
async function backHome(id: string, column: string): Promise<void> {
  await page.settle(260);
  assert.equal((await ids(column)).includes(id), true, `${id} is in ${column}`);
  assert.equal(await count('.oad-move-lift, .oad-move-on-way, .oad-move-line'), 0, 'no copy and no line is left');
  assert.equal(await count('[data-oad-lifted], [data-oad-away], [data-oad-gliding], [data-oad-target], [data-oad-moving]'), 0, 'no mark is left');
  assert.equal(await page.eval(`getComputedStyle(window.__card(${JSON.stringify(id)})).opacity`), '1');
}

test('a drag inside one list to an earlier and to a later position calls back once each, with the position counted without the moved item', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  assert.deepEqual(await ids('ideas'), ['c1', 'c2', 'c3']);
  // The last card to the top.
  await page.drag(at(await card('c3'), 0.3, 0.1), await gapPoint('ideas', 0));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c3', from: 'ideas', to: 'ideas', index: 0 }]);
  await page.eval('window.__answer(0, { ok: true, apply: "before" })');
  await backHome('c3', 'ideas');
  assert.deepEqual(await ids('ideas'), ['c3', 'c1', 'c2']);
  assert.deepEqual(await order('ideas'), ['c3', 'c1', 'c2']);
  // The first card between the second and the third: the second gap after it, the first position after it without it.
  await page.drag(at(await card('c3'), 0.3, 0.1), await gapPoint('ideas', 2));
  await page.settle();
  assert.deepEqual((await calls())[1], { item: 'c3', from: 'ideas', to: 'ideas', index: 1 });
  await page.eval('window.__answer(1, { ok: true, apply: "before" })');
  await backHome('c3', 'ideas');
  assert.deepEqual(await ids('ideas'), ['c1', 'c3', 'c2']);
  // To the end.
  await page.drag(at(await card('c1'), 0.3, 0.2), await gapPoint('ideas', 3));
  await page.settle();
  assert.deepEqual((await calls())[2], { item: 'c1', from: 'ideas', to: 'ideas', index: 2 });
  await page.eval('window.__answer(2, { ok: true, apply: "before" })');
  await backHome('c1', 'ideas');
  assert.deepEqual(await ids('ideas'), ['c3', 'c2', 'c1']);
  assert.equal((await calls()).length, 3, 'called back once for each drag');
});

test('a drag to another list that takes a position: at the top, in the middle, at the end, and onto an empty list', { skip: SKIP, timeout: 90_000 }, async () => {
  await open({ answer: 'auto' });
  // The lists fall to two rows at this width: the second row is moved to while it is in view.
  await page.drag(at(await card('c2'), 0.3, 0.2), at(await list('review')));
  await page.settle(300);
  await page.drag(at(await card('s1'), 0.3, 0.2), await gapPoint('ideas', 2));
  await page.settle(300);
  await page.drag(at(await card('c4'), 0.3, 0.2), await gapPoint('ideas', 0));
  await page.settle(300);
  await page.drag(at(await card('c5'), 0.3, 0.2), await gapPoint('ideas', 2));
  await page.settle(300);
  assert.deepEqual(await calls(), [
    { item: 'c2', from: 'ideas', to: 'review', index: 0 },
    { item: 's1', from: 'shipped', to: 'ideas', index: 2 },
    { item: 'c4', from: 'doing', to: 'ideas', index: 0 },
    { item: 'c5', from: 'doing', to: 'ideas', index: 2 },
  ]);
  assert.deepEqual(await ids('ideas'), ['c4', 'c1', 'c5', 'c3', 's1']);
  assert.deepEqual(await ids('review'), ['c2']);
  assert.deepEqual(await ids('doing'), []);
  assert.equal(await count('.oad-move-lift, .oad-move-on-way, [data-oad-away], [data-oad-moving]'), 0);
});

test('letting go right before or right after where the item stands moves nothing and calls nothing, and no line shows there', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const c2 = await card('c2');
  for (const [what, to] of [['the gap before it', at(c2, 0.5, 0.15)], ['its own lower half', at(c2, 0.5, 0.85)], ['the gap after it', await gapPoint('ideas', 2)]] as const) {
    await page.drag(at(c2, 0.3, 0.2), { x: to.x + 1, y: to.y }, { hold: true });
    await page.settle();
    assert.equal(await count('.oad-move-lift'), 1, `held over ${what}`);
    assert.equal(await line(), null, `no line over ${what}`);
    await page.mouse('up', { x: to.x + 1, y: to.y });
    await backHome('c2', 'ideas');
  }
  assert.deepEqual(await calls(), []);
  assert.deepEqual(await ids('ideas'), ['c1', 'c2', 'c3']);
});

test('a list that holds items that cannot move: positions count them, and they have no Move control', { skip: SKIP, timeout: 90_000 }, async () => {
  await open({ fixed: ['c2'], answer: 'auto' });
  assert.equal(await page.eval(`${ctl('c2')} === null`), true);
  assert.equal(await page.eval(`window.__card('c2').hasAttribute('data-oad-movable')`), false);
  // Before the card held in place: one card before it.
  await page.drag(at(await card('c3'), 0.3, 0.1), await gapPoint('ideas', 1));
  await page.settle(300);
  assert.deepEqual(await ids('ideas'), ['c1', 'c3', 'c2']);
  // From another list, after it: three cards before the gap.
  await page.drag(at(await card('c4'), 0.3, 0.2), await gapPoint('ideas', 3));
  await page.settle(300);
  assert.deepEqual(await calls(), [
    { item: 'c3', from: 'ideas', to: 'ideas', index: 1 },
    { item: 'c4', from: 'doing', to: 'ideas', index: 3 },
  ]);
  assert.deepEqual(await ids('ideas'), ['c1', 'c3', 'c2', 'c4']);
  // The menu counts it too: the card right after it may move up, past it.
  await page.eval(`${ctl('c4')}.focus(), true`);
  await page.key('Enter');
  await page.until('the menu', () => menuOpen());
  assert.deepEqual((await entries()).slice(0, 2), ['Move up', 'Move to top']);
  await page.key('Escape');
});

test('the line: across the list in the accent color at each gap, over items that do not shift, gone after the drag, and in place right to left', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const ul = await items('ideas');
  const before = await tops('ideas');
  const accent = await page.eval<string>(`getComputedStyle(window.__q('.oad-root')).getPropertyValue('--oad-ui-accent')`);
  const accentColor = await page.eval<string>(`(() => { const d = document.createElement('div'); d.style.color = ${JSON.stringify(accent)}; window.__q('.oad-root').append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);
  // From another list: the list is marked, and the line shows too.
  await hold('c4', await gapPoint('ideas', 0));
  assert.equal(await page.eval(`window.__q('[data-oad-target]') === window.__list('ideas').closest('[data-oad-control="org.openappdefinition.core:group"]')`), true, 'another list keeps its outline');
  for (const gap of [0, 1, 2, 3]) {
    await page.mouse('move', await gapPoint('ideas', gap));
    await page.settle();
    const l = await line();
    assert.ok(l !== null, `a line at gap ${gap}`);
    assert.ok(Math.abs((l.top + l.bottom) / 2 - (await gapLine('ideas', gap))) <= 1, `gap ${gap}: the line at ${(l.top + l.bottom) / 2}, the gap at ${await gapLine('ideas', gap)}`);
    assert.equal(l.height, 2);
    assert.ok(Math.abs(l.left - ul.left) <= 1 && Math.abs(l.right - ul.right) <= 1, `across the list: ${l.left} to ${l.right} for ${ul.left} to ${ul.right}`);
    assert.deepEqual(await tops('ideas'), before, 'the items do not shift');
  }
  assert.equal(await page.eval(`getComputedStyle(window.__q('.oad-move-line')).backgroundColor`), accentColor, 'in the accent color');
  await page.key('Escape');
  await page.mouse('up', await gapPoint('ideas', 3));
  await backHome('c4', 'doing');
  // In its own list: the line, and no outline.
  await hold('c1', await gapPoint('ideas', 3));
  assert.ok((await line()) !== null);
  assert.equal(await count('[data-oad-target]'), 0, 'its own list is not outlined');
  assert.deepEqual(await tops('ideas'), before);
  await page.key('Escape');
  await page.mouse('up', await gapPoint('ideas', 3));
  await backHome('c1', 'ideas');
  // Over a list that takes no position, and over nothing, there is no line.
  await open({ reorder: ['ideas'] });
  await hold('c1', at(await list('doing'), 0.5, 0.3));
  assert.equal(await count('[data-oad-target]'), 1);
  assert.equal(await line(), null, 'no line over a list that takes no position');
  await page.mouse('move', at(await page.box(`window.__q('.oad-view-title, h1')`)));
  await page.settle();
  assert.equal(await line(), null, 'no line over nothing');
  await page.key('Escape');
  await page.mouse('up', { x: 5, y: 5 });
  await backHome('c1', 'ideas');
  // Right to left.
  await open();
  await page.eval(`window.__q('.oad-root').setAttribute('dir', 'rtl'), true`);
  await page.settle();
  const rtl = await items('ideas');
  await hold('c4', await gapPoint('ideas', 1));
  const l = await line();
  assert.ok(l !== null);
  assert.ok(Math.abs(l.left - rtl.left) <= 1 && Math.abs(l.right - rtl.right) <= 1, `right to left, across the list: ${l.left} to ${l.right} for ${rtl.left} to ${rtl.right}`);
  assert.ok(Math.abs((l.top + l.bottom) / 2 - (await gapLine('ideas', 1))) <= 1);
  await page.mouse('up', await gapPoint('ideas', 1));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c4', from: 'doing', to: 'ideas', index: 1 }]);
});

test('an empty list that takes a position takes the item at position 0, with the line at its top', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  const box = await list('review');
  await hold('c1', at(box));
  const l = await line();
  assert.ok(l !== null);
  assert.ok(Math.abs(l.top + 1 - box.top) <= 1.5, `at the top of the empty list: ${l.top} for ${box.top}`);
  assert.equal(await count('[data-oad-target]'), 1);
  await page.mouse('up', at(box));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', from: 'ideas', to: 'review', index: 0 }]);
  assert.equal(await page.eval(`window.__list('review').contains(window.__q('.oad-move-on-way'))`), true);
});

test('near the edge of a list that scrolls in its own box, the list scrolls and the line follows the gap under the pointer', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({ scrollBox: 'shipped' }, { height: 700 });
  const ul = `window.__list('shipped').querySelector('.oad-c-list-items')`;
  // The list in the middle of the window, so that only the list scrolls.
  await page.eval(`${ul}.scrollIntoView({ block: 'center' }), true`);
  await page.settle();
  const box = await page.box(ul);
  const p = { x: box.left + box.width / 2, y: box.bottom - 6 };
  const page0 = await page.eval<number>('document.scrollingElement.scrollTop');
  await hold('s1', p);
  await sleep(500);
  assert.equal(await page.eval<number>('document.scrollingElement.scrollTop'), page0, 'the page stays');
  assert.ok((await page.eval<number>(`${ul}.scrollTop`)) > 40, 'the list scrolled');
  const l = await line();
  assert.ok(l !== null, 'the line shows');
  assert.ok(l.top >= box.top - 1 && l.bottom <= box.bottom + 1, `inside what the list shows: ${l.top} to ${l.bottom} in ${box.top} to ${box.bottom}`);
  // The line is on a gap of the list as it is scrolled now.
  const edges = await page.eval<number[]>(`window.__ids('shipped').flatMap((id) => { const r = window.__card(id).getBoundingClientRect(); return [r.top, r.bottom]; })`);
  const mid = (l.top + l.bottom) / 2;
  assert.ok(edges.some((e) => Math.abs(e - mid) <= 1.5) || Math.abs(mid - (box.bottom - 1)) <= 1.5, `on a gap: ${mid}`);
  await page.key('Escape');
  await page.mouse('up', p);
  await page.settle(250);
  assert.deepEqual(await calls(), []);
});

for (const answer of ['done', 'refused'] as const) {
  for (const tree of ['before', 'after'] as const) {
    test(`inside one list, ${answer}, with the tree arriving ${tree} the answer: the item is never seen twice, never back where it was before it is drawn where it went, never gone longer than a frame`, { skip: SKIP, timeout: 60_000 }, async () => {
      await open();
      const title = 'Write the release notes';
      const start = (await card('c1')).top;
      await page.drag(at(await card('c1'), 0.3, 0.2), await gapPoint('ideas', 3));
      await page.eval(`window.__watch(${JSON.stringify(title)})`);
      await page.settle(250);
      assert.deepEqual(await calls(), [{ item: 'c1', from: 'ideas', to: 'ideas', index: 2 }]);
      assert.equal(await page.eval(`window.__list('ideas').querySelector(':scope > .oad-c-list-items > :last-child').classList.contains('oad-move-on-way')`), true, 'the copy on its way stands at the end');
      assert.equal(await count('[data-oad-away]'), 1, 'the item is hidden from sight where it was');
      if (answer === 'done') {
        if (tree === 'before') await page.eval('window.__answer(0, { ok: true, apply: "before" })');
        else {
          const answered = page.eval('window.__answer(0, { ok: true, apply: "after", delayMs: 400 })');
          await sleep(200);
          assert.equal(await count('.oad-move-on-way'), 1, 'still shown where it went');
          assert.equal(await count('[data-oad-away]'), 1, 'still hidden where it was');
          await answered;
        }
        await page.settle(250);
        assert.deepEqual(await ids('ideas'), ['c2', 'c3', 'c1']);
      } else {
        if (tree === 'before') await page.eval(`window.__run('redraw', {})`);
        await page.eval('window.__answer(0, { ok: false, apply: "none" })');
        if (tree === 'after') await page.eval(`window.__run('redraw', {})`);
        await page.settle(250);
        assert.deepEqual(await ids('ideas'), ['c1', 'c2', 'c3']);
      }
      await backHome('c1', 'ideas');
      const end = (await card('c1')).top;
      const seen = await page.eval<{ frames: number; twice: number; longestGone: number; where: string[]; spots: number[] }>('window.__watched()');
      assert.ok(seen.frames > 10, `watched ${seen.frames} frames`);
      assert.equal(seen.twice, 0, `never seen twice (${seen.where.join(', ')})`);
      assert.ok(seen.longestGone <= 1, `never gone longer than a frame: ${seen.longestGone}`);
      if (answer === 'done') assert.ok(seen.spots.every((t) => Math.abs(t - end) <= 1), `only ever where it went, ${end}, never back at ${start}: ${seen.spots.join(', ')}`);
      else assert.ok(Math.abs((seen.spots[seen.spots.length - 1] ?? 0) - start) <= 1, `back where it was: ${seen.spots.join(', ')}`);
      assert.equal((await calls()).length, 1, 'called back once');
    });
  }
}

test('a redraw during a drag inside one list: one that keeps the item goes on, one that takes it away ends the drag, one that changes the order under the pointer moves the line', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const end = await gapPoint('ideas', 3);
  await hold('c1', end);
  await page.eval(`window.__run('redraw', {})`);
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'still dragging');
  assert.ok((await line()) !== null, 'the line still shows');
  await page.mouse('up', end);
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', from: 'ideas', to: 'ideas', index: 2 }]);
  await page.eval('window.__answer(0, { ok: false, apply: "none" })');
  await backHome('c1', 'ideas');

  await hold('c1', end);
  await page.eval(`window.__run('removeCard', { id: 'c1' })`);
  await page.settle();
  assert.equal(await count('.oad-move-lift, .oad-move-line'), 0, 'the drag ended, and its line is gone');
  await page.mouse('up', end);
  await page.settle();
  assert.equal((await calls()).length, 1, 'no call back');

  // The order changes under a pointer held over the gap between the first and the second card.
  await open();
  const p = await gapPoint('ideas', 1);
  await hold('c3', p);
  assert.ok(Math.abs(((await line())?.top ?? 0) + 1 - (await gapLine('ideas', 1))) <= 1);
  await page.eval(`window.__run('placeCard', { id: 'c1', column: 'ideas', index: 2 })`);
  await page.settle();
  assert.deepEqual(await ids('ideas'), ['c2', 'c3', 'c1']);
  // Now the pointer is over the upper half of the tall card, which stands right after the first: the gap before it, right before the item itself, where nothing would move.
  const now = await page.eval<number>(`(() => { const r = window.__card('c3').getBoundingClientRect(); return (r.top + r.bottom) / 2; })()`);
  assert.ok(p.y < now, 'the pointer is over the upper half of the moved item');
  assert.equal(await line(), null, 'no line beside the item');
  await page.mouse('move', await gapPoint('ideas', 0));
  await page.settle();
  assert.ok(Math.abs(((await line())?.top ?? 0) + 1 - (await gapLine('ideas', 0))) <= 1, 'the line follows the new order');
  await page.mouse('up', await gapPoint('ideas', 0));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c3', from: 'ideas', to: 'ideas', index: 0 }]);
});

test('the menu by pointer and by keys: each entry that applies, in order, the focus on the control where the item went, and where it is now said', { skip: SKIP, timeout: 120_000 }, async () => {
  await open({ answer: 'auto' });
  const openBy = async (id: string): Promise<void> => {
    await page.eval(`${ctl(id)}.focus(), true`);
    await page.key('Enter');
    await page.until('the menu', () => menuOpen());
  };
  // At the top, in the middle, at the bottom: only the entries that would move it.
  await openBy('c1');
  assert.deepEqual(await entries(), ['Move down', 'Move to bottom', 'Move to Doing', 'Move to Review']);
  await page.key('Escape');
  await openBy('c2');
  // The middle of three: the top is one place up and the bottom one place down, so only those two are offered.
  assert.deepEqual(await entries(), ['Move up', 'Move down', 'Move to Doing', 'Move to Review']);
  await page.key('Escape');
  await openBy('c3');
  assert.deepEqual(await entries(), ['Move up', 'Move to top', 'Move to Doing', 'Move to Review']);
  await page.key('Escape');
  // By pointer: Move up.
  await page.mouse('move', at(await card('c2')));
  await page.settle(150);
  const c = at(await page.box(ctl('c2')));
  await page.mouse('move', c);
  await page.mouse('down', c);
  await page.mouse('up', c);
  await page.until('the menu', () => menuOpen());
  const up = at(await page.box(`window.__qa('.oad-move-entry')[0]`));
  await page.mouse('move', up);
  await page.mouse('down', up);
  await page.mouse('up', up);
  await page.settle(250);
  assert.deepEqual(await ids('ideas'), ['c2', 'c1', 'c3']);
  assert.equal(await activeIs(ctl('c2')), true, 'the focus is on its control');
  await said('Moved to position 1 of 3.');
  // By keys alone, one entry after another.
  const steps: [string, number, string[], string][] = [
    ['Move to bottom', 1, ['c1', 'c3', 'c2'], 'Moved to position 3 of 3.'],
    ['Move to top', 1, ['c2', 'c1', 'c3'], 'Moved to position 1 of 3.'],
    ['Move down', 0, ['c1', 'c2', 'c3'], 'Moved to position 2 of 3.'],
    ['Move up', 0, ['c2', 'c1', 'c3'], 'Moved to position 1 of 3.'],
  ];
  for (const [word, downs, after, words] of steps) {
    await page.key('Enter');
    await page.until('the menu', () => menuOpen());
    for (let i = 0; i < downs; i++) await page.key('ArrowDown');
    assert.equal(await page.eval(`window.__active().textContent`), word);
    await page.key('Enter');
    await page.settle(250);
    assert.deepEqual(await ids('ideas'), after, word);
    assert.equal(await activeIs(ctl('c2')), true, `after ${word} the focus is on its control`);
    await said(words);
  }
  // To another list that takes a position: the first position there.
  await page.key('Enter');
  await page.until('the menu', () => menuOpen());
  await page.key('End');
  await page.key('ArrowUp');
  assert.equal(await page.eval(`window.__active().textContent`), 'Move to Doing');
  await page.key('Enter');
  await page.settle(250);
  assert.deepEqual(await ids('doing'), ['c2', 'c4', 'c5']);
  assert.equal(await activeIs(ctl('c2')), true, 'the focus is on its control in Doing');
  await said('Moved to Doing.');
  assert.deepEqual((await calls()).map((x) => [x.to, x.index]), [['ideas', 0], ['ideas', 2], ['ideas', 0], ['ideas', 1], ['ideas', 0], ['doing', 0]]);
});

test('Alt with the up or the down arrow on the Move control moves the item one place, without the menu; at an end nothing moves; without positions the menu opens as before', { skip: SKIP, timeout: 90_000 }, async () => {
  await open({ answer: 'auto', reorder: ['ideas'] });
  await page.eval(`${ctl('c1')}.focus(), true`);
  await page.key('ArrowDown', { alt: true });
  await page.settle(250);
  assert.equal(await menuOpen(), 0, 'no menu');
  assert.deepEqual(await ids('ideas'), ['c2', 'c1', 'c3']);
  assert.equal(await activeIs(ctl('c1')), true);
  await said('Moved to position 2 of 3.');
  await page.key('ArrowDown', { alt: true });
  await page.settle(250);
  assert.deepEqual(await ids('ideas'), ['c2', 'c3', 'c1']);
  assert.equal(await activeIs(ctl('c1')), true, 'the same key goes on');
  await said('Moved to position 3 of 3.');
  await page.key('ArrowDown', { alt: true });
  await page.settle(250);
  assert.equal((await calls()).length, 2, 'at the bottom nothing moves');
  assert.equal(await menuOpen(), 0);
  await page.key('ArrowUp', { alt: true });
  await page.settle(250);
  assert.deepEqual(await ids('ideas'), ['c2', 'c1', 'c3']);
  assert.deepEqual((await calls()).map((x) => x.index), [1, 2, 1]);
  // Doing takes no position: Alt and the down arrow open its menu, as the down arrow does.
  await page.eval(`${ctl('c4')}.focus(), true`);
  await page.key('ArrowDown', { alt: true });
  await page.until('the menu', () => menuOpen());
  assert.deepEqual(await entries(), ['Move to Ideas', 'Move to Review', 'Move to Shipped']);
});

test('two lists whose items share keys, one of them taking positions: the item is told apart by its list, and a list that takes no position is called as before', { skip: SKIP, timeout: 90_000 }, async () => {
  // Doing names its cards as Ideas names its first two.
  await open({ keys: { c4: 'c1', c5: 'c2' }, reorder: ['ideas'] });
  // Inside Ideas, item "c1" to the end: Doing's own item "c1" is not touched.
  await hold('c1', await gapPoint('ideas', 3));
  assert.equal(await page.eval(`window.__qa('[data-oad-lifted]').length`), 1);
  assert.equal(await page.eval(`window.__card('c4').hasAttribute('data-oad-lifted')`), false);
  await page.mouse('up', await gapPoint('ideas', 3));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', from: 'ideas', to: 'ideas', index: 2 }]);
  assert.equal(await page.eval(`window.__qa('[data-oad-away]').length`), 1);
  assert.equal(await page.eval(`window.__card('c4').hasAttribute('data-oad-away') || window.__card('c4').hasAttribute('aria-busy')`), false, 'the item of the same key in Doing is not taken as on its way');
  assert.equal(await page.eval(`${ctl('c4')}.getAttribute('aria-disabled')`), null);
  await page.eval('window.__answer(0, { ok: true, apply: "before" })');
  await page.settle(300);
  assert.deepEqual(await ids('ideas'), ['c2', 'c3', 'c1']);
  assert.equal(await count('.oad-move-on-way, [data-oad-away], [data-oad-moving], [aria-busy="true"]'), 0);
  // Item "c2" of Doing goes between the first and the second card of Ideas, whose first card is "c2" too.
  await page.drag(at(await card('c5'), 0.3, 0.2), await gapPoint('ideas', 1));
  await page.settle();
  assert.deepEqual((await calls())[1], { item: 'c2', from: 'doing', to: 'ideas', index: 1 });
  assert.equal(await page.eval(`window.__card('c5').hasAttribute('data-oad-away')`), true);
  assert.equal(await page.eval(`window.__card('c2').hasAttribute('data-oad-away') || window.__card('c2').hasAttribute('data-oad-moving') || window.__card('c2').hasAttribute('aria-busy')`), false, 'the item of the same key in Ideas is not taken as on its way');
  await page.eval('window.__answer(1, { ok: true, apply: "before" })');
  await page.settle(300);
  assert.deepEqual(await ids('ideas'), ['c2', 'c5', 'c3', 'c1']);
  assert.equal(await count('.oad-move-on-way, [data-oad-away], [data-oad-moving], [aria-busy="true"]'), 0);
  // From Ideas to Doing, which takes no position: called without one.
  await page.drag(at(await card('c3'), 0.3, 0.1), at(await list('doing'), 0.5, 0.2));
  await page.settle();
  assert.deepEqual((await calls())[2], { item: 'c3', from: 'ideas', to: 'doing' });
  // Doing's items have no entries of position in their menu.
  await page.eval(`${ctl('c4')}.click(), true`);
  await page.until('the menu', () => menuOpen());
  assert.deepEqual(await entries(), ['Move to Ideas', 'Move to Review', 'Move to Shipped']);
});

test('touch: a drag from the Move control inside one list; a touch drag that moves nothing opens no menu, and a tap still does', { skip: SKIP, timeout: 90_000 }, async () => {
  await open({}, { width: 390, height: 800, touch: true });
  const grip = at(await page.box(ctl('c1')));
  const to = await gapPoint('ideas', 3);
  await page.touch('start', grip);
  for (let i = 1; i <= 12; i++) {
    await page.touch('move', { x: grip.x + ((to.x - grip.x) * i) / 12, y: grip.y + ((to.y - grip.y) * i) / 12 });
    await sleep(16);
  }
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'dragging by touch');
  assert.ok((await line()) !== null, 'the line shows');
  await page.touch('end', to);
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', from: 'ideas', to: 'ideas', index: 2 }]);
  await page.eval('window.__answer(0, { ok: true, apply: "before" })');
  await backHome('c1', 'ideas');
  // A short drag from the control that ends beside where the card stands, and one that comes back to the control.
  for (const [dx, dy] of [[0, 9], [10, 0]] as const) {
    const g = at(await page.box(ctl('c2')));
    await page.touch('start', g);
    await sleep(20);
    await page.touch('move', { x: g.x + dx / 2, y: g.y + dy / 2 });
    await sleep(20);
    await page.touch('move', { x: g.x + dx, y: g.y + dy });
    await sleep(40);
    await page.touch('end', { x: g.x + dx, y: g.y + dy });
    await page.settle(450);
    assert.equal(await menuOpen(), 0, `no menu after a drag of ${dx}, ${dy}`);
    await backHome('c2', 'ideas');
  }
  assert.equal((await calls()).length, 1, 'nothing was sent');
  await page.tap(at(await page.box(ctl('c2'))));
  await page.until('the menu', () => menuOpen());
});

test('less motion: inside one list an item let go lands at once, and a refusal brings it back at once', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({}, { reduced: true });
  await page.drag(at(await card('c1'), 0.3, 0.2), await gapPoint('ideas', 3));
  await page.eval('new Promise((r) => requestAnimationFrame(() => r(true)))');
  assert.equal(await count('.oad-move-lift, [data-oad-gliding]'), 0, 'nothing glides');
  assert.equal(await count('.oad-move-on-way'), 1);
  await page.eval('window.__answer(0, { ok: false, apply: "none" })');
  await page.eval('new Promise((r) => requestAnimationFrame(() => r(true)))');
  assert.equal(await count('.oad-move-lift, .oad-move-on-way, [data-oad-gliding], [data-oad-away]'), 0, 'back at once');
  assert.deepEqual(await ids('ideas'), ['c1', 'c2', 'c3']);
});

test('inside a sandboxed frame: a drag inside one list shows the line and calls back with the position', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({}, { frame: 560 });
  assert.equal(await page.eval('window.origin'), 'null', 'the frame has an origin of its own');
  await hold('c1', await gapPoint('ideas', 2));
  const l = await line();
  assert.ok(l !== null);
  assert.ok(Math.abs((l.top + l.bottom) / 2 - (await gapLine('ideas', 2))) <= 1, 'the line at the gap, in the frame');
  await page.mouse('up', await gapPoint('ideas', 2));
  await page.settle();
  assert.deepEqual(await calls(), [{ item: 'c1', from: 'ideas', to: 'ideas', index: 1 }]);
  await page.eval('window.__answer(0, { ok: true, apply: "before" })');
  await backHome('c1', 'ideas');
  assert.deepEqual(await ids('ideas'), ['c2', 'c1', 'c3']);
});
