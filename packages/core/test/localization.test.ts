import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FIXED_TEXT_REFERENCE,
  LANGUAGE_TABLES,
  LANGUAGE_TAG_PATTERN,
  LOCALIZATION_KEY_PATTERN,
  appLanguages,
  chooseLanguage,
  directionOfLanguage,
  fixedText,
  formattingLocale,
  languageSetting,
  lookupText,
  parseLanguageTag,
  suggestLanguageTag,
  textChain,
} from '../src/index.ts';
import type { Definition, LanguageTables } from '../src/index.ts';

const repo = new URL('../../../', import.meta.url);
const rows = new URL('conformance/0.2/languages/', repo);

function load<T>(file: string): T[] {
  const list = JSON.parse(readFileSync(new URL(file, rows), 'utf8')) as T[];
  assert.ok(Array.isArray(list) && list.length > 0, `${file} must be a non-empty array`);
  return list;
}

interface ChoosingRow { person: string[]; languages: string[]; default: string; choice?: string; expect: string; note: string }
interface LocaleRow { language: string; person: string[]; expect: string; note: string }
interface DirectionRow { language: string; expect: 'ltr' | 'rtl'; note: string }
interface ChainRow { language: string; languages: string[]; default: string; expect: string[]; note: string }
interface TagRow { tag: string; valid: boolean; note: string }

for (const r of load<ChoosingRow>('choosing.json')) {
  test(`choosing: ${r.note} (${JSON.stringify(r.person)} for ${JSON.stringify(r.languages)})`, () => {
    assert.equal(chooseLanguage(r.person, r.languages, r.default, r.choice).language, r.expect);
  });
}

for (const r of load<LocaleRow>('formatting-locale.json')) {
  test(`formatting locale: ${r.note} (${r.language} for ${JSON.stringify(r.person)})`, () => {
    assert.equal(formattingLocale(r.language, r.person), r.expect);
  });
}

for (const r of load<DirectionRow>('direction.json')) {
  test(`direction: ${r.note} (${r.language})`, () => {
    assert.equal(directionOfLanguage(r.language), r.expect);
  });
}

for (const r of load<ChainRow>('text-chain.json')) {
  test(`text chain: ${r.note} (${r.language})`, () => {
    assert.deepEqual(textChain(r.language, r.languages, r.default), r.expect);
  });
}

for (const r of load<TagRow>('tags.json')) {
  test(`tag: ${r.note} (${JSON.stringify(r.tag)})`, () => {
    assert.equal(parseLanguageTag(r.tag) !== null, r.valid);
    if (r.valid) assert.ok(LANGUAGE_TAG_PATTERN.test(r.tag));
  });
}

test('a tag is read into its parts', () => {
  assert.deepEqual(parseLanguageTag('zh-Hant-HK'), { language: 'zh', script: 'Hant', region: 'HK' });
  assert.deepEqual(parseLanguageTag('es-419'), { language: 'es', script: null, region: '419' });
  assert.deepEqual(parseLanguageTag('fil'), { language: 'fil', script: null, region: null });
  for (const value of [null, 3, undefined, {}, 'cmn', 'mo', 'ji', 'jw', 'in', 'en-US-', 'en--US']) assert.equal(parseLanguageTag(value), null, String(value));
});

test('the valid spelling of a tag wrong only in case, in an underscore, or in being an old code', () => {
  const cases: [string, string | null][] = [
    ['en-us', 'en-US'], ['en_US', 'en-US'], ['EN', 'en'], ['en-Us', 'en-US'], ['zh-hant', 'zh-Hant'], ['ZH_HANT_tw', 'zh-Hant-TW'],
    ['iw', 'he'], ['iw-IL', 'he-IL'], ['tl', 'fil'], ['sh', 'sr-Latn'], ['sh-RS', 'sr-Latn-RS'], ['cmn-Hans', 'zh-Hans'], ['IN', 'id'],
    ['en', null], ['zh-Hant-HK', null], ['und', null], ['x-foo', null], ['en-US-u-nu-latn', null], ['de-1996', null],
    ['english', null], ['e', null], ['', null], ['en-', null], ['en-US-US', null], ['en-Latn-Latn', null], ['en-US-Latn', null],
  ];
  for (const [tag, want] of cases) assert.equal(suggestLanguageTag(tag), want, tag);
  assert.equal(suggestLanguageTag(7), null);
  for (const [, want] of cases) if (want !== null) assert.notEqual(parseLanguageTag(want), null, want);
});

