import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDocument } from '../src/index.ts';

function withLocalization(localization: unknown): Record<string, unknown> {
  return { oad: '0.2', id: 'com.example.languages', version: '1.0.0', meta: { name: 'Languages', description: 'Speaks several languages.' }, localization };
}

function issues(localization: unknown): string[] {
  return validateDocument('definition', withLocalization(localization)).issues.map((i) => `${i.pointer} ${i.keyword}`);
}

test('a localization of every allowed shape validates', () => {
  assert.deepEqual(issues({ default: 'ar' }), []);
  assert.deepEqual(issues({
    default: 'en',
    strings: {
      en: {
        appName: 'Trip planner',
        welcome: 'Welcome back, {name}',
        nights: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } },
        'home.title': '',
        [`K${'a'.repeat(79)}`]: 'The longest key',
        a_1: 'Braces {{ and }}',
      },
      ar: { appName: 'مخطط الرحلات' },
      'zh-Hant-HK': {},
    },
    notes: { welcome: 'Top of the home page. {name} is the first name.', appName: `${'x'.repeat(299)}é` },
  }), []);
});

test('a language tag is only a string to the schema: its spelling is checked by the semantic checks', () => {
  assert.deepEqual(issues({ default: 'en_US', strings: { en_US: { a: 'A' }, iw: {}, und: {}, EN: {} } }), []);
  assert.deepEqual(issues({ default: 7 }), ['/localization/default type']);
});

test('default is required and no other member is allowed', () => {
  assert.deepEqual(issues({ strings: { en: {} } }), ['/localization required']);
  assert.deepEqual(issues({ default: 'en', language: 'en' }), ['/localization/language additionalProperties']);
  assert.deepEqual(issues('en'), ['/localization type']);
});

test('a key is an ASCII letter, then letters, digits, _ or ., at most 80 characters', () => {
  for (const key of ['1a', '_a', '.a', 'a-b', 'a b', 'é', '', `K${'a'.repeat(80)}`]) {
    assert.deepEqual(issues({ default: 'en', strings: { en: { [key]: 'A' } } }), [`/localization/strings/en/${key} pattern`], JSON.stringify(key));
    assert.deepEqual(issues({ default: 'en', notes: { [key]: 'A' } }), [`/localization/notes/${key} pattern`], JSON.stringify(key));
  }
});

test('an entry is a text or forms with by and forms and nothing else', () => {
  const at = (entry: unknown): string[] => issues({ default: 'en', strings: { en: { a: entry } } });
  assert.deepEqual(at({ by: 'n', forms: {} }), []);
  for (const entry of [3, null, ['a'], { forms: { other: 'x' } }, { by: 'n' }, { by: 'n', forms: { other: 'x' }, extra: 1 }, { by: 1, forms: { other: 'x' } }, { by: 'n', forms: { other: 2 } }, { by: 'n', forms: [] }]) {
    assert.ok(at(entry).length > 0, JSON.stringify(entry));
    assert.ok(at(entry).every((issue) => issue.startsWith('/localization/strings/en/a')), `${JSON.stringify(entry)}: ${at(entry).join('; ')}`);
  }
});

test('a note is a text of 1 to 300 characters', () => {
  assert.deepEqual(issues({ default: 'en', notes: { a: 'x'.repeat(301) } }), ['/localization/notes/a maxLength']);
  assert.deepEqual(issues({ default: 'en', notes: { a: '' } }), ['/localization/notes/a minLength']);
});
