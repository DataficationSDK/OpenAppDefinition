/**
 * Leaving a sample that is still starting: while its permission sheet is
 * open, the visitor chooses another sample, starts again, changes the
 * document, opens a second person, or the page changes an app's `example`.
 * The sheet goes at once, its question stays unanswered, and nothing of the
 * start it belonged to is left alive. In a real browser.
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
  server = await serve(dir, '/', {
    '/alone/': { body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/playground.css"><script type="module" src="/playground.js"></script></head><body><oad-playground class="oadpg-root" show="app" example="purchase-approval"></oad-playground></body></html>' },
  });
  browser = await Browser.start(CHROME as string, 1440, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The sheet open in the first window: its heading, or null. */
const SHEET = "(() => { const d = window.__pg.dialog(); return d ? d.textContent.match(/Open “[^”]+”/)?.[0] ?? 'a sheet' : null; })()";
const LIVE = 'window.__pg.host().oadPlayground.liveApps()';
/** Shells drawn in the windows of the playground. */
const SHELLS = "window.__pg.frames().reduce((n, f) => n + (f.contentDocument ? f.contentDocument.querySelectorAll('.oad-host').length : 0), 0)";

async function sheetOf(b: Browser, name: string): Promise<void> {
  await b.waitFor(`the sheet of ${name}`, `${SHEET} === ${JSON.stringify(`Open “${name}”`)}`, 30_000);
}

/** Chooses a sample as a person does: from the row over the app, or else from the full list. */
async function pick(b: Browser, sample: string): Promise<void> {
  if (await b.value(`!!window.__pg.ui().querySelector('.oadpg-row [data-sample=${sample}]')`)) {
    await b.press(sample, `window.__pg.ui().querySelector('.oadpg-row [data-sample=${sample}]')`);
    return;
  }
  await b.press('All examples', "window.__pg.ui().querySelector('.oadpg-all')");
  await b.press(sample, `window.__pg.ui().querySelector('.oadpg-library [data-sample=${sample}]')`);
}

/** Marks the sheet now open, so that a sheet asked afresh is told apart from it. */
const MARK = "(() => { const d = window.__pg.dialog(); if (d) d.dataset.testMark = 'before'; return !!d; })()";
const MARKED = "(() => { const d = window.__pg.dialog(); return d ? d.dataset.testMark === 'before' : null; })()";

test('the owner’s steps: a sample still asking is left for another, and its sheet goes with it', { skip: SKIP }, async () => {
  const b = browser as Browser;
  b.problems.length = 0;
  await b.open(`${server?.origin}/?example=component-gallery`);
  await b.waitFor('the gallery', "window.__pg.state() === 'ready'", 30_000);
  await b.press('Inputs', "window.__pg.appButton('Inputs')");
  await pick(b, 'purchase-approval');
  await sheetOf(b, 'Purchase approvals');
  // Trip savings asks nothing (its bank is a demonstration service): it opens, and the question left goes with its sample.
  await pick(b, 'trip-savings');
  await b.waitFor('trip savings', "window.__pg.state() === 'ready'", 20_000);
  assert.equal(await b.value('!!window.__pg.dialog()'), false, 'no sheet is left standing');
  assert.equal(await b.value(SHELLS), 1, 'one shell is drawn: the trip savings one');
  assert.match(String(await b.value("window.__pg.ui().querySelector('.oadpg-current-name').textContent")), /Trip savings/);
  assert.equal(await b.value(LIVE), 1, 'exactly one app is open');
  // The question left unanswered is asked afresh when that sample is opened again: nothing was granted, nothing remembered as declined.
  await pick(b, 'purchase-approval');
  await sheetOf(b, 'Purchase approvals');
  assert.equal(await b.value(LIVE), 0);
  assert.deepEqual(b.problems, []);
});

