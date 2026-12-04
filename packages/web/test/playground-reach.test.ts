/**
 * The playground's frame for every visitor, in a real browser: each control
 * reached by the keyboard, named and with its focus shown; the full list as
 * a dialog and the file as a sheet that keep the focus and give it back;
 * reduced motion respected; the working view fitting the window with no
 * sideways scrolling; the tiles with and without pictures from the page;
 * the frame's look from custom properties on the element; and the chosen
 * option of a segmented control legible in dark mode.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { SAMPLE_ORDER, SAMPLE_WORDS } from '../playground/samples.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

/** A page that embeds the playground with pictures for the tiles and a look of its own for the frame. */
const page = (attrs: string, style = ''): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Embedded</title><link rel="stylesheet" href="/playground.css"><script type="module" src="/playground.js"></script><style>html, body { margin: 0; height: 100%; } ${style}</style></head><body><oad-playground class="oadpg-root" ${attrs}></oad-playground></body></html>`;
const picture = (fill: string): string => `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="${fill}"/></svg>`;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  const pictures: Record<string, { body: string }> = {};
  // Every sample but Slide has a picture in each mode: Slide's tile falls back to its icon.
  for (const name of SAMPLE_ORDER.filter((n) => n !== 'slide')) {
    pictures[`/pics/${name}-light.svg`] = { body: picture('#e0f0ee') };
    pictures[`/pics/${name}-dark.svg`] = { body: picture('#102624') };
  }
  server = await serve(dir, '/', {
    ...pictures,
    '/pictures/': { body: page('pictures="/pics/{name}-{mode}.svg"') },
    '/look/': { body: page('', 'oad-playground { --oadpg-accent: rgb(200, 0, 120); --oadpg-font: Georgia, serif; --oadpg-marker: rgb(255, 226, 122); --oadpg-radius: 3px; }') },
  });
  browser = await Browser.start(CHROME as string, 1280, 800);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const ui = (q: string): string => `window.__pg.ui().querySelector(${JSON.stringify(q)})`;
const FOCUSED = "(() => { const a = window.__pg.ui().activeElement; if (!a) return null; const s = getComputedStyle(a); const name = a.getAttribute('aria-label') || a.textContent.trim() || a.getAttribute('title') || ''; return { tag: a.tagName, name, cls: a.className, outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2, inDialog: !!a.closest('dialog'), inDoc: !!a.closest('.oadpg-doc') }; })()";

async function ready(b: Browser): Promise<void> {
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 30_000);
}

/** Presses Tab until the focus leaves the playground's frame or comes round, and gives what it reached. */
async function tabThrough(b: Browser, most: number): Promise<{ tag: string; name: string; cls: string; outline: boolean; inDialog: boolean; inDoc: boolean }[]> {
  const out = [];
  for (let i = 0; i < most; i++) {
    await b.key('Tab');
    const f = (await b.value(FOCUSED)) as { tag: string; name: string; cls: string; outline: boolean; inDialog: boolean; inDoc: boolean } | null;
    if (f === null) break;
    out.push(f);
  }
  return out;
}

test('every control of the first sight is reached by the keyboard, named, and shows its focus', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=trip-savings`);
  await ready(b);
  await b.value('document.activeElement && document.activeElement.blur(); true');
  // The app's own controls (inside its window) come between the row and the controls under it; they are the app's, not the frame's.
  const reached = (await tabThrough(b, 90)).filter((f) => f.tag !== 'IFRAME');
  const names = reached.map((f) => f.name);
  for (const want of ['Trip savings', 'Book club', 'Support dashboard', 'Table for two', `All ${SAMPLE_ORDER.length - 1} examples`, 'Paste your own', 'Wide', 'Light', 'Dark', 'Start again', 'Change it for me', 'Show the file581 lines']) {
    assert.ok(names.includes(want), `${want} is reached: ${names.join(' / ')}`);
  }
  for (const f of reached) {
    assert.ok(f.name !== '', `a ${f.tag} has a name`);
    assert.ok(f.outline, `${f.name} shows its focus`);
  }
});

