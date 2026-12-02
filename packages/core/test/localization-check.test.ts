// The checks of an app's texts in several languages: every use of a key is
// found wherever it stands, the warnings count instead of repeating, a
// regional table may stay partial, and the checks that read a literal text
// also read each language's text.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ENV_TYPE, MemoryRegistry, check, fixedTextPlaces, languageCoverage } from '../src/index.ts';
import type { Definition, Diagnostic } from '../src/index.ts';
import { CORE_CATALOG_DIRECTORY } from '../src/node.ts';

type Doc = Record<string, unknown>;

const semantic = new URL('../../../conformance/0.2/semantic/', import.meta.url);
const core = JSON.parse(readFileSync(join(CORE_CATALOG_DIRECTORY, 'core.oadcatalog.json'), 'utf8')) as Doc;
const registry = new MemoryRegistry().add(core as never);
for (const file of readdirSync(new URL('registry/', semantic))) registry.add(JSON.parse(readFileSync(new URL(`registry/${file}`, semantic), 'utf8')) as never);

const CORE = { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } };

function app(extra: Doc): Doc {
  return { oad: '0.2', id: 'com.example.texts', version: '1.0.0', meta: { name: 'Trips', description: 'Plans trips.' }, ...extra };
}

function found(doc: Doc): Diagnostic[] {
  return check(doc, registry).diagnostics;
}

const codes = (doc: Doc): string[] => found(doc).map((d) => `${d.code} ${d.pointer}`);

test('every use of every key in the fixture that names one from each kind of place is found from its own place', () => {
  const text = readFileSync(new URL('valid/localization-every-place.oad.json', semantic), 'utf8');
  const doc = JSON.parse(text) as Doc;
  assert.deepEqual(codes(doc), []);
  const keys = Object.keys((doc['localization'] as { strings: { en: Doc } }).strings.en);
  assert.ok(keys.length > 80);
  for (const key of keys) {
    // Renaming the key where it is used leaves the key unused and the use unknown, at the place that holds it.
    const renamed = JSON.parse(text.replaceAll(`t('${key}')`, `t('${key}Elsewhere')`)) as Doc;
    const diagnostics = found(renamed);
    const unused = diagnostics.filter((d) => d.code === 'localization.keyUnused');
    const unknown = diagnostics.filter((d) => d.code === 'localization.keyUnknown');
    assert.equal(unused.length, 1, key);
    assert.match(unused[0]!.message, new RegExp(`: ${key}; use it`), key);
    assert.ok(unknown.length > 0, key);
    for (const d of unknown) assert.match(d.message, new RegExp(`${key}Elsewhere`), key);
    assert.deepEqual(diagnostics.filter((d) => d.code !== 'localization.keyUnused' && d.code !== 'localization.keyUnknown'), [], key);
  }
});

test('the fixed-text places of a definition are listed whatever they hold', () => {
  const doc = JSON.parse(readFileSync(new URL('valid/localization-every-place.oad.json', semantic), 'utf8')) as Definition;
  const places = fixedTextPlaces(doc).map((p) => p.pointer);
  for (const pointer of [
    '/meta/name', '/meta/description', '/types/Row/title', '/types/Row/description', '/roles/manager/description',
    '/capabilities/store/description', '/grants/items/reason', '/grants/scoring/reason', '/state/note/description',
    '/actions/add/description', '/actions/add/input/name/description', '/rules/counted/description', '/flows/tour/description',
    '/flows/tour/states/idle/description', '/code/score/description', '/code/score/input/amount/description', '/assets/logo/credit',
    '/surfaces/agent/instructions', '/surfaces/agent/tools/describe/add', '/surfaces/visual/views/home/state/draft/description',
    '/surfaces/visual/views/detail/input/id/description',
  ]) assert.ok(places.includes(pointer), pointer);
  assert.ok(!places.some((p) => p.includes('/examples') || p.endsWith('/source') || p.startsWith('/meta/tags')));
});

