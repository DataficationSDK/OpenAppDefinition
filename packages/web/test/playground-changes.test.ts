/**
 * The suggested changes of the playground, with no browser: each is made in
 * place on its sample's own file, touches only the lines it says, leaves
 * every other line as it was written, and gives a definition that passes the
 * check, with what it changes where the card says it is.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import { SUGGESTIONS, afterWords, applySuggestion, beforeWords, madeWords, wordsAdded } from '../playground/changes.ts';
import type { Suggestion } from '../playground/changes.ts';
import { SAMPLE_ROW } from '../playground/samples.ts';
import { registry, repo } from './helpers.ts';

const own = (name: string): string => readFileSync(join(repo, 'examples', name, `${name}.oad.json`), 'utf8');

function at(doc: unknown, pointer: string): unknown {
  let v = doc;
  for (const token of pointer.split('/').slice(1)) v = (v as Record<string, unknown>)[token.replace(/~1/g, '/').replace(/~0/g, '~')];
  return v;
}

test('every sample of the row has one suggested change, and nothing else has one', () => {
  assert.deepEqual(Object.keys(SUGGESTIONS).sort(), [...SAMPLE_ROW].sort());
  for (const [name, s] of Object.entries(SUGGESTIONS)) {
    for (const words of [s.title, s.why, s.done]) assert.ok(!/[–—]/.test(words), `${name}: plain words`);
    assert.ok(s.why.endsWith('.') && s.done.endsWith('.'), name);
    assert.ok(s.edits.length > 0 && s.shows.length > 0, name);
  }
});

const REG = registry();

for (const name of SAMPLE_ROW) {
  test(`the change suggested for ${name} is made in place, and the definition it gives passes the check`, () => {
    const s = SUGGESTIONS[name] as Suggestion;
    const text = own(name);
    const a = applySuggestion(text, s);
    const before = text.split('\n');
    const after = a.text.split('\n');
    // Every line the change does not touch is the line of the file, byte for byte.
    assert.equal(after.length, before.length + a.added);
    const touched = new Set([...a.changed, ...a.fresh]);
    let shift = 0;
    for (let i = 0; i < after.length; i++) {
      if (a.fresh.includes(i + 1)) {
        shift++;
        continue;
      }
      if (touched.has(i + 1)) assert.notEqual(after[i], before[i - shift], `${name}: line ${i + 1} changed`);
      else assert.equal(after[i], before[i - shift], `${name}: line ${i + 1} is as it was`);
    }
    // The lines shown before it are those it rewrites, with their text as the file has it.
    for (const l of a.before) assert.equal(l.text, before[l.line - 1]);
    assert.deepEqual(a.before.map((l) => l.line), a.changed, `${name}: the lines shown are the lines changed`);
    // What it writes is where it says, and the rest of the definition is as it was.
    const doc = JSON.parse(a.text) as Record<string, unknown>;
    const was = JSON.parse(text) as Record<string, unknown>;
    for (const e of s.edits) assert.deepEqual(at(doc, e.at), e.to, `${name}: ${e.at}`);
    for (const e of s.edits) {
      const parent = e.at.slice(0, e.at.lastIndexOf('/'));
      const key = e.at.slice(e.at.lastIndexOf('/') + 1);
      delete (at(doc, parent) as Record<string, unknown>)[key];
      delete (at(was, parent) as Record<string, unknown>)[key];
    }
    assert.deepEqual(doc, was, `${name}: nothing else changed`);
    // The definition passes the check, and the part of the app that shows the change is in it.
    const r = check(JSON.parse(a.text), REG);
    assert.equal(r.ok, true, `${name}: ${r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.pointer}`).join('; ')}`);
    const parsed = JSON.parse(a.text) as { parts?: Record<string, unknown> };
    for (const shown of s.shows) {
      if (shown.at !== undefined) assert.ok(at(parsed, shown.at) !== undefined, `${name}: ${shown.at} is in the definition`);
      if (shown.part !== undefined) assert.ok(parsed.parts?.[shown.part] !== undefined, `${name}: the part ${shown.part} is in the definition`);
    }
  });
}

test('the card and the note say which lines, computed from the text', () => {
  const words = Object.fromEntries(SAMPLE_ROW.map((name) => {
    const a = applySuggestion(own(name), SUGGESTIONS[name] as Suggestion);
    return [name, [beforeWords(a), afterWords(a)]];
  }));
  assert.deepEqual(words, {
    'trip-savings': ['Line 319 of the file, as it is now', 'Line 319 changed'],
    'book-club': ['Lines 8, 40 and 118 of the file, as they are now', 'Lines 8, 40 and 118 changed'],
    'support-dashboard': ['Lines 406 and 515 of the file, as they are now', 'Lines 406 and 515 changed'],
    'table-for-two': ['Line 187 of the file, as it is now; a line is added after it', 'Line 187 changed and line 188 is new'],
  });
  // The same change on the same definition written another way names other lines, and gives the same definition.
  const anew = `${JSON.stringify(JSON.parse(own('trip-savings')), null, 2)}\n`;
  const a = applySuggestion(anew, SUGGESTIONS['trip-savings'] as Suggestion);
  assert.deepEqual(a.changed.length, 2);
  assert.deepEqual(JSON.parse(a.text), JSON.parse(applySuggestion(own('trip-savings'), SUGGESTIONS['trip-savings'] as Suggestion).text));
});

test('each change says which words it wrote on each line: the words a value did not have, or the member it added', () => {
  const written = Object.fromEntries(SAMPLE_ROW.map((name) => {
    const a = applySuggestion(own(name), SUGGESTIONS[name] as Suggestion);
    const lines = a.text.split('\n');
    // Every line with words marked is a line the change rewrote or added, and the card shows those lines as the change left them.
    for (const w of a.words) assert.ok(a.changed.includes(w.line) || a.fresh.includes(w.line), `${name}: line ${w.line}`);
    assert.deepEqual(a.after.map((l) => l.line), [...a.changed, ...a.fresh].sort((x, y) => x - y));
    for (const l of a.after) assert.equal(l.text, lines[l.line - 1]);
    return [name, [madeWords(a), ...a.words.map((w) => `${w.line}: ${(lines[w.line - 1] ?? '').slice(w.from, w.to)}`)]];
  }));
  assert.deepEqual(written, {
    'trip-savings': ['Line 319 of the file after the change, the words it wrote marked', '319: Weeks', '319: round(', '319: / 7)'],
    'book-club': ['Lines 8, 40 and 118 of the file after the change, the words it wrote marked', '8: and the one being read', "40: + size(state.books.filter(b, b.stage == 'reading'))", '118: reached the number of', '118: , counting any being read now'],
    'support-dashboard': ['Lines 406 and 515 of the file after the change, the words it wrote marked', '406: danger', '515: danger'],
    'table-for-two': ['Lines 187 and 188 of the file after the change, the words it wrote marked', '187: ,', '188: "size": "medium"'],
  });
});

test('words are compared word by word, white space aside, and a value with little in common with the old one is marked whole', () => {
  const marked = (was: string, now: string): string[] => wordsAdded(was, now).map(([a, b]) => now.slice(a, b));
  assert.deepEqual(marked('"Days to go"', '"Weeks to go"'), ['Weeks']);
  assert.deepEqual(marked('"=default(x, 0)"', '"=round(default(x, 0) / 7)"'), ['round(', '/ 7)']);
  assert.deepEqual(marked('"a b c"', '"a x y c"'), ['x y'], 'a space between two new words is marked with them');
  assert.deepEqual(marked('"large"', '"medium"'), ['"medium"'], 'little in common: the whole value');
  assert.deepEqual(marked('1', '2'), ['2']);
  assert.deepEqual(marked('"same"', '"same"'), []);
  const long = Array.from({ length: 600 }, (_, i) => `w${i}`).join(' ');
  assert.deepEqual(wordsAdded(long, `${long} more`), [[0, long.length + 5]], 'values too long to compare word by word are marked whole');
});

test('a member written inline is added inline, and a text that does not hold what a change edits is refused', () => {
  const s: Suggestion = { title: 't', why: 'w.', done: 'd.', edits: [{ at: '/a/c', to: 2 }], shows: [{ at: '/a' }] };
  const a = applySuggestion('{ "a": { "b": 1 } }\n', s);
  assert.equal(a.text, '{ "a": { "b": 1, "c": 2 } }\n');
  assert.equal(a.added, 0);
  assert.throws(() => applySuggestion('{ "x": 1 }', s), /holds \/a\/c/);
  assert.throws(() => applySuggestion('not json', s), /not JSON/);
});

test('a member added on a line of its own takes the line ending the text uses there and what the member before it has between its name and value', () => {
  const s: Suggestion = { title: 't', why: 'w.', done: 'd.', edits: [{ at: '/a/c', to: 2 }], shows: [{ at: '/a' }] };
  assert.equal(applySuggestion('{\r\n  "a": {\r\n    "b": 1\r\n  }\r\n}', s).text, '{\r\n  "a": {\r\n    "b": 1,\r\n    "c": 2\r\n  }\r\n}');
  assert.equal(applySuggestion('{\n\t"a": {\n\t\t"b" :1\n\t}\n}\n', s).text, '{\n\t"a": {\n\t\t"b" :1,\n\t\t"c" :2\n\t}\n}\n');
  // On one line, the comma is written as the object writes its own: with no space in a text written without any, with one where the members have one.
  assert.equal(applySuggestion('{"a":{"b":1}}', s).text, '{"a":{"b":1,"c":2}}');
  assert.equal(applySuggestion('{"a": {"b": 1}}', s).text, '{"a": {"b": 1, "c": 2}}');
  assert.equal(applySuggestion('{"a":{"x":0,  "b":1}}', s).text, '{"a":{"x":0,  "b":1,  "c":2}}');
  // The member last in the text is followed, whatever order the object's names are listed in.
  assert.equal(applySuggestion('{ "a": { "b": 1, "2": 3 } }', s).text, '{ "a": { "b": 1, "2": 3, "c": 2 } }');
});