test('a kept choice that is one of the app\'s tags wins; any other is ignored', () => {
  assert.deepEqual(chooseLanguage(['de'], ['en', 'de', 'ar'], 'en', 'ar'), { language: 'ar', matched: true });
  assert.deepEqual(chooseLanguage(['de'], ['en', 'de'], 'en', 'ar'), { language: 'de', matched: true });
  assert.deepEqual(chooseLanguage(['de'], ['en', 'de'], 'en', null), { language: 'de', matched: true });
  assert.deepEqual(chooseLanguage(['ja'], ['en', 'de'], 'en', 'fr'), { language: 'en', matched: false });
  assert.deepEqual(chooseLanguage([], ['en'], 'en'), { language: 'en', matched: false });
});

test('an app tag that is not a valid tag is never a candidate', () => {
  assert.deepEqual(chooseLanguage(['en-US'], ['de', 'en-us', 'en_US'], 'de'), { language: 'de', matched: false });
});

test('direction of no language, and of a tag that is not valid, is left to right', () => {
  assert.equal(directionOfLanguage(null), 'ltr');
  assert.equal(directionOfLanguage('AR'), 'ltr');
  assert.equal(directionOfLanguage('iw'), 'ltr');
});

test('the chain of a tag not among the app\'s tags starts with it and ends with the default', () => {
  assert.deepEqual(textChain('fr', ['en', 'de'], 'en'), ['fr', 'en']);
  assert.deepEqual(textChain('en-AT', ['en', 'en-150', 'en-001', 'de'], 'de'), ['en-AT', 'en-150', 'en-001', 'en', 'de']);
});

test('a formatting locale for a tag that is not valid is the tag itself', () => {
  assert.equal(formattingLocale('en_US', ['en-GB']), 'en_US');
});

/** A document that is not a valid definition, given to the functions that read one without trusting it. */
const doc = (value: unknown): Definition => value as Definition;

const trip = {
  oad: '0.2',
  id: 'com.example.trips',
  version: '1.0.0',
  meta: { name: "=t('appName')", description: 'Plans trips.' },
  localization: {
    default: 'en',
    strings: {
      en: {
        appName: 'Trip planner',
        welcome: 'Welcome back, {name}',
        nights: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } },
        braces: 'Use {{curly}} braces',
        lone: 'A lone } brace',
        empty: '',
        reason: 'Reads your calendar to find free days.',
      },
      ar: { appName: 'مخطط الرحلات', welcome: 'مرحبًا بعودتك يا {name}', reason: 'يقرأ تقويمك.' },
      'en-GB': { appName: 'Holiday planner' },
    },
  },
};

test('the languages of an app', () => {
  assert.deepEqual(appLanguages(trip), ['en', 'ar', 'en-GB']);
  assert.deepEqual(appLanguages(doc({ localization: { default: 'ar' } })), ['ar']);
  assert.deepEqual(appLanguages(doc({ meta: {} })), []);
  assert.deepEqual(appLanguages(doc({ localization: 'en' })), []);
  assert.deepEqual(appLanguages(doc(null)), []);
});

test('the language setting of an app with a table, with only a default, and without localization', () => {
  assert.deepEqual(languageSetting(trip, ['ar-EG']), { language: 'ar', direction: 'rtl', locale: 'ar-EG' });
  assert.deepEqual(languageSetting(trip, ['en-AU']), { language: 'en', direction: 'ltr', locale: 'en-AU' });
  assert.deepEqual(languageSetting(trip, ['en-GB']), { language: 'en-GB', direction: 'ltr', locale: 'en-GB' });
  assert.deepEqual(languageSetting(trip, ['de-DE']), { language: 'en', direction: 'ltr', locale: 'en-DE' });
  assert.deepEqual(languageSetting(trip, ['de-DE'], 'ar'), { language: 'ar', direction: 'rtl', locale: 'ar-DE' });
  assert.deepEqual(languageSetting(trip, ['de-DE'], 'fr'), { language: 'en', direction: 'ltr', locale: 'en-DE' });
  assert.deepEqual(languageSetting(doc({ localization: { default: 'ar' } }), ['en-US']), { language: 'ar', direction: 'rtl', locale: 'ar-US' });
  assert.deepEqual(languageSetting(doc({ localization: { default: 'ar' } }), []), { language: 'ar', direction: 'rtl', locale: 'ar' });
  const none = { language: null, direction: 'ltr', locale: null };
  assert.deepEqual(languageSetting(doc({ meta: { name: 'Plain' } }), ['ar-EG']), none);
  assert.deepEqual(languageSetting(doc({ localization: { strings: {} } }), ['ar-EG']), none);
  assert.deepEqual(languageSetting(doc(undefined), ['ar-EG']), none);
});

