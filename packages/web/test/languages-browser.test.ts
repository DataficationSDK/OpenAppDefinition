/**
 * A person's languages in a real browser, in the playground's way of
 * opening an app (a runtime in the page, given the browser's own languages):
 * a browser that prefers Arabic (Egypt) gets the app in Arabic, right to
 * left, named in Arabic, with the painter's figures written as the app's
 * own. The browser's languages are set by the test before the page loads
 * (`navigator.languages` and `navigator.language`).
 *
 * The person chooses another language with real presses and keys on the
 * globe in the bar or in App info, and every figure the painter writes
 * itself follows in place: a chart's axis and data, a slider's output, a
 * progress amount, an amount beside an input and its currency symbol. A
 * part shown in another language carries its own language and direction.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from './move-harness.ts';
import { FIGURE, LANGUAGES_STRINGS, languagesApp, languagesPart, plainPart } from './languages-fixture.ts';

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

/** The browser's languages, from the next page loaded on; the choice kept by the page before is forgotten. */
async function prefer(languages: string[]): Promise<string> {
  await page.eval('(() => { try { localStorage.clear(); } catch {} return true; })()').catch(() => true);
  return page.beforeLoad(`(() => { Object.defineProperty(Navigator.prototype, 'languages', { get: () => ${JSON.stringify(languages)}, configurable: true }); Object.defineProperty(Navigator.prototype, 'language', { get: () => ${JSON.stringify(languages[0])}, configurable: true }); })()`);
}

interface Figures {
  locale: string | null;
  ticks: string[];
  chartTable: string[];
  slider: string;
  progress: string;
  input: string | null;
  before: string;
  after: string;
  greeter: (string | null)[] | null;
  plain: (string | null)[] | null;
  globe: boolean;
  row: boolean;
}

const figures = (): Promise<Figures> => page.eval<Figures>('window.__figures()');

async function until<T>(what: string, attempt: () => Promise<T | null>): Promise<T> {
  return page.until(what, attempt, 15_000) as Promise<T>;
}

/** Presses what `selector` finds, at its middle, as a person does with a pointer. */
async function pressOn(selector: string): Promise<void> {
  const at = await until(`${selector} to be shown`, () => page.eval<{ x: number; y: number } | null>(`window.__box(${JSON.stringify(selector)})`));
  await page.mouse('down', at);
  await page.mouse('up', at);
}

/** The first letter of a language's name in the list that has the focus, then Enter, as a person chooses with the keyboard. */
async function chooseByName(name: string): Promise<void> {
  await new Promise((r) => setTimeout(r, 1100));
  await page.type(String.fromCodePoint(name.codePointAt(0)!));
  await page.key('Enter');
}

const ARABIC_DIGIT = /[\u0660-\u0669]/;
const formatted = (locale: string, n: number, options: Intl.NumberFormatOptions = {}): Promise<string> => page.eval<string>(`new Intl.NumberFormat(${JSON.stringify(locale)}, ${JSON.stringify(options)}).format(${n})`);

test('a browser that prefers Japanese, then Arabic (Egypt): the globe pressed and Arabic chosen, every figure the painter writes follows in place, and the open view is kept', { skip: SKIP }, async () => {
  const id = await prefer(['ja-JP', 'ja', 'ar-EG']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: languagesApp(true, { figures: true }) });
    let f = await until('the figures in Japanese', async () => {
      const x = await figures();
      return x.slider !== '' && x.ticks.length > 0 ? x : null;
    });
    assert.equal(f.locale, 'ja-JP');
    assert.equal(f.globe, true, 'the globe is in the bar');
    assert.equal(f.slider, await formatted('ja-JP', 1234000));
    assert.ok(!f.ticks.some((t) => ARABIC_DIGIT.test(t)) && !ARABIC_DIGIT.test(f.progress));
    assert.deepEqual([f.before, f.after], ['€', ''], 'the euro sign before the amount in Japanese');
    const before = f;
    await pressOn('.oad-shell-language-list');
    await chooseByName('العربية');
    f = await until('the figures in Arabic', async () => {
      const x = await figures();
      return x.locale !== null && x.locale.startsWith('ar') && x.slider !== before.slider ? x : null;
    });
    // Arabic as the person reads it in Egypt: its own digits.
    const locale = f.locale!;
    assert.equal(locale, 'ar-EG');
    assert.equal(f.slider, await formatted(locale, 1234000), 'a slider’s output');
    assert.ok(ARABIC_DIGIT.test(f.slider));
    assert.ok(f.ticks.length > 0 && f.ticks.some((t) => ARABIC_DIGIT.test(t)) && !f.ticks.some((t) => /[0-9]/.test(t)), `a chart’s axis and its dates: ${JSON.stringify(f.ticks)}`);
    assert.ok(f.chartTable.includes(await formatted(locale, FIGURE)), `a chart’s data: ${JSON.stringify(f.chartTable)}`);
    assert.ok(!f.chartTable.some((c) => /[0-9]/.test(c)), 'the dates of the chart’s data are written anew too');
    assert.ok(f.progress.includes(await formatted(locale, FIGURE)) && !/[0-9]/.test(f.progress), `a progress amount: ${f.progress}`);
    assert.equal(f.input, await formatted(locale, 1234.5, { maximumFractionDigits: 2, minimumFractionDigits: 2 }));
    const euro = await page.eval<{ before: boolean }>(`(() => { const p = new Intl.NumberFormat(${JSON.stringify(locale)}, { style: 'currency', currency: 'EUR' }).formatToParts(1); return { before: p.findIndex((x) => x.type === 'currency') < p.findIndex((x) => x.type === 'integer') }; })()`);
    assert.deepEqual([f.before, f.after], euro.before ? ['€', ''] : ['', '€'], 'the currency symbol on the side the new locale puts it');
    assert.equal(await page.eval<number>(`window.__box('.oad-c-chart') === null ? 0 : 1`), 1, 'the same view is open');
  } finally {
    await page.forget(id);
  }
});

