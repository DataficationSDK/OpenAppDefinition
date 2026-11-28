/**
 * The look of the full playground's own controls: the docked list of
 * samples collapsed to a strip of icons and opened again, the chosen option
 * of a segmented control in dark mode, and the bar at a phone's width. In a
 * real browser.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, '/');
  browser = await Browser.start(CHROME as string, 1440, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function ready(b: Browser): Promise<void> {
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 30_000);
}

const BUTTON = "window.__pg.ui().querySelector('.oadpg-strip-button')";
const WIDTHS = "(() => { const ui = window.__pg.ui(); const w = (s) => Math.round(ui.querySelector(s).getBoundingClientRect().width); return { rail: w('.oadpg-rail'), stage: w('.oadpg-stage'), doc: w('.oadpg-doc') }; })()";

test('the docked list collapses to a strip of icons and opens again, the app untouched', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.size(1440, 900);
  await b.open(`${server?.origin}/playground.html?example=support-dashboard`);
  await ready(b);
  const runs = await b.value("window.__pg.pg().dataset.runs");
  const open = (await b.value(WIDTHS)) as { rail: number; stage: number; doc: number };
  assert.equal(await b.value(`${BUTTON}.getAttribute('aria-expanded') + ' ' + ${BUTTON}.getAttribute('aria-label')`), 'true Collapse the list of samples');
  await b.press('the collapse button', BUTTON);
  await until('the strip', async () => ((await b.value(WIDTHS)) as { rail: number }).rail < 70, 3000);
  const strip = (await b.value(WIDTHS)) as { rail: number; stage: number; doc: number };
  assert.ok(strip.rail >= 50 && strip.rail <= 64, `the strip is about one icon wide (${strip.rail})`);
  assert.ok(strip.stage + strip.doc >= open.stage + open.doc + (open.rail - strip.rail) - 2, `the app and the document took the width freed (${JSON.stringify(open)} to ${JSON.stringify(strip)})`);
  assert.equal(await b.value(`${BUTTON}.getAttribute('aria-expanded') + ' ' + ${BUTTON}.getAttribute('aria-label')`), 'false Show the list of samples');
  assert.equal(await b.value(`window.__pg.ui().activeElement === ${BUTTON}`), true, 'the button keeps the focus');
  assert.equal(await b.value("window.__pg.pg().dataset.runs"), runs, 'the app was not started again');
  // The strip: each sample's icon, in the list's order, named for the sample, the chosen one marked.
  const icons = (await b.value(`[...window.__pg.ui().querySelectorAll('.oadpg > .oadpg-rail :is(.oadpg-sample, .oadpg-own)')].map((a) => ({ name: a.dataset.sample, words: a.querySelector('.oadpg-sample-name').textContent, line: getComputedStyle(a.querySelector('.oadpg-sample-line')).display, nameWidth: Math.round(a.querySelector('.oadpg-sample-name').getBoundingClientRect().width), icon: a.querySelector('.oadpg-sample-icon').getClientRects().length > 0, current: a.getAttribute('aria-current') }))`)) as { name: string; words: string; line: string; nameWidth: number; icon: boolean; current: string | null }[];
  assert.equal(icons[0]?.name, 'own');
  for (const i of icons) {
    assert.ok(i.icon && i.line === 'none' && i.nameWidth <= 1 && i.words.length > 0, `${i.name}: an icon, named by its sample's name alone (${JSON.stringify(i)})`);
  }
  assert.deepEqual(icons.filter((i) => i.current === 'page').map((i) => i.name), ['support-dashboard']);
  // The name shows beside an icon that has the keyboard's focus.
  await b.key('Tab');
  await b.key('Tab');
  const hint = (await b.value(`(() => { const h = window.__pg.ui().querySelector('.oadpg-hint'); const a = window.__pg.ui().activeElement; return { shown: !h.hidden && h.getClientRects().length > 0, text: h.textContent, focused: a && a.dataset.sample }; })()`)) as { shown: boolean; text: string; focused: string };
  assert.ok(hint.shown, 'the hint shows');
  assert.equal(hint.text, icons.find((i) => i.name === hint.focused)?.words);
  // A sample opened from the strip; the strip stays, as it does across Start again.
  await b.press('Trip savings', "window.__pg.ui().querySelector('.oadpg-rail [data-sample=trip-savings]')");
  await ready(b);
  assert.match(String(await b.value("window.__pg.ui().querySelector('.oadpg-current-name').textContent")), /Trip savings/);
  assert.equal(await b.value("window.__pg.pg().dataset.rail"), 'strip');
  await b.press('Start again', "window.__pg.uiButton('Start again')");
  await ready(b);
  assert.equal(await b.value("window.__pg.pg().dataset.rail"), 'strip');
  // Narrower, the list is a drawer from the bar as before; wider again, the strip is as it was left.
  await b.size(1280, 900);
  await until('the drawer layout', async () => (await b.value("window.__pg.pg().dataset.layout")) === 'split', 3000);
  assert.equal(await b.value('!!window.__pg.uiButton("Samples")'), true, 'the bar’s Samples button is back');
  assert.equal(await b.value(`window.__pg.visible(${BUTTON})`), false);
  await b.size(1440, 900);
  await until('the wide layout', async () => (await b.value("window.__pg.pg().dataset.layout")) === 'wide', 3000);
  assert.ok(((await b.value(WIDTHS)) as { rail: number }).rail < 70, 'still a strip');
  await b.press('the open button', BUTTON);
  await until('the list', async () => ((await b.value(WIDTHS)) as { rail: number }).rail > 200, 3000);
  assert.equal(await b.value(`${BUTTON}.getAttribute('aria-expanded')`), 'true');
  assert.equal(await b.value('location.search'), '?example=trip-savings', 'the address does not hold it');
});

test('the change of width is not animated for a person who asked for reduced motion', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.size(1440, 900);
  await b.open(`${server?.origin}/playground.html?example=component-gallery`);
  const duration = "getComputedStyle(window.__pg.pg()).transitionDuration";
  assert.notEqual(await b.value(duration), '0s');
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await b.value(duration), '0s');
  await b.send('Emulation.setEmulatedMedia', { features: [] });
});

/** The contrast of two CSS colours, as WCAG counts it. */
const CONTRAST = `((a, b) => {
  const rgb = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return c.startsWith('color(') ? m.slice(0, 3).map((v) => v * 255) : m.slice(0, 3); };
  const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
})`;