test('a text is looked up along the text chain, whole', () => {
  assert.deepEqual(lookupText(trip, 'welcome', 'ar'), { entry: 'مرحبًا بعودتك يا {name}', language: 'ar' });
  assert.deepEqual(lookupText(trip, 'nights', 'ar'), { entry: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } }, language: 'en' });
  assert.deepEqual(lookupText(trip, 'appName', 'en-GB'), { entry: 'Holiday planner', language: 'en-GB' });
  assert.deepEqual(lookupText(trip, 'welcome', 'en-GB'), { entry: 'Welcome back, {name}', language: 'en' });
  assert.equal(lookupText(trip, 'missing', 'ar'), null);
  assert.equal(lookupText(trip, 'toString', 'en'), null);
  assert.equal(lookupText(doc({ localization: { default: 'ar' } }), 'appName', 'ar'), null);
  assert.equal(lookupText(doc({}), 'appName', 'en'), null);
});

test('the reference pattern of a fixed-text place', () => {
  assert.equal(FIXED_TEXT_REFERENCE.exec("=t('appName')")?.[1], 'appName');
  assert.equal(FIXED_TEXT_REFERENCE.exec("=t('home.title_2')")?.[1], 'home.title_2');
  for (const value of ['=t("appName")', "=t( 'appName')", "=t('appName' )", "=t('appName', {})", "t('appName')", "==t('appName')", "=t('1a')", "=t('appName') ", "=T('appName')"]) {
    assert.equal(FIXED_TEXT_REFERENCE.test(value), false, value);
  }
  assert.ok(LOCALIZATION_KEY_PATTERN.test(`K${'a'.repeat(79)}`));
  assert.ok(!LOCALIZATION_KEY_PATTERN.test(`K${'a'.repeat(80)}`));
});

test('a fixed-text place shows the text of its key in the language asked, or the default', () => {
  assert.equal(fixedText(trip, "=t('appName')", null), 'Trip planner');
  assert.equal(fixedText(trip, "=t('appName')", 'ar'), 'مخطط الرحلات');
  assert.equal(fixedText(trip, "=t('appName')", 'en-GB'), 'Holiday planner');
  assert.equal(fixedText(trip, "=t('reason')", 'en-GB'), 'Reads your calendar to find free days.');
  assert.equal(fixedText(trip, "=t('reason')", 'de'), 'Reads your calendar to find free days.');
  assert.equal(fixedText(trip, "=t('braces')", null), 'Use {curly} braces');
});

test('a fixed-text place shows the value itself when it is not a reference to a plain text', () => {
  assert.equal(fixedText(trip, 'Trip planner', 'ar'), 'Trip planner');
  assert.equal(fixedText(trip, "=t('appName', {})", 'ar'), "=t('appName', {})");
  for (const key of ['welcome', 'nights', 'lone', 'empty', 'missing']) {
    assert.equal(fixedText(trip, `=t('${key}')`, null), `=t('${key}')`, key);
    assert.equal(fixedText(trip, `=t('${key}')`, 'ar'), `=t('${key}')`, key);
  }
  assert.equal(fixedText(doc({ meta: {} }), "=t('appName')", null), "=t('appName')");
  assert.equal(fixedText(doc({ localization: { default: 'en' } }), "=t('appName')", 'en'), "=t('appName')");
  const broken = { localization: { default: 'en', strings: { en: { a: 'x {{ y }', b: '{', c: 'tail }}', d: 7 } } } };
  assert.equal(fixedText(doc(broken), "=t('a')", null), "=t('a')");
  assert.equal(fixedText(doc(broken), "=t('b')", null), "=t('b')");
  assert.equal(fixedText(doc(broken), "=t('c')", null), 'tail }');
  assert.equal(fixedText(doc(broken), "=t('d')", null), "=t('d')");
});

