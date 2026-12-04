/**
 * The permission sheet in short windows, in a real browser, over the sample
 * that asks the most (Expense filing: three requests on its sheet when it
 * opens, two more asked later). From 200 to 480 pixels tall and from 280
 * pixels wide, and at twice the size (a 1280 by 800 window zoomed to 200%),
 * both buttons are in the window and a real press on either answers the
 * sheet, with every request's details closed and open. The keyboard reaches
 * every control of the sheet, each in view when it has the focus and never
 * under the bar of buttons, and never leaves the sheet. By touch the sheet
 * scrolls and a tap answers it. A press that comes too soon brings the line
 * that says to press again, and neither button moves by a pixel, on the
 * page or inside a frame. Drawn inside a frame of a page, and over an
 * app in Arabic, the same holds. At ordinary sizes the sheet keeps its
 * stacked buttons and its own scrolling list of requests. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MovePage, SKIP } from './move-harness.ts';
import type { Box } from './move-harness.ts';
import { example, readJson, repo } from './helpers.ts';

let page: MovePage;

before(async () => {
  if (SKIP !== false) return;
  page = await MovePage.start('test/sheet-page.ts');
});

after(async () => {
  if (page !== undefined) await page.stop();
});

const catalogs = readdirSync(join(repo, 'examples/catalogs'))
  .filter((f) => /\.oad(catalog|design)\.json$/.test(f))
  .map((f) => readJson(join(repo, 'examples/catalogs', f)));

/** The sample whose sheet asks the most, with what its providers answer from. */
function expenses(): Record<string, unknown> {
  const { definition, sample } = example('expense-agent');
  return { definition, sample, catalogs };
}

/** Front desk, which shows itself in Arabic to a person who reads Arabic, here with one request so that it has a sheet. */
function frontDesk(): Record<string, unknown> {
  const { definition, sample } = example('front-desk');
  const d = definition as unknown as Record<string, unknown>;
  d['capabilities'] = { notify: { contract: 'core:notify', description: 'Tells the desk when a visitor arrives.' } };
  d['grants'] = { tellDesk: { capability: 'notify', scopes: ['notify.self'], reason: 'Tell you when a visitor signs in at the desk.' } };
  return { definition: d, sample, catalogs, languages: ['ar'] };
}

/** A small app of one view that asks one thing, as an app made in a chat is: its placeholder while it opens is short. */
function little(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.little',
    version: '1.0.0',
    meta: { name: 'Little list', description: 'A short list.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you about your list.' } },
    grants: { tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you, and the people you share it with, when the list is done.' } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Little list', body: { control: 'core:text', props: { value: 'Nothing to do.' } } } } } },
  };
}

const ALLOW = `window.__q('dialog.oad-sheet-dialog [data-action="confirm"]')`;
const NOT_NOW = `window.__q('dialog.oad-sheet-dialog [data-action="decline"]')`;

/**
 * Where an element is: inside the window, and whether a press at its middle
 * reaches it (nothing is drawn over it there).
 */
const PLACE = `(el) => {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  let a = document.elementFromPoint(x, y);
  while (a && a.shadowRoot) { const b = a.shadowRoot.elementFromPoint(x, y); if (!b || b === a) break; a = b; }
  return { inside: r.top >= -0.5 && r.left >= -0.5 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5, reached: a === el || el.contains(a), top: Math.round(r.top), bottom: Math.round(r.bottom) };
}`;

interface Place {
  inside: boolean;
  reached: boolean;
  top: number;
  bottom: number;
}

async function placeOf(expression: string): Promise<Place> {
  return page.eval<Place>(`(${PLACE})(${expression})`);
}

async function bothInView(what: string): Promise<void> {
  for (const [name, expression] of [['the approving button', ALLOW], ['"Not now"', NOT_NOW]] as const) {
    const p = await placeOf(expression);
    assert.ok(p.inside, `${what}: ${name} is inside the window (${p.top} to ${p.bottom})`);
    assert.ok(p.reached, `${what}: a press at the middle of ${name} reaches it`);
  }
}