test('400 keys left untranslated in 3 languages give 3 warnings, one for each language, and are checked quickly', (t) => {
  const keys = Array.from({ length: 400 }, (_, i) => `line${i}`);
  const en = Object.fromEntries(keys.map((k) => [k, `Line number ${k}`]));
  const doc = app({
    meta: { name: "=t('appName')", description: 'Plans trips.' },
    state: { lines: { type: 'string[]', initial: keys.map((k) => `=t('${k}')`) } },
    localization: { default: 'en', strings: { en: { appName: 'Trips', ...en }, fr: { appName: 'Voyages' }, de: { appName: 'Reisen' }, ar: { appName: 'رحلات' } } },
  });
  const started = performance.now();
  const diagnostics = found(doc);
  const elapsed = performance.now() - started;
  assert.deepEqual(diagnostics.map((d) => `${d.severity} ${d.code} ${d.pointer}`), [
    'warning localization.untranslated /localization/strings/ar',
    'warning localization.untranslated /localization/strings/de',
    'warning localization.untranslated /localization/strings/fr',
  ]);
  assert.equal(diagnostics[2]!.message, 'fr has no text for 400 of the 401 keys of the default language en, so a person shown fr reads them in another language: line0, line1, line2, line3, line4 and 395 more');
  assert.ok(elapsed < 3000, `the check took ${Math.round(elapsed)} ms`);
  t.diagnostic(`checked 400 keys in 4 languages in ${Math.round(elapsed)} ms`);
});

test('a regional table may stay partial: its other texts come from the same language', () => {
  const doc = app({
    meta: { name: "=t('appName')", description: "=t('appDescription')" },
    localization: {
      default: 'en',
      strings: {
        en: { appName: 'Holiday planner', appDescription: 'Plans holidays.' },
        'en-US': { appName: 'Vacation planner' },
        es: { appName: 'Planificador de viajes', appDescription: 'Planifica viajes.' },
        'es-MX': { appName: 'Planeador de viajes' },
        fr: { appName: 'Planificateur de voyages' },
      },
    },
  });
  assert.deepEqual(codes(doc), ['localization.untranslated /localization/strings/fr']);
  assert.match(found(doc)[0]!.message, /1 of the 2 keys .*: appDescription$/);
});

test('the coverage of each language counts by the rule of the untranslated warning, so a regional table counts what its language gives', () => {
  const doc = app({
    meta: { name: "=t('appName')", description: "=t('appDescription')" },
    localization: {
      default: 'en',
      strings: {
        en: { appName: 'Holiday planner', appDescription: 'Plans holidays.' },
        'es-MX': { appName: 'Planeador de viajes' },
        es: { appName: 'Planificador de viajes', appDescription: 'Planifica viajes.' },
        'pt-BR': { appName: 'Planejador' },
        pt: { appDescription: 'Planeja viagens.' },
        fr: { appName: 'Planificateur de voyages' },
        ja: {},
      },
    },
  });
  assert.deepEqual(languageCoverage(doc), [
    { language: 'en', isDefault: true, texts: 2, of: 2, missing: [] },
    { language: 'es-MX', isDefault: false, texts: 2, of: 2, missing: [] },
    { language: 'es', isDefault: false, texts: 2, of: 2, missing: [] },
    { language: 'pt-BR', isDefault: false, texts: 2, of: 2, missing: [] },
    { language: 'pt', isDefault: false, texts: 1, of: 2, missing: ['appName'] },
    { language: 'fr', isDefault: false, texts: 1, of: 2, missing: ['appDescription'] },
    { language: 'ja', isDefault: false, texts: 0, of: 2, missing: ['appName', 'appDescription'] },
  ]);
  // Every language the coverage finds short is a language the warning names, with the same count.
  const short = languageCoverage(doc).filter((c) => c.missing.length > 0);
  const warned = found(doc).filter((d) => d.code === 'localization.untranslated');
  assert.deepEqual(warned.map((d) => d.pointer).sort(), short.map((c) => `/localization/strings/${c.language}`).sort());
  for (const c of short) {
    const d = warned.find((w) => w.pointer === `/localization/strings/${c.language}`)!;
    assert.ok(d.message.startsWith(`${c.language} has no text for ${c.missing.length} of the ${c.of} keys`), d.message);
  }
});

