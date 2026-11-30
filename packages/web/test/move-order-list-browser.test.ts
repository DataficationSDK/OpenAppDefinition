/**
 * Lists a person puts in order, as an app writes them: a real definition
 * under the real runtime, drawn by the real shell in headless Chrome, with
 * real pointer, touch and key input. A list that is `reorderable` takes
 * part in moving on its own, from what the presenter says of it, and a move
 * reaches the app as `move` with the place the item takes. Every test also
 * checks that the app carried out every move the page sent, so that no way
 * of moving sends one the presenter refuses. Runs only when OAD_CHROME holds
 * the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from './move-harness.ts';
import type { Point } from './move-harness.ts';
import { GOAL_TITLES, GOALS, ORDER_BOARD } from './move-order-list-fixture.ts';

let page: MovePage;

before(async () => {
  if (SKIP === false) page = await MovePage.start('test/move-list-page.ts');
});
after(async () => {
  if (SKIP === false) await page.stop();
});

async function open(definition: Record<string, unknown> = GOALS, options: { width?: number; height?: number; touch?: boolean; reduced?: boolean; mode?: 'light' | 'dark' } = {}): Promise<void> {
  await page.size(options.width ?? 1280, options.height ?? 900, { touch: options.touch === true });
  await page.media([{ name: 'prefers-reduced-motion', value: options.reduced === true ? 'reduce' : 'no-preference' }]);
  await page.open({ definition, mode: options.mode ?? 'light' });
  await page.settle();
}

interface Sent {
  key: string;
  payload: { from: string; id: string; index?: number };
}

const card = (title: string): string => `window.__card(${JSON.stringify(title)})`;
const ctl = (title: string): string => `${card(title)}.querySelector(':scope > .oad-move-control')`;
const list = (label: string): string => `window.__list(${JSON.stringify(label)})`;
const titles = (label: string): Promise<string[]> => page.eval<string[]>(`window.__titles(${JSON.stringify(label)})`);
const state = <T>(name: string): Promise<T> => page.eval<T>(`window.__state()[${JSON.stringify(name)}]`);
const sent = (): Promise<Sent[]> => page.eval('window.__sent');
const key = (label: string): Promise<string> => page.eval<string>(`window.__listKey(${JSON.stringify(label)})`);
const at = async (expression: string, fx = 0.5, fy = 0.5): Promise<Point> => MovePage.at(await page.box(expression), fx, fy);
const count = (selector: string): Promise<number> => page.eval<number>(`window.__qa(${JSON.stringify(selector)}).length`);
const activeIs = (expression: string): Promise<boolean> => page.eval<boolean>(`window.__active() === ${expression}`);
const menuOpen = (): Promise<boolean> => page.eval<boolean>(`window.__q('.oad-move-menu:not([hidden])') !== null`);
const entries = (): Promise<string[]> => page.eval<string[]>(`window.__qa('.oad-move-menu .oad-move-entry').map((e) => e.textContent)`);
const said = (words: string): Promise<boolean> => page.until(`the words "${words}"`, async () => (await page.eval<string>('window.__said()')) === words);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Every move the page sent was carried out by the app: none was refused as a move that moves nothing, or as one with a wrong place. */
async function allCarriedOut(): Promise<void> {
  assert.equal(await state<number>('moves'), (await sent()).length, 'every move sent was carried out');
}

/**
 * A point over the gap before the item at `gap` among those the list draws
 * now (the item being moved among them), or after the last item when `gap`
 * is their number; an empty list's middle.
 */
async function gapPoint(label: string, gap: number): Promise<Point> {
  const all = await titles(label);
  const last = all[all.length - 1];
  if (last === undefined) return at(list(label));
  const before = all[gap];
  return before === undefined ? at(card(last), 0.5, 0.92) : at(card(before), 0.5, 0.1);
}

/** A grip point on an item: its Move control. */
const grip = (title: string): Promise<Point> => at(ctl(title));

