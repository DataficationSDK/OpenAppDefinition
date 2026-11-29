/**
 * Apps that are elements of a longer page, in a real browser: the first
 * press in a window without the focus answers its sheet, a sheet that
 * arrives while the person is elsewhere in the page takes neither the focus
 * nor the keys until the focus comes into the app, and the page and its
 * windows ask for each font file once.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

const FOLDER = '/b/';
function page(elements: string): string {
  return `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><title>Docs</title>
<link rel="stylesheet" href="${FOLDER}playground.css"><script type="module" src="${FOLDER}playground.js"></script>
<style>body { margin: 0; font: 16px/1.5 serif; } main { padding: 16px; } .tall { height: 1400px; } oad-playground { display: block; height: 560px; } .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }</style></head>
<body><main><p><a class="before" href="#a">Before the app</a> <a class="second" href="#b">Another link</a></p>${elements}<p><a class="after" href="#c">After the app</a></p></main></body></html>`;
}
const ONE = (example: string): string => `<oad-playground class="oadpg-root" show="app" example="${example}"></oad-playground>`;

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, FOLDER, {
    // Purchase approvals asks before it opens: it notifies other people and runs while nobody is present.
    '/docs/long/': { body: page(`<div class="tall">A long page.</div>${ONE('purchase-approval')}`) },
    '/docs/pair/': { body: page(`<div class="pair">${ONE('purchase-approval')}${ONE('purchase-approval')}</div>`) },
    '/docs/one/': { body: page(ONE('component-gallery')) },
  });
  browser = await Browser.start(CHROME as string, 1280, 800);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const HELPERS = `(() => {
  const el = (i = 0) => document.querySelectorAll('oad-playground')[i];
  const frame = (i = 0) => el(i).shadowRoot && el(i).shadowRoot.querySelector('iframe');
  const app = (i = 0) => { const f = frame(i); const h = f && f.contentDocument && f.contentDocument.querySelector('.oad-host'); return h && h.shadowRoot; };
  const sheet = (i = 0) => { const a = app(i); return a && a.querySelector('dialog[open]'); };
  const approving = (i = 0) => { const s = sheet(i); return s && s.querySelector('[data-action=confirm], [data-action=approve]'); };
  const deep = (i = 0) => { const f = frame(i); let x = f.contentDocument.activeElement; while (x && x.shadowRoot && x.shadowRoot.activeElement) x = x.shadowRoot.activeElement; return x; };
  window.__e = { el, frame, app, sheet, approving, deep, focusIn: (i = 0) => frame(i).contentDocument.hasFocus(), inert: (i = 0) => !!app(i).querySelector('.oad-app[inert], [data-oad-app][inert]') || [...app(i).querySelectorAll('[inert]')].length > 0 };
  return true;
})()`;

async function openPage(b: Browser, path: string): Promise<void> {
  await b.send('Page.navigate', { url: `${server?.origin}${path}` });
  await until('the page', async () => (await b.value('document.readyState === "complete" && !!document.querySelector("oad-playground")')) === true);
  await b.value(HELPERS);
}

/** The mouse comes to what the finder finds in a window, rests there as a hand does, and presses once. */
async function pressOnce(b: Browser, finder: string, i = 0): Promise<void> {
  const at = (await until('the target', async () => (await b.value(`(() => { const n = ${finder}; if (!n) return null; window.__e.el(${i}).scrollIntoView({ block: 'center' }); const f = window.__e.frame(${i}).getBoundingClientRect(); const r = n.getBoundingClientRect(); return { x: f.left + r.left + r.width / 2, y: f.top + r.top + r.height / 2 }; })()`)) as { x: number; y: number } | null)) as { x: number; y: number };
  for (let k = 3; k >= 0; k--) await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x - k * 25, y: at.y });
  await wait(700);
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

test('two apps on one page: one press answers the sheet in the window that does not hold the focus, in each in turn', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openPage(b, '/docs/pair/');
  for (const i of [0, 1]) await b.waitFor(`the sheet in window ${i}`, `!!window.__e.approving(${i})`, 40_000);
  await wait(800);
  for (const i of [0, 1]) {
    assert.equal(await b.value(`window.__e.focusIn(${i})`), false, `window ${i} does not hold the focus before the press`);
    await pressOnce(b, `window.__e.approving(${i})`, i);
    await b.waitFor(`the sheet in window ${i} to be answered by one press`, `!window.__e.sheet(${i})`, 5_000);
  }
});

