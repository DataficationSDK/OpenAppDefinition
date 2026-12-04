/**
 * The parts of the playground that need no browser: what its editor knows
 * of JSON (the colours of a line, where a text stops being JSON, where each
 * value is, the outline), the contrast of the editor's colours, and the
 * list of samples against the repository's examples.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { lineStarts, lineTokens, outlineOf, placeOf, readJson, spanOf } from '../playground/json.ts';
import { FIRST_SAMPLE, SAMPLE_GROUPS, SAMPLE_ORDER, SAMPLE_ROW, SAMPLE_WORDS, offeredSamples } from '../playground/samples.ts';
import { contrastRatio, resolveTokens } from '../src/theme.ts';
import { DEFAULT_DESIGN } from '../src/default-design.ts';
import { repo } from './helpers.ts';

const examples = readdirSync(join(repo, 'examples'), { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(repo, 'examples', e.name, `${e.name}.oad.json`)))
  .map((e) => e.name);

test('a line is coloured by what each part of it is: names, texts, numbers, literals and punctuation', () => {
  const kinds = lineTokens('  "name": "Pat", "n": -1.5e3, "ok": true, "none": null, "list": [1, "a"], oops').filter((t) => t.kind !== 'space').map((t) => `${t.kind}:${t.text}`);
  assert.deepEqual(kinds, ['name:"name"', 'punct::', 'string:"Pat"', 'punct:,', 'name:"n"', 'punct::', 'number:-1.5e3', 'punct:,', 'name:"ok"', 'punct::', 'literal:true', 'punct:,', 'name:"none"', 'punct::', 'literal:null', 'punct:,', 'name:"list"', 'punct::', 'punct:[', 'number:1', 'punct:,', 'string:"a"', 'punct:]', 'punct:,', 'other:oops']);
  assert.deepEqual(lineTokens('"a \\" b": "x'), [{ kind: 'name', text: '"a \\" b"' }, { kind: 'punct', text: ':' }, { kind: 'space', text: ' ' }, { kind: 'string', text: '"x' }], 'an escaped quote stays inside its string, and a string not closed runs to the end of the line');
  assert.equal(lineTokens('x'.repeat(10_000)).map((t) => t.text).join('').length, 10_000);
});

test('where a text stops being JSON, and why, in plain words', () => {
  const cases: [string, number, RegExp][] = [
    ['', 0, /empty/],
    ['{', 1, /ends before this object is closed/],
    ['{"a": 1,}', 8, /no comma before a closing }/],
    ['{"a" 1}', 5, /colon was expected/],
    ['{"a": 1\n "b": 2}', 9, /comma is missing before this name/],
    ['[1, 2,]', 6, /no comma before a closing ]/],
    ["{'a': 1}", 1, /name in double quotes/],
    ['{"a": "x\ny"}', 8, /not closed before the end of its line/],
    ['{"a": tru}', 6, /a value was expected here/],
    ['{} x', 3, /nothing after it/],
    ['{"a": [1 2]}', 9, /comma or a closing ]/],
    ['{"a": "\\q"}', 7, /escape/],
  ];
  for (const [text, offset, message] of cases) {
    assert.throws(() => JSON.parse(text), SyntaxError, `JSON.parse refuses ${JSON.stringify(text)} too`);
    const r = readJson(text, false);
    assert.equal(r.error?.offset, offset, JSON.stringify(text));
    assert.match(r.error?.message ?? '', message, JSON.stringify(text));
  }
});

test('the reader agrees with JSON.parse on every example and on every text one character shorter', () => {
  let tried = 0;
  // Each example as its file has it, which the playground shows, and written anew with two spaces, as a file of one's own may be.
  const texts = examples.flatMap((name) => {
    const own = readFileSync(join(repo, 'examples', name, `${name}.oad.json`), 'utf8');
    return [[name, own], [`${name} written anew`, `${JSON.stringify(JSON.parse(own), null, 2)}\n`]] as const;
  });
  for (const [name, text] of texts) {
    assert.equal(readJson(text).error, undefined, name);
    // Deleting one character at many places: the reader says the text is JSON exactly when JSON.parse does.
    for (let at = 0; at < text.length; at += 199) {
      const cut = text.slice(0, at) + text.slice(at + 1);
      let parses = true;
      try {
        JSON.parse(cut);
      } catch {
        parses = false;
      }
      assert.equal(readJson(cut, false).error === undefined, parses, `${name} without the character at ${at}`);
      tried++;
    }
  }
  assert.ok(tried > 1500);
});

test('a finding’s JSON Pointer becomes the line of the member it names, or of the nearest value around it', () => {
  const text = JSON.stringify({ oad: '0.2', state: { count: { type: 'number', initial: 0 } }, list: [1, { a: 2 }] }, null, 2);
  const { spans } = readJson(text);
  const starts = lineStarts(text);
  const line = (pointer: string): number => {
    const s = spanOf(spans, pointer);
    return placeOf(starts, s?.name ?? s?.start ?? 0).line + 1;
  };
  const lines = text.split('\n');
  assert.match(lines[line('/state/count/initial') - 1] ?? '', /"initial": 0/);
  assert.match(lines[line('/list/1/a') - 1] ?? '', /"a": 2/);
  assert.match(lines[line('/state/count/missing') - 1] ?? '', /"count": \{/, 'a member that is not there points at the object that should hold it');
  assert.equal(line(''), 1);
  assert.equal(spanOf(spans, '/a~1b'), spans.get(''), 'an escaped name is looked for as written');
});

test('a text nested very deeply is read without running out of stack', () => {
  assert.equal(readJson('['.repeat(200_000) + ']'.repeat(200_000), false).error, undefined);
  assert.match(readJson('['.repeat(200_000), false).error?.message ?? '', /ends before this list is closed/);
});

test('the outline holds each top-level part in the document’s order, with the views before the surfaces', () => {
  const doc = JSON.parse(readFileSync(join(repo, 'examples/support-dashboard/support-dashboard.oad.json'), 'utf8')) as Record<string, unknown>;
  const outline = outlineOf(doc).map((o) => `${o.label}${o.count === null ? '' : ` ${o.count}`}`);
  assert.deepEqual(outline, ['meta 5', 'uses 2', 'types 3', 'capabilities 1', 'grants 1', 'state 15', 'actions 5', 'views 3', 'surfaces 2']);
  assert.ok(outlineOf(doc).every((o) => o.pointer === '/surfaces/visual/views' || o.pointer === `/${o.label}`));
  assert.deepEqual(outlineOf([1, 2]), []);
});

test('the editor’s colours meet the contrast of normal text on its ground, in light and dark', () => {
  for (const mode of [undefined, 'dark']) {
    const color = resolveTokens(DEFAULT_DESIGN, mode).tokens.color ?? {};
    // As ui.css names them: names, texts, numbers, literals and punctuation, on the editor's surface.
    for (const token of ['info', 'success', 'warning', 'category5', 'textMuted', 'text']) {
      const ratio = contrastRatio(color[token] as string, color['surface'] as string);
      assert.ok(ratio >= 4.5, `${token} on surface in ${mode ?? 'light'}: ${ratio.toFixed(2)}`);
    }
  }
  const css = readFileSync(join(repo, 'packages/web/playground/ui.css'), 'utf8');
  assert.match(css, /--pg-c-name: var\(--oad-color-info\); --pg-c-string: var\(--oad-color-success\); --pg-c-number: var\(--oad-color-warning\); --pg-c-literal: var\(--oad-color-category5\);/);
});

/** Two colors mixed as CSS mixes them in sRGB: `share` (0 to 1) of the first. */
function mixed(a: string, share: number, b: string): string {
  const rgb = (c: string): number[] => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16));
  const x = rgb(a);
  const y = rgb(b);
  return `#${x.map((v, i) => Math.round(v * share + (y[i] as number) * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
}

test('every color of the editor reads at 4.5 to 1 on a marked line and on the words a change wrote, in light and dark', () => {
  const ui = readFileSync(join(repo, 'packages/web/playground/ui.css'), 'utf8');
  const base = readFileSync(join(repo, 'packages/web/playground/base.css'), 'utf8');
  const share = (css: string, pattern: RegExp): number => {
    const m = pattern.exec(css);
    assert.ok(m !== null, String(pattern));
    return Number(m[1]) / 100;
  };
  // The grounds, as base.css derives them for the frame's own look.
  const marker = share(base, /--pg-marker: var\(--oadpg-marker, color-mix\(in srgb, var\(--oad-color-warning\) (\d+)%, var\(--pg-panel\)\)\)/);
  const strong = { light: share(base, /--pg-marker-strong: var\(--oadpg-marker-strong, color-mix\(in srgb, var\(--pg-marker-edge\) (\d+)%, var\(--pg-marker\)\)\);/), dark: share(base, /\[data-mode="dark"\] \{[^}]*--pg-marker-strong: var\(--oadpg-marker-strong, color-mix\(in srgb, var\(--pg-marker-edge\) (\d+)%, var\(--pg-marker\)\)\)/) };
  const dangerTint = share(base, /--pg-danger-tint: color-mix\(in srgb, var\(--oad-color-danger\) (\d+)%, var\(--pg-panel\)\)/);
  const warningTint = share(base, /--pg-warning-tint: color-mix\(in srgb, var\(--oad-color-warning\) (\d+)%, var\(--pg-panel\)\)/);
  // How much of each color a marked line and a marked word keep, the rest being the text's own color.
  const onLine = share(ui, /\.oadpg-line--marked \{ --pg-c-name: color-mix\(in srgb, var\(--oad-color-info\) (\d+)%, var\(--pg-text\)\);/);
  const onWord = share(ui, /\.oadpg-w \{[^}]*--pg-c-name: color-mix\(in srgb, var\(--oad-color-info\) (\d+)%, var\(--pg-text\)\);/);
  for (const [cls, keep] of [['.oadpg-line--marked', onLine], ['.oadpg-w', onWord]] as const) {
    const rule = new RegExp(`\\${cls} \\{([^}]*)\\}`).exec(ui)?.[1] ?? '';
    for (const [name, token] of [['name', '--oad-color-info'], ['string', '--oad-color-success'], ['number', '--oad-color-warning'], ['literal', '--oad-color-category5'], ['punct', '--pg-muted'], ['other', '--pg-danger']]) {
      assert.ok(rule.includes(`--pg-c-${name}: color-mix(in srgb, var(${token}) ${Math.round(keep * 100)}%, var(--pg-text));`), `${cls} mixes the color of ${name} as the others`);
    }
  }
  const figures: string[] = [];
  for (const mode of ['light', 'dark'] as const) {
    const color = resolveTokens(DEFAULT_DESIGN, mode === 'dark' ? 'dark' : undefined).tokens.color as Record<string, string>;
    const panel = color['surface'] as string;
    const text = color['text'] as string;
    const line = mixed(color['warning'] as string, marker, panel);
    const grounds: [string, string, number][] = [
      ['the line a change rewrote', line, onLine],
      ['a line with an error', mixed(color['danger'] as string, dangerTint, panel), onLine],
      ['a line with a warning', mixed(color['warning'] as string, warningTint, panel), onLine],
      ['the words a change wrote', mixed(color['warning'] as string, strong[mode], line), onWord],
    ];
    for (const [where, ground, keep] of grounds) {
      let least = Infinity;
      for (const token of ['info', 'success', 'warning', 'category5', 'textMuted', 'danger', 'text']) {
        const shown = token === 'text' ? text : mixed(color[token] as string, keep, text);
        const ratio = contrastRatio(shown, ground);
        least = Math.min(least, ratio);
        assert.ok(ratio >= 4.5, `${token} on ${where} in ${mode}: ${ratio.toFixed(2)}`);
      }
      figures.push(`${mode}, ${where} (${ground}): at least ${least.toFixed(2)}`);
    }
  }
  console.log(figures.join('; '));
});

test('every example of the repository with a visual surface is a sample, with words of its own', () => {
  const visual = examples.filter((name) => (JSON.parse(readFileSync(join(repo, 'examples', name, `${name}.oad.json`), 'utf8')) as { surfaces?: { visual?: unknown } }).surfaces?.visual !== undefined).sort();
  assert.deepEqual([...SAMPLE_ORDER].sort(), visual);
  assert.equal(FIRST_SAMPLE, 'trip-savings', 'the playground opens on the app the home page walks through');
  assert.deepEqual(SAMPLE_ROW, ['trip-savings', 'book-club', 'support-dashboard', 'table-for-two']);
  assert.deepEqual(SAMPLE_ORDER.slice(0, SAMPLE_ROW.length), SAMPLE_ROW, 'the full list starts with the row');
  const plain = (s: string): boolean => s.endsWith('.') && !/[\u2013\u2014]/.test(s);
  for (const name of SAMPLE_ORDER) {
    const words = SAMPLE_WORDS[name];
    assert.ok(words !== undefined && plain(words.line), `${name} has one plain line`);
    assert.ok(plain(words.tile), `${name} has one plain line for its tile`);
    assert.ok(words.runsOn === undefined || plain(words.runsOn), `${name} says plainly what it runs on`);
    assert.ok(SAMPLE_GROUPS.some((g) => g.group === words.group), `${name} is in a group of the full list`);
    if (words.people !== undefined) assert.ok(words.together !== undefined, `${name} says what two people show`);
  }
  // The component gallery has a page of its own on the website: an address still opens it, and nothing offers or counts it.
  assert.equal(SAMPLE_WORDS['component-gallery']?.offered, false);
  const offered = offeredSamples(SAMPLE_ORDER.map((name) => ({ name, ...SAMPLE_WORDS[name] })));
  assert.equal(offered.length, SAMPLE_ORDER.length - 1);
  assert.ok(!offered.some((x) => x.name === 'component-gallery'));
  for (const name of SAMPLE_ROW) assert.ok(offered.some((x) => x.name === name), `${name} of the row is offered`);
});

test('the reader says where a name is first written twice in one object, when asked, at any depth', () => {
  assert.equal(readJson('{"a": 1, "b": {"a": 2}}', true, true).twice, undefined, 'one name in two objects is not twice');
  assert.equal(readJson('{"a": 1, "b": {"c": 2, "c": 3}, "a": 4}', true, true).twice, 23);
  assert.equal(readJson('[{"x": 1}, {"x": 2, "x": 3}]', false, true).twice, 20);
  assert.equal(readJson('{"a": 1, "a": 2}').twice, undefined, 'not asked');
});
