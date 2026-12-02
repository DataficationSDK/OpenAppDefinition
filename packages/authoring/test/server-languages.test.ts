/**
 * An app in English, Arabic and Japanese, driven through the tools as an
 * agent drives them: what each result says of the languages, a whole read
 * that leaves the other tables out and says so, the advice when a change
 * leaves translations behind, and the look as a reader of each language.
 * An app with one language or none reads as it always did.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counter } from './drafts-fixtures.ts';
import { FRENCH, TRIP_STRINGS, tripApp } from './languages-fixtures.ts';
import { connected } from './server-helpers.ts';
import { languageOfTree } from '../src/server-page-tools.ts';

/** The JSON of a read and the words after it. */
function readParts(text: string): { json: Record<string, any>; after: string } {
  const body = text.slice(text.indexOf('\n') + 1);
  const end = body.lastIndexOf('\n}') + 2;
  return { json: JSON.parse(body.slice(0, end)) as Record<string, any>, after: body.slice(end).trim() };
}

test('an app in three languages, through create_app, read_app, change_app, look_at_app and undo_change', { timeout: 100_000 }, async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'trip', definition: tripApp(), intent: 'plan a trip in three languages' });
  assert.equal(made.isError, false, made.text.slice(0, 600));
  assert.match(made.text, /\nLanguages: en \(default, 9 texts\); ar 8 of 9; ja 9 of 9\.\n/);
  assert.match(made.text, /^Created "trip": Trip planner, version 1\.0\.0\./);
  assert.match((await c.call('list_apps')).text, /^trip: "Trip planner", version 1\.0\.0/);

  // A whole read shows the default table, and names the others after the JSON.
  const whole = await c.call('read_app', { name: 'trip' });
  const read = readParts(whole.text);
  assert.deepEqual(Object.keys(read.json['localization'].strings), ['en']);
  assert.deepEqual(read.json['localization'].strings.en, TRIP_STRINGS.en);
  assert.deepEqual(Object.keys(read.json), Object.keys(tripApp()));
  assert.equal(
    read.after,
    [
      'Left out of this read: the texts of 2 other languages, which are still in the app: /localization/strings/ar (8 keys), /localization/strings/ja (9 keys).',
      'Read one whole with pointer "/localization/strings/ar", or include tables in a whole read with languages: ["ar"] or languages: "all".',
      'An "add" at /localization/strings/<tag> replaces that whole table; to add or change one text, write at /localization/strings/<tag>/<key>.',
      'Never write /localization or /localization/strings whole from this read: that would remove the tables left out.',
    ].join('\n'),
  );

  const withArabic = readParts((await c.call('read_app', { name: 'trip', languages: ['ar', 'xx'] })).text);
  assert.deepEqual(Object.keys(withArabic.json['localization'].strings), ['en', 'ar']);
  assert.match(withArabic.after, /^Left out of this read: the texts of 1 other language, which are still in the app: \/localization\/strings\/ja \(9 keys\)\./);
  assert.match(withArabic.after, /\nThe app has no table for xx; its languages are en, ar, ja\.$/);
  const all = readParts((await c.call('read_app', { name: 'trip', languages: 'all' })).text);
  assert.deepEqual(all.json['localization'].strings, TRIP_STRINGS);
  assert.equal(all.after, '');
  const pointed = await c.call('read_app', { name: 'trip', pointer: '/localization/strings/ja' });
  assert.deepEqual(JSON.parse(pointed.text.slice(pointed.text.indexOf('\n') + 1)), TRIP_STRINGS.ja);
  const strings = await c.call('read_app', { name: 'trip', pointer: '/localization' });
  assert.deepEqual(JSON.parse(strings.text.slice(strings.text.indexOf('\n') + 1)).strings, TRIP_STRINGS);
  for (const languages of ['some', [1], ['ar', ''], Array.from({ length: 65 }, () => 'ar')]) {
    const bad = await c.call('read_app', { name: 'trip', languages });
    assert.equal(bad.isError, true, JSON.stringify(languages));
    assert.match(bad.text, /read_app: languages is "all" or a list of at most 64 language tags/);
  }

  // A key added to the default table only: the counts follow, and nothing is left behind.
  const one = await c.call('change_app', {
    name: 'trip',
    patch: [
      { op: 'add', path: '/localization/strings/en/checkout', value: 'Check out on {day}' },
      { op: 'add', path: '/surfaces/visual/views/home/body/children/-', value: { control: 'core:text', props: { value: "=t('checkout', { day: 'Friday' })" } } },
    ],
    intent: 'say the day of check out',
  });
  assert.equal(one.isError, false, one.text.slice(0, 600));
  assert.match(one.text, /\nLanguages: en \(default, 10 texts\); ar 8 of 10; ja 9 of 10\.\n/);
  assert.match(one.text, /In “en”, the default language, 1 text added \(“checkout”\)\./);
  assert.doesNotMatch(one.text, /may no longer say/);

  // New default words for two keys whose translations stay as they were.
  const two = await c.call('change_app', {
    name: 'trip',
    patch: [
      { op: 'replace', path: '/localization/strings/en/welcome', value: 'Good to see you again, {name}' },
      { op: 'replace', path: '/localization/strings/en/addNight', value: 'One more night' },
    ],
    intent: 'friendlier words',
  });
  assert.equal(two.isError, false, two.text.slice(0, 600));
  assert.match(
    two.text,
    /\nThis change gave new en words to the texts of 2 keys whose ar, ja texts were left as they were, so those translations may no longer say what the default says: welcome, addNight\. Change each translation to match, or remove it to show the en text until it is translated\.\n/,
  );

  // A default text changed with its translations in the same patch leaves nothing behind.
  const together = await c.call('change_app', {
    name: 'trip',
    patch: [
      { op: 'replace', path: '/localization/strings/en/title', value: 'The trip' },
      { op: 'replace', path: '/localization/strings/ar/title', value: 'الرحلة' },
      { op: 'replace', path: '/localization/strings/ja/title', value: '旅行' },
    ],
    intent: 'shorter title',
  });
  assert.equal(together.isError, false, together.text.slice(0, 600));
  assert.doesNotMatch(together.text, /may no longer say/);
  assert.equal((await c.call('undo_change', { name: 'trip' })).isError, false);

  // A fourth language in one operation.
  const three = await c.call('change_app', { name: 'trip', patch: [{ op: 'add', path: '/localization/strings/fr', value: FRENCH }], intent: 'add French' });
  assert.equal(three.isError, false, three.text.slice(0, 600));
  assert.match(three.text, /\nLanguages: en \(default, 10 texts\); ar 8 of 10; ja 9 of 10; fr 10 of 10\.\n/);
  assert.match(three.text, /The app now carries 10 texts in “fr”\./);

  // The look as a reader of Arabic in Egypt, and of Japanese in Japan.
  const ar = await c.call('look_at_app', { name: 'trip', languages: ['ar-EG'] });
  assert.equal(ar.isError, false, ar.text.slice(0, 600));
  assert.match(ar.text, /^app com\.example\.trip 1\.0\.\d "مخطط الرحلات"$/m);
  assert.match(ar.text, /^language: ar for a reader of ar-EG, right to left, numbers and dates written for ar-EG; the app carries en \(default\), ar, ja, fr$/m);
  assert.match(ar.text, /"مرحبًا بعودتك يا Ana"/);
  assert.match(ar.text, /"الميزانية: ١٬٢٣٤٬٥٦٧٫٥"/);
  assert.match(ar.text, /"أضف ليلة"/);
  // A key Arabic lacks is read in English.
  assert.match(ar.text, /"Check out on Friday"/);
  assert.doesNotMatch(ar.text, /[\u2066-\u2069]/u);
  const ja = await c.call('look_at_app', { name: 'trip', languages: ['ja-JP'] });
  assert.match(ja.text, /^language: ja for a reader of ja-JP, left to right, numbers and dates written for ja-JP; the app carries en \(default\), ar, ja, fr$/m);
  assert.match(ja.text, /"おかえりなさい、Anaさん"/);
  assert.match(ja.text, /"予算：1,234,567\.5"/);
  // Without languages, the look reads as a person of en-US.
  const plain = await c.call('look_at_app', { name: 'trip' });
  assert.match(plain.text, /^language: en, left to right, numbers and dates written for en-US; the app carries en \(default\), ar, ja, fr$/m);
  assert.match(plain.text, /"Good to see you again, Ana"/);
  // A person of people carries their own languages; the look's own languages are for the person looked as.
  const people = [{ id: 'olu', name: 'Olu' }, { id: 'yui', name: 'Yui', roles: [], languages: ['ja'] }];
  const asYui = await c.call('look_at_app', { name: 'trip', people, as: 'yui' });
  assert.match(asYui.text, /^language: ja for a reader of ja, /m);
  const asOlu = await c.call('look_at_app', { name: 'trip', people, languages: ['fr-CA'] });
  assert.match(asOlu.text, /^language: fr for a reader of fr-CA, left to right, numbers and dates written for fr-CA;/m);
  assert.match(asOlu.text, /"Bon retour, Ana"/);
  for (const languages of ['ar', [''], Array.from({ length: 17 }, () => 'ar')]) {
    const bad = await c.call('look_at_app', { name: 'trip', languages });
    assert.equal(bad.isError, true, JSON.stringify(languages));
  }

  const undone = await c.call('undo_change', { name: 'trip' });
  assert.equal(undone.isError, false, undone.text.slice(0, 600));
  assert.match(undone.text, /\nLanguages: en \(default, 10 texts\); ar 8 of 10; ja 9 of 10\.\n/);
  assert.match(undone.text, /The 10 texts in “fr” were removed/);
});

