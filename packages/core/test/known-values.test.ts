// Types that list known values: a catalog's string type may name the values
// every host knows, such as the core catalog's icon names. Another value is
// still valid; the check tells it with a warning that names the nearest known
// values, and a known value the type itself refuses is an error in the catalog.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, check, checkCatalog, knownValues, resolveTypeRef, catalogTypeContext, toJsonSchema } from '../src/index.ts';
import type { Diagnostic } from '../src/index.ts';
import { CORE_CATALOG_DIRECTORY } from '../src/node.ts';

type Doc = Record<string, unknown>;

const core = JSON.parse(readFileSync(join(CORE_CATALOG_DIRECTORY, 'core.oadcatalog.json'), 'utf8')) as Doc;
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** A catalog of its own: types with known values, props typed by them directly, made nullable and through another name, and one plain string prop. */
const marks: Doc = {
  oadCatalog: '0.2', id: 'com.example.marks', version: '1.0.0', meta: { name: 'Marks', description: 'Marks.' },
  uses: { catalogs: { core: CORE } },
  types: {
    Mark: { type: 'string', pattern: '^[a-z]+$', known: ['dot', 'ring', 'cross'] },
    MarkAgain: { $ref: '#/types/Mark', description: 'The same type under another name.' },
    Word: { type: 'string', known: ['yes', 'no'] },
  },
  contracts: {
    stamp: {
      kind: 'control', intent: 'Show a mark.',
      interface: { props: {
        mark: { type: 'Mark', description: 'Which mark.' },
        maybe: { type: 'Mark?', description: 'A mark or none.', required: false },
        again: { type: 'MarkAgain', description: 'A mark again.', required: false },
        icon: { type: 'core:IconName', description: 'A symbol beside the mark.', required: false },
        caption: { type: { type: 'string', pattern: '^[a-z]+$' }, description: 'Any word.', required: false },
        word: { type: 'Word', description: 'An answer, in any words.', required: false },
      } },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'img' },
    },
  },
};

const registry = new MemoryRegistry().add(core as never).add(marks as never);

function app(body: Doc, extra: Doc = {}): Doc {
  return {
    oad: '0.2', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app.' },
    uses: { catalogs: { core: CORE, marks: { id: 'com.example.marks', version: '^1.0.0' } } },
    state: { name: { type: 'string', initial: 'bell' } },
    surfaces: { visual: { start: 'home', views: { home: { body }, other: { body: { control: 'core:text', props: { value: 'Other.' } } } } } },
    ...extra,
  };
}

