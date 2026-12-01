/**
 * The raised copy of a dragged item in a real browser, on the board of
 * `move-page.ts`: where the browser has a top layer the copy is shown there,
 * stays in its list in the document, follows the pointer to the pixel, is
 * cut to the app's region by hand and leaves nothing behind however the drag
 * ends; the faint trace of the line is shown there after it and lies over
 * it. Where the browser has no top layer, the copy is the fixed box the
 * region places and cuts. What lies over what, and what is cut, is read from
 * the pixels of pictures of the page. Runs only when OAD_CHROME holds the
 * path of a Chrome binary.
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

/** The board, every list taking a position, moves held until the test answers them. */
function board(over: Partial<PageConfig> = {}): PageConfig {
  return { definition: BOARD, mode: 'light', columns: BOARD_COLUMNS, cards: 'cards', idField: 'id', columnField: 'column', action: 'moveCard', actionId: 'id', actionTo: 'column', placeAction: 'placeCard', placeIndex: 'index', answer: 'hold', reorder: ['ideas', 'doing', 'review', 'shipped'], ...over };
}

/** Opens the board; with `offset`, the app's region stands that far from the window's top left corner. */
async function open(over: Partial<PageConfig> = {}, options: { width?: number; height?: number; offset?: Point } = {}): Promise<void> {
  await page.size(options.width ?? 1280, options.height ?? 900);
  await page.media([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.open(board(over));
  if (options.offset !== undefined) await page.eval(`document.getElementById('stage').style.margin = '${options.offset.y}px 0 0 ${options.offset.x}px', true`);
  await page.settle();
}

const card = (id: string): Promise<Box> => page.box(`window.__card(${JSON.stringify(id)})`);
const list = (column: string): Promise<Box> => page.box(`window.__list(${JSON.stringify(column)})`);
const count = (selector: string): Promise<number> => page.eval<number>(`window.__qa(${JSON.stringify(selector)}).length`);
const shown = (): Promise<number> => count(':popover-open');
const ids = (column: string): Promise<string[]> => page.eval<string[]>(`window.__ids(${JSON.stringify(column)})`);
const round = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) });

interface Copy {
  open: boolean;
  popover: string | null;
  /** In the item's list, after the item. */
  inList: boolean;
  box: Box;
  clip: string;
}
const copy = (id: string): Promise<Copy> =>
  page.eval<Copy>(`(() => {
    const c = window.__q('.oad-move-lift');
    const item = window.__card(${JSON.stringify(id)});
    return { open: c.matches(':popover-open'), popover: c.getAttribute('popover'), inList: c.parentElement === item.parentElement && (item.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, box: window.__box(c), clip: c.style.clipPath };
  })()`);

/** A press on a card, and where its raised copy's box starts: the copy grows around the item's content where the item has little room. */
async function pickup(id: string, fx: number, fy: number): Promise<{ press: Point; left: number; top: number }> {
  const b = await card(id);
  const [pl, pt] = await page.eval<[number, number]>(`(() => { const s = getComputedStyle(window.__card(${JSON.stringify(id)})); return [parseFloat(s.paddingLeft), parseFloat(s.paddingTop)]; })()`);
  return { press: round(at(b, fx, fy)), left: b.left - Math.max(0, 12 - pl), top: b.top - Math.max(0, 6 - pt) };
}

/** Moves the held pointer to `to` and checks that the copy's box starts where the pointer asks, to the pixel. */
async function follows(id: string, p: { press: Point; left: number; top: number }, to: Point, where: string): Promise<Copy> {
  await page.mouse('move', to);
  await page.settle();
  const c = await copy(id);
  assert.equal(c.open, true, `${where}: the copy is in the top layer`);
  assert.equal(c.inList, true, `${where}: the copy stays in the item's list, after the item`);
  assert.equal(c.box.left, Math.round(p.left + to.x - p.press.x), `${where}: the copy's left edge`);
  assert.equal(c.box.top, Math.round(p.top + to.y - p.press.y), `${where}: the copy's top edge`);
  return c;
}

/** The pixels of a picture, decoded by the browser. */
const decode = `async (b64) => { const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob()); const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d'); g.drawImage(bmp, 0, 0); return g.getImageData(0, 0, bmp.width, bmp.height).data; }`;