test('the full list is a dialog: the focus goes in, Tab stays inside, Escape closes it and the focus goes back', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=book-club`);
  await ready(b);
  await b.value(`${ui('.oadpg-all')}.focus(); true`);
  await b.key('Enter');
  await b.waitFor('the dialog', `${ui('.oadpg-library')}.open`);
  const first = (await b.value(FOCUSED)) as { name: string; inDialog: boolean };
  assert.ok(first.inDialog && first.name.startsWith('Book club'), `the focus starts on the sample shown: ${first.name}`);
  const reached = await tabThrough(b, 26);
  assert.ok(reached.every((f) => f.inDialog), 'Tab never leaves the dialog');
  assert.ok(reached.some((f) => f.name === 'Close'));
  await b.key('Escape');
  await b.waitFor('the dialog closed', `!${ui('.oadpg-library')}.open`);
  assert.equal(((await b.value(FOCUSED)) as { cls: string }).cls, 'oadpg-all', 'the focus is back on the button that opened it');
  // A tile not in the row opens its sample, and the focus goes to the button that opened the list.
  await b.press('All examples', ui('.oadpg-all'));
  await b.press('Orrery', ui('.oadpg-library [data-sample=orrery]'));
  await b.waitFor('Orrery', `${ui('.oadpg-current-name')}.textContent === 'Orrery'`);
  assert.equal(((await b.value(FOCUSED)) as { cls: string }).cls, 'oadpg-all');
  // The card waits for the sample's text: until then it says only which sample is coming.
  await b.waitFor('the card of Orrery', `!${ui('.oadpg-card')}.hasAttribute('aria-busy') && !!${ui('.oadpg-card-title')}`);
  assert.equal(await b.value(`${ui('.oadpg-card-title')}.textContent`), SAMPLE_WORDS['orrery']?.tile);
});

test('on a phone the file is a sheet: a dialog that keeps the focus, closes on Escape and gives the focus back', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.size(390, 844);
  try {
    await b.open(`${server?.base}playground.html?example=trip-savings`);
    await ready(b);
    await b.value(`${ui('[data-do=file]')}.focus(); true`);
    await b.key('Enter');
    await b.waitFor('the sheet', "window.__pg.pg().dataset.show === 'work'");
    assert.equal(await b.value(`${ui('.oadpg-doc')}.getAttribute('role')`), 'dialog');
    assert.equal(await b.value(`${ui('.oadpg-intro')}.inert && ${ui('.oadpg-stage-column')}.inert`), true, 'what is under the sheet cannot be reached');
    // Tab goes round inside; the editor takes Tab as indentation, so the round is taken in the other faces.
    await b.press('As text', ui('#oadpg-tab-text'));
    const reached = await tabThrough(b, 14);
    assert.ok(reached.every((f) => f.inDoc), 'Tab never leaves the sheet');
    await b.key('Escape');
    await b.waitFor('the sheet closed', "window.__pg.pg().dataset.show === 'first'");
    assert.equal(((await b.value(FOCUSED)) as { cls: string }).cls, 'oadpg-btn', 'the focus is back on Show the file');
    assert.equal(await b.value('window.__pg.ui().activeElement.dataset.do'), 'file');
    assert.equal(await b.value(`${ui('.oadpg-intro')}.inert`), false);
    // Nothing scrolls sideways at a phone's width, and the controls under the app keep to one row.
    const row = (await b.value(`(() => { const kids = [...${ui('.oadpg-app-tools')}.children].filter((k) => k.getClientRects().length > 0 && k.className !== 'oadpg-stage-note'); const boxes = kids.map((k) => k.getBoundingClientRect()); return { rows: Math.max(...boxes.map((x) => x.top)) < Math.min(...boxes.map((x) => x.bottom)) ? 1 : 2, page: document.documentElement.scrollWidth, frame: ${ui('.oadpg-page')}.scrollWidth }; })()`)) as { rows: number; page: number; frame: number };
    assert.equal(row.rows, 1);
    assert.ok(row.page <= 390 && row.frame <= 390, `no sideways scrolling: ${JSON.stringify(row)}`);
  } finally {
    await b.size(1280, 800);
  }
});

test('the working view fits the window at 1280 by 800 and 1280 by 700: nothing scrolls, and the app and the file take the height that is left', { skip: SKIP }, async () => {
  const b = browser as Browser;
  for (const height of [800, 700]) {
    await b.size(1280, height);
    for (const file of ['', '&file=1']) {
      await b.open(`${server?.base}playground.html?example=support-dashboard${file}`);
      await ready(b);
      const m = (await b.value(`(() => { const p = ${ui('.oadpg-page')}; const desk = ${ui('.oadpg-desk')}.getBoundingClientRect(); const side = ${ui(file === '' ? '.oadpg-card' : '.oadpg-doc')}.getBoundingClientRect(); const win = ${ui('.oadpg-window')}.getBoundingClientRect(); return { page: [document.documentElement.scrollHeight, innerHeight, document.documentElement.scrollWidth, innerWidth], frame: [p.scrollHeight, p.clientHeight, p.scrollWidth, p.clientWidth], desk: Math.round(desk.bottom), win: Math.round(win.height), side: Math.round(side.bottom) }; })()`)) as { page: number[]; frame: number[]; desk: number; win: number; side: number };
      const [ph, pi, pw, pv] = m.page as [number, number, number, number];
      const [fh, fc, fw, fv] = m.frame as [number, number, number, number];
      assert.ok(ph <= pi && pw <= pv, `${height}${file}: the page does not scroll: ${JSON.stringify(m)}`);
      assert.ok(fh <= fc && fw <= fv, `${height}${file}: the playground does not scroll: ${JSON.stringify(m)}`);
      assert.ok(m.desk >= height - 20, `${height}${file}: the desk reaches the foot of the window: ${JSON.stringify(m)}`);
      assert.ok(m.win >= height - 260, `${height}${file}: the app's window takes the height that is left: ${JSON.stringify(m)}`);
      if (file !== '') assert.ok(m.side >= height - 20, `${height}: the file reaches the foot of the window too`);
    }
  }
  await b.size(1280, 800);
});