test('an app with one language or none reads, changes and looks as it always did', { timeout: 60_000 }, async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  assert.doesNotMatch(made.text, /Languages:|\blanguage\b/);
  const whole = await c.call('read_app', { name: 'counter' });
  assert.doesNotMatch(whole.text, /Left out/);
  const look = await c.call('look_at_app', { name: 'counter', languages: ['ar-EG'] });
  assert.doesNotMatch(look.text, /^language/m);

  const english = tripApp({ en: TRIP_STRINGS.en });
  const one = await c.call('create_app', { name: 'english', definition: english, intent: 'one language' });
  assert.equal(one.isError, false, one.text.slice(0, 400));
  assert.doesNotMatch(one.text, /Languages:/);
  const read = readParts((await c.call('read_app', { name: 'english' })).text);
  assert.deepEqual(read.json['localization'], english['localization']);
  assert.equal(read.after, '');
  const changed = await c.call('change_app', { name: 'english', patch: [{ op: 'replace', path: '/localization/strings/en/title', value: 'The trip' }], intent: 'title' });
  assert.doesNotMatch(changed.text, /Languages:|may no longer say/);
});

test('the page tools say the language of a tree that carries one, in the words of the look, and nothing for one that does not', () => {
  assert.equal(
    languageOfTree({ language: 'ar', direction: 'rtl', locale: 'ar-EG', languages: ['en', 'ar', 'ja'] }),
    'language: ar, right to left, numbers and dates written for ar-EG; the app carries en, ar, ja',
  );
  assert.equal(languageOfTree({ language: 'en', direction: 'ltr', locale: 'en-US' }), 'language: en, left to right, numbers and dates written for en-US');
  assert.equal(languageOfTree({ language: null, direction: 'ltr' }), undefined);
  assert.equal(languageOfTree(undefined), undefined);
});