/** Hovers an item, so that its Move control shows, and drags it by the control to `to`. */
async function dragBy(title: string, to: Point, options: { hold?: boolean } = {}): Promise<void> {
  await page.mouse('move', await at(card(title), 0.5, 0.5));
  await page.settle(60);
  await page.drag(await grip(title), to, options);
}

/** Opens the menu of an item by keys, from its control. */
async function openMenu(title: string): Promise<void> {
  await page.eval(`${ctl(title)}.focus(), true`);
  await page.key('Enter');
  await page.until('the menu', () => menuOpen());
}

/** Watches, frame by frame, where an item stands among what a list shows: its element or the copy on its way, never the raised copy or what is hidden. */
async function track(title: string, label: string): Promise<void> {
  await page.eval(`(() => {
    const w = { seq: [], on: true };
    window.__tracked = w;
    const look = () => {
      if (!w.on) return;
      const ul = ${list(label)}?.querySelector(':scope > .oad-c-list-items');
      const shown = ul === null || ul === undefined ? [] : Array.from(ul.children).filter((el) => el.matches('li') && !el.hasAttribute('data-oad-away') && !el.classList.contains('oad-move-lift') && getComputedStyle(el).display !== 'none');
      const i = shown.findIndex((el) => (el.querySelector('.oad-c-text')?.textContent ?? '') === ${JSON.stringify(title)});
      if (w.seq[w.seq.length - 1] !== i) w.seq.push(i);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    return true;
  })()`);
}
const tracked = (): Promise<number[]> => page.eval<number[]>(`(() => { const w = window.__tracked; w.on = false; return w.seq; })()`);

test('a drag inside one list to an earlier and to a later place: one move each, with the place, carried out once, and the list shows the new order', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const priorities = await key('Priorities');
  // "Write the handbook" (third) to the first place.
  await page.eval(`window.__watch('Write the handbook')`);
  await track('Write the handbook', 'Priorities');
  await dragBy('Write the handbook', await gapPoint('Priorities', 0));
  await page.settle(400);
  assert.deepEqual(await titles('Priorities'), ['Write the handbook', 'Plan the launch', 'Hire a designer', 'Move the servers', 'Close the books']);
  const w = await page.eval<{ twice: number; longestGone: number }>('window.__watched()');
  assert.equal(w.twice, 0, 'never seen twice');
  assert.ok(w.longestGone <= 1, `never gone for more than a frame (${w.longestGone})`);
  const seq = (await tracked()).filter((i) => i !== -1);
  assert.deepEqual([seq[0], seq[seq.length - 1]], [2, 0]);
  assert.equal(seq.lastIndexOf(2) < seq.indexOf(0), true, `never seen back where it was once it stood at its new place (${seq.join(' ')})`);
  // "Plan the launch" (now second) to the place before the last: four items before the gap, the item among them.
  await dragBy('Plan the launch', await gapPoint('Priorities', 4));
  await page.settle(400);
  assert.deepEqual(await titles('Priorities'), ['Write the handbook', 'Hire a designer', 'Move the servers', 'Plan the launch', 'Close the books']);
  assert.deepEqual(
    (await sent()).map((s) => [s.key, s.payload]),
    [
      [priorities, { from: priorities, id: '"g3"', index: 0 }],
      [priorities, { from: priorities, id: '"g1"', index: 3 }],
    ],
  );
  assert.deepEqual(
    (await state<{ id: string }[]>('goals')).map((g) => g.id),
    ['g3', 'g2', 'g4', 'g1', 'g5'],
  );
  assert.equal(await count('.oad-move-on-way, .oad-move-lift, .oad-move-line, [data-oad-away], [data-oad-moving]'), 0);
  await allCarriedOut();
});

test('letting an item go right before or right after its own place, or on itself, sends nothing and changes nothing', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  for (const gap of [2, 3]) {
    await dragBy('Write the handbook', await gapPoint('Priorities', gap));
    await page.settle(300);
  }
  await dragBy('Write the handbook', await at(card('Write the handbook'), 0.5, 0.7));
  await page.settle(300);
  assert.deepEqual(await titles('Priorities'), GOAL_TITLES);
  assert.equal((await sent()).length, 0);
  assert.equal(await count('.oad-move-line, .oad-move-lift, .oad-move-on-way'), 0);
});

