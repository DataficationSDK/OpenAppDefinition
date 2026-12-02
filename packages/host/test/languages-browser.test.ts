/**
 * The person's languages in a real browser, through `oad run`: Chrome is
 * given the languages the page says (the browser's `Accept-Language` and
 * locale, which `navigator.languages` and `navigator.language` follow), and
 * the app is shown in the language chosen from them, laid out in its
 * direction, named in it in the bar and the tab's title, with the painter's
 * figures written as the app's own. A choice of language turns the app in
 * place and holds when the page loads again. Runs only when OAD_CHROME holds
 * the path of a Chrome binary. With OAD_PICTURES set to a folder, the
 * pictures of the app in Arabic and in Japanese and of the permission sheet
 * are written there.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import process from 'node:process';
import { approveInTerminal, runApp } from '../src/index.ts';
import type { RunningApp, RunOptions } from '../src/index.ts';
import { logger, tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP, until } from './chrome.ts';
import { FIGURE, LANGUAGES_STRINGS, languagesApp } from './languages-app.ts';

const EN = LANGUAGES_STRINGS.en;
const AR = LANGUAGES_STRINGS.ar;
const JA = LANGUAGES_STRINGS.ja;
const PICTURES = process.env['OAD_PICTURES'];

async function start(t: { after(fn: () => void | Promise<void>): void }, options: Partial<RunOptions> = {}, approved = true): Promise<RunningApp> {
  const dir = tempDir(t);
  const path = writeApp(dir, languagesApp());
  const data = join(dir, 'data');
  if (approved) {
    const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
    assert.equal(review.ok, true);
  }
  const { log } = logger();
  const running = await runApp({ definition: path, data, log, ...options });
  t.after(() => running.close());
  return running;
}

/** A browser whose person reads `languages`, in this order, at 1280 by 900. */
async function chrome(t: { after(fn: () => void | Promise<void>): void }, languages: string[]): Promise<Browser> {
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.send('Emulation.setLocaleOverride', { locale: languages[0] });
  await browser.send('Emulation.setTimezoneOverride', { timezoneId: 'Africa/Cairo' });
  const { userAgent } = (await browser.send('Browser.getVersion', {}, false)) as { userAgent: string };
  await browser.send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: languages.join(',') });
  return browser;
}

/** What the page shows of the app, read through its shadow roots. */
interface Seen {
  lang: string | null;
  dir: string | null;
  title: string;
  bar: string;
  welcome: string;
  nights: string;
  stat: string;
  figure: string;
  only: string;
  said: string;
  note: string | null;
  views: number;
  layerDir: string;
  cells: string[];
}

const SEEN = `(() => {
  const all = [];
  const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } };
  walk(document);
  const app = all.find((e) => e.classList && e.classList.contains('oad-app'));
  const layer = all.find((e) => e.classList && e.classList.contains('oad-layer'));
  const byId = (id) => all.find((e) => e.getAttribute && e.getAttribute('data-oad-id') === id);
  const texts = all.filter((e) => e.classList && e.classList.contains('oad-c-text')).map((e) => e.textContent.trim());
  const find = (re) => texts.find((x) => re.test(x)) ?? '';
  const input = all.find((e) => e.tagName === 'INPUT' && e.classList.contains('oad-input'));
  return {
    lang: app ? app.getAttribute('lang') : null,
    dir: app ? app.getAttribute('dir') : null,
    title: document.title,
    bar: (all.find((e) => e.classList && e.classList.contains('oad-shell-name')) || { textContent: '' }).textContent.trim(),
    welcome: find(/^(Welcome|مرحب|おかえり)/),
    nights: find(/(night|ليل|ليال|泊)/),
    stat: (all.find((e) => e.classList && e.classList.contains('oad-c-stat-value')) || { textContent: '' }).textContent.trim(),
    figure: texts[2] ?? '',
    only: find(/^Packing/),
    said: find(/^language /),
    note: input ? input.value : null,
    views: all.filter((e) => e.classList && e.classList.contains('oad-view')).length,
    layerDir: layer ? getComputedStyle(layer).direction : '',
    cells: all.filter((e) => e.tagName === 'TD').map((e) => e.textContent.trim()),
  };
})()`;

