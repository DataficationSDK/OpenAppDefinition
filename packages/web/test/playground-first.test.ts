/**
 * The playground as a first-time visitor finds it, in a real browser: an app
 * running with one sentence over it, a row of samples, a change to try
 * beside it and the file closed; the file shown and hidden; "Paste your
 * own"; the addresses of today and the new `file=1`; and what the
 * playground remembers in the browser, which is never the document.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { repo } from './helpers.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, '/');
  browser = await Browser.start(CHROME as string, 1280, 800);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const own = (name: string): string => readFileSync(join(repo, 'examples', name, `${name}.oad.json`), 'utf8');
const ui = (q: string): string => `window.__pg.ui().querySelector(${JSON.stringify(q)})`;
const shown = (q: string): string => `(() => { const el = ${ui(q)}; return !!el && window.__pg.visible(el); })()`;
const text = (q: string): string => `${ui(q)}.textContent`;

async function ready(b: Browser): Promise<void> {
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 30_000);
}

/** What the playground keeps in this browser: every key of its own, with its value. */
const KEPT = "Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('oad.playground.')).sort().map((k) => [k, localStorage.getItem(k)]))";

test('first sight: Trip savings running, one sentence, the row, a change to try, and the file closed', { skip: SKIP }, async () => {
  const b = browser as Browser;
  // A browser of the test's own, with a new profile: nothing is remembered yet.
  await b.open(`${server?.base}playground.html`);
  await ready(b);
  assert.deepEqual(await b.value(KEPT), { 'oad.playground.sample': 'trip-savings' }, 'the sample shown is remembered, and nothing about the file until it is opened or hidden');
  assert.equal(await b.value('window.__pg.pg().dataset.show'), 'first');
  assert.equal(await b.value(text('.oadpg-title')), 'A real app, running here from one file. Use it, change it, or bring your own.');
  assert.equal(await b.value(text('.oadpg-current-name')), 'Trip savings');
  assert.equal(await b.value(text('.oadpg-current-file')), 'trip-savings.oad.json');
  assert.match(String(await b.value(text('.oadpg-runs-on'))), /^Running in this page with sample data\. A demonstration bank stands in for yours/);
  assert.equal(await b.value(`${ui('.oadpg-row [aria-current=page]')}.dataset.sample`), 'trip-savings');
  assert.equal(await b.value(shown('.oadpg-doc')), false, 'the file is closed');
  assert.equal(await b.value(shown('.oadpg-input')), false, 'no editor in sight');
  // The card: the change, the real line it changes as the file has it, and the file's own length.
  assert.equal(await b.value(text('.oadpg-card-title')), 'Count the time left in weeks');
  assert.equal(await b.value(text('.oadpg-lines-head')), 'Line 319 of the file, as it is now');
  const file = own('trip-savings').split('\n');
  assert.equal(await b.value(text('.oadpg-lines-text')), file[318]?.trim());
  assert.equal(await b.value(text('.oadpg-lines-number')), '319');
  assert.equal(await b.value(`${ui('[data-do=file]')}.textContent`), `Show the file${(file.length - 1).toLocaleString('en-US')} lines`);
  assert.equal(await b.value(shown('[data-do=change]')), true);
  // The quiet controls under the app.
  for (const name of ['Wide', 'Tablet', 'Phone', 'Light', 'Dark', 'Start again']) assert.ok(await b.value(`!!window.__pg.uiButton(${JSON.stringify(name)})`), name);
  assert.equal(await b.value(shown('.oadpg-own-button')), true, 'Paste your own is one press away');
  // The app's window is named for a screen reader and has no title: a browser shows a title as a tip wherever the pointer rests in the app.
  assert.deepEqual(await b.value("window.__pg.frames().map((f) => [f.getAttribute('aria-label'), f.hasAttribute('title')])"), [['The app, as Pat Example sees it', false]]);
});