test('Start again, a change that passes, and a second person each end a start still asking, and ask afresh', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.origin}/?example=purchase-approval&file=1`);
  await sheetOf(b, 'Purchase approvals');
  // Start again.
  assert.equal(await b.value(MARK), true);
  await b.press('Start again', "window.__pg.uiButton('Start again')");
  await b.waitFor('a sheet asked afresh', `${MARKED} === false`, 20_000);
  assert.equal(await b.value(SHELLS), 1);
  // A change that passes the check restarts the app: the open sheet goes, and the changed app asks afresh.
  assert.equal(await b.value(MARK), true);
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); const at = t.value.indexOf('"Purchase approvals"'); t.setSelectionRange(at + 1, at + 9); return true; })()`);
  await b.type('Buying');
  await b.waitFor('the check', "window.__pg.check() === 'passes' || window.__pg.check() === 'warnings'", 20_000);
  await b.waitFor('a sheet asked afresh', `${MARKED} === false`, 20_000);
  await sheetOf(b, 'Buying approvals');
  assert.equal(await b.value(SHELLS), 1);
  // Two people: both windows start again; nothing of the first start stays.
  assert.equal(await b.value(MARK), true);
  await b.press('Two people', "window.__pg.uiButton('Two people')");
  await b.waitFor('a sheet asked afresh', `${MARKED} === false`, 20_000);
  assert.equal(await b.value(LIVE), 0);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 20_000);
  await b.approve(2);
  await until('both people', async () => (await b.value(LIVE)) === 2, 20_000);
  assert.equal(await b.value(SHELLS), 2);
});

test('ten samples chosen in a second end with the last one alone, running', { skip: SKIP }, async () => {
  const b = browser as Browser;
  b.problems.length = 0;
  await b.open(`${server?.origin}/?example=purchase-approval`);
  await sheetOf(b, 'Purchase approvals');
  const order = ['trip-savings', 'book-club', 'purchase-approval', 'support-dashboard', 'trip-savings', 'word-game', 'purchase-approval', 'site-inspection', 'trip-savings', 'book-club'];
  for (const name of order) {
    await b.value(`window.__pg.ui().querySelector('.oadpg-row [data-sample=${name}], .oadpg-library [data-sample=${name}]').click()`);
    await new Promise((r) => setTimeout(r, 90));
  }
  await b.waitFor('Book club', "window.__pg.state() === 'ready' && /Book club/.test(window.__pg.ui().querySelector('.oadpg-current-name').textContent)", 30_000);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await b.value(SHEET), null, 'no sheet of another sample is on the screen');
  assert.equal(await b.value(LIVE), 1, 'exactly one app is alive');
  assert.equal(await b.value(SHELLS), 1, 'one shell is drawn');
  assert.match(String(await b.value('window.__pg.appText()')), /Reading now/);
  assert.equal(await b.value('location.search'), '?example=book-club');
  assert.deepEqual(b.problems, []);
});

test('an app on its own whose example changes while it asks ends that start too', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.origin}/alone/`);
  const app = "(() => { const f = document.querySelector('oad-playground').shadowRoot.querySelector('iframe'); const h = f && f.contentDocument && f.contentDocument.querySelector('.oad-host'); return h && h.shadowRoot; })()";
  await b.waitFor('the sheet', `(() => { const a = ${app}; return !!(a && a.querySelector('dialog[open]')); })()`, 30_000);
  await b.value(`document.querySelector('oad-playground').setAttribute('example', 'component-gallery')`);
  await b.waitFor('the gallery', "document.querySelector('oad-playground').shadowRoot.querySelector('.oadpg').dataset.state === 'ready'", 30_000);
  assert.equal(await b.value(`(() => { const a = ${app}; return !!a.querySelector('dialog[open]'); })()`), false, 'no sheet is left');
  assert.equal(await b.value("document.querySelector('oad-playground').oadPlayground.liveApps()"), 1);
  assert.equal(await b.value("document.querySelector('oad-playground').shadowRoot.querySelector('iframe').contentDocument.querySelectorAll('.oad-host').length"), 1);
  // Leaving the page ends it as well.
  await b.value("document.querySelector('oad-playground').setAttribute('example', 'purchase-approval')");
  await b.waitFor('the sheet', `(() => { const a = ${app}; return !!(a && a.querySelector('dialog[open]')); })()`, 30_000);
  const el = "document.querySelector('oad-playground')";
  await b.value(`window.__kept = ${el}; ${el}.remove(); true`);
  await until('nothing alive', async () => (await b.value('window.__kept.oadPlayground.liveApps()')) === 0, 5000);
});
