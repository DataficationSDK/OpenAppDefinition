/**
 * Lists that move items, as an app writes them: a real definition under
 * the real runtime, drawn by the real shell in headless Chrome, with real
 * pointer, touch and key input. The lists join the moves themselves, from
 * what the presenter says of them, and a move reaches the app as `move` on
 * the list the item lands in. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from './move-harness.ts';
import type { Point } from './move-harness.ts';
import { PLAN_BOARD, TASK_BOARD } from './move-list-fixture.ts';

let page: MovePage;

before(async () => {
  if (SKIP === false) page = await MovePage.start('test/move-list-page.ts');
});
after(async () => {
  if (SKIP === false) await page.stop();
});

async function open(definition: Record<string, unknown> = TASK_BOARD, options: { width?: number; height?: number; touch?: boolean; frame?: number; mode?: 'light' | 'dark' } = {}): Promise<void> {
  await page.size(options.width ?? 1280, options.height ?? 900, { touch: options.touch === true });
  await page.media([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.open({ definition, mode: options.mode ?? 'light' }, options.frame === undefined ? {} : { frame: options.frame });
  await page.settle();
}

const card = (title: string): string => `window.__card(${JSON.stringify(title)})`;
const ctl = (title: string): string => `${card(title)}.querySelector(':scope > .oad-move-control')`;
const list = (label: string): string => `window.__list(${JSON.stringify(label)})`;
const titles = (label: string): Promise<string[]> => page.eval<string[]>(`window.__titles(${JSON.stringify(label)})`);
const state = <T>(name: string): Promise<T> => page.eval<T>(`window.__state()[${JSON.stringify(name)}]`);
const sent = (): Promise<{ key: string; payload: { from: string; id: string } }[]> => page.eval('window.__sent');
const key = (label: string): Promise<string> => page.eval<string>(`window.__listKey(${JSON.stringify(label)})`);
const at = async (expression: string, fx = 0.5, fy = 0.5): Promise<Point> => MovePage.at(await page.box(expression), fx, fy);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const count = (selector: string): Promise<number> => page.eval<number>(`window.__qa(${JSON.stringify(selector)}).length`);
const activeIs = (expression: string): Promise<boolean> => page.eval<boolean>(`window.__active() === ${expression}`);
const menuOpen = (): Promise<boolean> => page.eval<boolean>(`window.__q('.oad-move-menu:not([hidden])') !== null`);
const entries = (): Promise<string[]> => page.eval<string[]>(`window.__qa('.oad-move-menu .oad-move-entry').map((e) => e.textContent)`);

test('a list whose items may go elsewhere gives each a Move control named by its first line of text, and a drag reaches the app once, through the list it lands in', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  assert.equal(await page.eval(`${ctl('Write the release notes')}.getAttribute('aria-label')`), 'Move Write the release notes');
  assert.equal(await page.eval(`${ctl('Pick a date for the beta')}.getAttribute('aria-label')`), 'Move Pick a date for the beta');
  await page.drag(await at(card('Pick a date for the beta'), 0.3, 0.3), await at(list('Doing'), 0.5, 0.6));
  await page.settle(300);
  assert.deepEqual(await titles('Doing'), ['Pick a date for the beta', 'Fix the slow first load', 'Translate the sign-in page']);
  assert.equal(await state<number>('moves'), 1);
  const s = await sent();
  assert.equal(s.length, 1);
  assert.equal(s[0]?.key, await key('Doing'));
  assert.deepEqual(s[0]?.payload, { from: await key('To do'), id: '"c2"' });
  assert.equal(await page.eval(`window.__qa('.oad-move-on-way, .oad-move-lift').length`), 0);
  // In this host the session publishes the new tree before it answers; the moves do not depend on that order.
  assert.deepEqual(await page.eval('window.__order'), ['sent', 'tree', 'answer']);
});

test('the menu by pointer moves an item once, gives the focus to its control in the new list and says where it went', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  await page.mouse('move', await at(card('Write the release notes')));
  await page.settle();
  await page.mouse('move', await at(ctl('Write the release notes')));
  await page.mouse('down', await at(ctl('Write the release notes')));
  await page.mouse('up', await at(ctl('Write the release notes')));
  await page.until('the menu', () => menuOpen());
  assert.deepEqual(await entries(), ['Move to Doing', 'Move to Done', 'Move to Blocked']);
  const blocked = await at(`window.__qa('.oad-move-menu .oad-move-entry')[2]`);
  await page.mouse('move', blocked);
  await page.mouse('down', blocked);
  await page.mouse('up', blocked);
  await page.settle(300);
  assert.deepEqual(await titles('Blocked'), ['Write the release notes']);
  assert.equal(await state<number>('moves'), 1);
  assert.equal((await sent()).length, 1);
  assert.equal((await sent())[0]?.key, await key('Blocked'));
  assert.equal(await activeIs(ctl('Write the release notes')), true, 'the focus is on its control in the new list');
  assert.equal(await page.eval(`${card('Write the release notes')}.closest('.oad-c-list') === ${list('Blocked')}`), true);
  await page.until('the words', async () => (await page.eval<string>('window.__said()')) === 'Moved to Blocked.');
  assert.equal(await state<string>('picked'), '', 'pressing the control and the menu picked nothing');
});

test('the menu by keys alone: from the card, Tab reaches its Flag button and then its Move control; Enter opens the menu and picks an entry', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  await page.eval(`${card('Fix the slow first load')}.focus(), true`);
  await page.key('Tab');
  assert.equal(await page.eval<string>(`window.__active().textContent`), 'Flag');
  await page.key('Tab');
  assert.equal(await activeIs(ctl('Fix the slow first load')), true);
  await page.settle(250);
  assert.equal(await page.eval(`getComputedStyle(${ctl('Fix the slow first load')}).opacity`), '1', 'the control shows while it holds the focus');
  await page.key('Enter');
  await page.until('the menu', () => menuOpen());
  assert.deepEqual(await entries(), ['Move to To do', 'Move to Done', 'Move to Blocked']);
  await page.key('ArrowDown');
  await page.key('Enter');
  await page.settle(300);
  assert.deepEqual(await titles('Done'), ['Fix the slow first load', 'Round the totals in reports', 'Keep the last filter']);
  assert.equal(await state<number>('moves'), 1);
  assert.equal((await sent()).length, 1);
  assert.equal(await activeIs(ctl('Fix the slow first load')), true);
  await page.until('the words', async () => (await page.eval<string>('window.__said()')) === 'Moved to Done.');
  // Escape closes a menu and gives the focus back to its control.
  await page.key('Enter');
  await page.until('the menu', () => menuOpen());
  await page.key('Escape');
  await page.settle();
  assert.equal(await menuOpen(), false);
  assert.equal(await activeIs(ctl('Fix the slow first load')), true);
});

test('a click still selects, the keys still select, and a button inside a card presses; none of them drags or moves', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const c = await at(card('Translate the sign-in page'), 0.3, 0.3);
  await page.mouse('move', c);
  await page.mouse('down', c);
  await page.mouse('up', c);
  await page.settle(200);
  assert.equal(await state<string>('picked'), 'c4');
  // A press that moves less than the threshold is still a click.
  const d = await at(card('Write the release notes'), 0.3, 0.3);
  await page.drag(d, { x: d.x + 3, y: d.y + 2 }, { steps: 3 });
  await page.settle(200);
  assert.equal(await state<string>('picked'), 'c1');
  await page.eval(`${card('Fix the slow first load')}.focus(), true`);
  await page.key('Enter');
  await page.settle(200);
  assert.equal(await state<string>('picked'), 'c3');
  await page.key('ArrowDown');
  assert.equal(await activeIs(card('Translate the sign-in page')), true);
  const flag = await at(`${card('Pick a date for the beta')}.querySelector('button.oad-btn')`);
  await page.drag(flag, { x: flag.x + 200, y: flag.y + 40 });
  await page.settle(200);
  assert.equal(await count('.oad-move-lift'), 0, 'a press on a button never lifts the card');
  await page.mouse('move', flag);
  await page.mouse('down', flag);
  await page.mouse('up', flag);
  await page.settle(200);
  const cards = await state<{ id: string; flagged: boolean }[]>('cards');
  assert.equal(cards.find((x) => x.id === 'c2')?.flagged, true);
  assert.equal(await state<string>('picked'), 'c3', 'the button press picked nothing');
  assert.equal(await state<number>('moves'), 0);
  assert.equal((await sent()).length, 0);
});

test('an item without a key of its own has no Move control and cannot be lifted', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  assert.equal(await page.eval(`${ctl('Read the board rules')} === null`), true);
  assert.equal(await page.eval(`${card('Read the board rules')}.hasAttribute('data-oad-movable')`), false);
  await page.drag(await at(card('Read the board rules'), 0.3, 0.3), await at(list('Doing'), 0.5, 0.6), { hold: true });
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 0);
  await page.mouse('up', await at(list('Doing'), 0.5, 0.6));
  await page.settle(200);
  assert.equal((await sent()).length, 0);
  // Its neighbors are still named, by their first lines of text.
  assert.equal(await page.eval(`${ctl('Pick a date for the beta')}.getAttribute('aria-label')`), 'Move Pick a date for the beta');
});

test('a list in a dialog moves items only within the dialog, and the lists behind it take no part while it is open', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const b = await at(`window.__qa('button.oad-btn').find((e) => e.textContent === 'Sort the inbox')`);
  await page.mouse('move', b);
  await page.mouse('down', b);
  await page.mouse('up', b);
  await page.until('the dialog', () => page.eval<boolean>(`window.__list('Inbox') !== null && window.__card('Answer the survey') !== null`));
  await page.settle(300);
  assert.equal(await page.eval(`${ctl('Write the release notes')} === null || ${ctl('Write the release notes')}.hidden`), true, 'behind the dialog nothing can be moved');
  await page.eval(`${ctl('Answer the survey')}.click(), true`);
  await page.until('the menu', () => menuOpen());
  assert.deepEqual(await entries(), ['Move to Later']);
  await page.key('Enter');
  await page.settle(300);
  assert.deepEqual(await titles('Later'), ['Answer the survey']);
  assert.equal((await sent())[0]?.key, await key('Later'));
  assert.equal(await page.eval(`window.__q('.oad-move-menu') === null || window.__q('.oad-move-menu').closest('.oad-c-dialog') !== null`), true);
  // A drag inside the dialog works too, and a drag out of it goes nowhere.
  await page.drag(await at(card('Order new badges'), 0.3, 0.3), await at(list('Later'), 0.5, 0.7));
  await page.settle(300);
  assert.deepEqual(await titles('Later'), ['Answer the survey', 'Order new badges']);
  assert.equal(await state<number>('moves'), 2);
});

test('a refusal: the fourth card for Done goes back where it was, and the reason is shown and said as for any refused act', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  await page.drag(await at(card('Fix the slow first load'), 0.3, 0.3), await at(list('Done'), 0.5, 0.5));
  await page.settle(300);
  assert.equal((await titles('Done')).length, 3);
  await page.eval(`window.__watch('Translate the sign-in page')`);
  await page.drag(await at(card('Translate the sign-in page'), 0.3, 0.3), await at(list('Done'), 0.5, 0.5));
  await page.settle(500);
  assert.deepEqual(await titles('Doing'), ['Translate the sign-in page']);
  assert.equal((await titles('Done')).length, 3);
  assert.equal(await state<number>('moves'), 1);
  assert.equal((await sent()).length, 2);
  assert.match(await page.eval<string>('window.__message()'), /Done holds three cards at most\. Finish one before adding another\./);
  assert.equal(await page.eval(`window.__q('.oad-surface-messages').getAttribute('aria-live')`), 'assertive');
  assert.equal(await count('.oad-move-on-way, .oad-move-lift, [data-oad-away], [data-oad-moving]'), 0);
  const w = await page.eval<{ seq: string[]; twice: number }>('window.__watched()');
  assert.equal(w.twice, 0, 'never seen twice');
  assert.equal(w.seq.includes('Done'), false, 'never drawn in Done');
  // By the menu the focus stays on the control, and the moves add no words of their own.
  await page.eval(`${ctl('Translate the sign-in page')}.focus(), true`);
  await page.key('Enter');
  await page.until('the menu', () => menuOpen());
  await page.key('ArrowDown');
  await page.key('Enter');
  await page.settle(400);
  assert.deepEqual(await titles('Doing'), ['Translate the sign-in page']);
  assert.equal(await activeIs(ctl('Translate the sign-in page')), true);
  assert.equal(await page.eval<string>('window.__said()'), '');
});

test('on its way: until the app answers the item stands in the list it went to and is hidden where it was; lifting it shifts nothing', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  await page.eval('window.__hold(true)');
  const empty = await page.box(`${list('Blocked')}.querySelector('.oad-c-empty')`);
  assert.ok(empty.height >= 44, `an empty list is a card high: ${empty.height}`);
  const blocked = (await page.box(list('Blocked'))).height;
  const h0 = await page.eval<number>('window.__heights.length');
  await page.eval(`window.__watch('Write the release notes')`);
  const target = await at(list('Blocked'), 0.5, 0.5);
  await page.drag(await at(card('Write the release notes'), 0.3, 0.3), target, { hold: true });
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1);
  assert.equal(await page.eval(`${list('Blocked')}.hasAttribute('data-oad-target')`), true, 'the empty list is marked as the place to let go');
  assert.equal((await page.box(list('Blocked'))).height, blocked, 'the empty list keeps its height while an item is lifted');
  const heights = await page.eval<number[]>(`window.__heights.slice(${h0})`);
  assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `lifting shifts nothing: ${[...new Set(heights)].join(', ')}`);
  await page.mouse('up', target);
  await page.settle(300);
  assert.equal(await page.eval(`${list('Blocked')}.querySelector('.oad-move-on-way') !== null`), true, 'the copy stands in Blocked');
  assert.equal(await page.eval(`window.__qa('[data-oad-away]').length`), 1);
  assert.equal(await page.eval(`window.__qa('[aria-busy="true"]').length`), 1);
  assert.equal(await state<number>('moves'), 0);
  await page.eval('window.__hold(false)');
  await page.eval('window.__release()');
  await page.settle(300);
  assert.deepEqual(await titles('Blocked'), ['Write the release notes']);
  assert.equal(await count('.oad-move-on-way, [data-oad-away], [aria-busy="true"]'), 0);
  const w = await page.eval<{ seq: string[]; twice: number; longestGone: number }>('window.__watched()');
  assert.equal(w.twice, 0, `never seen twice: ${w.seq.join(' > ')}`);
  assert.ok(w.longestGone <= 1, 'never gone longer than a frame');
  assert.equal(w.seq.lastIndexOf('To do') < w.seq.indexOf('on its way'), true, `never back in To do after it left: ${w.seq.join(' > ')}`);
});

test('a move that succeeds is never drawn in its old list again, whether the answer or the new tree comes first', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  for (const [title, to] of [['Pick a date for the beta', 'Doing'], ['Keep the last filter', 'To do']] as const) {
    await page.eval(`window.__watch(${JSON.stringify(title)})`);
    await page.drag(await at(card(title), 0.3, 0.3), await at(list(to), 0.5, 0.5));
    await page.settle(400);
    const w = await page.eval<{ seq: string[]; twice: number }>('window.__watched()');
    assert.equal(w.seq[w.seq.length - 1], to, w.seq.join(' > '));
    const first = w.seq.findIndex((x) => x === 'raised');
    assert.deepEqual([...new Set(w.seq.slice(first + 1))].filter((x) => x !== 'raised' && x !== 'on its way' && x !== 'nowhere'), [to], `after the drag only the new list: ${w.seq.join(' > ')}`);
    assert.equal(w.twice, 0);
  }
});

test('a new tree from the app during a drag: a card added above keeps the drag on the same card; the card taken away ends it without a word', { skip: SKIP, timeout: 90_000 }, async () => {
  await open();
  const from = await at(card('Pick a date for the beta'), 0.3, 0.3);
  const to = await at(list('Doing'), 0.5, 0.7);
  await page.drag(from, { x: from.x + 120, y: from.y + 30 }, { hold: true });
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1);
  await page.eval(`window.__run('addCard', { id: 'n1', title: 'A new card' })`);
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'still dragging');
  await page.mouse('move', to);
  await sleep(40);
  await page.mouse('up', to);
  await page.settle(300);
  assert.deepEqual((await sent()).map((x) => x.payload.id), ['"c2"']);
  assert.equal((await titles('Doing')).includes('Pick a date for the beta'), true);
  assert.deepEqual(await titles('To do'), ['A new card', 'Write the release notes', 'Read the board rules']);
  const f2 = await at(card('Write the release notes'), 0.3, 0.3);
  await page.drag(f2, { x: f2.x + 120, y: f2.y + 30 }, { hold: true });
  await page.settle();
  await page.eval(`window.__run('removeCard', { id: 'c1' })`);
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 0, 'the drag ended');
  await page.mouse('up', to);
  await page.settle(200);
  assert.equal((await sent()).length, 1);
});

test('two lists whose items share keys: the item is told apart by its list during a drag, on its way and on arrival', { skip: SKIP, timeout: 90_000 }, async () => {
  await open(PLAN_BOARD);
  await page.drag(await at(card('Backlog one'), 0.3, 0.5), await at(list('Sprint'), 0.5, 0.8), { hold: true });
  await page.settle();
  assert.equal(await page.eval(`${card('Sprint one')}.hasAttribute('data-oad-lifted')`), false, 'the item of the same key in Sprint is not lifted');
  assert.equal(await page.eval(`window.__qa('[data-oad-lifted]').length`), 1);
  await page.eval('window.__hold(true)');
  await page.mouse('up', await at(list('Sprint'), 0.5, 0.8));
  await page.settle(200);
  assert.equal(await page.eval(`window.__qa('[data-oad-away]').length`), 1);
  assert.equal(await page.eval(`window.__qa('[data-oad-away]')[0].textContent`), 'Backlog one');
  assert.equal(await page.eval(`${card('Sprint one')}.hasAttribute('data-oad-moving') || ${card('Sprint one')}.hasAttribute('aria-busy')`), false, 'the item of the same key in Sprint is not taken as on its way');
  assert.equal(await page.eval(`${ctl('Sprint one')}.getAttribute('aria-disabled')`), null);
  await page.eval('window.__hold(false)');
  await page.eval('window.__release()');
  await page.settle(300);
  assert.deepEqual(await titles('Sprint'), ['Sprint one', 'Sprint three', 'Backlog one']);
  assert.deepEqual(await titles('Backlog'), ['Backlog two']);
  assert.equal(await count('.oad-move-on-way, [data-oad-away], [aria-busy="true"]'), 0);
  assert.deepEqual((await sent()).map((x) => x.payload.id), ['"1"']);
  assert.equal((await sent())[0]?.key, await key('Sprint'));
  // The other way, by the menu: "Sprint one" goes to the backlog, and the backlog's own items stay.
  await page.eval(`${ctl('Sprint one')}.click(), true`);
  await page.until('the menu', () => menuOpen());
  await page.key('Enter');
  await page.settle(300);
  assert.deepEqual(await titles('Backlog'), ['Backlog two', 'Sprint one']);
  assert.equal(await state<number>('moves'), 2);
});

test('the Move control stands on the middle of the first line: a heading, a one-line item, a line in a tall card', { skip: SKIP, timeout: 60_000 }, async () => {
  for (const [definition, title] of [[TASK_BOARD, 'Fix the slow first load'], [PLAN_BOARD, 'Backlog two'], [TASK_BOARD, 'Pick a date for the beta']] as const) {
    await open(definition);
    const off = await page.eval<number>(`(() => {
      const li = ${card(title)};
      const text = li.querySelector('.oad-c-text');
      const r = document.createRange();
      r.selectNodeContents(text.firstChild);
      const line = r.getClientRects()[0];
      const c = li.querySelector(':scope > .oad-move-control').getBoundingClientRect();
      return (c.top + c.height / 2) - (line.top + line.height / 2);
    })()`);
    assert.ok(Math.abs(off) <= 1.5, `${title}: ${off}`);
  }
});

test('touch on a narrow screen: one column, the control always shows, a tap opens the menu, a drag from the control lifts the card, a swipe on the card scrolls', { skip: SKIP, timeout: 90_000 }, async () => {
  await open(TASK_BOARD, { width: 390, height: 700, touch: true });
  const a = await page.box(list('To do'));
  const b = await page.box(list('Doing'));
  assert.ok(b.top >= a.bottom, 'the lists fall to one column');
  assert.equal(await page.eval(`getComputedStyle(${ctl('Write the release notes')}).opacity`), '1');
  await page.tap(await at(ctl('Write the release notes')));
  await page.until('the menu', () => menuOpen());
  await page.key('Escape');
  await page.settle();
  const c = await page.box(card('Pick a date for the beta'));
  const before = await page.eval<number>('document.scrollingElement.scrollTop');
  await page.swipe(MovePage.at(c, 0.3, 0.6), { x: c.left + c.width * 0.3, y: c.top + c.height * 0.6 - 200 });
  await page.settle(400);
  assert.ok((await page.eval<number>('document.scrollingElement.scrollTop')) > before + 50, 'the page scrolled');
  assert.equal(await count('.oad-move-lift'), 0);
  await page.eval('document.scrollingElement.scrollTop = 0');
  await page.settle();
  const grip = await at(ctl('Pick a date for the beta'));
  const to = await at(list('Doing'), 0.5, 0.5);
  await page.touch('start', grip);
  for (let i = 1; i <= 12; i++) {
    await page.touch('move', { x: grip.x + ((to.x - grip.x) * i) / 12, y: grip.y + ((to.y - grip.y) * i) / 12 });
    await sleep(16);
  }
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'dragging by touch');
  await page.touch('end', to);
  await page.settle(300);
  assert.equal((await titles('Doing')).includes('Pick a date for the beta'), true);
  assert.equal((await sent()).length, 1);
});

test('less motion: an item let go lands at once, with nothing gliding', { skip: SKIP, timeout: 60_000 }, async () => {
  await open();
  await page.media([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.drag(await at(card('Pick a date for the beta'), 0.3, 0.3), await at(list('Doing'), 0.5, 0.6));
  await page.eval('new Promise((r) => requestAnimationFrame(() => r(true)))');
  assert.equal(await count('.oad-move-lift, [data-oad-gliding]'), 0);
  await page.settle(200);
  assert.equal((await titles('Doing')).includes('Pick a date for the beta'), true);
});

test('in a frame: a drag goes on when the page around the frame takes the focus, and a pointer let go outside the frame puts the item back', { skip: SKIP, timeout: 90_000 }, async () => {
  await page.size(1280, 900);
  await page.open({ definition: TASK_BOARD, mode: 'light' }, { frame: 700 });
  await page.settle();
  const from = await at(card('Pick a date for the beta'), 0.3, 0.3);
  const to = await at(list('Doing'), 0.5, 0.6);
  await page.drag(from, { x: from.x + 100, y: from.y + 20 }, { hold: true });
  await page.settle();
  await page.top(`(() => { const p = document.querySelector('p'); p.tabIndex = -1; p.focus(); return document.activeElement === p; })()`);
  await page.settle();
  assert.equal(await count('.oad-move-lift'), 1, 'the drag goes on');
  await page.mouse('move', to);
  await sleep(40);
  await page.mouse('up', to);
  await page.settle(300);
  assert.equal((await titles('Doing')).includes('Pick a date for the beta'), true);
  // Pressed, out of the frame, let go there: the item goes back, and nothing is sent.
  const f2 = await at(card('Write the release notes'), 0.3, 0.3);
  await page.drag(f2, { x: f2.x, y: -40 }, { hold: true });
  await page.mouse('up', { x: f2.x, y: -40 });
  await page.mouse('move', { x: f2.x, y: 40 });
  await page.settle(400);
  assert.equal(await count('.oad-move-lift'), 0);
  assert.equal((await titles('To do')).includes('Write the release notes'), true);
  assert.equal((await sent()).length, 1);
});

test('a list without a move group is drawn as before: no marks, no controls, no words of the moves', { skip: SKIP, timeout: 60_000 }, async () => {
  const plain = JSON.parse(JSON.stringify(PLAN_BOARD).replaceAll('"moveGroup":"plan",', '')) as Record<string, unknown>;
  await open(plain);
  assert.equal(await count('[data-oad-movable], [data-oad-place], .oad-move-control, .oad-move-live'), 0);
});