/** How many pixels two pictures of one size differ in. */
async function differ(a: Buffer, b: Buffer): Promise<{ differ: number; of: number }> {
  return page.eval(`(async () => { const d = ${decode}; const a = await d(${JSON.stringify(a.toString('base64'))}); const b = await d(${JSON.stringify(b.toString('base64'))}); let n = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++; return { differ: n, of: a.length / 4 }; })()`);
}

/** Sets `visibility` on the raised copy or the trace, or takes it away. */
const visibility = (selector: string, value: string): Promise<unknown> => page.eval(`window.__q(${JSON.stringify(selector)}).style.visibility = ${JSON.stringify(value)}, true`);

/**
 * Where the copy covers the line, the trace lies over the copy: a picture of
 * the line's rows inside the copy changes when the trace is hidden (the
 * trace is drawn over the copy), and changes again when the copy is hidden
 * too (the copy covers the line).
 */
async function traceOverCopy(where: string): Promise<void> {
  const boxes = await page.eval<{ line: Box; trace: Box; copy: Box }>(`({ line: window.__box(window.__q('.oad-move-line:not([hidden])')), trace: window.__box(window.__q('.oad-move-trace:not([hidden])')), copy: window.__box(window.__q('.oad-move-lift')) })`);
  assert.deepEqual(boxes.trace, boxes.line, `${where}: the trace has the line's box`);
  const left = Math.ceil(Math.max(boxes.line.left, boxes.copy.left)) + 3;
  const right = Math.floor(Math.min(boxes.line.right, boxes.copy.right)) - 3;
  assert.ok(right - left > 40 && boxes.line.top > boxes.copy.top + 2 && boxes.line.bottom < boxes.copy.bottom - 2, `${where}: the copy covers the line`);
  const clip = { x: left, y: Math.round(boxes.line.top), width: right - left, height: 2 };
  const all = await page.screenshot(clip);
  await visibility('.oad-move-trace', 'hidden');
  const noTrace = await page.screenshot(clip);
  await visibility('.oad-move-lift', 'hidden');
  const neither = await page.screenshot(clip);
  await visibility('.oad-move-trace', '');
  await visibility('.oad-move-lift', '');
  const a = await differ(all, noTrace);
  const b = await differ(noTrace, neither);
  assert.ok(a.differ >= a.of * 0.95, `${where}: the trace is drawn over the copy (${a.differ} of ${a.of} pixels)`);
  assert.ok(b.differ >= b.of * 0.95, `${where}: the copy covers the line (${b.differ} of ${b.of} pixels)`);
}

/** A card of the board, or of one list, that lies between two heights of the window, with `room` pixels of the list's own box around it. */
const cardWithin = (top: number, bottom: number, column?: string, room = 0): Promise<string> =>
  page.eval<string>(`(() => {
    const ids = ${column === undefined ? `window.__state().cards.map((c) => c.id)` : `window.__ids(${JSON.stringify(column)})`};
    return ids.find((id) => {
      const el = window.__card(id);
      const r = el.getBoundingClientRect();
      const u = el.parentElement.getBoundingClientRect();
      return r.top > ${top} && r.bottom < ${bottom} && r.top >= u.top + ${room} && r.bottom <= u.bottom - ${room};
    }) ?? '';
  })()`);