function diagnostics(doc: Doc): Diagnostic[] {
  const result = check(doc, registry);
  assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.code} ${d.pointer}: ${d.message}`).join('\n'));
  return result.diagnostics;
}

const notKnown = (doc: Doc): [string, string][] => diagnostics(doc).filter((d) => d.code === 'value.notKnown').map((d) => [d.pointer, d.message]);

test('a literal icon name outside the vocabulary is told at the prop, with the nearest known names; the definition stays valid', () => {
  const doc = app({ control: 'core:stack', children: [
    { control: 'core:icon', props: { name: 'add' } },
    { control: 'core:icon', props: { name: 'bell', label: 'Alerts' } },
    { control: 'core:button', props: { label: 'Open the board', icon: 'dashbord' } },
  ] });
  const found = diagnostics(doc).filter((d) => d.code === 'value.notKnown');
  assert.deepEqual(found.map((d) => [d.pointer, d.severity]), [
    ['/surfaces/visual/views/home/body/children/1/props/name', 'warning'],
    ['/surfaces/visual/views/home/body/children/2/props/icon', 'warning'],
  ]);
  assert.equal(found[0]!.message, 'prop name: "bell" is not an icon name every host knows, and a host that does not know it shows no symbol; the nearest known names by spelling are help, fill, menu');
  assert.match(found[1]!.message, /^prop icon: "dashbord" is not an icon name every host knows, .* the nearest known names by spelling are dashboard, /);
});

test('every name of the vocabulary passes, and a name given by an expression is not checked', () => {
  const names = knownValues(resolveTypeRef(catalogTypeContext(core as never), 'IconName').type)!.values;
  assert.ok(names.length >= 55);
  for (const n of ['chart', 'dashboard', 'list', 'table', 'folder', 'tag', 'inbox', 'money', 'undo', 'redo', 'eraser', 'line', 'rectangle', 'ellipse', 'text', 'pointer', 'hand', 'fill']) assert.ok(names.includes(n), n);
  const children = names.map((name) => ({ control: 'core:icon', props: { name } }));
  assert.deepEqual(notKnown(app({ control: 'core:stack', children })), []);
  assert.deepEqual(notKnown(app({ control: 'core:icon', props: { name: '=state.name' } })), []);
  assert.deepEqual(notKnown(app({ control: 'core:button', props: { label: 'Go', icon: "=size(state.name) > 3 ? 'bell' : 'add'" } })), []);
  // A type without a pattern: an expression would be a value of it, and is still not checked; a literal written with == is.
  assert.deepEqual(notKnown(app({ control: 'marks:stamp', props: { mark: 'dot', word: '=state.name' } })), []);
  assert.deepEqual(notKnown(app({ control: 'marks:stamp', props: { mark: 'dot', word: '==yes' } })).map(([p]) => p), ['/surfaces/visual/views/home/body/props/word']);
});

test('the icon of a choice option is told as an icon elsewhere is; one given by an expression, and an option\'s swatch, are not checked', () => {
  const options = [
    { value: 'pen', label: 'Pen', icon: 'edit' },
    { value: 'lasso', label: 'Lasso', icon: 'lasso' },
    { value: 'any', label: 'Any', icon: '=state.name' },
    { value: 'rose', label: 'Rose', swatch: 'rose' },
  ];
  const found = notKnown(app({ control: 'core:choice', props: { label: 'Tool', options } }));
  assert.deepEqual(found.map(([p]) => p), ['/surfaces/visual/views/home/body/props/options/1/icon']);
  assert.match(found[0]![1], /^prop options: "lasso" is not an icon name every host knows, and a host that does not know it shows no symbol; the nearest known names by spelling are /);
  // The ten symbols for drawing apps are names every host knows.
  const drawing = ['undo', 'redo', 'eraser', 'line', 'rectangle', 'ellipse', 'text', 'pointer', 'hand', 'fill'];
  assert.deepEqual(notKnown(app({ control: 'core:choice', props: { label: 'Tool', options: drawing.map((icon) => ({ value: icon, label: icon, icon })) } })), []);
  // multiChoice takes the same options and is checked the same way.
  assert.deepEqual(notKnown(app({ control: 'core:multiChoice', props: { label: 'Tools', options: options.slice(0, 2) } })).map(([p]) => p), ['/surfaces/visual/views/home/body/props/options/1/icon']);
});

test('meta.icon and the icon of each main section, in a group too, are told when outside the vocabulary', () => {
  const doc = app({ control: 'core:text', props: { value: 'Home.' } }, {
    meta: { name: 'App', description: 'An app.', icon: 'graph' },
  });
  (doc['surfaces'] as { visual: Doc }).visual['navigation'] = [
    { view: 'home', label: 'Home', icon: 'home' },
    { group: 'More', sections: [{ view: 'other', label: 'Other', icon: 'bell' }, { view: 'other', label: 'Plain', with: {} }] },
  ];
  assert.deepEqual(notKnown(doc), [
    ['/meta/icon', 'the icon of the app: "graph" is not an icon name every host knows, and a host that does not know it shows no symbol; the nearest known names by spelling are add, search, back'],
    ['/surfaces/visual/navigation/1/sections/0/icon', 'the icon of a main section: "bell" is not an icon name every host knows, and a host that does not know it shows no symbol; the nearest known names by spelling are help, fill, menu'],
  ]);
  (doc['meta'] as Doc)['icon'] = 'chart';
  (doc['surfaces'] as { visual: { navigation: Doc[] } }).visual.navigation[1]!['sections'] = [{ view: 'other', label: 'Other', icon: 'inbox' }];
  assert.deepEqual(notKnown(doc), []);
});

test('any type of a catalog that lists known values is checked the same way, through names and nullability; a prop without known values is not', () => {
  const stamp = (props: Doc) => app({ control: 'marks:stamp', props: { mark: 'dot', ...props } });
  assert.deepEqual(notKnown(stamp({})), []);
  assert.deepEqual(notKnown(stamp({ mark: 'star', maybe: 'ring', again: 'cross', icon: 'tag' })).map(([p]) => p), ['/surfaces/visual/views/home/body/props/mark']);
  assert.deepEqual(notKnown(stamp({ maybe: 'square' })), [
    ['/surfaces/visual/views/home/body/props/maybe', 'prop maybe: "square" is not a value of Mark that every host knows; the nearest known values by spelling are dot, ring, cross'],
  ]);
  assert.deepEqual(notKnown(stamp({ maybe: null })), []);
  assert.deepEqual(notKnown(stamp({ again: 'rings' })).map(([p]) => p), ['/surfaces/visual/views/home/body/props/again']);
  assert.deepEqual(notKnown(stamp({ icon: 'bell' })).map(([p]) => p), ['/surfaces/visual/views/home/body/props/icon']);
  assert.deepEqual(notKnown(stamp({ caption: 'bell' })), []);
});

test('a value the type refuses is a mismatch only, not also an unknown value', () => {
  const result = check(app({ control: 'core:icon', props: { name: 'Bell' } }), registry);
  assert.deepEqual(result.diagnostics.map((d) => d.code), ['value.typeMismatch']);
});

test('a definition that uses no core catalog has no icon vocabulary to check meta.icon against', () => {
  const doc: Doc = { oad: '0.2', id: 'com.example.bare', version: '1.0.0', meta: { name: 'Bare', description: 'Nothing.', icon: 'bell' } };
  assert.deepEqual(check(doc, registry).diagnostics, []);
});

test('in a catalog, a known value must be a value of its type', () => {
  const catalog = (known: string[]): Diagnostic[] => checkCatalog({ ...marks, types: { ...(marks['types'] as Doc), Mark: { type: 'string', pattern: '^[a-z]+$', maxLength: 5, known } } }, registry).diagnostics;
  assert.deepEqual(catalog(['dot', 'ring']), []);
  assert.deepEqual(catalog(['dot', 'Ring', 'crosses']).map((d) => [d.code, d.pointer]), [
    ['type.invalid', '/types/Mark/known/1'],
    ['type.invalid', '/types/Mark/known/2'],
  ]);
  assert.match(catalog(['Ring'])[0]!.message, /^the known value "Ring" is not a value of the type: /);
  assert.deepEqual(checkCatalog(core, registry).diagnostics, []);
});

test('a type with known values is exported to JSON Schema with them as examples, and they do not limit the value', () => {
  const schema = toJsonSchema(catalogTypeContext(marks as never), 'Mark') as { $defs: Record<string, Doc> };
  assert.deepEqual(schema.$defs['com.example.marks:Mark'], { type: 'string', pattern: '^[a-z]+$', examples: ['dot', 'ring', 'cross'] });
});