/** The rules the tables keep, so that the rules of choosing read them as they mean to. */
test('the language tables keep their own rules', () => {
  const T: LanguageTables = LANGUAGE_TABLES;
  const SCRIPT = /^[A-Z][a-z]{3}$/;
  const REGION = /^(?:[A-Z]{2}|[0-9]{3})$/;
  const listed = (language: string): boolean => Object.hasOwn(T.scripts, T.sameLanguage[language] ?? language) || Object.hasOwn(T.scripts, language);
  for (const [language, [usual, elsewhere]] of Object.entries(T.scripts)) {
    assert.match(language, /^[a-z]{2,3}$/);
    assert.match(usual, SCRIPT, language);
    for (const [script, regions] of Object.entries(elsewhere)) {
      assert.match(script, SCRIPT, language);
      assert.notEqual(script, usual, language);
      for (const region of regions) assert.match(region, REGION, `${language} ${script}`);
    }
  }
  for (const script of [...T.rtlScripts.inUse, ...T.rtlScripts.historic]) assert.match(script, SCRIPT);
  for (const [old, tag] of Object.entries(T.aliases)) {
    assert.match(old, /^[a-z]{2,3}$/);
    assert.notEqual(parseLanguageTag(tag), null, `${old} is read as ${tag}`);
  }
  for (const [language, as] of Object.entries(T.sameLanguage)) {
    assert.notEqual(parseLanguageTag(language), null);
    assert.notEqual(parseLanguageTag(as), null);
  }
  for (const [child, parent] of Object.entries(T.parents)) {
    const c = parseLanguageTag(child);
    const p = parseLanguageTag(parent);
    assert.ok(c !== null && p !== null, `${child} -> ${parent}`);
    assert.ok(c.region !== null && p.region !== null, `${child} -> ${parent} both have a region`);
    if (listed(c.language)) assert.ok(c.script !== null, `${child}: a language the table of scripts lists is keyed language-Script-REGION`);
    else assert.equal(c.script, null, `${child}: any other language is keyed language-REGION`);
    assert.equal(p.language, c.language, `${child} -> ${parent}: the same language`);
    assert.equal(p.script, c.script, `${child} -> ${parent}: the same script`);
    let steps = 1;
    let at = parent;
    while (Object.hasOwn(T.parents, at)) {
      at = T.parents[at]!;
      steps++;
      assert.ok(steps <= 8, `the chain from ${child} is longer than 8`);
    }
  }
  assert.ok(Object.isFrozen(T) && Object.isFrozen(T.parents) && Object.isFrozen(T.scripts['zh']));
});

/** The five tables as core.md prints them, read back from its Markdown. */
function tablesInSpecification(): Record<string, unknown> {
  const lines = readFileSync(new URL('spec/0.2/core.md', repo), 'utf8').split('\n');
  const found: Record<string, string[][]> = {};
  for (let i = 0; i < lines.length; i++) {
    const heading = /^#{3,4} .*\(`(aliases|sameLanguage|scripts|parents|rtlScripts)`\)$/.exec(lines[i]!);
    if (heading === null) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j]!.startsWith('|')) j++;
    const body: string[][] = [];
    for (j += 2; j < lines.length && lines[j]!.startsWith('|'); j++) {
      body.push(lines[j]!.slice(1, -1).split('|').map((cell) => cell.trim()));
    }
    found[heading[1]!] = body;
  }
  const codes = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
  const one = (cell: string): string => {
    const list = codes(cell);
    assert.equal(list.length, 1, cell);
    return list[0]!;
  };
  const out: Record<string, unknown> = {};
  if (found['aliases']) out['aliases'] = Object.fromEntries(found['aliases'].map(([a, b]) => [one(a!), one(b!)]));
  if (found['sameLanguage']) out['sameLanguage'] = Object.fromEntries(found['sameLanguage'].map(([a, b]) => [one(a!), one(b!)]));
  if (found['scripts']) {
    out['scripts'] = Object.fromEntries(found['scripts'].map(([language, usual, elsewhere]) => {
      const regions: Record<string, string[]> = {};
      for (const part of elsewhere!.split(';').map((x) => x.trim()).filter((x) => x !== '')) {
        const [script, ...list] = codes(part);
        regions[script!] = list;
      }
      return [one(language!), [one(usual!), regions]];
    }));
  }
  if (found['parents']) {
    const parents: Record<string, string> = {};
    for (const [parent, children] of found['parents']) for (const child of codes(children!)) parents[child] = one(parent!);
    out['parents'] = parents;
  }
  if (found['rtlScripts']) {
    const rows = Object.fromEntries(found['rtlScripts'].map(([kind, list]) => [kind!, codes(list!)]));
    out['rtlScripts'] = { inUse: rows['In use'], historic: rows['Historic'] };
  }
  return out;
}

test('the five tables printed in the specification are the tables of the package', () => {
  const printed = tablesInSpecification();
  assert.deepEqual(Object.keys(printed).sort(), ['aliases', 'parents', 'rtlScripts', 'sameLanguage', 'scripts'], 'all five tables are printed');
  for (const name of ['aliases', 'sameLanguage', 'scripts', 'parents', 'rtlScripts'] as const) {
    assert.deepEqual(printed[name], JSON.parse(JSON.stringify(LANGUAGE_TABLES[name])), name);
  }
});