test('during a drag the copy is in the top layer, stays in its list after the item, and its box is where the pointer asks to the pixel: in a page scrolled down, inside a scrolling list, and inside a region away from the window\'s corner', { skip: SKIP, timeout: 90_000 }, async () => {
  // A page scrolled down.
  await open({}, { height: 600 });
  await page.eval('document.scrollingElement.scrollTop = 260, true');
  await page.settle();
  assert.equal(await page.eval('document.scrollingElement.scrollTop'), 260);
  let id = await cardWithin(80, 420);
  assert.notEqual(id, '', 'a card is in view');
  let p = await pickup(id, 0.3, 0.3);
  await page.drag(p.press, { x: p.press.x + 40, y: p.press.y + 20 }, { hold: true });
  for (const [dx, dy] of [[60, 30], [-180, 50], [-237, 81], [151, -13]] as const) await follows(id, p, { x: p.press.x + dx, y: p.press.y + dy }, `scrolled page, moved by ${dx}, ${dy}`);
  assert.equal(await page.eval('document.scrollingElement.scrollTop'), 260, 'the page did not scroll');
  await page.key('Escape');
  await page.settle(300);
  assert.equal(await shown(), 0);

  // Inside a list that scrolls in its own box, scrolled down.
  await open({ scrollBox: 'shipped' });
  const ul = `window.__list('shipped').querySelector('.oad-c-list-items')`;
  await page.eval(`${ul}.scrollTop = 150, true`);
  await page.settle();
  assert.equal(await page.eval(`${ul}.scrollTop`), 150);
  id = await cardWithin(0, 860, 'shipped', 20);
  assert.notEqual(id, '', 'a card of the scrolled list is in view');
  p = await pickup(id, 0.3, 0.3);
  const doing = await list('doing');
  await page.drag(p.press, { x: p.press.x - 30, y: p.press.y }, { hold: true });
  for (const to of [at(doing, 0.5, 0.3), at(doing, 0.3, 0.6), at(await list('review'), 0.4, 0.5)]) await follows(id, p, round(to), 'from a scrolling list');
  await page.key('Escape');
  await page.settle(300);
  assert.equal(await shown(), 0);

  // A region away from the window's corner.
  await open({}, { offset: { x: 120, y: 80 } });
  const region = await page.box(`window.__q('.oad-app')`);
  assert.deepEqual([region.left, region.top], [120, 80], 'the region stands away from the corner');
  p = await pickup('c2', 0.3, 0.3);
  await page.drag(p.press, { x: p.press.x + 30, y: p.press.y + 30 }, { hold: true });
  for (const [dx, dy] of [[90, 40], [300, 15], [-50, 120]] as const) {
    const c = await follows('c2', p, { x: p.press.x + dx, y: p.press.y + dy }, `region at 120, 80, moved by ${dx}, ${dy}`);
    assert.equal(c.clip, '', 'inside the region the copy is not cut');
  }
  await page.key('Escape');
  await page.settle(300);
  assert.equal(await shown(), 0);
});

test('the trace is in the top layer and lies over the copy where the copy covers the line, in a first, a second and a third place, and after a draw that took the copy\'s list out of the page and put it back', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  // Held by its middle, the copy covers the gap under the pointer.
  const p = await pickup('c4', 0.4, 0.5);
  const gap = async (before: string): Promise<Point> => round(at(await card(before), 0.45, 0.02));
  await page.drag(p.press, await gap('c2'), { hold: true });
  await page.settle();
  await traceOverCopy('over Ideas');
  assert.equal(await count('.oad-move-trace:popover-open'), 1, 'the trace is in the top layer');
  for (const [column, to] of [['Shipped', await gap('s2')], ['Review', round(at(await list('review'), 0.45, 0.2))]] as const) {
    for (let i = 1; i <= 4; i++) {
      await page.mouse('move', { x: to.x, y: to.y + (4 - i) * 5 });
      await sleep(16);
    }
    await page.settle();
    assert.equal(await count('.oad-move-trace:popover-open'), 1, `over ${column}: the trace is in the top layer`);
    assert.equal(await count('.oad-move-lift:popover-open'), 1, `over ${column}: the copy is in the top layer`);
    await traceOverCopy(`over ${column}`);
  }
  // A draw that puts the first list last moves every other list before it, which takes the copy's list and the list under the pointer out of the page and puts them back: the copy and the trace show again, in their order.
  await page.eval(`(() => { const c = window.__q('.oad-move-lift'); const t = window.__q('.oad-move-trace'); window.__out = new Set(); new MutationObserver((records) => { for (const r of records) for (const n of r.removedNodes) for (const [el, name] of [[c, 'copy'], [t, 'trace']]) if (n.contains(el)) window.__out.add(name); }).observe(window.__q('.oad-root'), { childList: true, subtree: true }); return true; })()`);
  await page.eval(`window.__run('lastColumn', { id: 'ideas' })`);
  await page.settle();
  assert.deepEqual(await page.eval<string[]>('[...window.__out].sort()'), ['copy', 'trace'], 'the draw took the copy and the trace out of the page and put them back');
  assert.equal(await count('.oad-move-lift:popover-open'), 1, 'the copy is shown again');
  assert.equal(await count('.oad-move-trace:popover-open'), 1, 'the trace is shown again');
  await follows('c4', p, await gap('c3'), 'after the draw');
  await traceOverCopy('after the draw');
  const doing = await list('doing');
  await follows('c4', p, round(at(doing, 0.5, 0.5)), 'over its own list, moved by the draw');
  await page.key('Escape');
  await page.settle(300);
  assert.equal(await shown(), 0);
});