async function openAllDetails(): Promise<number> {
  const n = await page.eval<number>(`(() => { const t = window.__qa('dialog.oad-sheet-dialog [data-action="details"]'); for (const b of t) b.click(); return t.length; })()`);
  await page.settle(100);
  return n;
}

async function press(expression: string): Promise<void> {
  const at = MovePage.at(await page.box(expression));
  await page.mouse('move', at);
  await page.mouse('down', at);
  await page.mouse('up', at);
}

const sheetOpen = (): Promise<boolean> => page.eval<boolean>(`window.__q('dialog.oad-sheet-dialog') !== null`);

async function answered(what: string): Promise<void> {
  await page.until(`${what}: the sheet to close`, async () => !(await sheetOpen()));
}

const SIZES: [number, number, number][] = [];
for (const w of [280, 360, 640]) for (const h of [200, 240, 280, 320, 400, 480]) SIZES.push([w, h, 1]);
// A window of 1280 by 800 at 200%: the page is 640 by 400.
SIZES.push([640, 400, 2]);

test('from 200 to 480 pixels tall, both buttons are in the window with the details closed and open, and a real press on either answers the sheet', { skip: SKIP }, async () => {
  let i = 0;
  for (const [w, h, scale] of SIZES) {
    const what = `${w} by ${h}${scale === 1 ? '' : ` at ${scale * 100}%`}`;
    await page.size(w, h, { scale });
    await page.open(expenses());
    await page.settle(100);
    assert.equal(await page.eval<number>(`window.__qa('dialog.oad-sheet-dialog section.oad-request').length`), 3, `${what}: the sheet asks three things`);
    await bothInView(`${what}, details closed`);
    assert.equal(await openAllDetails(), 3);
    await bothInView(`${what}, every request's details open`);
    // Past the half second in which the approving button ignores a press.
    await page.settle(650);
    if (i % 2 === 0) {
      await press(NOT_NOW);
      await answered(what);
    } else {
      await press(ALLOW);
      await answered(what);
      await page.until(`${what}: the app to open`, () => page.eval<boolean>(`window.__q('.oad-view') !== null`));
    }
    i++;
  }
});

/** The controls of the sheet the keyboard can reach, in the order the browser gives them. */
const CONTROLS = `window.__qa('dialog.oad-sheet-dialog :is(button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"]))').filter((el) => !el.disabled && el.closest('[hidden]') === null && el.getClientRects().length > 0)`;

/**
 * Whether the focused control is in view: inside the window and the sheet's
 * own view, and clear of the bar unless it is in the bar. A control taller
 * than the room above the bar (a request's whole head, on a very small
 * window) is in view when it fills that room.
 */
const FOCUSED = `(() => {
  const el = window.__active();
  const dialog = window.__q('dialog.oad-sheet-dialog');
  if (!el || !dialog.contains(el)) return { inSheet: false };
  const r = el.getBoundingClientRect();
  const view = window.__q('.oad-sheet').getBoundingClientRect();
  const bar = window.__q('.oad-sheet-answer');
  const inBar = bar.contains(el);
  const barTop = getComputedStyle(bar).display === 'contents' ? view.bottom : bar.getBoundingClientRect().top;
  const top = Math.max(view.top, 0), floor = Math.min(inBar ? view.bottom : barTop, innerHeight);
  const shown = Math.min(r.bottom, floor) - Math.max(r.top, top);
  return { inSheet: true, index: (${CONTROLS}).indexOf(el), name: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 40), seen: shown >= Math.min(r.height, floor - top) - 1, at: [Math.round(r.top), Math.round(r.bottom), Math.round(top), Math.round(floor)].join(' ') };
})()`;

