/**
 * A person's languages in a real browser, in the playground's way of
 * opening an app (a runtime in the page, given the browser's own languages):
 * a browser that prefers Arabic (Egypt) gets the app in Arabic, right to
 * left, named in Arabic, with the painter's figures written as the app's
 * own. The browser's languages are set by the test before the page loads
 * (`navigator.languages` and `navigator.language`).
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from './move-harness.ts';
import { FIGURE, LANGUAGES_STRINGS, languagesApp } from './languages-fixture.ts';

let page: MovePage;

before(async () => {
  if (SKIP !== false) return;
  page = await MovePage.start('test/languages-page.ts');
});

after(async () => {
  if (page !== undefined) await page.stop();
});

test('a browser that prefers Arabic (Egypt): the app in Arabic, right to left, named in Arabic, and the painter writes the figure as the app does', { skip: SKIP }, async () => {
  await page.beforeLoad(`(() => { Object.defineProperty(Navigator.prototype, 'languages', { get: () => ['ar-EG', 'ar', 'en'], configurable: true }); Object.defineProperty(Navigator.prototype, 'language', { get: () => 'ar-EG', configurable: true }); })()`);
  await page.size(1280, 900);
  await page.open({ definition: languagesApp() });
  const s = await page.eval<Record<string, string | null>>('window.__seen()');
  assert.deepEqual([s['lang'], s['dir']], ['ar', 'rtl']);
  assert.equal(s['said'], 'language ar direction rtl locale ar-EG end');
  assert.equal(s['bar'], LANGUAGES_STRINGS.ar.appName);
  assert.equal(s['identity'], LANGUAGES_STRINGS.ar.appName);
  const figure = new Intl.NumberFormat('ar-EG').format(FIGURE);
  assert.equal(s['figure'], figure, 'the app’s own expression');
  assert.equal(s['stat'], figure, 'the painter, with the same digits');
  assert.equal(s['only'], LANGUAGES_STRINGS.en.onlyEnglish, 'the key only English has');
});