test('the file is shown and hidden: the working view, the address in step, and the focus back where it was', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=trip-savings`);
  await ready(b);
  await b.press('Show the file', ui('[data-do=file]'));
  await b.waitFor('the working view', "window.__pg.pg().dataset.show === 'work'");
  assert.equal(await b.value('new URL(location.href).searchParams.get("file")'), '1');
  assert.equal(await b.value('window.__pg.ui().activeElement?.id'), 'oadpg-tab-document', 'the focus is on the file’s first tab');
  for (const q of ['.oadpg-tabs', '.oadpg-outline', '.oadpg-input', '.oadpg-status', '#oadpg-private', '.oadpg-help', '.oadpg-shows', '.oadpg-split']) assert.equal(await b.value(shown(q)), true, q);
  assert.equal(await b.value('window.__pg.editor().value'), own('trip-savings'), 'the file as it is written');
  assert.match(String(await b.value(text('.oadpg-shows'))), /^What this example shows of the format: Money arriving/);
  assert.equal(await b.value(shown('.oadpg-suggest')), true, 'the change is offered over the file too');
  assert.equal(await b.value(shown('.oadpg-card')), false);
  await b.press('Hide the file', "window.__pg.uiButton('Hide the file')");
  await b.waitFor('the first sight', "window.__pg.pg().dataset.show === 'first'");
  assert.equal(await b.value('new URL(location.href).searchParams.has("file")'), false);
  assert.equal(await b.value('window.__pg.ui().activeElement?.dataset.do'), 'file', 'the focus is back on Show the file');
});

test('Paste your own is one press away: the editor, the invitation with the privacy sentence, and back to the sample', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=book-club`);
  await ready(b);
  await b.press('Paste your own', ui('.oadpg-own-button'));
  await b.waitFor('the invitation', "window.__pg.state() === 'invite'");
  assert.equal(await b.value('new URL(location.href).searchParams.get("example")'), 'own');
  assert.equal(await b.value(`${ui('.oadpg-own-button')}.getAttribute('aria-pressed')`), 'true');
  assert.equal(await b.value(text('.oadpg-invite-title')), 'Run a document your assistant wrote');
  assert.equal(await b.value('window.__pg.editor().value'), '');
  assert.equal(await b.value("window.__pg.editor().getAttribute('placeholder')"), 'Paste an app definition here, or drop a file on it');
  assert.equal(await b.value(text('.oadpg-private-sentence')), 'This document stays in this tab and is sent nowhere.');
  assert.equal(await b.value(shown('.oadpg-private-sentence')), true);
  assert.equal(await b.value(shown('.oadpg-card')), false);
  // On a phone the file is a sheet, closed at first: the invitation says the privacy sentence itself.
  await b.size(390, 844);
  await b.waitFor('the narrow layout', "window.__pg.pg().dataset.layout === 'narrow'");
  assert.equal(await b.value(shown('.oadpg-invite-private')), true);
  assert.equal(await b.value(`${ui('.oadpg-invite-private')}.textContent`), 'This document stays in this tab and is sent nowhere.');
  await b.press('Paste into the document', "window.__pg.uiButton('Paste into the document')");
  await b.waitFor('the sheet', "window.__pg.pg().dataset.show === 'work' && window.__pg.ui().activeElement === window.__pg.editor()");
  await b.size(1280, 800);
  await b.press('Back to Book club', "window.__pg.uiButton('Back to Book club')");
  await ready(b);
  assert.equal(await b.value(text('.oadpg-current-name')), 'Book club');
  assert.equal(await b.value('new URL(location.href).searchParams.get("example")'), 'book-club');
});

