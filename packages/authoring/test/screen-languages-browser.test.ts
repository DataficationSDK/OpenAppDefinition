/**
 * The chat frame shows an app that carries several languages in the
 * person's language: the locale the chat's host says, then the page's own
 * languages. In a real browser: Arabic right to left with the app's name in
 * Arabic, another locale from the host while the frame is open, and a host
 * that says no locale on a page whose language is Japanese.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { screenPage } from '../src/screen-page.ts';
import { FAKE_ADDRESS, framedDocument, hostContext, until, withChrome } from './screen-browser-host.ts';
import type { HostPage } from './screen-browser-host.ts';
import { tripApp } from './languages-fixtures.ts';

const CHROME = process.env['OAD_CHROME'];
const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the screen in a real browser' : false;
/** A folder to keep a picture of each frame in, for a person to look at; none by default. */
const PICTURES = process.env['OAD_LANGUAGE_PICTURES'];

const DATA = { oadScreen: 1, app: 'trip', definition: tripApp(), version: '1', address: FAKE_ADDRESS };

/** What the frame shows of the app's language: its region's attributes and direction, the name in its bar, and every text of the frame and its shadow roots. */
interface Shown {
  lang: string | null;
  dir: string | null;
  direction: string | null;
  name: string | null;
  text: string;
  languages: string[];
}

const SHOWN = `(() => {
  const roots = [document];
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const find = (sel) => { for (const r of roots) { const el = r.querySelector(sel); if (el) return el; } return null; };
  const app = find('.oad-app');
  const name = find('.oad-shell-name');
  const text = roots.map((r) => (r === document ? document.body.innerText : Array.from(r.children).map((c) => c.textContent || '').join(' '))).join('\\n');
  return { lang: app && app.getAttribute('lang'), dir: app && app.getAttribute('dir'), direction: app && getComputedStyle(app).direction, name: name && name.textContent, text, languages: Array.from(navigator.languages) };
})()`;

async function shown(host: HostPage): Promise<Shown> {
  return host.inFrame<Shown>(SHOWN);
}

async function picture(host: HostPage, name: string): Promise<void> {
  if (PICTURES !== undefined && PICTURES !== '') writeFileSync(join(PICTURES, `${name}.png`), await host.screenshot());
}

test('in a real browser, the chat frame shows the app in the language of the host\'s locale, right to left for Arabic, and follows a new locale', { skip: SKIP, timeout: 200_000 }, async () => {
  const html = framedDocument((await screenPage()).html);
  await withChrome(CHROME!, async (browser) => {
    const host = await browser.open(html, { context: hostContext({ locale: 'ar' }), result: { content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: DATA } });
    await host.waitText('مرحبًا بعودتك يا', 20_000);
    const ar = await shown(host);
    assert.equal(ar.lang, 'ar');
    assert.equal(ar.dir, 'rtl');
    assert.equal(ar.direction, 'rtl');
    assert.equal(ar.name, 'مخطط الرحلات');
    assert.match(ar.text, /رحلتك/);
    assert.match(ar.text, /أضف ليلة/);
    assert.doesNotMatch(ar.text, /=t\(|Trip planner/);
    await picture(host, 'frame-ar');

    // Another locale from the host: the open app shows Japanese, in place.
    await host.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'ja-JP' } });
    await until('the Japanese texts', async () => (await shown(host)).text.includes('おかえりなさい'), 10_000);
    const ja = await shown(host);
    assert.equal(ja.lang, 'ja');
    assert.equal(ja.direction, 'ltr');
    assert.equal(ja.name, '旅行プランナー');
    assert.doesNotMatch(ja.text, /=t\(|مرحبًا/);
  });
});

test('in a real browser, a host that says no locale leaves the choice to the page\'s own languages', { skip: SKIP, timeout: 200_000 }, async () => {
  const html = framedDocument((await screenPage()).html);
  const context = hostContext();
  delete context['locale'];
  await withChrome(
    CHROME!,
    async (browser) => {
      const host = await browser.open(html, { context, result: { content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: DATA } });
      await host.waitText('おかえりなさい', 20_000);
      const ja = await shown(host);
      assert.equal(ja.languages[0], 'ja');
      assert.equal(ja.lang, 'ja');
      assert.equal(ja.direction, 'ltr');
      assert.equal(ja.name, '旅行プランナー');
      assert.match(ja.text, /予算：/);
      assert.doesNotMatch(ja.text, /=t\(/);
      await picture(host, 'frame-ja');
    },
    { languages: 'ja' },
  );
});