test('every menu entry, by pointer and by keys alone: only the entries that move the item, the focus on its control at its new place, and the words said', { skip: SKIP, timeout: 120_000 }, async () => {
  await open();
  // At each place: the first, the second, the middle, the one before the last, the last.
  const expect: [string, string[]][] = [
    ['Plan the launch', ['Move down', 'Move to bottom']],
    ['Hire a designer', ['Move up', 'Move down', 'Move to bottom']],
    ['Write the handbook', ['Move up', 'Move down', 'Move to top', 'Move to bottom']],
    ['Move the servers', ['Move up', 'Move down', 'Move to top']],
    ['Close the books', ['Move up', 'Move to top']],
  ];
  for (const [title, words] of expect) {
    await openMenu(title);
    assert.deepEqual(await entries(), words, title);
    assert.equal(await count('.oad-move-menu [role="separator"]'), 0, 'no rule where no other list is named');
    await page.key('Escape');
    assert.equal(await activeIs(ctl(title)), true);
  }
  // By pointer: Move down on the middle item.
  await page.mouse('move', await at(card('Write the handbook')));
  await page.settle(80);
  const c = await grip('Write the handbook');
  await page.mouse('move', c);
  await page.mouse('down', c);
  await page.mouse('up', c);
  await page.until('the menu', () => menuOpen());
  const down = await at(`window.__qa('.oad-move-entry')[1]`);
  await page.mouse('move', down);
  await page.mouse('down', down);
  await page.mouse('up', down);
  await page.settle(300);
  assert.deepEqual((await titles('Priorities')).indexOf('Write the handbook'), 3);
  assert.equal(await activeIs(ctl('Write the handbook')), true, 'the focus is on its control at its new place');
  await said('Moved to position 4 of 5.');
  // By keys alone, one entry after another, the focus staying on the control.
  const steps: [string, number, number, string][] = [
    ['Move to top', 2, 0, 'Moved to position 1 of 5.'],
    ['Move to bottom', 1, 4, 'Moved to position 5 of 5.'],
    ['Move up', 0, 3, 'Moved to position 4 of 5.'],
    ['Move down', 1, 4, 'Moved to position 5 of 5.'],
  ];
  for (const [word, downs, place, words] of steps) {
    await page.key('Enter');
    await page.until('the menu', () => menuOpen());
    for (let i = 0; i < downs; i++) await page.key('ArrowDown');
    assert.equal(await page.eval(`window.__active().textContent`), word);
    await page.key('Enter');
    await page.settle(300);
    assert.equal((await titles('Priorities')).indexOf('Write the handbook'), place, word);
    assert.equal(await activeIs(ctl('Write the handbook')), true, `after ${word} the focus is on its control`);
    await said(words);
  }
  assert.equal((await sent()).length, 5);
  await allCarriedOut();
});

test('Alt with an arrow, held down: the item goes down the list one place at a time, a press while a move waits is ignored, and it stops at the end', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  await track('Plan the launch', 'Priorities');
  await page.eval(`${ctl('Plan the launch')}.focus(), true`);
  await page.holdKey('ArrowDown', 30, 25, { alt: true });
  await page.settle(500);
  assert.equal((await titles('Priorities')).indexOf('Plan the launch'), 4);
  const seq = (await tracked()).filter((i) => i !== -1);
  for (let i = 1; i < seq.length; i++) assert.ok((seq[i] as number) >= (seq[i - 1] as number), `never back up the list (${seq.join(' ')})`);
  const places = (await sent()).map((s) => s.payload.index);
  assert.deepEqual(places, places.map((_, i) => i + 1).slice(0, places.length), 'a place at a time');
  assert.equal(places[places.length - 1], 4);
  assert.equal(await activeIs(ctl('Plan the launch')), true);
  // Up again with the same key held the other way.
  await page.holdKey('ArrowUp', 30, 25, { alt: true });
  await page.settle(500);
  assert.equal((await titles('Priorities')).indexOf('Plan the launch'), 0);
  await allCarriedOut();
});

