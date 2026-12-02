/**
 * The person's languages an app shown in the chat chooses from: the locale
 * the chat's host says, then the page's own languages, each once.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageLanguages, personLanguages } from '../src/screen/person-languages.ts';

test('the host\'s locale comes first, then the page\'s languages, each once whatever its case', () => {
  assert.deepEqual(personLanguages('ar', ['ja-JP', 'AR', 'en']), ['ar', 'ja-JP', 'en']);
  assert.deepEqual(personLanguages(undefined, ['ja', 'en-US']), ['ja', 'en-US']);
  assert.deepEqual(personLanguages('', []), []);
});

test('the page\'s languages are read defensively from a window', () => {
  assert.deepEqual(pageLanguages({ navigator: { languages: ['ja', 'en'] } }), ['ja', 'en']);
  assert.deepEqual(pageLanguages({ navigator: { language: 'fr-CA' } }), ['fr-CA']);
  assert.deepEqual(pageLanguages({ navigator: { languages: ['x'.repeat(65), 7, '', 'de'] } }), ['de']);
  assert.deepEqual(pageLanguages(null), []);
  const hostile = { get navigator(): never { throw new Error('no'); } };
  assert.deepEqual(pageLanguages(hostile), []);
});