test('motion: the ring and the sheet are still for a person who asked for reduced motion', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=trip-savings`);
  await ready(b);
  const probe = `(() => { const r = document.createElement('span'); r.className = 'oadpg-ring'; ${ui('.oadpg-device')}.append(r); const a = getComputedStyle(r).animationName; r.remove(); return a; })()`;
  assert.equal(await b.value(probe), 'oadpg-ring');
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    assert.equal(await b.value(probe), 'none');
    await b.size(390, 844);
    await b.press('Show the file', ui('[data-do=file]'));
    assert.equal(await b.value(`getComputedStyle(${ui('.oadpg-doc')}).transitionDuration`), '0s');
  } finally {
    await b.colorScheme('light');
    await b.size(1280, 800);
  }
});

test('tiles: with no pictures given, each shows its icon, name and words; with pictures from the page, each shows its picture in the page’s mode, and one that does not load falls back to its icon', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const TILES = `[...window.__pg.ui().querySelectorAll('.oadpg-tile')].map((a) => { const img = a.querySelector('img'); return { name: a.dataset.sample, icon: a.querySelector('.oadpg-tile-picture').hasAttribute('data-icon'), src: img ? new URL(img.src).pathname : '', loaded: img ? img.complete && img.naturalWidth > 0 : false, words: a.querySelector('.oadpg-tile-words > span').textContent }; })`;
  await b.colorScheme('light');
  await b.open(`${server?.base}playground.html?example=trip-savings`);
  let tiles = (await b.value(TILES)) as { name: string; icon: boolean; src: string; loaded: boolean; words: string }[];
  assert.ok(tiles.length > 0 && tiles.every((x) => x.icon && x.src === '' && x.words !== ''), 'icons, names and words');
  await b.open(`${server?.origin}/pictures/`);
  await ready(b);
  await b.press('All examples', ui('.oadpg-all'));
  await b.waitFor('the pictures', `${TILES}.filter((x) => x.name !== 'slide').every((x) => x.loaded) && ${TILES}.find((x) => x.name === 'slide').icon`, 15_000);
  tiles = (await b.value(TILES)) as { name: string; icon: boolean; src: string; loaded: boolean; words: string }[];
  for (const x of tiles.filter((t) => t.name !== 'slide')) assert.equal(x.src, `/pics/${x.name}-light.svg`);
  await b.value("document.documentElement.setAttribute('data-theme', 'dark'); true");
  await b.waitFor('the dark pictures', `${TILES}.filter((x) => x.name !== 'slide').every((x) => x.src.endsWith('-dark.svg') && x.loaded)`, 15_000);
  await b.value("document.documentElement.removeAttribute('data-theme'); true");
  await b.key('Escape');
});

test('the page gives the frame its look through custom properties, and the app keeps its own', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.origin}/look/`);
  await ready(b);
  const look = (await b.value(`(() => { const s = (q) => getComputedStyle(window.__pg.ui().querySelector(q)); const app = window.__pg.appRoot().querySelector('.oad-shell-main'); return { accent: s('.oadpg-card-actions .oadpg-btn--accent').backgroundColor, font: s('.oadpg-title').fontFamily, radius: s('.oadpg-window').borderTopLeftRadius, appFont: getComputedStyle(app).fontFamily }; })()`)) as Record<string, string>;
  assert.equal(look['accent'], 'rgb(200, 0, 120)');
  assert.equal(look['radius'], '3px');
  assert.match(look['font'] ?? '', /Georgia/);
  assert.doesNotMatch(look['appFont'] ?? '', /Georgia/, 'the app keeps its design');
});