test('the coverage is empty for a definition without a table of texts, or whose default has no table', () => {
  assert.deepEqual(languageCoverage(app({})), []);
  assert.deepEqual(languageCoverage(app({ localization: { default: 'ar' } })), []);
  assert.deepEqual(languageCoverage(app({ localization: { default: 'en', strings: { fr: { a: 'b' } } } })), []);
  assert.deepEqual(languageCoverage(null), []);
  assert.deepEqual(languageCoverage(app({ localization: { default: 'en', strings: { en: { a: 'A' } } } })), [{ language: 'en', isDefault: true, texts: 1, of: 1, missing: [] }]);
});

test('env.language and env.direction are read without a diagnostic, and env.language may be null', () => {
  assert.ok(ENV_TYPE.member('language') !== undefined && ENV_TYPE.member('direction') !== undefined);
  const doc = app({
    state: {
      rtl: { type: 'boolean', derive: "env.direction == 'rtl'" },
      language: { type: 'string?', derive: 'env.language' },
      shown: { type: 'string', derive: "default(env.language, 'none') + ' ' + env.direction" },
    },
  });
  assert.deepEqual(codes(doc), []);
  assert.deepEqual(codes(app({ state: { size: { type: 'number', derive: 'env.language + 1' } } })), ['expression.typeMismatch /state/size/derive']);
});

test('a boolean may choose a form that does not show it, and is reported where a form it chooses does', () => {
  const entry = (forms: Doc): Doc => app({
    state: { on: { type: 'boolean', initial: true }, label: { type: 'string', derive: "t('switch', { on: state.on })" } },
    localization: { default: 'en', strings: { en: { switch: { by: 'on', forms } } } },
  });
  assert.deepEqual(codes(entry({ true: 'On', false: 'Off', other: 'Unknown' })), []);
  assert.deepEqual(codes(entry({ true: 'On', other: 'Off' })), []);
  assert.deepEqual(codes(entry({ true: 'On', other: 'Set to {on}' })), ['localization.valuesMismatch /state/label/derive']);
  assert.deepEqual(codes(entry({ one: 'One', other: '{on} items' })), ['localization.valuesMismatch /state/label/derive']);
});

test('the values of a t call are checked against the default entry, its forms together', () => {
  const doc = (expression: string): Doc => app({
    state: { label: { type: 'string', derive: expression } },
    localization: { default: 'en', strings: { en: { nights: { by: 'count', forms: { one: '{count} night in {city}', other: '{count} nights' } } }, fr: { nights: '{count} nuits' } } },
  });
  assert.deepEqual(codes(doc("t('nights', { count: 2, city: 'Oslo' })")), []);
  const missing = found(doc("t('nights', { count: 2 })"));
  assert.deepEqual(missing.map((d) => d.code), ['localization.valuesMismatch']);
  assert.equal(missing[0]!.message, "t('nights') gives no value for the blank city; its entry in the default language en has {count}, {city} (count chooses the form), so write t('nights', { count: ..., city: ... })");
  assert.deepEqual(codes(doc("t('nights', { count: 2, city: 'Oslo', country: 'NO' })")), ['localization.valuesMismatch /state/label/derive']);
});

test('without strings, or without localization, every use is an unknown key; a missing default table is reported once', () => {
  const uses = { meta: { name: "=t('appName')", description: 'Plans trips.' }, state: { label: { type: 'string', derive: "t('label')" } } };
  assert.deepEqual(codes(app({ ...uses, localization: { default: 'en' } })), ['localization.keyUnknown /meta/name', 'localization.keyUnknown /state/label/derive']);
  assert.match(found(app(uses))[0]!.message, /has no localization; add "localization"/);
  assert.deepEqual(codes(app({ ...uses, localization: { default: 'en', strings: { 'en-GB': { appName: 'Trips', label: 'A label' } } } })), ['localization.defaultMissing /localization/strings']);
  // A table whose tag is the default's, wrongly spelled, is one mistake: the tag.
  assert.deepEqual(codes(app({ ...uses, localization: { default: 'en-US', strings: { en_US: { appName: 'Trips', label: 'A label' } } } })), ['localization.tagInvalid /localization/strings/en_US']);
});