test('right to left, in the app and in the whole page: the copy is at the pointer to the pixel, and the trace has the line\'s box and lies over the copy', { skip: SKIP, timeout: 90_000 }, async () => {
  for (const whole of [false, true]) {
    await open({}, { offset: { x: 60, y: 30 } });
    await page.eval(`window.__q('.oad-root').setAttribute('dir', 'rtl'), ${whole ? "document.documentElement.setAttribute('dir', 'rtl'), " : ''}true`);
    await page.settle();
    const where = whole ? 'the page right to left' : 'the app right to left';
    const p = await pickup('c4', 0.6, 0.5);
    await page.drag(p.press, { x: p.press.x - 20, y: p.press.y + 20 }, { hold: true });
    for (const [dx, dy] of [[-70, 30], [45, 60]] as const) await follows('c4', p, { x: p.press.x + dx, y: p.press.y + dy }, `${where}, moved by ${dx}, ${dy}`);
    await follows('c4', p, round(at(await card('c2'), 0.55, 0.02)), `${where}, over a gap`);
    await traceOverCopy(where);
    await page.key('Escape');
    await page.settle(300);
    assert.equal(await shown(), 0);
  }
});

/** Drags a card across the region's left edge and checks that nothing of the copy is painted outside the region, while it is painted inside. */
async function cutAtTheEdge(id: string, topLayer: boolean): Promise<void> {
  const region = await page.box(`window.__q('.oad-app')`);
  const p = await pickup(id, 0.3, 0.3);
  const b = await card(id);
  // Left of the region, over the rows the copy and its shadow will cover; and a strip just inside it.
  const outside = { x: 0, y: Math.round(b.top - 40), width: Math.floor(region.left) - 1, height: Math.round(b.height + 140) };
  const inside = { x: Math.ceil(region.left) + 1, y: outside.y, width: 60, height: outside.height };
  const before = [await page.screenshot(outside), await page.screenshot(inside)];
  const to = { x: Math.round(region.left + 30), y: p.press.y + 10 };
  await page.drag(p.press, to, { hold: true });
  await page.settle();
  const c = await copy(id);
  assert.equal(c.open, topLayer);
  assert.ok(c.box.left < region.left - 40, 'the copy reaches past the region\'s edge');
  const out = await differ(before[0] as Buffer, await page.screenshot(outside));
  const inn = await differ(before[1] as Buffer, await page.screenshot(inside));
  assert.equal(out.differ, 0, `no pixel of the copy is painted outside the region (${out.differ} of ${out.of})`);
  assert.ok(inn.differ > inn.of * 0.3, `inside the region the copy is painted (${inn.differ} of ${inn.of})`);
  if (topLayer) assert.match(c.clip, /^inset\(/, 'the copy is cut by hand');
  else assert.equal(c.clip, '', 'the region cuts the copy');
  // Back inside, the cut goes.
  await page.mouse('move', { x: p.press.x + 60, y: p.press.y + 10 });
  await page.settle();
  assert.equal((await copy(id)).clip, '', 'wholly inside the region the copy is not cut');
  // Let go past the edge: the copy glides back, cut on its way as at its start.
  await page.mouse('move', to);
  await page.settle();
  await page.mouse('up', { x: 20, y: to.y });
  const frames = await page.eval<string[]>(`(() => { const c = window.__q('.oad-move-lift'); const a = c?.getAnimations()[0]; return a ? a.effect.getKeyframes().map((k) => String(k.clipPath ?? '')) : []; })()`);
  if (topLayer) {
    assert.equal(frames.length, 2, 'the copy glides back');
    assert.match(frames[0] as string, /^inset\(/, 'cut where it starts');
  } else assert.ok(frames.every((f) => f === ''), 'the region cuts the gliding copy');
  await page.settle(400);
  assert.equal(await count('.oad-move-lift, :popover-open'), 0);
}

test('the copy is cut at the edge of the app\'s region: dragged across it, no pixel of it is painted outside the region; inside, it has no cut at all', { skip: SKIP, timeout: 90_000 }, async () => {
  await open({}, { offset: { x: 160, y: 40 } });
  await cutAtTheEdge('c1', true);
  await page.media([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await open({ mode: 'dark' }, { offset: { x: 160, y: 40 } });
  await cutAtTheEdge('c4', true);
});

test('nothing is left in the top layer however a drag ends', { skip: SKIP, timeout: 120_000 }, async () => {
  await open();
  const start = async (id: string, to: Point): Promise<void> => {
    await page.drag(at(await card(id), 0.3, 0.3), to, { hold: true });
    await page.settle();
    assert.equal(await count('.oad-move-lift:popover-open'), 1, 'the copy is in the top layer');
  };
  const none = async (how: string): Promise<void> => {
    await page.settle(450);
    assert.equal(await shown(), 0, `${how}: nothing is shown in the top layer`);
    assert.equal(await count('.oad-move-lift, .oad-move-line, .oad-move-trace'), 0, `${how}: no copy, line or trace is left`);
  };
  const review = (): Promise<Point> => list('review').then((b) => round(at(b, 0.5, 0.3)));

  // A drop, answered.
  await start('c4', await review());
  assert.equal(await count('.oad-move-trace:popover-open'), 1);
  await page.mouse('up', await review());
  await page.settle();
  await page.eval('window.__answer(0, { ok: true, apply: "before" })');
  await none('a drop');
  // A drop, refused: the item glides back from where it stood on its way.
  await start('c5', await review());
  await page.mouse('up', await review());
  await page.settle();
  await page.eval('window.__answer(1, { ok: false, apply: "none" })');
  await none('a refused drop');
  // Let go outside every list.
  await start('c5', { x: 40, y: 40 });
  await page.mouse('up', { x: 40, y: 40 });
  await none('let go outside');
  // Escape.
  await start('c5', await review());
  await page.key('Escape');
  await none('Escape');
  // A canceled pointer.
  await start('c5', await review());
  await page.eval(`window.__q('.oad-root').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true, composed: true })), true`);
  await page.mouse('up', await review());
  await none('a canceled pointer');
  // The capture lost.
  await start('c5', await review());
  await page.eval(`window.__q('.oad-root').releasePointerCapture(1), true`);
  await page.mouse('up', await review());
  await none('the capture lost');
  // The tab hidden.
  await start('c5', await review());
  await page.eval(`Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }), document.dispatchEvent(new Event('visibilitychange')), true`);
  await page.settle(450);
  await page.eval(`delete document.visibilityState, true`);
  await page.mouse('up', await review());
  await none('the tab hidden');
  // The item gone after a draw.
  await start('c5', await review());
  await page.eval(`window.__run('removeCard', { id: 'c5' })`);
  await page.mouse('up', await review());
  await none('the item gone');
  // The moves let go of.
  await start('c1', await review());
  await page.eval('window.__dispose()');
  await page.mouse('up', await review());
  await none('the moves let go of');
});

/** Ways a host makes the app's region inert to ask the person something: its own dialog, and a dialog drawn in place in its layer with the region made inert as the root does it when dialogs are contained. */
const ASKS: { name: string; open: string; close: string }[] = [
  { name: "the host's own dialog", open: 'window.__hostDialog()', close: 'window.__closeHostDialog()' },
  {
    name: 'a dialog drawn in place',
    open: `(() => { window.__q('.oad-app').setAttribute('inert', ''); const d = document.createElement('div'); d.className = 'oad-dialog test-in-place'; d.setAttribute('role', 'dialog'); d.textContent = 'A question of the host'; window.__q('.oad-layer').append(d); return true; })()`,
    close: `(() => { window.__q('.oad-app').removeAttribute('inert'); window.__q('.test-in-place').remove(); return true; })()`,
  },
];

for (const ask of ASKS) {
  test(`${ask.name} opened during a held drag ends it at once, the pointer still: nothing is left or dimmed, the capture is given up, letting go sends nothing and its click reaches nothing`, { skip: SKIP, timeout: 60_000 }, async () => {
    await open();
    await page.eval(`window.__clicks = 0; document.addEventListener('click', () => { window.__clicks++; }, true), true`);
    const review = round(at(await list('review'), 0.5, 0.4));
    await page.drag(at(await card('c4'), 0.3, 0.3), review, { hold: true });
    await page.settle();
    assert.equal(await count('.oad-move-lift:popover-open'), 1, 'held');
    assert.equal(await page.eval(ask.open), true);
    await page.settle();
    assert.equal(await shown(), 0, 'nothing is shown in the top layer');
    assert.equal(await count('.oad-move-lift, .oad-move-line, .oad-move-trace'), 0, 'no copy, line or trace is left');
    assert.equal(await count('[data-oad-lifted], [data-oad-gliding], [data-oad-target]'), 0, 'no mark is left');
    assert.equal(await page.eval(`getComputedStyle(window.__card('c4')).opacity`), '1', 'the item shows where it stands');
    assert.equal(await page.eval(`[window.__q('.oad-root'), ...window.__qa('*')].some((el) => el.hasPointerCapture(1))`), false, 'the pointer capture is given up');
    await page.mouse('move', { x: review.x + 20, y: review.y + 10 });
    await page.mouse('up', { x: review.x + 20, y: review.y + 10 });
    await page.settle(300);
    assert.equal(await page.eval('window.__calls.length'), 0, 'letting go sends nothing');
    assert.equal(await page.eval('window.__clicks'), 0, 'the click after the release reaches nothing');
    assert.equal(await page.eval(ask.close), true);
    await page.settle();
    // Afterwards a drag works as before.
    await page.drag(at(await card('c4'), 0.3, 0.3), review, { hold: true });
    await page.settle();
    assert.equal(await count('.oad-move-lift:popover-open'), 1);
    await page.key('Escape');
    await page.mouse('up', review);
    await page.settle(300);
    assert.equal(await shown(), 0);
  });
}

test('where the page cannot watch for the region turning inert, letting go looks again: nothing is sent and the copy goes without gliding', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  const review = round(at(await list('review'), 0.5, 0.4));
  // The drag begins while the page has no MutationObserver, so nothing watches it.
  await page.eval('window.__observer = window.MutationObserver; window.MutationObserver = undefined; true');
  await page.drag(at(await card('c4'), 0.3, 0.3), review, { hold: true });
  await page.eval('window.MutationObserver = window.__observer; true');
  await page.settle();
  assert.equal(await count('.oad-move-lift:popover-open'), 1, 'held');
  await page.eval(`window.__q('.oad-app').setAttribute('inert', ''), true`);
  await page.mouse('up', review);
  assert.equal(await count('.oad-move-lift, .oad-move-line, .oad-move-trace'), 0, 'the copy, the line and the trace go at once');
  await page.settle(300);
  assert.equal(await page.eval('window.__calls.length'), 0, 'nothing is sent');
  await page.eval(`window.__q('.oad-app').removeAttribute('inert'), true`);
});

test('a press on an item of an inert region starts no drag', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.eval(`window.__q('.oad-app').setAttribute('inert', ''), true`);
  const p = round(at(await card('c4'), 0.3, 0.3));
  await page.mouse('move', p);
  await page.mouse('down', p);
  for (const d of [10, 30, 60]) await page.mouse('move', { x: p.x + d, y: p.y + d });
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 0, 'no copy');
  assert.equal(await page.eval(`window.__q('.oad-root').hasAttribute('data-oad-dragging')`), false);
  await page.mouse('up', { x: p.x + 60, y: p.y + 60 });
  await page.eval(`window.__q('.oad-app').removeAttribute('inert'), true`);
  await page.settle();
  assert.equal(await page.eval('window.__calls.length'), 0);
});

/** Looks, on every frame from now, at the raised copy: whether it is in the top layer and where its box is; and writes down when a draw took it out of the document. */
const SAMPLE = `(() => {
  window.__frames = [];
  window.__out = [];
  const start = performance.now();
  let copy = null;
  new MutationObserver((records) => { for (const r of records) for (const n of r.removedNodes) if (copy && n.contains(copy)) window.__out.push(performance.now()); }).observe(window.__q('.oad-root'), { childList: true, subtree: true });
  const look = () => {
    const c = window.__q('.oad-move-lift');
    if (c) copy = c;
    const r = c ? c.getBoundingClientRect() : null;
    window.__frames.push({ t: performance.now(), copy: c !== null, open: c !== null && c.matches(':popover-open'), left: r ? r.left : 0, top: r ? r.top : 0 });
    if (performance.now() - start < 4000) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  return true;
})()`;
type Frame = { t: number; copy: boolean; open: boolean; left: number; top: number };

/** The frames of the glide that started at `from` (a time of the page): at its middle the copy is in the top layer, part of the way along. */
async function midGlide(from: number, where: string): Promise<Frame[]> {
  const frames = (await page.eval<Frame[]>('window.__frames')).filter((f) => f.t >= from - 20);
  const start = frames.find((f) => f.copy);
  assert.ok(start !== undefined, `${where}: a copy glides`);
  const gone = frames.find((f) => f.t > start.t && !f.copy);
  assert.ok(gone !== undefined, `${where}: the copy goes after its glide`);
  const last = frames.filter((f) => f.copy && f.t < gone.t).pop() as Frame;
  const mid = frames.filter((f) => f.t - start.t >= 60 && f.t - start.t <= 120);
  assert.ok(mid.length > 0, `${where}: frames at the middle of the glide`);
  for (const f of mid) {
    assert.equal(f.copy && f.open, true, `${where}: at ${Math.round(f.t - start.t)} ms the copy is in the top layer`);
    const between = (v: number, a: number, b: number): boolean => v >= Math.min(a, b) - 1 && v <= Math.max(a, b) + 1;
    assert.ok(between(f.left, start.left, last.left) && between(f.top, start.top, last.top), `${where}: at ${Math.round(f.t - start.t)} ms the copy is on its way`);
  }
  assert.ok(mid.some((f) => Math.abs(f.left - last.left) + Math.abs(f.top - last.top) > 1), `${where}: the copy has not arrived at the middle of its glide`);
  return frames;
}

test('a gliding copy stays in the top layer: after an answered drop with the draw the answer causes, after a refused drop gliding back, and after a draw that takes it out of the document and puts it back', { skip: SKIP, timeout: 90_000 }, async () => {
  // Answered at once: the app's draw comes during the glide.
  await open({ answer: 'auto' });
  let review = round(at(await list('review'), 0.5, 0.4));
  await page.drag(at(await card('c4'), 0.3, 0.3), review, { hold: true });
  await page.settle();
  await page.eval(SAMPLE);
  let up = await page.eval<number>('performance.now()');
  await page.mouse('up', review);
  await page.settle(600);
  assert.equal(await page.eval('window.__calls.length'), 1);
  assert.ok((await ids('review')).includes('c4'), 'the app drew the card in Review');
  await midGlide(up, 'an answered drop');

  // Refused: the item glides back from where it stood on its way.
  await open();
  review = round(at(await list('review'), 0.5, 0.4));
  await page.drag(at(await card('c4'), 0.3, 0.3), review);
  await page.settle(500);
  assert.equal(await count('.oad-move-lift'), 0);
  await page.eval(SAMPLE);
  up = await page.eval<number>('performance.now()');
  await page.eval('window.__answer(0, { ok: false, apply: "none" })');
  await page.settle(600);
  await midGlide(up, 'a refused drop');

  // A draw during the glide that takes the copy out of the document and puts it back.
  await open();
  review = round(at(await list('review'), 0.5, 0.4));
  await page.drag(at(await card('c4'), 0.3, 0.3), review, { hold: true });
  await page.settle();
  await page.eval(SAMPLE);
  await page.eval(`window.addEventListener('pointerup', () => { void window.__run('lastColumn', { id: 'ideas' }); }, { capture: true, once: true }), true`);
  up = await page.eval<number>('performance.now()');
  await page.mouse('up', review);
  await page.settle(600);
  const frames = await page.eval<Frame[]>('window.__frames');
  const out = await page.eval<number[]>('window.__out');
  assert.ok(out.length > 0, 'the draw took the copy out of the document');
  const inGlide = frames.filter((f) => f.t > (out[0] as number) && f.copy);
  assert.ok(inGlide.length > 0, 'while it was still gliding');
  assert.ok(inGlide.every((f) => f.open), 'and it was shown in the top layer again on every frame after');
  assert.ok(frames.filter((f) => f.t >= up && f.copy).every((f) => f.open), 'on every frame of the glide the copy is in the top layer');
});

test('showing the copy moves no focus and closes no menu', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  const active = (): Promise<string> => page.eval<string>(`(() => { const a = window.__active(); return a === null ? 'none' : a.tagName + '.' + a.className + ':' + (a.textContent ?? '').slice(0, 20); })()`);
  const p = round(at(await card('c4'), 0.3, 0.3));
  await page.mouse('move', p);
  await page.mouse('down', p);
  await page.settle();
  const pressed = await active();
  await page.mouse('move', { x: p.x + 40, y: p.y + 10 });
  await page.mouse('move', { x: p.x + 160, y: p.y + 30 });
  await page.settle();
  assert.equal(await count('.oad-move-lift:popover-open'), 1);
  assert.equal(await active(), pressed, 'the focus stays where the press put it');
  await page.key('Escape');
  await page.settle(300);
  assert.equal(await active(), pressed, 'and stays there after the drag');
  await page.mouse('up', p);

  // A copy raised while a menu is open: a refused move glides back as the person looks at another item's menu.
  await page.drag(at(await card('c5'), 0.3, 0.3), round(at(await list('review'), 0.5, 0.3)));
  await page.settle();
  await page.eval(`window.__card('c1').querySelector('.oad-move-control').focus(), true`);
  await page.key('Enter');
  await page.settle();
  assert.equal(await count('.oad-move-menu'), 1, 'the menu is open');
  const inMenu = await active();
  assert.match(inMenu, /oad-move-entry/);
  void page.eval('window.__answer(0, { ok: false, apply: "none" })');
  await page.until('the copy gliding back', async () => (await count('.oad-move-lift:popover-open')) === 1);
  assert.equal(await count('.oad-move-menu'), 1, 'the menu stays open while the copy is shown');
  assert.equal(await active(), inMenu, 'the focus stays in the menu');
  await page.settle(450);
  assert.equal(await count('.oad-move-menu'), 1);
  assert.equal(await active(), inMenu);
  await page.key('Escape');
  assert.equal(await shown(), 0);
});