test('an item held in place: no Move control, the others go before and after it, and the places count it', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const pinned = await key('Pinned');
  assert.equal(await page.eval(`${card('House rules')}.querySelector('.oad-move-control')`), null, 'no control');
  // Before it, by dragging "Lunch menu" (third) to the gap before "House rules" (second).
  await dragBy('Lunch menu', await gapPoint('Pinned', 1));
  await page.settle(400);
  assert.deepEqual(await titles('Pinned'), ['Read me first', 'Lunch menu', 'House rules', 'Parking']);
  // After it, by the menu: "Lunch menu" down one place.
  await openMenu('Lunch menu');
  assert.deepEqual(await entries(), ['Move up', 'Move down', 'Move to bottom']);
  await page.key('ArrowDown');
  await page.key('Enter');
  await page.settle(400);
  assert.deepEqual(await titles('Pinned'), ['Read me first', 'House rules', 'Lunch menu', 'Parking']);
  await said('Moved to position 3 of 4.');
  // "Read me first" to the bottom: three items without it, so the place is 3.
  await openMenu('Read me first');
  assert.deepEqual(await entries(), ['Move down', 'Move to bottom']);
  await page.key('ArrowDown');
  await page.key('Enter');
  await page.settle(400);
  assert.deepEqual(await titles('Pinned'), ['House rules', 'Lunch menu', 'Parking', 'Read me first']);
  assert.deepEqual(
    (await sent()).map((s) => s.payload),
    [
      { from: pinned, id: '"p3"', index: 1 },
      { from: pinned, id: '"p3"', index: 2 },
      { from: pinned, id: '"p1"', index: 3 },
    ],
  );
  // The item held in place cannot be lifted.
  await page.drag(await at(card('House rules'), 0.5, 0.5), await gapPoint('Pinned', 4));
  await page.settle(300);
  assert.equal(await count('.oad-move-lift, .oad-move-line'), 0);
  assert.equal((await sent()).length, 3);
  await allCarriedOut();
});

test('a board: to another ordered list at the top, in the middle, at the end and onto an empty one; to a list a person does not order and back', { skip: SKIP, timeout: 120_000 }, async () => {
  await open(ORDER_BOARD);
  const k = { ideas: await key('Ideas'), doing: await key('Doing'), review: await key('Review'), later: await key('Later') };
  await dragBy('Dark mode', await gapPoint('Doing', 0));
  await page.settle(400);
  assert.deepEqual(await titles('Doing'), ['Dark mode', 'Faster search', 'New sign-in']);
  await dragBy('Offline notes', await gapPoint('Doing', 2));
  await page.settle(400);
  assert.deepEqual(await titles('Doing'), ['Dark mode', 'Faster search', 'Offline notes', 'New sign-in']);
  await dragBy('Shared folders', await gapPoint('Doing', 4));
  await page.settle(400);
  assert.deepEqual(await titles('Doing'), ['Dark mode', 'Faster search', 'Offline notes', 'New sign-in', 'Shared folders']);
  assert.deepEqual(await titles('Ideas'), []);
  await dragBy('Faster search', await gapPoint('Later', 0));
  await page.settle(400);
  assert.deepEqual(await titles('Later'), ['Faster search']);
  // To Review, which a person does not order: no line over it, and the move names no place.
  await dragBy('New sign-in', await at(list('Review'), 0.5, 0.3), { hold: true });
  await page.settle(60);
  assert.equal(await count('.oad-move-line:not([hidden])'), 0, 'no line over a list a person does not order');
  await page.mouse('up', await at(list('Review'), 0.5, 0.3));
  await page.settle(400);
  assert.deepEqual(await titles('Review'), ['Export to PDF', 'Calendar view', 'New sign-in']);
  // From Review to an ordered list, by the menu: the first place there.
  await openMenu('Calendar view');
  assert.deepEqual(await entries(), ['Move to Ideas', 'Move to Doing', 'Move to Later']);
  await page.key('ArrowDown');
  await page.key('Enter');
  await page.settle(400);
  assert.deepEqual(await titles('Doing'), ['Calendar view', 'Dark mode', 'Offline notes', 'Shared folders']);
  await said('Moved to Doing.');
  assert.equal(await activeIs(ctl('Calendar view')), true);
  // From Review to an ordered list by dragging, in the middle.
  await dragBy('Export to PDF', await gapPoint('Doing', 1));
  await page.settle(400);
  assert.deepEqual(await titles('Doing'), ['Calendar view', 'Export to PDF', 'Dark mode', 'Offline notes', 'Shared folders']);
  // An ordered list's menu orders it, then names the others after a rule.
  await openMenu('Dark mode');
  assert.deepEqual(await entries(), ['Move up', 'Move down', 'Move to top', 'Move to bottom', 'Move to Ideas', 'Move to Review', 'Move to Later']);
  assert.equal(await count('.oad-move-menu [role="separator"]'), 1);
  await page.key('Escape');
  assert.deepEqual(
    (await sent()).map((s) => [s.key, s.payload]),
    [
      [k.doing, { from: k.ideas, id: '"i1"', index: 0 }],
      [k.doing, { from: k.ideas, id: '"i2"', index: 2 }],
      [k.doing, { from: k.ideas, id: '"i3"', index: 4 }],
      [k.later, { from: k.doing, id: '"d1"', index: 0 }],
      [k.review, { from: k.doing, id: '"d2"' }],
      [k.doing, { from: k.review, id: '"r2"', index: 0 }],
      [k.doing, { from: k.review, id: '"r1"', index: 1 }],
    ],
  );
  await allCarriedOut();
});