/** The contrast of two CSS colors, as WCAG counts it. */
const CONTRAST = `((a, b) => {
  const rgb = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return c.startsWith('color(') ? m.slice(0, 3).map((v) => v * 255) : m.slice(0, 3); };
  const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
})`;

test('the words on an accent button can be read against it, in light and in dark', { skip: SKIP }, async () => {
  const b = browser as Browser;
  try {
    for (const scheme of ['light', 'dark'] as const) {
      await b.colorScheme(scheme);
      await b.open(`${server?.base}playground.html?example=trip-savings`);
      await ready(b);
      const found = (await b.value(`(() => { const c = ${CONTRAST}; return [...window.__pg.ui().querySelectorAll('.oadpg-btn--accent')].filter((e) => e.getClientRects().length).map((e) => { const s = getComputedStyle(e); return { label: e.textContent.trim(), words: c(s.color, s.backgroundColor) }; }); })()`)) as { label: string; words: number }[];
      assert.ok(found.length >= 1, `${scheme}: an accent button is in sight`);
      for (const f of found) assert.ok(f.words >= 4.5, `${scheme}, ${f.label}: its words ${f.words.toFixed(2)} to 1`);
    }
  } finally {
    await b.colorScheme('light');
  }
});

test('in dark mode the chosen option of each segmented control stands apart from the others, and its words can be read', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.colorScheme('dark');
  try {
    await b.open(`${server?.base}playground.html?example=goal`);
    await ready(b);
    const groups = (await b.value(`(() => { const c = ${CONTRAST}; return [...window.__pg.ui().querySelectorAll('.oadpg-seg')].map((g) => { const on = g.querySelector('[aria-pressed=true]'); const s = getComputedStyle(on); const track = getComputedStyle(g).backgroundColor; return { label: g.getAttribute('aria-label'), against: c(s.backgroundColor, track), words: c(s.color, s.backgroundColor) }; }); })()`)) as { label: string; against: number; words: number }[];
    assert.equal(groups.length, 2);
    for (const g of groups) {
      assert.ok(g.against >= 3, `${g.label}: the chosen option against the others ${g.against.toFixed(2)} to 1`);
      assert.ok(g.words >= 4.5, `${g.label}: its words ${g.words.toFixed(2)} to 1`);
    }
  } finally {
    await b.colorScheme('light');
  }
});