test('where the browser has no top layer, a drag is what it was: the copy is a fixed box at the pointer, the region cuts it, and the trace lies over it', { skip: SKIP, timeout: 90_000 }, async () => {
  const id = await page.beforeLoad('delete HTMLElement.prototype.showPopover; delete HTMLElement.prototype.hidePopover;');
  try {
    await open({}, { offset: { x: 160, y: 40 } });
    assert.equal(await page.eval('typeof HTMLElement.prototype.showPopover'), 'undefined');
    const p = await pickup('c4', 0.4, 0.5);
    await page.drag(p.press, { x: p.press.x + 20, y: p.press.y + 20 }, { hold: true });
    for (const [dx, dy] of [[70, 30], [-120, 60]] as const) {
      await page.mouse('move', { x: p.press.x + dx, y: p.press.y + dy });
      await page.settle();
      const c = await copy('c4');
      assert.equal(c.open, false);
      assert.equal(c.popover, null, 'the copy is no popover');
      assert.equal(c.inList, true);
      assert.equal(c.box.left, Math.round(p.left + dx), 'the copy\'s left edge');
      assert.equal(c.box.top, Math.round(p.top + dy), 'the copy\'s top edge');
      assert.equal(c.clip, '');
    }
    await page.mouse('move', round(at(await card('c2'), 0.45, 0.02)));
    await page.settle();
    assert.equal(await page.eval(`window.__q('.oad-move-trace').hasAttribute('popover')`), false, 'the trace is no popover');
    await traceOverCopy('without a top layer');
    await page.key('Escape');
    await page.settle(300);
    await page.mouse('up', p.press);
    await cutAtTheEdge('c1', false);
  } finally {
    await page.forget(id);
  }
});