test('in a short window Tab reaches every control of the sheet, each in view and clear of the bar when it has the focus, and never leaves the sheet', { skip: SKIP }, async () => {
  for (const [w, h] of [[360, 240], [640, 280], [280, 200]] as const) {
    await page.size(w, h);
    await page.open(expenses());
    await page.settle(100);
    await openAllDetails();
    const count = await page.eval<number>(`(${CONTROLS}).length`);
    assert.ok(count > 12, `${w} by ${h}: the open sheet has many controls (${count})`);
    const seen = new Set<number>();
    for (let k = 0; k <= count; k++) {
      await page.key('Tab');
      await page.settle(40);
      const f = await page.eval<{ inSheet: boolean; index: number; name: string; seen: boolean; at: string }>(FOCUSED);
      assert.ok(f.inSheet, `${w} by ${h}: Tab ${k + 1} stays in the sheet`);
      assert.ok(f.seen, `${w} by ${h}: "${f.name}" is in view when it has the focus (its top and bottom, the view's: ${f.at})`);
      if (k < count) seen.add(f.index);
      else assert.equal(f.index, 0, 'after the last control Tab comes back to the first');
    }
    assert.equal(seen.size, count, `${w} by ${h}: every control was reached`);
    await page.key('Tab', true);
    assert.equal((await page.eval<{ index: number }>(FOCUSED)).index, count - 1, 'Shift+Tab from the first goes to the last');
  }
});

test('in a short window a press too soon says to press again above the buttons, and neither button moves by a pixel before it, after it or once the next press counts', { skip: SKIP }, async () => {
  const STATUS = `window.__q('dialog.oad-sheet-dialog .oad-sheet-status')`;
  // The sample, in each mode at each size; and a small app in a frame of a chat's size, whose root is as short as the
  // app's placeholder, so that the sheet is cut far below what it may be and its bar is taller than its own view.
  const cases: { what: string; config: Record<string, unknown>; w: number; h: number; framed: boolean; line: boolean }[] = [];
  for (const dialogs of ['modal', 'contained'] as const) {
    for (const [w, h] of [[360, 200], [360, 280], [640, 400]] as const) {
      cases.push({ what: `${dialogs}, ${w} by ${h}`, config: { ...expenses(), ...(dialogs === 'contained' ? { dialogs } : {}) }, w, h, framed: dialogs === 'contained', line: true });
    }
  }
  cases.push({ what: 'a small app in a frame 113 pixels tall', config: { definition: little(), catalogs, dialogs: 'contained' }, w: 735, h: 113, framed: true, line: false });
  for (const c of cases) {
    const { what, w, h } = c;
    // A delay long enough that the first press surely comes too soon, however busy the machine.
    const config = { ...c.config, activationDelayMs: 1500 };
    if (!c.framed) {
      await page.size(w, h);
      await page.open(config);
    } else {
      await page.size(w, h + 160);
      await page.open(config, { frame: h });
    }
    await page.settle(100);
    const boxes = async (): Promise<string> => JSON.stringify(await Promise.all([ALLOW, NOT_NOW].map(async (x) => { const b = await page.box(x); return [b.left, b.top, b.width, b.height]; })));
    const shown = await boxes();
    await press(ALLOW);
    await page.until(`${what}: the line that says to press again`, () => page.eval<boolean>(`${STATUS}.textContent.includes('Press again')`));
    await page.settle(50);
    assert.equal(await boxes(), shown, `${what}: the buttons are where they were when the line appeared`);
    const line = await page.box(STATUS);
    const allow = await page.box(ALLOW);
    if (c.line) assert.ok(line.top >= -0.5 && line.bottom <= allow.top + 0.5, `${what}: the line is above the buttons, in the window (${line.top} to ${line.bottom}; the buttons start at ${allow.top})`);
    assert.ok(await sheetOpen(), `${what}: the press too soon answered nothing`);
    await page.settle(1600);
    assert.equal(await boxes(), shown, `${what}: the buttons are where they were once the next press counts`);
    await press(ALLOW);
    await answered(what);
  }
});