async function seen(browser: Browser, test: (s: Seen) => boolean, what: string): Promise<Seen> {
  let last: Seen | undefined;
  try {
    return await until(what, async () => {
      last = (await browser.value(SEEN)) as Seen;
      return test(last) ? last : null;
    });
  } catch (e) {
    throw new Error(`${(e as Error).message}; the page showed ${JSON.stringify(last)}`);
  }
}

async function picture(browser: Browser, name: string): Promise<void> {
  if (PICTURES === undefined || PICTURES === '') return;
  mkdirSync(PICTURES, { recursive: true });
  const shot = (await browser.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
  writeFileSync(join(PICTURES, name), Buffer.from(shot.data, 'base64'));
}

test('a browser that prefers Arabic (Egypt): the app in Arabic, right to left, named in Arabic in the bar and the title, and the painter writes the figure as the app does', { skip: SKIP }, async (t) => {
  const running = await start(t);
  const browser = await chrome(t, ['ar-EG', 'ar', 'en']);
  await browser.send('Page.navigate', { url: running.url });
  const s = await seen(browser, (x) => x.dir === 'rtl' && x.stat !== '' && x.said !== '', 'the app in Arabic');
  assert.deepEqual([s.lang, s.dir], ['ar', 'rtl']);
  assert.equal(s.said, 'language ar direction rtl locale ar-EG end');
  assert.equal(s.title, AR.appName, 'the tab’s title');
  assert.equal(s.bar, AR.appName, 'the bar');
  assert.equal(s.welcome.replace(/[\u2068\u2069]/g, ''), 'مرحبًا بعودتك يا Ana');
  const figure = new Intl.NumberFormat('ar-EG').format(FIGURE);
  assert.equal(s.figure, figure, 'the app’s own expression writes the figure as ar-EG does');
  assert.equal(s.stat, figure, 'the painter writes it the same, with the same digits');
  assert.equal(s.only, EN.onlyEnglish, 'the key only English has');
  assert.equal(s.layerDir, 'ltr', 'the host’s own layer stays left to right');
  await picture(browser, 'languages-ar-1280.png');
});

test('a browser that prefers German: English, the default, left to right, with the numbers of en-DE', { skip: SKIP }, async (t) => {
  const running = await start(t);
  const browser = await chrome(t, ['de-DE', 'de']);
  await browser.send('Page.navigate', { url: running.url });
  const s = await seen(browser, (x) => x.lang === 'en' && x.stat !== '', 'the app in English');
  assert.deepEqual([s.lang, s.dir], ['en', 'ltr']);
  assert.equal(s.said, 'language en direction ltr locale en-DE end');
  assert.equal(s.title, EN.appName);
  assert.equal(s.stat, new Intl.NumberFormat('en-DE').format(FIGURE));
  assert.equal(s.figure, s.stat);
});

test('a browser that prefers Japanese, then the person chooses Arabic: the app turns in place, keeps the open view and what was typed, and holds the choice when the page loads again; no choice gives Japanese again', { skip: SKIP }, async (t) => {
  const running = await start(t);
  const browser = await chrome(t, ['ja-JP', 'ja']);
  await browser.send('Page.navigate', { url: running.url });
  let s = await seen(browser, (x) => x.lang === 'ja' && x.stat !== '', 'the app in Japanese');
  assert.equal(s.bar, JA.appName);
  assert.equal(s.nights, '3泊');
  await picture(browser, 'languages-ja-1280.png');
  // The person opens the trip and types a note.
  await browser.press(JA.open);
  await seen(browser, (x) => x.note !== null, 'the trip view');
  await browser.value(`(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); all.find((e) => e.tagName === 'INPUT' && e.classList.contains('oad-input')).focus(); })()`);
  await browser.send('Input.insertText', { text: 'Pack the camera' });
  await seen(browser, (x) => x.note === 'Pack the camera', 'the typed note');
  const viewsBefore = (await browser.value(SEEN) as Seen).views;
  // The person chooses Arabic: the function a language switch calls (`shell.setLanguage`), reached here through the page's own event.
  await browser.value(`document.dispatchEvent(new CustomEvent('oad-language', { detail: 'ar' }))`);
  s = await seen(browser, (x) => x.dir === 'rtl' && x.bar === AR.appName, 'the app turned to Arabic');
  assert.equal(s.lang, 'ar');
  assert.equal(s.title, AR.appName);
  assert.equal(s.note, 'Pack the camera', 'what was typed is kept');
  assert.equal(s.views, viewsBefore, 'the open view is kept');
  assert.match(s.nights, /ليال/);
  // Loaded again, the page says the choice it keeps, and the app opens in Arabic.
  await browser.send('Page.reload');
  s = await seen(browser, (x) => x.dir === 'rtl' && x.stat !== '' && x.said !== '', 'the app in Arabic after a reload');
  assert.equal(s.said, 'language ar direction rtl locale ar-JP end');
  // No choice: the person's own languages again.
  await browser.value(`document.dispatchEvent(new CustomEvent('oad-language', { detail: null }))`);
  s = await seen(browser, (x) => x.lang === 'ja' && x.dir === 'ltr' && x.bar === JA.appName, 'the app in Japanese again');
  assert.equal(s.said, 'language ja direction ltr locale ja-JP end');
});

test('a person shown Arabic chooses English: the figures the painter writes change in place with the app’s own', { skip: SKIP }, async (t) => {
  const running = await start(t);
  const browser = await chrome(t, ['ar-EG', 'ar', 'en']);
  await browser.send('Page.navigate', { url: running.url });
  let s = await seen(browser, (x) => x.dir === 'rtl' && x.stat !== '' && x.said !== '', 'the app in Arabic');
  const arabic = new Intl.NumberFormat('ar-EG').format(FIGURE);
  assert.equal(s.stat, arabic);
  assert.ok(s.cells.includes(arabic), `a table cell holds the figure: ${JSON.stringify(s.cells)}`);
  await browser.value(`document.dispatchEvent(new CustomEvent('oad-language', { detail: 'en' }))`);
  const english = new Intl.NumberFormat('en-EG').format(FIGURE);
  s = await seen(browser, (x) => x.lang === 'en' && x.dir === 'ltr' && x.figure === english, 'the app in English');
  assert.equal(s.stat, english, 'the painter writes the figure as the app does after the change');
  assert.ok(s.cells.includes(english) && !s.cells.includes(arabic), `the table cell is written anew: ${JSON.stringify(s.cells)}`);
});

test('the permission sheet in an Arabic session: the app’s name and reason in Arabic, inside the host’s own English sheet, left to right', { skip: SKIP }, async (t) => {
  const running = await start(t, { languages: ['ar-EG'] }, false);
  const browser = await chrome(t, ['ar-EG', 'ar']);
  await browser.send('Page.navigate', { url: running.url });
  const sheet = (await until('the sheet', async () => {
    const r = (await browser.value(`(() => {
      const all = [];
      const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } };
      walk(document);
      const title = all.find((e) => e.classList && e.classList.contains('oad-sheet-title'));
      if (!title) return null;
      const name = title.querySelector('bdi');
      const reason = all.find((e) => e.classList && e.classList.contains('oad-claim-text'));
      const r = reason ? reason.querySelector('bdi') : null;
      const dialog = title.closest('dialog') || title.parentElement;
      return { heading: title.textContent.trim(), name: name && name.textContent, nameLang: name && name.getAttribute('lang'), nameDir: name && name.getAttribute('dir'), reason: r && r.textContent, reasonLang: r && r.getAttribute('lang'), reasonDir: r && r.getAttribute('dir'), sheetDir: getComputedStyle(dialog).direction };
    })()`)) as Record<string, string | null> | null;
    return r;
  })) as Record<string, string | null>;
  assert.match(String(sheet['heading']), /^Open “/, 'the host’s own words');
  assert.deepEqual([sheet['name'], sheet['nameLang'], sheet['nameDir']], [AR.appName, 'ar', 'rtl']);
  assert.deepEqual([sheet['reason'], sheet['reasonLang'], sheet['reasonDir']], [AR.reason, 'ar', 'rtl']);
  assert.equal(sheet['sheetDir'], 'ltr', 'the sheet itself reads left to right');
  await picture(browser, 'languages-sheet-ar.png');
});
