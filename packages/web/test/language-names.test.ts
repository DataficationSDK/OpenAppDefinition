/**
 * The list a person chooses an app's language from names each language in
 * that language itself, with a capital first letter, keeps the order given,
 * says the direction of each, and never shows two rows that read alike.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { languageChoices } from '../src/index.ts';

test('each language is named in that language, in the order given, with its direction', () => {
  assert.deepEqual(languageChoices(['en', 'ar', 'ja']), [
    { tag: 'en', name: 'English', direction: 'ltr' },
    { tag: 'ar', name: 'العربية', direction: 'rtl' },
    { tag: 'ja', name: '日本語', direction: 'ltr' },
  ]);
  assert.deepEqual(languageChoices([]), []);
});

test('a name the language itself writes small begins with a capital in a list', () => {
  const names = Object.fromEntries(languageChoices(['fr', 'es', 'pt-BR', 'de', 'tr']).map((c) => [c.tag, c.name]));
  assert.equal(names.fr, 'Français');
  assert.equal(names.es, 'Español');
  assert.equal(names['pt-BR'], 'Português (Brasil)');
  assert.equal(names.de, 'Deutsch');
  assert.equal(names.tr, 'Türkçe');
});

test('a regional form and a script read as the language and what differs', () => {
  const names = Object.fromEntries(languageChoices(['en', 'en-GB', 'zh-Hans', 'zh-Hant']).map((c) => [c.tag, c.name]));
  assert.equal(names.en, 'English');
  assert.equal(names['en-GB'], 'English (United Kingdom)');
  assert.notEqual(names['zh-Hans'], names['zh-Hant']);
  assert.match(names['zh-Hant'] ?? '', /^中文/);
});

test('the direction is the language’s, whatever its name is written in', () => {
  const directions = Object.fromEntries(languageChoices(['he', 'fa', 'ur', 'ckb', 'ku-Latn', 'az-Arab', 'ru']).map((c) => [c.tag, c.direction]));
  assert.deepEqual(directions, { he: 'rtl', fa: 'rtl', ur: 'rtl', ckb: 'rtl', 'ku-Latn': 'ltr', 'az-Arab': 'rtl', ru: 'ltr' });
});

test('a tag the browser has no name for, or cannot read, is shown as it is written', () => {
  const [unknown, broken] = languageChoices(['qaa', 'not a tag!']);
  assert.deepEqual(unknown, { tag: 'qaa', name: 'qaa', direction: 'ltr' });
  assert.deepEqual(broken, { tag: 'not a tag!', name: 'not a tag!', direction: 'ltr' });
});

test('two tags the browser would name alike are told apart by their tags', () => {
  const display = Intl.DisplayNames;
  try {
    (Intl as { DisplayNames: unknown }).DisplayNames = class {
      of(): string {
        return 'same';
      }
    };
    assert.deepEqual(
      languageChoices(['aa', 'bb', 'cc']).map((c) => c.name),
      ['Same (aa)', 'Same (bb)', 'Same (cc)'],
    );
  } finally {
    (Intl as { DisplayNames: unknown }).DisplayNames = display;
  }
  assert.deepEqual(
    languageChoices(['en', 'ja']).map((c) => c.name),
    ['English', '日本語'],
  );
});