test('a part shown in another language: its element carries its own language and direction, a part without one an empty language, the app around them its own; after a choice that the part shares, its marks are gone', { skip: SKIP }, async () => {
  // Arabic for the app; of the part's languages, Japanese.
  const id = await prefer(['ar-EG', 'ar', 'ja']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: languagesApp(true, { part: true }), parts: [languagesPart(), plainPart()] });
    let f = await until('the parts', async () => {
      const x = await figures();
      return x.greeter !== null && x.plain !== null ? x : null;
    });
    const s = await page.eval<Record<string, string | null>>('window.__seen()');
    assert.deepEqual([s['lang'], s['dir']], ['ar', 'rtl'], 'the app');
    assert.deepEqual(f.greeter, ['ja', 'ltr', 'ltr'], 'the part in Japanese');
    assert.deepEqual(f.plain, ['', 'ltr', 'ltr'], 'the part without a language');
    await pressOn('.oad-shell-language-list');
    await chooseByName('English');
    f = await until('the app in English', async () => {
      const x = await figures();
      return x.locale !== null && x.locale.startsWith('en') ? x : null;
    });
    assert.deepEqual(f.greeter, [null, null, 'ltr'], 'the part now in the app’s language: no marks of its own');
    assert.deepEqual(f.plain, ['', 'ltr', 'ltr']);
  } finally {
    await page.forget(id);
  }
});

/** The app of the tests as a card: its first view alone, without the way to the second. */
function card(): Record<string, unknown> {
  const app = languagesApp() as { surfaces: { visual: { views: Record<string, { body: { children: { id?: string }[] } }> } } };
  const home = app.surfaces.visual.views['home']!;
  home.body.children = home.body.children.filter((c) => c.id !== 'open');
  app.surfaces.visual.views = { home };
  return app;
}

test('an app as a card: no globe; the choice is made in App info, which the line under the card opens', { skip: SKIP }, async () => {
  const id = await prefer(['ja-JP', 'ja']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: card() });
    let f = await until('the card', async () => {
      const x = await figures();
      return (await page.eval<Record<string, string>>('window.__seen()'))['lang'] === 'ja' ? x : null;
    });
    assert.equal(await page.eval('window.__box(".oad-shell-language")'), null, 'no globe on the card');
    await pressOn('.oad-shell-foot .oad-shell-info');
    await pressOn('.oad-info-language select');
    await chooseByName('العربية');
    await until('the card in Arabic', async () => ((await page.eval<Record<string, string>>('window.__seen()'))['dir'] === 'rtl' ? true : null));
    f = await figures();
    assert.equal(f.row, true, 'App info stays open');
    assert.equal(await page.eval('window.__box(".oad-shell-language")'), null);
  } finally {
    await page.forget(id);
  }
});

test('an app with one language and an app without localization: no globe and no row', { skip: SKIP }, async () => {
  const id = await prefer(['ja-JP', 'ja']);
  try {
    await page.size(1280, 900);
    const one = languagesApp() as { localization: { strings: Record<string, unknown> } };
    one.localization.strings = { en: one.localization.strings['en'] };
    for (const definition of [one, languagesApp(false)]) {
      await page.open({ definition });
      assert.equal((await figures()).globe, false);
      await pressOn('.oad-shell-info');
      await until('App info', () => page.eval<boolean | null>('window.__box(".oad-info-panel") === null ? null : true'));
      assert.equal((await figures()).row, false);
    }
  } finally {
    await page.forget(id);
  }
});

