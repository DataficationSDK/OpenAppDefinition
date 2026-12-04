/**
 * A person's languages in a real browser, in the playground's way of
 * opening an app (a runtime in the page, given the browser's own languages):
 * a browser that prefers Arabic (Egypt) gets the app in Arabic, right to
 * left, named in Arabic, with the painter's figures written as the app's
 * own. The browser's languages are set by the test before the page loads
 * (`navigator.languages` and `navigator.language`).
 *
 * The person chooses another language with real presses and keys on the
 * Language button in the bar or in App info, and every figure the painter writes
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
  languageButton: boolean;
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

test('a browser that prefers Japanese, then Arabic (Egypt): the Language button pressed and Arabic chosen, every figure the painter writes follows in place, and the open view is kept', { skip: SKIP }, async () => {
  const id = await prefer(['ja-JP', 'ja', 'ar-EG']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: languagesApp(true, { figures: true }) });
    let f = await until('the figures in Japanese', async () => {
      const x = await figures();
      return x.slider !== '' && x.ticks.length > 0 ? x : null;
    });
    assert.equal(f.locale, 'ja-JP');
    assert.equal(f.languageButton, true, 'the Language button is in the bar');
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

test('an app as a card: no Language button; the choice is made in App info, which the line under the card opens', { skip: SKIP }, async () => {
  const id = await prefer(['ja-JP', 'ja']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: card() });
    let f = await until('the card', async () => {
      const x = await figures();
      return (await page.eval<Record<string, string>>('window.__seen()'))['lang'] === 'ja' ? x : null;
    });
    assert.equal(await page.eval('window.__box(".oad-shell-language")'), null, 'no Language button on the card');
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

interface Look {
  box: { x: number; y: number; w: number; h: number };
  border: string;
  radius: string;
  background: string;
  color: string;
  weight: string;
  size: string;
  outline: string;
}

interface Controls {
  language: Look | null;
  info: Look | null;
  word: { x: number; y: number; w: number; h: number } | null;
  wordSeen: boolean;
  wordColor: string | null;
  icon: { x: number; y: number; w: number; h: number } | null;
  iconStroke: string | null;
  list: { x: number; y: number; w: number; h: number } | null;
  tip: string | null;
  dir: string | null;
}

const controls = (): Promise<Controls> => page.eval<Controls>('window.__controls()');

/** The app of the tests with two sections, so the frame draws a sidebar. */
function withSections(): Record<string, unknown> {
  const app = languagesApp() as { surfaces: { visual: Record<string, unknown> } };
  app.surfaces.visual['navigation'] = [
    { view: 'home', label: 'Home', icon: 'home' },
    { view: 'trip', label: 'Trip', icon: 'calendar' },
  ];
  return app;
}

/** The Language button drawn as App info is: the same border, background, colors, weight and size of text. */
function sameMake(c: Controls, where: string): void {
  const l = c.language!;
  const i = c.info!;
  assert.equal(l.border, i.border, `${where}: the border`);
  assert.equal(l.radius, i.radius, `${where}: the radius`);
  assert.equal(l.background, i.background, `${where}: the background`);
  assert.equal(l.color, i.color, `${where}: the color`);
  assert.equal(l.weight, i.weight, `${where}: the weight`);
  assert.equal(l.size, i.size, `${where}: the size of the text`);
  assert.equal(c.iconStroke, l.color, `${where}: the icon is drawn in the button's color`);
  assert.deepEqual(c.list, l.box, `${where}: the list lies over the whole button`);
}