test('an expression that does not parse leaves the unused keys untold, since its uses are not known', () => {
  const doc = (derive: string): Doc => app({ state: { label: { type: 'string', derive } }, localization: { default: 'en', strings: { en: { label: 'A label', spare: 'Spare words' } } } });
  assert.deepEqual(codes(doc("t('label')")), ['localization.keyUnused /localization/strings/en']);
  assert.deepEqual(codes(doc("t('label') +")), ['expression.syntax /state/label/derive']);
});

test('a tag is reported with its valid spelling, and a bare zh or sr once for each tag', () => {
  const doc = app({ meta: { name: "=t('appName')", description: 'Plans trips.' }, localization: { default: 'zh', strings: { zh: { appName: '旅行' }, 'sr-RS': { appName: 'Путовања' }, iw: { appName: 'טיולים' }, 'EN-us': { appName: 'Trips' }, 'x-klingon': { appName: 'Trips' } } } });
  const byPointer = Object.fromEntries(found(doc).map((d) => [`${d.code} ${d.pointer}`, d.message]));
  assert.equal(byPointer['localization.tagInvalid /localization/strings/iw'], 'the language "iw" is not a language tag; iw is an old code; write "he"');
  assert.equal(byPointer['localization.tagInvalid /localization/strings/EN-us'], 'the language "EN-us" is not a language tag; write "en-US"');
  assert.match(byPointer['localization.tagInvalid /localization/strings/x-klingon']!, /such as "en", "pt-BR", "zh-Hant" or "es-419"$/);
  assert.equal(byPointer['localization.scriptUnclear /localization/strings/zh'], '"zh" does not name its script, so which script a host takes depends on the region; write "zh-Hans" or "zh-Hant"');
  assert.equal(byPointer['localization.scriptUnclear /localization/strings/sr-RS'], '"sr-RS" does not name its script, so which script a host takes depends on the region; write "sr-Cyrl-RS" or "sr-Latn-RS"');
  assert.equal(byPointer['localization.scriptUnclear /localization/default'], undefined);
});

test('a fixed-text value that begins =t( but is not a reference is told how to write one', () => {
  const doc = (description: string): Doc => app({
    meta: { name: "=t('appName')", description: 'Plans trips.' },
    state: { trips: { type: 'number', initial: 0, description } },
    localization: { default: 'en', strings: { en: { appName: 'Trips' } } },
  });
  const message = (description: string): string => found(doc(description)).find((d) => d.code === 'localization.fixedTextForm')!.message;
  assert.match(message('=t("appName")'), /write =t\('appName'\), with single quotes and no spaces$/);
  assert.match(message("=t('appName', { n: 1 })"), /a fixed text takes no values, so name a text without blanks and write =t\('appName'\)$/);
  assert.match(message('=t(appName)'), /a reference to a text is exactly =t\('key'\)/);
  assert.deepEqual(codes(doc("=T('appName')")), []);
});