test('a shell whose host carries no choice shows none; with languageControl false none either, and the host’s own call still turns the app', { skip: SKIP }, async () => {
  const id = await prefer(['ja-JP', 'ja']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: languagesApp(), carry: false });
    await until('the app in Japanese', async () => ((await page.eval<Record<string, string>>('window.__seen()'))['lang'] === 'ja' ? true : null));
    assert.equal((await figures()).globe, false, 'without onLanguage');
    await page.open({ definition: languagesApp(), languageControl: false });
    await until('the app in Japanese', async () => ((await page.eval<Record<string, string>>('window.__seen()'))['lang'] === 'ja' ? true : null));
    assert.equal((await figures()).globe, false, 'with languageControl false');
    await pressOn('.oad-shell-info');
    await until('App info', () => page.eval<boolean | null>('window.__box(".oad-info-panel") === null ? null : true'));
    assert.equal((await figures()).row, false);
    await page.eval('window.__setLanguage("ar")');
    const s = await until('the app in Arabic', async () => {
      const x = await page.eval<Record<string, string>>('window.__seen()');
      return x['dir'] === 'rtl' ? x : null;
    });
    assert.equal(s['bar'], LANGUAGES_STRINGS.ar.appName);
  } finally {
    await page.forget(id);
  }
});

const SERVED_TEXT = 'Inter, system-ui, sans-serif';
const SERVED_DISPLAY = 'Space Grotesk, system-ui, sans-serif';
const INTERFACE = 'system-ui, sans-serif';
const families = (): Promise<Record<string, string | null>> => page.eval<Record<string, string | null>>('window.__families()');

async function openInfo(): Promise<string | null> {
  await pressOn('.oad-shell-info');
  await until('App info', () => page.eval<boolean | null>('window.__box(".oad-info-panel") === null ? null : true'));
  const info = (await families())['info'] ?? null;
  await page.key('Escape');
  return info;
}

test('right to left, the typefaces the host serves without the script give way to the system interface typeface in the app and its bar, both ways in place; App info keeps its own', { skip: SKIP }, async () => {
  const id = await prefer(['ar-EG', 'ar']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: languagesApp() });
    let f = await until('the app in Arabic', async () => {
      const x = await families();
      return x['figure'] !== null && x['text'] !== null ? x : null;
    });
    assert.equal(f['text'], INTERFACE, 'the app’s text');
    assert.equal(f['figure'], INTERFACE, 'a stat’s figure');
    assert.equal(f['name'], INTERFACE, 'the app’s name in the bar');
    if (f['title'] !== null) assert.equal(f['title'], INTERFACE, 'the title');
    if (f['section'] !== null) assert.equal(f['section'], INTERFACE, 'a section’s label');
    const infoInArabic = await openInfo();
    assert.notEqual(infoInArabic, null);

    await pressOn('.oad-shell-language-list');
    await chooseByName('English');
    f = await until('the app in English', async () => {
      const x = await families();
      return x['text'] === SERVED_TEXT ? x : null;
    });
    assert.equal(f['figure'], SERVED_DISPLAY);
    assert.equal(f['name'], SERVED_DISPLAY);
    if (f['title'] !== null) assert.equal(f['title'], SERVED_DISPLAY);
    if (f['section'] !== null) assert.equal(f['section'], SERVED_TEXT);
    assert.equal(await openInfo(), infoInArabic, 'App info is drawn as before in either language');

    await pressOn('.oad-shell-language-list');
    await chooseByName('العربية');
    f = await until('the app in Arabic again', async () => {
      const x = await families();
      return x['text'] === INTERFACE ? x : null;
    });
    assert.equal(f['figure'], INTERFACE);
    assert.equal(f['name'], INTERFACE);
  } finally {
    await page.forget(id);
  }
});

test('a part of either direction keeps the typefaces of its own direction: left to right in an Arabic app the served ones, right to left in an English app the system interface typeface', { skip: SKIP }, async () => {
  let id = await prefer(['ar-EG', 'ar', 'ja']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: languagesApp(true, { part: true }), parts: [languagesPart(), plainPart()] });
    const f = await until('the parts in the Arabic app', async () => {
      const x = await families();
      return x['greeter'] !== null && x['plain'] !== null ? x : null;
    });
    assert.equal(f['name'], INTERFACE, 'the app’s name in the bar');
    if (f['text'] !== null) assert.equal(f['text'], INTERFACE, 'the app’s text');
    assert.equal(f['greeter'], SERVED_TEXT, 'a part in Japanese, left to right');
    assert.equal(f['plain'], SERVED_TEXT, 'a part without a language, left to right');
  } finally {
    await page.forget(id);
  }
  id = await prefer(['en-US', 'en']);
  try {
    const arabic = { ...languagesPart(), localization: { default: 'ar', strings: { ar: { hi: 'مرحبا' } } } };
    await page.open({ definition: languagesApp(true, { part: true }), parts: [arabic, plainPart()] });
    const g = await until('the parts in the English app', async () => {
      const x = await families();
      return x['greeter'] !== null && x['plain'] !== null ? x : null;
    });
    assert.deepEqual((await figures()).greeter, ['ar', 'rtl', 'rtl'], 'the part reads right to left');
    assert.equal(g['greeter'], INTERFACE, 'a part in Arabic, right to left');
    assert.equal(g['plain'], SERVED_TEXT);
    assert.equal(g['name'], SERVED_DISPLAY);
    if (g['text'] !== null) assert.equal(g['text'], SERVED_TEXT);
  } finally {
    await page.forget(id);
  }
});