test('in dark mode the chosen option of each segmented control stands apart from the others, and its words can be read', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.size(1440, 900);
  await b.colorScheme('dark');
  await b.open(`${server?.origin}/playground.html?example=component-gallery`);
  await ready(b);
  const groups = (await b.value(`(() => { const c = ${CONTRAST}; return [...window.__pg.ui().querySelectorAll('.oadpg-seg')].map((g) => { const on = g.querySelector('[aria-pressed=true]'); const s = getComputedStyle(on); const track = getComputedStyle(g).backgroundColor; return { label: g.getAttribute('aria-label'), against: c(s.backgroundColor, track), words: c(s.color, s.backgroundColor) }; }); })()`)) as { label: string; against: number; words: number }[];
  assert.equal(groups.length, 2);
  for (const g of groups) {
    assert.ok(g.against >= 3, `${g.label}: the chosen option against the others ${g.against.toFixed(2)} to 1`);
    assert.ok(g.words >= 4.5, `${g.label}: its words ${g.words.toFixed(2)} to 1`);
  }
  await b.colorScheme('light');
});

test('at a phone’s width the bar keeps to one row', { skip: SKIP }, async () => {
  const b = browser as Browser;
  for (const sample of ['purchase-approval', 'component-gallery']) {
    await b.size(390, 860);
    await b.open(`${server?.origin}/playground.html?example=${sample}`);
    await ready(b);
    const bar = (await b.value(`(() => { const bar = window.__pg.ui().querySelector('.oadpg-bar'); const kids = [...bar.querySelectorAll('.oadpg-current-name, .oadpg-controls > *, .oadpg-bar > button')].filter((k) => k.getClientRects().length > 0); const r = bar.getBoundingClientRect(); const boxes = kids.map((k) => k.getBoundingClientRect()); return { height: Math.round(r.height), tops: Math.max(...boxes.map((x) => x.top)) < Math.min(...boxes.map((x) => x.bottom)) ? 1 : 2, right: Math.max(...kids.map((k) => Math.round(k.getBoundingClientRect().right))) }; })()`)) as { height: number; tops: number; right: number };
    assert.ok(bar.height <= 60, `${sample}: the bar is ${bar.height} pixels tall`);
    assert.equal(bar.tops, 1, `${sample}: everything in the bar shares one row`);
    assert.ok(bar.right <= 390, `${sample}: nothing leaves the window`);
  }
  await b.size(1440, 900);
});