test('a click still selects and a button inside an item still presses: neither lifts nor moves the item', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.mouse('move', await at(card('Hire a designer'), 0.3, 0.3));
  await page.mouse('down', await at(card('Hire a designer'), 0.3, 0.3));
  await page.mouse('up', await at(card('Hire a designer'), 0.3, 0.3));
  await page.settle(200);
  assert.equal(await state<string>('picked'), 'g2');
  const star = await at(`${card('Hire a designer')}.querySelector('button:not(.oad-move-control)')`);
  await page.mouse('move', star);
  await page.mouse('down', star);
  await page.mouse('up', star);
  await page.settle(200);
  assert.equal(await state<number>('stars'), 1);
  assert.equal(await state<string>('picked'), 'g2', 'the button does not select');
  // A drag that starts on the button does not lift the item.
  await page.drag(star, await gapPoint('Priorities', 0));
  await page.settle(200);
  assert.deepEqual(await titles('Priorities'), GOAL_TITLES);
  assert.equal((await sent()).length, 0);
  // The keys still select.
  await page.eval(`${card('Close the books')}.focus(), true`);
  await page.key('Enter');
  await page.settle(200);
  assert.equal(await state<string>('picked'), 'g5');
});

test('a refused move inside one list: the item is back where it was, and the person is told why, as for any refused act', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  assert.equal(await page.eval(`window.__run('lock', { on: true })`), true);
  await page.eval(`window.__watch('Hire a designer')`);
  await dragBy('Hire a designer', await gapPoint('Priorities', 4));
  await page.settle(500);
  assert.deepEqual(await titles('Priorities'), GOAL_TITLES);
  assert.match(await page.eval<string>('window.__message()'), /The list is locked\. Unlock it to change the order\./);
  assert.equal(await page.eval(`window.__q('.oad-surface-messages').getAttribute('aria-live')`), 'assertive');
  assert.equal(await count('.oad-move-on-way, .oad-move-lift, [data-oad-away], [data-oad-moving]'), 0);
  assert.equal((await page.eval<{ twice: number }>('window.__watched()')).twice, 0);
  // By the menu: back, the focus on its control, no words of the moves' own.
  await openMenu('Hire a designer');
  await page.key('ArrowDown');
  await page.key('Enter');
  await page.settle(400);
  assert.deepEqual(await titles('Priorities'), GOAL_TITLES);
  assert.equal(await activeIs(ctl('Hire a designer')), true);
  assert.equal(await page.eval<string>('window.__said()'), '');
  assert.equal(await state<number>('moves'), 0);
});