test('the addresses: ?example= lands on a sample’s first sight, file=1 opens its file, own lands in Paste your own, the gallery still opens by name, and Back works', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=support-dashboard`);
  await ready(b);
  assert.equal(await b.value('window.__pg.pg().dataset.show'), 'first');
  assert.equal(await b.value(text('.oadpg-current-name')), 'Support dashboard');
  await b.open(`${server?.base}playground.html?example=table-for-two&file=1`);
  await ready(b);
  assert.equal(await b.value('window.__pg.pg().dataset.show'), 'work');
  await b.open(`${server?.base}playground.html?example=own`);
  await b.waitFor('the invitation', "window.__pg.state() === 'invite'");
  // The component gallery is no sample of the row or the list, and its address still opens it.
  await b.open(`${server?.base}playground.html?example=component-gallery`);
  await ready(b);
  assert.equal(await b.value(text('.oadpg-current-name')), 'Component gallery');
  assert.equal(await b.value("!!window.__pg.ui().querySelector('[aria-current=page]')"), false, 'no choice is marked: it is not offered');
  assert.equal(await b.value(text('.oadpg-card-title')), 'Every built-in control on eight pages, each with a live example to try.');
  // Two people, as before.
  await b.open(`${server?.base}playground.html?example=support-dashboard&people=2`);
  await ready(b);
  assert.equal(await b.value('window.__pg.frames().length'), 2);
  // A choice in the row is a new entry of the history: Back returns to the sample before, without a reload.
  await b.open(`${server?.base}playground.html?example=trip-savings`);
  await ready(b);
  await b.value('window.__marker = 1');
  await b.press('Book club', "window.__pg.ui().querySelector('.oadpg-row [data-sample=book-club]')");
  await b.waitFor('Book club', `${text('.oadpg-current-name')} === 'Book club' && window.__pg.state() === 'ready'`, 30_000);
  assert.equal(await b.value('new URL(location.href).searchParams.get("example")'), 'book-club');
  await b.value('history.back()');
  await b.waitFor('Trip savings again', `${text('.oadpg-current-name')} === 'Trip savings'`, 30_000);
  assert.equal(await b.value('window.__marker'), 1, 'no reload');
});

test('remembered in the browser: the last sample and whether its file was open, under two names, never the document or anything typed', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=book-club`);
  await ready(b);
  await b.press('Show the file', ui('[data-do=file]'));
  await b.waitFor('the working view', "window.__pg.pg().dataset.show === 'work'");
  assert.deepEqual(await b.value(KEPT), { 'oad.playground.file': 'open', 'oad.playground.sample': 'book-club' });
  // Something typed into the document is kept nowhere in the browser.
  const typed = 'Typed only here 7f3a';
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.setSelectionRange(t.value.indexOf('"Book club"'), t.value.indexOf('"Book club"')); document.execCommand('insertText', false, ${JSON.stringify(typed)}); return true; })()`);
  await new Promise((r) => setTimeout(r, 900));
  const everything = String(await b.value('JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])'));
  assert.ok(!everything.includes(typed) && !everything.includes('"oad": "0.2"'), 'neither the document nor what was typed is stored');
  // A visit with no address finds the sample and its file again; one with an address follows the address.
  await b.open(`${server?.base}playground.html`);
  await ready(b);
  assert.equal(await b.value(text('.oadpg-current-name')), 'Book club');
  assert.equal(await b.value('window.__pg.pg().dataset.show'), 'work');
  assert.equal(await b.value('window.__pg.editor().value'), own('book-club'), 'the sample as it came, not as it was left');
  await b.press('Hide the file', "window.__pg.uiButton('Hide the file')");
  assert.deepEqual(await b.value(KEPT), { 'oad.playground.file': 'closed', 'oad.playground.sample': 'book-club' });
  await b.open(`${server?.base}playground.html?example=trip-savings`);
  await ready(b);
  assert.equal(await b.value('window.__pg.pg().dataset.show'), 'first');
  // A document of one's own is no sample to remember.
  await b.open(`${server?.base}playground.html?example=own`);
  await b.waitFor('the invitation', "window.__pg.state() === 'invite'");
  assert.deepEqual(await b.value(KEPT), { 'oad.playground.file': 'closed', 'oad.playground.sample': 'trip-savings' });
  // Every key the page's storage holds: the playground's two, and what the shell keeps for an app (its folded navigation, its language).
  const keys = (await b.value('Object.keys(localStorage).sort()')) as string[];
  assert.ok(keys.every((k) => /^oad\.playground\.(sample|file)$|^oad\.navigation\.folded:|^oad\.language:/.test(k)), keys.join(', '));
  await b.value('localStorage.clear()');
});