test('the checks that read a literal text read each language\'s text, and name the language', () => {
  const chart = (unit: string, label: string): Doc => app({
    uses: CORE,
    state: { rows: { type: 'list<any>', initial: [] } },
    surfaces: { visual: { start: 'home', views: { home: { title: "=t('title')", body: { control: 'core:stack', children: [
      { control: 'core:heading', props: { value: "=t('heading')" } },
      { control: 'core:chart', props: { kind: 'bar', items: '=state.rows', category: 'day', series: [{ value: 'hours' }], label: 'Hours', unit, goal: { value: 8, label } } },
      { control: 'core:text', props: { value: "=t('note')" } },
    ] } } } } },
    localization: {
      default: 'en',
      strings: {
        en: { title: 'Week', heading: 'This week', unit: 'hours', goal: 'Target for {name}', note: 'Plain words' },
        fr: { title: 'Semaine', heading: 'semaine ', unit: 'heures de travail effectif par semaine', goal: 'Objectif {name}', note: 'Des **mots** en gras' },
      },
    },
  });
  const diagnostics = found(chart("=t('unit')", "=t('goal')"));
  const lines = diagnostics.map((d) => `${d.code} ${d.pointer}`);
  assert.ok(lines.includes('value.typeMismatch /surfaces/visual/views/home/body/children/1/props/unit'), lines.join('\n'));
  assert.match(diagnostics.find((d) => d.pointer.endsWith('/props/unit'))!.message, /\(in the fr text of unit\)$/);
  assert.ok(lines.includes('prop.markdownInPlainText /surfaces/visual/views/home/body/children/2/props/value'), lines.join('\n'));
  assert.match(diagnostics.find((d) => d.code === 'prop.markdownInPlainText')!.message, /the fr text of note/);
  assert.ok(lines.includes('view.headingRepeatsTitle /surfaces/visual/views/home/body/children/0'), lines.join('\n'));
  assert.match(diagnostics.find((d) => d.code === 'view.headingRepeatsTitle')!.message, /^in fr, /);
  // A text with blanks is not shown by =t('key') alone: that is a values mismatch, not a text to measure.
  assert.ok(lines.includes('localization.valuesMismatch /surfaces/visual/views/home/body/children/1/props/goal/label'), lines.join('\n'));
  assert.ok(!diagnostics.some((d) => d.pointer.endsWith('/goal/label') && d.code === 'value.typeMismatch'));
});

test('an asset credit is one line of at most 300 characters in every language', () => {
  const png = JSON.parse(readFileSync(new URL('valid/assets-carried.oad.json', semantic), 'utf8')) as { assets: { logo: Doc } };
  const doc = (fr: string): Doc => app({
    uses: CORE,
    assets: { logo: { ...png.assets.logo, credit: "=t('credit')" } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:image', props: { source: 'asset:logo', alt: 'Logo' } } } } } },
    localization: { default: 'en', strings: { en: { credit: 'Logo by the fixture authors, CC0.' }, fr: { credit: fr } } },
  });
  assert.deepEqual(codes(doc('Logo des auteurs, CC0.')), []);
  const long = found(doc(`Logo ${'tres '.repeat(80)}`));
  assert.deepEqual(long.map((d) => `${d.code} ${d.pointer}`), ['schema.invalid /assets/logo/credit']);
  assert.match(long[0]!.message, /the fr text of credit, which =t\('credit'\) shows here, is 405$/);
  assert.match(found(doc('Logo\ndes auteurs'))[0]!.message, /holds a line break$/);
});

test('a definition that does not say its language, with texts mostly right to left, is told to', () => {
  const doc = (titles: string[], localization?: Doc): Doc => app({
    uses: CORE,
    meta: { name: 'دفتر', description: 'يحفظ ملاحظاتك' },
    surfaces: { visual: { start: 'v0', views: Object.fromEntries(titles.map((title, i) => [`v${i}`, { title, body: { control: 'core:text', props: { value: 'نص' } } }])) } },
    ...(localization === undefined ? {} : { localization }),
  });
  const said = found(doc(['الرئيسية', 'Settings']));
  assert.deepEqual(said.map((d) => `${d.code} ${d.pointer}`), ['localization.directionUndeclared ']);
  assert.match(said[0]!.message, /^5 of the 6 texts people see begin in a right-to-left script.*"localization": \{ "default": "ar" \}/);
  assert.deepEqual(codes(doc(['الرئيسية', 'Settings'], { default: 'ar' })), []);
  // Fewer than 5 texts, or not more than half right to left: nothing is said.
  assert.deepEqual(codes(app({ meta: { name: 'دفتر', description: 'يحفظ ملاحظاتك' } })), []);
  assert.deepEqual(codes(app({ uses: CORE, meta: { name: 'Notes', description: 'Keeps notes.' }, surfaces: { visual: { start: 'a', views: { a: { title: 'الرئيسية', body: { control: 'core:text', props: { value: 'نص' } } }, b: { title: 'Home', body: { control: 'core:text', props: { value: 'Words' } } } } } } })), []);
});