test('a sheet that arrives while the person is elsewhere in the page takes neither the focus nor the keys; it holds them from when the focus comes into the app', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openPage(b, '/docs/long/');
  await b.waitFor('the sheet', '!!window.__e.sheet()', 40_000);
  await wait(800);
  const state = async (): Promise<{ scrollY: number; active: string; inFrame: boolean; modal: boolean; open: boolean; inert: boolean }> =>
    (await b.value(`(() => { const s = window.__e.sheet(); const a = document.activeElement; return { scrollY: scrollY, active: a ? (a.className || a.tagName) : '', inFrame: window.__e.focusIn(), modal: !!s && s.matches(':modal'), open: !!s, inert: window.__e.inert() }; })()`)) as never;
  let s = await state();
  assert.deepEqual([s.scrollY, s.active, s.inFrame, s.open, s.modal, s.inert], [0, 'BODY', false, true, false, true], 'the sheet is shown over an inert app, the page stays where it was and keeps the focus');
  assert.equal(await b.value(`window.__e.sheet().getAttribute('aria-modal')`), null, 'while it waits it is not said to be modal');
  // Tab goes on through the page; Escape there is the page's, not the sheet's.
  await b.key('Tab');
  await wait(200);
  s = await state();
  assert.deepEqual([s.active, s.inFrame], ['before', false], 'Tab moves to the page’s first link');
  await b.key('Escape');
  await wait(300);
  s = await state();
  assert.deepEqual([s.open, s.modal], [true, false], 'Escape in the page does not decline the sheet');
  // Into the app by Tab: from then on the sheet is modal and holds the keys.
  await b.value(`document.querySelector('.second').focus()`);
  await b.key('Tab');
  await wait(400);
  s = await state();
  assert.deepEqual([s.inFrame, s.modal, s.inert], [true, true, true], 'the focus came into the app: the sheet is modal');
  assert.equal(await b.value(`window.__e.sheet().getAttribute('aria-modal')`), 'true', 'and is said to be modal from then on');
  assert.ok((await b.value(`window.__e.sheet().contains(window.__e.deep())`)) === true, 'the focus is in the sheet');
  for (let k = 0; k < 12; k++) await b.key('Tab');
  await wait(200);
  assert.ok((await b.value(`window.__e.focusIn() && window.__e.sheet().contains(window.__e.deep())`)) === true, 'Tab stays in the sheet');
  // A press of the person answers it as before.
  await pressOnce(b, 'window.__e.approving()');
  await b.waitFor('the sheet to be answered', '!window.__e.sheet()', 5_000);
});

test('a sheet that arrives while the focus is in the app, and one reached by a press of the person, is modal at once', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openPage(b, '/docs/long/');
  await b.waitFor('the sheet', '!!window.__e.sheet()', 40_000);
  await wait(800);
  // A press on the waiting sheet: modal from the press, and that one press answers it.
  await pressOnce(b, 'window.__e.approving()');
  await b.waitFor('the sheet to be answered by the press', '!window.__e.sheet()', 5_000);
  // With the focus in the app, another start in the same element asks at once, modal, with the focus in the sheet:
  // after a sample that asks nothing, the first one again, which starts afresh and so asks afresh.
  assert.equal(await b.value('window.__e.focusIn()'), true);
  await b.value(`window.__e.el().setAttribute('example', 'trip-savings')`);
  await b.waitFor('trip savings', `(() => { const a = window.__e.app(); return !!a && /Trip savings/.test(a.textContent) && !window.__e.sheet(); })()`, 40_000);
  assert.equal(await b.value('window.__e.focusIn()'), true);
  await b.value(`window.__e.el().setAttribute('example', 'purchase-approval')`);
  await b.waitFor('the new sheet', `!!window.__e.sheet() && window.__e.app().querySelector('dialog[open]').textContent.includes('Purchase')`, 40_000);
  await wait(400);
  assert.deepEqual(await b.value(`[window.__e.sheet().matches(':modal'), window.__e.focusIn(), window.__e.sheet().contains(window.__e.deep())]`), [true, true, true]);
});

test('the page and its app’s window ask for each font file once, and the window draws in the design’s typefaces', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const s = server as Served;
  for (const path of ['/docs/one/', `${FOLDER}playground.html?example=component-gallery`]) {
    s.asked.length = 0;
    await openPage(b, path);
    await b.waitFor('the app’s window', `(() => { const r = document.querySelector('oad-playground').shadowRoot; const f = r && r.querySelector('iframe'); const h = f && f.contentDocument && f.contentDocument.querySelector('.oad-host'); return !!h && !!h.shadowRoot.querySelector('[data-oad-key]'); })()`, 40_000);
    await wait(1500);
    const fonts = s.asked.filter((p) => p.endsWith('.woff2')).sort();
    assert.deepEqual(fonts, [`${FOLDER}fonts/InterVariable.woff2`, `${FOLDER}fonts/SpaceGrotesk-Variable.woff2`], `${path}: each file once`);
    const drawn = await b.value(`(() => { const f = document.querySelector('oad-playground').shadowRoot.querySelector('iframe'); const d = f.contentDocument; return [d.fonts.check('16px Inter'), d.fonts.check('600 26px "Space Grotesk"'), [...d.fonts].filter((x) => x.status === 'loaded').map((x) => x.family.replace(/"/g, '')).sort().join(', ')]; })()`);
    assert.deepEqual(drawn, [true, true, 'Inter, Space Grotesk'], `${path}: the window has the typefaces`);
  }
});
