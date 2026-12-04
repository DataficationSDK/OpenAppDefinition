/**
 * What the playground reads of a document before it runs it, with no
 * browser: whether it is an app definition at all, whether a view opens on
 * its own, the findings as text to paste back, and spans of a text nested
 * very deeply.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSETS_DATA_CHARS, FLOOR_DEFINITION_BYTES, definitionSize } from '@openappdefinition/core';
import { INDENTED, MAX_DEFINITION, MAX_FILE, MAX_TEXT, findingsText, hasVisual, kindOf, notADefinition, viewOf } from '../playground/reading.ts';
import { SPAN_DEPTH, readJson, spanOf } from '../playground/json.ts';
import { OWN, SAMPLE_ORDER } from '../playground/samples.ts';
import { repo } from './helpers.ts';

const read = (path: string): unknown => JSON.parse(readFileSync(join(repo, path), 'utf8'));

test('a definition, a catalog, a design system and other JSON are told apart, and each that is not a definition is said plainly', () => {
  const gallery = read('examples/component-gallery/component-gallery.oad.json');
  assert.equal(kindOf(gallery), 'definition');
  assert.equal(notADefinition(gallery), undefined);
  const catalog = read('catalogs/core/core.oadcatalog.json');
  assert.equal(kindOf(catalog), 'catalog');
  assert.match(notADefinition(catalog) ?? '', /^This is a catalog \("oadCatalog"\), not an app definition\. The playground runs app definitions: one JSON object with "oad", "id", "version" and "meta"/);
  assert.equal(kindOf({ oadDesign: '0.2' }), 'design');
  assert.match(notADefinition({ oadDesign: '0.2' }) ?? '', /^This is a design system/);
  assert.match(notADefinition({ name: 'x' }) ?? '', /^This is JSON, but not an app definition: it has no "oad" member\./);
  assert.match(notADefinition([1]) ?? '', /^This is JSON, but a list, not an app definition\./);
  assert.match(notADefinition('text') ?? '', /^This is JSON, but a single value, not an app definition\./);
  assert.match(notADefinition(null) ?? '', /a single value/);
});

test('a view opens on its own only when the definition has it and it needs no input', () => {
  const dashboard = read('examples/support-dashboard/support-dashboard.oad.json');
  assert.equal(viewOf(dashboard, 'ticket'), 'needs-input');
  assert.equal(viewOf(read('examples/component-gallery/component-gallery.oad.json'), 'charts'), 'opens');
  assert.equal(viewOf(dashboard, 'nowhere'), 'missing');
  assert.equal(viewOf(dashboard, 'constructor'), 'missing', 'a name inherited by every object is no view');
  assert.equal(viewOf(null, 'home'), 'missing');
  assert.equal(hasVisual(dashboard), true);
  assert.equal(hasVisual({ oad: '0.2', surfaces: { agent: {} } }), false);
});

test('the findings as text: one to a line, each with its line, its kind and its code', () => {
  const text = findingsText([
    { line: 12, severity: 'error', code: 'contract.unknown', message: 'core is not a catalog alias in uses.catalogs' },
    { line: 3, column: 7, severity: 'error', code: 'not JSON', message: 'Where the text stops being JSON: a value was expected here.' },
    { line: 40, severity: 'warning', code: 'view.unreachable', message: 'Nothing opens this view.' },
  ]);
  assert.equal(text, [
    'The OAD playground’s check found 2 errors and 1 warning in this app definition:',
    '',
    '- Line 12, error contract.unknown: core is not a catalog alias in uses.catalogs',
    '- Line 3, column 7, error not JSON: Where the text stops being JSON: a value was expected here.',
    '- Line 40, warning view.unreachable: Nothing opens this view.',
    '',
  ].join('\n'));
  assert.match(findingsText([]), /found nothing to report/);
});

test('the bounds: a definition as large as every host accepts, written with indentation, and a file of it with as many pictures as every host accepts', () => {
  assert.equal(MAX_DEFINITION, FLOOR_DEFINITION_BYTES);
  assert.equal(MAX_DEFINITION, 2_621_440);
  assert.equal(MAX_TEXT, 7_864_320);
  assert.equal(MAX_FILE, MAX_TEXT + FLOOR_ASSETS_DATA_CHARS + 64 * 32);
  assert.equal(MAX_FILE, 10_487_808);
  // Every sample, written anew with two spaces as a file of one's own may be, is within the allowance for indentation.
  for (const name of SAMPLE_ORDER) {
    const definition = read(`examples/${name}/${name}.oad.json`) as { assets?: Record<string, { data?: string }> };
    for (const entry of Object.values(definition.assets ?? {})) delete entry.data;
    const ratio = `${JSON.stringify(definition, null, 2)}\n`.length / definitionSize(definition);
    assert.ok(ratio > 1 && ratio < INDENTED, `${name}: ${ratio.toFixed(2)} times as long with indentation`);
  }
});

test('a text nested a hundred thousand deep is read at once, and a finding deep inside it points at the deepest value with a span', () => {
  const deep = `{"a": ${'['.repeat(100_000)}${']'.repeat(100_000)}}`;
  const t0 = performance.now();
  const reading = readJson(deep);
  const ms = performance.now() - t0;
  assert.equal(reading.error, undefined);
  assert.ok(ms < 2000, `read in ${ms.toFixed(0)} ms`);
  // Spans are kept down to a bounded depth only: keyed by whole pointers, all of them would cost the square of the depth.
  assert.equal(SPAN_DEPTH, 256);
  assert.ok(reading.spans.size <= 300, `${reading.spans.size} spans kept`);
  const inside = `/a${'/0'.repeat(5_000)}`;
  const span = spanOf(reading.spans, inside);
  assert.ok(span !== undefined && span.start > 0, 'a finding deep inside is placed');
});

test('the name the entry for a document of one’s own takes in the address is no sample’s name', () => {
  assert.equal(OWN, 'own');
  assert.ok(!SAMPLE_ORDER.includes(OWN));
});
