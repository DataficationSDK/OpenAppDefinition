/**
 * The strip's entry of an app's languages, for the app run in the page, in
 * a real browser: a globe and the name of the language shown, before
 * Download, opening the system's own list of `Match my device` and the
 * app's languages by their own names. A choice turns the app in place and
 * keeps what was typed; it holds while the chat's host says another locale
 * (the chat's frame may keep nothing on the device, so the frame holds it),
 * and `Match my device` gives the app back to the host's locale. An app
 * with one language, and one without `localization`, have no entry. Runs
 * only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { screenPage } from '../src/screen-page.ts';
import { FAKE_ADDRESS, framedDocument, hostContext, until, withChrome } from './screen-browser-host.ts';
import type { HostPage } from './screen-browser-host.ts';
import { ENTRY, chooseFromEntry } from './screen-language-entry.ts';
import type { EntryShown } from './screen-language-entry.ts';
import { LANGUAGES_STRINGS, languagesApp } from '../../web/test/languages-fixture.ts';

const CHROME = process.env['OAD_CHROME'];
const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the screen in a real browser' : false;
/** A folder to keep a picture of each frame in, for a person to look at; none by default. */
const PICTURES = process.env['OAD_LANGUAGE_PICTURES'];

const result = (definition: Record<string, unknown>) => ({ content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: { oadScreen: 1, app: 'languages', definition, version: '1', address: FAKE_ADDRESS } });

/** The app's language and direction as its region says them, the name in its bar, and the value of its note field. */
const APP = `(() => {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const find = (sel) => { for (const r of roots) { const el = r.querySelector(sel); if (el) return el; } return null; };
  const app = find('.oad-app');
  const name = find('.oad-shell-name');
  const input = find('.oad-app input');
  return { lang: app && app.getAttribute('lang'), direction: app && getComputedStyle(app).direction, name: name && name.textContent, note: input && input.value };
})()`;

const INPUT_AT = `(() => {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  for (const r of roots) { const el = r.querySelector('.oad-app input'); if (el) { const b = el.getBoundingClientRect(); return { x: b.left + 10, y: b.top + b.height / 2 }; } }
  return null;
})()`;

interface AppShown {
  lang: string | null;
  direction: string | null;
  name: string | null;
  note: string | null;
}

async function picture(host: HostPage, name: string): Promise<void> {
  if (PICTURES !== undefined && PICTURES !== '') writeFileSync(join(PICTURES, `${name}.png`), await host.screenshot());
}

const entry = (host: HostPage): Promise<EntryShown | null> => host.inFrame<EntryShown | null>(ENTRY);

test('in a real browser, the app run in the page has the entry before Download: the person chooses Arabic and back, the app turns in place and keeps what was typed, and follows the host\'s locale once the choice is cleared', { skip: SKIP, timeout: 200_000 }, async () => {
  const html = framedDocument((await screenPage()).html);
  await withChrome(CHROME!, async (browser) => {
    const host = await browser.open(html, { context: hostContext({ theme: 'light', locale: 'ja-JP' }), result: result(languagesApp()) });
    await host.waitText('おかえりなさい', 20_000);
    const ja = (await entry(host))!;
    assert.equal(ja.face, '日本語');
    assert.equal(ja.faceLang, 'ja');
    assert.equal(ja.label, 'Language');
    assert.deepEqual(ja.options, [
      { text: 'Match my device', value: '', lang: '' },
      { text: 'English', value: 'en', lang: 'en' },
      { text: 'العربية', value: 'ar', lang: 'ar' },
      { text: '日本語', value: 'ja', lang: 'ja' },
    ]);
    assert.equal(ja.value, '', 'nothing chosen yet: Match my device is marked');
    assert.equal(ja.globe, true);
    assert.equal(ja.beforeDownload, true);
    assert.equal(ja.inside, true);
    await picture(host, 'own-ja');

    // Something typed on the trip's own view, then Arabic from the entry.
    await host.press('旅行を開く');
    await host.waitText('メモ', 10_000);
    assert.ok(await host.pressAt(INPUT_AT));
    await host.type('京都');
    await until('the note typed', async () => (await host.inFrame<AppShown>(APP)).note === '京都', 10_000);
    await chooseFromEntry(host, 'العربية');
    await until('the app in Arabic', async () => (await host.inFrame<AppShown>(APP)).lang === 'ar', 10_000);
    const ar = await host.inFrame<AppShown>(APP);
    assert.equal(ar.direction, 'rtl');
    assert.equal(ar.name, LANGUAGES_STRINGS.ar.appName);
    assert.equal(ar.note, '京都', 'what was typed is kept');
    await until('the face in Arabic', async () => (await entry(host))?.face === 'العربية', 5000);
    assert.equal((await entry(host))!.value, 'ar');
    await picture(host, 'own-ar');

    // The host says another locale: the person's choice still decides.
    await host.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'en-US' } });
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal((await host.inFrame<AppShown>(APP)).lang, 'ar');

    // Match my device: the app follows the host's locale, English, and the face with it.
    await chooseFromEntry(host, 'Match my device');
    await until('the app in English', async () => (await host.inFrame<AppShown>(APP)).lang === 'en', 10_000);
    await until('the face in English', async () => (await entry(host))?.face === 'English', 5000);
    assert.equal((await entry(host))!.value, '');
    assert.equal((await host.inFrame<AppShown>(APP)).name, LANGUAGES_STRINGS.en.appName);

    // Another locale from the host while the app is open: the app and the face follow.
    await host.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'ja-JP' } });
    await until('the app in Japanese again', async () => (await host.inFrame<AppShown>(APP)).lang === 'ja', 10_000);
    await until('the face in Japanese', async () => (await entry(host))?.face === '日本語', 5000);
    assert.equal((await host.inFrame<AppShown>(APP)).note, '京都');
    assert.deepEqual(host.errors(), []);
  });
});