test('the Language button is made as App info is: as wide and 8px above it in the sidebar, a square in the strip, round on a narrow window, a pill before it in the bar on top; reached once with Tab, its ring drawn as App info’s, and a choice in it turns the app, mirrored right to left', { skip: SKIP }, async () => {
  const id = await prefer(['en-US', 'en']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: withSections() });
    let c = await until('the sidebar with the Language button', async () => {
      const x = await controls();
      return x.language !== null && x.info !== null && x.info.box.w > 100 ? x : null;
    });
    // The sidebar, open: as wide as App info, the globe then the word, 8px above App info.
    sameMake(c, 'sidebar');
    assert.equal(c.language!.box.x, c.info!.box.x, 'the same left edge');
    assert.equal(c.language!.box.w, c.info!.box.w, 'the same width');
    assert.equal(c.language!.box.h, 44);
    assert.equal(c.info!.box.h, 44);
    assert.equal(c.language!.box.y + c.language!.box.h + 8, c.info!.box.y, '8px above App info');
    assert.ok(c.wordSeen, 'the word is seen');
    assert.ok(c.icon!.x + c.icon!.w <= c.word!.x, 'the globe, then the word');
    assert.equal(c.wordColor, c.language!.color);
    // The pointer resting on it shows no tip: its word is seen.
    const middle = { x: c.language!.box.x + c.language!.box.w / 2, y: c.language!.box.y + c.language!.box.h / 2 };
    await page.mouse('move', middle);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal((await controls()).tip, null, 'no tip while the word is seen');

    // The keyboard: from the control that folds the sidebar, Tab reaches the Language button once on the way to App info.
    await pressOn('.oad-shell-fold');
    await pressOn('.oad-shell-fold');
    await until('the sidebar open again', async () => ((await controls()).wordSeen ? true : null));
    let stops = 0;
    let ring = '';
    for (let n = 0; n < 12 && !(await page.eval<boolean>('window.__focused(".oad-shell-info")')); n++) {
      await page.key('Tab');
      if (await page.eval<boolean>('window.__focused(".oad-shell-language-list")')) {
        stops += 1;
        ring = (await controls()).language!.outline;
      }
    }
    assert.equal(stops, 1, 'Tab reaches the Language button once');
    assert.ok(await page.eval<boolean>('window.__focused(".oad-shell-info")'), 'and then App info');
    assert.equal(ring, (await controls()).info!.outline, 'its ring is App info’s');
    assert.match(ring, /^solid 2px/);

    // Folded: a square of App info's border, the globe alone; its name is its tip.
    await pressOn('.oad-shell-fold');
    c = await until('the strip', async () => {
      const x = await controls();
      return x.info !== null && x.info.box.w === 44 && x.language !== null && x.language.box.w === 44 ? x : null;
    });
    sameMake(c, 'strip');
    assert.deepEqual([c.language!.box.w, c.language!.box.h], [44, 44]);
    assert.equal(c.language!.box.x, c.info!.box.x);
    assert.equal(c.wordSeen, false, 'the word is out of sight');
    await page.mouse('move', { x: 900, y: 450 });
    await page.mouse('move', { x: c.language!.box.x + 22, y: c.language!.box.y + 22 });
    assert.equal(await until('the tip', async () => (await controls()).tip), 'Language');
    await page.mouse('move', { x: 900, y: 450 });
    await pressOn('.oad-shell-fold');

    // A narrow window: round, of App info's border, the globe alone, 8px before App info on its line.
    await page.size(390, 800);
    c = await until('the narrow bar', async () => {
      const x = await controls();
      return x.language !== null && x.language.box.w === 44 && x.info !== null && x.info.box.y === x.language.box.y ? x : null;
    });
    sameMake(c, 'narrow');
    assert.deepEqual([c.language!.box.w, c.language!.box.h, c.language!.radius], [44, 44, '999px']);
    assert.equal(c.wordSeen, false, 'the word is out of sight');
    assert.equal(c.language!.box.x + 44 + 8, c.info!.box.x, '8px before App info');

    // A choice in the list turns the app; right to left the button is mirrored as App info is.
    await page.size(1280, 900);
    await until('the sidebar again', async () => ((await controls()).wordSeen ? true : null));
    await pressOn('.oad-shell-language-list');
    await chooseByName('العربية');
    // The pointer leaves the button, so it is measured as it rests.
    await page.mouse('move', { x: 640, y: 450 });
    c = await until('the app in Arabic', async () => {
      const x = await controls();
      return x.dir === 'rtl' && x.wordSeen && x.language !== null && x.info !== null && x.language.box.x === x.info.box.x ? x : null;
    });
    assert.equal((await page.eval<Record<string, string>>('window.__seen()'))['lang'], 'ar');
    sameMake(c, 'sidebar, right to left');
    assert.equal(c.language!.box.w, c.info!.box.w);
    assert.ok(c.word!.x + c.word!.w <= c.icon!.x, 'the globe at the right, the word to its left');
  } finally {
    await page.forget(id);
  }
});

test('in the bar on top the Language button is a pill of App info’s make with its word, 8px before App info', { skip: SKIP }, async () => {
  const id = await prefer(['en-US', 'en']);
  try {
    await page.size(1280, 900);
    await page.open({ definition: languagesApp() });
    const c = await until('the bar', async () => {
      const x = await controls();
      return x.language !== null && x.info !== null && x.info.box.w > 44 ? x : null;
    });
    sameMake(c, 'bar on top');
    assert.equal(c.language!.radius, '999px');
    assert.equal(c.language!.box.h, 44);
    assert.equal(c.language!.box.y, c.info!.box.y);
    assert.equal(c.language!.box.x + c.language!.box.w + 8, c.info!.box.x, '8px before App info');
    assert.ok(c.wordSeen, 'the word is seen');
  } finally {
    await page.forget(id);
  }
});

test('an app with one language and an app without localization: no Language button and no row', { skip: SKIP }, async () => {
  const id = await prefer(['ja-JP', 'ja']);
  try {
    await page.size(1280, 900);
    const one = languagesApp() as { localization: { strings: Record<string, unknown> } };
    one.localization.strings = { en: one.localization.strings['en'] };
    for (const definition of [one, languagesApp(false)]) {
      await page.open({ definition });
      assert.equal((await figures()).languageButton, false);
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
    assert.equal((await figures()).languageButton, false, 'without onLanguage');
    await page.open({ definition: languagesApp(), languageControl: false });
    await until('the app in Japanese', async () => ((await page.eval<Record<string, string>>('window.__seen()'))['lang'] === 'ja' ? true : null));
    assert.equal((await figures()).languageButton, false, 'with languageControl false');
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