test('a new tree from the app during a drag inside one list: the drag goes on, and the place sent is the one the line showed', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  await dragBy('Close the books', await gapPoint('Priorities', 2), { hold: true });
  await page.settle(60);
  assert.equal(await count('.oad-move-line:not([hidden])'), 1);
  // A goal added at the top, and then the order turned round, while the item is held.
  assert.equal(await page.eval(`window.__run('addGoal', { id: 'g0', title: 'Pay the rent' })`), true);
  assert.equal(await page.eval(`window.__run('shuffle', {})`), true);
  await page.settle(60);
  assert.equal(await count('.oad-move-lift'), 1, 'the drag goes on');
  // Now: Close the books, Move the servers, Write the handbook, Hire a designer, Plan the launch, Pay the rent. Let go before "Hire a designer".
  const to = await gapPoint('Priorities', 3);
  await page.mouse('move', to);
  await page.settle(60);
  await page.mouse('up', to);
  await page.settle(400);
  assert.deepEqual(await titles('Priorities'), ['Move the servers', 'Write the handbook', 'Close the books', 'Hire a designer', 'Plan the launch', 'Pay the rent']);
  assert.deepEqual((await sent()).map((s) => s.payload.index), [2]);
  await allCarriedOut();
});

test('the line lies under the raised copy and the menu, above the items; its faint trace lies over the copy, in the same box on every frame; the copy stays whole', { skip: SKIP, timeout: 90_000 }, async () => {
  await open(GOALS, { width: 390, height: 800 });
  const LOOK = `(() => {
    const line = window.__q('.oad-move-line:not([hidden])');
    const trace = window.__q('.oad-move-trace:not([hidden])');
    const copy = window.__q('.oad-move-lift');
    if (!line || !trace || !copy) return null;
    const z = (el) => Number(getComputedStyle(el).zIndex);
    const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(' '); };
    const b = copy.getBoundingClientRect();
    const a = line.getBoundingClientRect();
    return { line: z(line), trace: z(trace), copy: z(copy), opacity: getComputedStyle(copy).opacity, traceOpacity: getComputedStyle(trace).opacity, hidden: trace.getAttribute('aria-hidden'), lineBox: box(line), traceBox: box(trace), covered: a.top >= b.top && a.bottom <= b.bottom };
  })()`;
  // Held by its grip and moved across the gaps: on every frame looked at, the trace has the line's box.
  await page.mouse('move', await at(card('Close the books'), 0.5, 0.5));
  await page.settle(60);
  const from = await grip('Close the books');
  await page.mouse('move', from);
  await page.mouse('down', from);
  const boxes: string[] = [];
  for (const gap of [3, 2, 1, 0]) {
    const to = await gapPoint('Priorities', gap);
    for (let i = 1; i <= 4; i++) {
      await page.mouse('move', { x: to.x, y: to.y + (4 - i) * 6 });
      await sleep(16);
    }
    await page.settle(20);
    const look = await page.eval<{ line: number; trace: number; copy: number; opacity: string; traceOpacity: string; hidden: string; lineBox: string; traceBox: string; covered: boolean } | null>(LOOK);
    assert.ok(look !== null, `the line and its trace show at gap ${gap}`);
    assert.equal(look.traceBox, look.lineBox, `the trace has the line's box at gap ${gap}`);
    assert.ok(look.line < look.copy && look.copy < look.trace, 'the line under the copy, the trace over it');
    assert.ok(look.line > 1000, 'the line stands above the list and its items');
    assert.equal(look.opacity, '1', 'the held copy is whole');
    assert.equal(look.traceOpacity, '0.25');
    assert.equal(look.hidden, 'true');
    if (gap === 1) assert.equal(look.covered, true, 'at 390 px the copy, held by its grip at the gap, covers the line');
    boxes.push(look.lineBox);
  }
  assert.equal(new Set(boxes).size, 4, 'the line and its trace followed the pointer to each gap');
  await page.mouse('up', await gapPoint('Priorities', 0));
  await page.settle(400);
  assert.equal(await count('.oad-move-line, .oad-move-trace'), 0, 'both go with the drag');
  await openMenu('Close the books');
  const menu = await page.eval<{ z: number; opacity: string }>(`(() => { const m = window.__q('.oad-move-menu'); return { z: Number(getComputedStyle(m).zIndex), opacity: getComputedStyle(m).opacity }; })()`);
  assert.ok(menu.z > 2147482999, 'the menu stands above the line');
  assert.equal(menu.opacity, '1');
  await page.key('Escape');
  await allCarriedOut();
});