test('by touch, a swipe scrolls the sheet in a short window while the buttons stay where they are, and a tap answers it', { skip: SKIP }, async () => {
  await page.size(360, 240, { touch: true });
  await page.open(expenses());
  await page.settle(100);
  await openAllDetails();
  const before: Box = await page.box(ALLOW);
  const view: Box = await page.box(`window.__q('.oad-sheet')`);
  await page.swipe({ x: view.left + view.width / 2, y: view.top + 110 }, { x: view.left + view.width / 2, y: view.top + 20 });
  await page.settle(300);
  assert.ok((await page.eval<number>(`window.__q('.oad-sheet').scrollTop`)) > 40, 'the sheet scrolled');
  const moved: Box = await page.box(ALLOW);
  assert.equal(Math.round(moved.top), Math.round(before.top), 'the approving button did not move');
  await page.settle(650);
  await page.tap(MovePage.at(await page.box(NOT_NOW)));
  await answered('a tap on "Not now"');
});

test('drawn inside a frame of a page, the sheet starts at the top of the frame and both buttons are in it', { skip: SKIP }, async () => {
  for (const [w, h] of [[360, 200], [360, 280], [640, 280]] as const) {
    await page.size(w, h + 160);
    await page.open({ ...expenses(), dialogs: 'contained' }, { frame: h });
    await page.settle(100);
    await bothInView(`a frame ${h} pixels tall in a page ${w} wide`);
    await openAllDetails();
    await bothInView(`a frame ${h} pixels tall in a page ${w} wide, details open`);
  }
});

test('over an app in Arabic the sheet in a short window keeps the host\'s direction, and both buttons are in the window', { skip: SKIP }, async () => {
  await page.size(360, 280);
  await page.open(frontDesk());
  await page.settle(100);
  const read = await page.eval<{ app: string | null; sheet: string; name: string | null; nameLang: string | null }>(`(() => { const n = window.__q('.oad-sheet-title bdi'); return { app: window.__q('.oad-app').getAttribute('dir'), sheet: getComputedStyle(window.__q('.oad-sheet')).direction, name: n && n.getAttribute('dir'), nameLang: n && n.getAttribute('lang') }; })()`);
  assert.deepEqual(read, { app: 'rtl', sheet: 'ltr', name: 'rtl', nameLang: 'ar' }, 'the app is drawn right to left; the sheet is the host\'s, with the app\'s name in its own order');
  await bothInView('Front desk in Arabic, 360 by 280');
  await openAllDetails();
  await bothInView('Front desk in Arabic, 360 by 280, details open');
});

test('at ordinary sizes the sheet keeps its stacked buttons and its own scrolling list of requests', { skip: SKIP }, async () => {
  for (const [w, h] of [[1280, 800], [768, 1024], [390, 844]] as const) {
    await page.size(w, h);
    await page.open(expenses());
    await page.settle(100);
    const look = await page.eval<{ sheet: string; list: string; answer: string }>(`({ sheet: getComputedStyle(window.__q('.oad-sheet')).overflowY, list: getComputedStyle(window.__q('.oad-sheet-scroll')).overflowY, answer: getComputedStyle(window.__q('.oad-sheet-answer')).display })`);
    assert.deepEqual(look, { sheet: 'visible', list: 'auto', answer: 'contents' }, `${w} by ${h}`);
    const allow = await page.box(ALLOW);
    const notNow = await page.box(NOT_NOW);
    assert.ok(allow.bottom <= notNow.top && Math.abs(allow.left - notNow.left) < 0.5 && Math.abs(allow.width - notNow.width) < 0.5, `${w} by ${h}: the approving button is above "Not now", as wide`);
    await bothInView(`${w} by ${h}`);
  }
});