test('in a real browser, the entry in dark mode, and in a frame too narrow for its name beside the buttons: the globe alone stands for it, and every button stays inside the frame', { skip: SKIP, timeout: 200_000 }, async () => {
  const html = framedDocument((await screenPage()).html);
  await withChrome(CHROME!, async (browser) => {
    const host = await browser.open(html, { context: hostContext({ theme: 'dark', locale: 'ar' }), result: result(languagesApp()) });
    await host.waitText('مرحبًا بعودتك يا', 20_000);
    const wide = (await entry(host))!;
    assert.equal(wide.face, 'العربية');
    assert.equal(wide.faceShown, true);
    assert.equal(wide.inside, true);
    assert.equal(await host.inFrame<string | null>(`document.querySelector('.oad-screen').getAttribute('data-mode')`), 'dark');
    await picture(host, 'own-dark');
    for (const width of [360, 320]) {
      const small = await browser.open(html, { width, context: hostContext({ theme: 'light', locale: 'ar', containerDimensions: { width, maxHeight: 5000 } }), result: result(languagesApp()) });
      await small.waitText('مرحبًا بعودتك يا', 20_000);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(await small.inFrame<number>('innerWidth'), width);
      const narrow = (await entry(small))!;
      assert.equal(narrow.globe, true, `${width}`);
      assert.equal(narrow.inside, true, `every button inside the frame at ${width}`);
      if (width === 320) assert.equal(narrow.faceShown, false, 'the globe alone at 320');
      await picture(small, `own-narrow-${width}`);
    }
  });
});

test('in a real browser, an app with one language and one without localization have no entry, and their strip is as it was', { skip: SKIP, timeout: 200_000 }, async () => {
  const html = framedDocument((await screenPage()).html);
  const one = { ...languagesApp(), localization: { default: 'en', strings: { en: LANGUAGES_STRINGS.en } } };
  await withChrome(CHROME!, async (browser) => {
    for (const [label, definition] of [['one language', one], ['no localization', languagesApp(false)]] as const) {
      const host = await browser.open(html, { context: hostContext({ theme: 'light', locale: 'ja-JP' }), result: result(definition) });
      await host.waitText('Welcome back', 20_000);
      assert.equal(await entry(host), null, label);
      assert.equal(await host.inFrame<number>(`document.querySelectorAll('.oad-screen-language, .oad-screen-caption select').length`), 0, label);
      assert.deepEqual(await host.inFrame<string[]>(`[...document.querySelector('.oad-screen-buttons').children].map((c) => c.textContent)`), ['Download', 'Open in browser', 'Expand'], label);
      await picture(host, `own-${label.replace(' ', '-')}`);
    }
  });
});