test('at 390 px by touch: a tap on the control opens the menu, a drag from it lifts the item and shows the line, and a swipe on the item scrolls', { skip: SKIP, timeout: 90_000 }, async () => {
  await open(GOALS, { width: 390, height: 420, touch: true });
  await page.tap(await grip('Hire a designer'));
  await page.until('the menu', () => menuOpen());
  assert.deepEqual(await entries(), ['Move up', 'Move down', 'Move to bottom']);
  await page.tap(await at(card('Plan the launch'), 0.2, 0.2));
  await page.settle(200);
  assert.equal(await menuOpen(), false);
  // A drag from the control: the line shows where it will stand.
  const from = await grip('Plan the launch');
  const to = await gapPoint('Priorities', 2);
  await page.touch('start', from);
  for (let i = 1; i <= 12; i++) {
    await page.touch('move', { x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 });
    await sleep(16);
  }
  await page.settle(60);
  assert.equal(await count('.oad-move-lift'), 1, 'lifted');
  assert.equal(await count('.oad-move-line:not([hidden])'), 1, 'the line shows');
  await page.touch('end', to);
  await page.settle(400);
  assert.deepEqual((await titles('Priorities')).slice(0, 2), ['Hire a designer', 'Plan the launch']);
  // A swipe on an item scrolls the page and moves nothing.
  const before = await page.eval<number>(`(() => { let s = 0; for (const el of [document.scrollingElement, ...window.__qa('*')]) s += el.scrollTop || 0; return s; })()`);
  await page.swipe(await at(card('Write the handbook'), 0.3, 0.7), await at(card('Write the handbook'), 0.3, 0.1));
  await page.settle(300);
  const after = await page.eval<number>(`(() => { let s = 0; for (const el of [document.scrollingElement, ...window.__qa('*')]) s += el.scrollTop || 0; return s; })()`);
  assert.ok(after > before, `scrolled (${before} to ${after})`);
  assert.equal((await sent()).length, 1);
  assert.equal(await count('.oad-move-lift'), 0);
  await allCarriedOut();
});

test('with less motion asked for: a drag and the menu move the item at once, with no glide', { skip: SKIP, timeout: 90_000 }, async () => {
  await open(GOALS, { reduced: true });
  await dragBy('Move the servers', await gapPoint('Priorities', 0), { hold: true });
  await page.settle(40);
  assert.equal(await page.eval(`getComputedStyle(window.__q('.oad-move-lift')).opacity`), '1', 'the held copy is whole');
  assert.equal(await count('.oad-move-trace:not([hidden])'), 1, 'the trace of the line shows over it');
  await page.mouse('up', await gapPoint('Priorities', 0));
  await page.settle(40);
  assert.equal(await count('.oad-move-lift'), 0, 'no copy glides');
  await page.settle(300);
  assert.equal((await titles('Priorities'))[0], 'Move the servers');
  await openMenu('Move the servers');
  await page.key('Enter');
  await page.settle(300);
  assert.equal((await titles('Priorities'))[1], 'Move the servers');
  assert.equal(await activeIs(ctl('Move the servers')), true);
  await allCarriedOut();
});
