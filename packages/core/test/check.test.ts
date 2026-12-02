import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DIAGNOSTIC_CODES, MemoryRegistry, check, checkCatalog, checkDesign, expressionSites, staticValue } from '../src/index.ts';
import type { Catalog, Definition, Step } from '../src/index.ts';

const catalog: Catalog = {
  oadCatalog: '0.2',
  id: 'com.example.ui',
  version: '1.0.0',
  meta: { name: 'UI', description: 'Controls.' },
  contracts: {
    list: {
      kind: 'control',
      intent: 'Rows.',
      interface: {
        props: { items: { type: 'any[]' } },
        events: { select: { description: 'Picked.', payload: { item: { type: 'any' } } } },
        slots: { row: { description: 'A row.', scope: { entry: 'any', position: 'integer' }, required: true } },
      },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'list' },
    },
    text: {
      kind: 'control',
      intent: 'Text.',
      interface: { props: { value: { type: 'string' } } },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'paragraph' },
    },
  },
};
const registry = new MemoryRegistry().add(catalog);

function definition(extra: Partial<Definition>): Definition {
  return { oad: '0.2', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app.' }, uses: { catalogs: { ui: { id: 'com.example.ui', version: '^1.0.0' } } }, ...extra };
}

test('check never throws on malformed input', () => {
  const cyclic: Record<string, unknown> = { oad: '0.2' };
  cyclic['self'] = cyclic;
  let deep: unknown = {};
  for (let i = 0; i < 100000; i++) deep = { a: deep };
  const getter = { oad: '0.2', get id(): string { throw new Error('boom'); } };
  const inputs: unknown[] = [null, undefined, 42, 'text', [], [1, 2], cyclic, deep, getter, { oad: 1 }, Object.create(null), { oad: '0.2', state: 'nope' }];
  for (const input of inputs) {
    const result = check(input, registry);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.length > 0);
    assert.ok(result.diagnostics.every((d) => typeof d.code === 'string' && typeof d.pointer === 'string'));
  }
  assert.equal(check(deep, registry).diagnostics[0]!.code, 'document.invalid');
  assert.equal(check(cyclic, registry).diagnostics[0]!.code, 'document.invalid');
  for (const input of inputs) {
    assert.doesNotThrow(() => checkCatalog(input));
    assert.doesNotThrow(() => checkDesign(input, registry));
  }
});

test('check is not fooled by prototype-named keys and does not pollute prototypes', () => {
  const doc = JSON.parse(`{
    "oad": "0.2", "id": "com.example.app", "version": "1.0.0",
    "meta": { "name": "App", "description": "An app." },
    "state": { "__proto__": { "type": "string" }, "constructor": { "type": "number", "initial": 1 }, "toString": { "type": "number", "derive": "state.constructor + state.hasOwnProperty" } },
    "actions": { "__proto__": { "description": "x", "steps": [ { "run": "constructor" } ] } }
  }`);
  const result = check(doc, registry);
  assert.equal(result.ok, false);
  assert.equal(({} as Record<string, unknown>)['type'], undefined);
  assert.equal(({} as Record<string, unknown>)['description'], undefined);
  assert.ok(result.diagnostics.some((d) => d.code === 'reference.unknownState' && d.pointer === '/state/toString/derive'));
  assert.ok(result.diagnostics.some((d) => d.code === 'action.unknown'));
});

test('check survives huge strings and many expressions', () => {
  const big = 'x'.repeat(2_000_000);
  const state: Record<string, unknown> = { s: { type: 'string', derive: big } };
  for (let i = 0; i < 2000; i++) state[`v${i}`] = { type: 'number', derive: `state.v${(i + 1) % 2000} + 1` };
  const result = check(definition({ state: state as Definition['state'] }), registry);
  assert.ok(result.diagnostics.some((d) => d.code === 'expression.syntax' && d.pointer === '/state/s/derive'));
  assert.equal(result.diagnostics.filter((d) => d.code === 'state.cycle').length, 1);
});

test('warnings do not make a definition fail', () => {
  const result = check(definition({
    state: { n: { type: 'number', initial: 0 } },
    rules: { tick: { description: 'Tick.', when: { every: 'PT1M' }, do: [{ set: 'state.n', to: '=state.n + 1' }] } },
  }), registry);
  assert.equal(result.ok, true);
  assert.deepEqual(result.diagnostics.map((d) => `${d.severity} ${d.code}`), ['warning trigger.noBackground']);
  assert.ok(result.linked);
});

test('slot scope variables, each locals and handler events are in scope', () => {
  const doc = definition({
    state: { rows: { type: 'any[]', initial: [] }, picked: { type: 'any' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'ui:list',
              props: { items: '=state.rows' },
              on: { select: { set: 'state.picked', to: '=event.item' } },
              slots: { row: { control: 'ui:text', props: { value: '=`${position}: ${entry}`' } } },
            },
          },
        },
      },
    },
  });
  assert.deepEqual(check(doc, registry).diagnostics, []);
  const sites = expressionSites(check(doc, registry).linked!);
  const slotSite = sites.find((s) => s.pointer.endsWith('/slots/row/props/value'))!;
  assert.deepEqual(slotSite.locals, ['entry', 'position']);
  assert.equal(slotSite.effects, false);
  assert.ok(slotSite.roots.includes('view'));
  const handler = sites.find((s) => s.pointer.endsWith('/on/select/to'))!;
  assert.equal(handler.effects, true);
  assert.ok(handler.roots.includes('event'));
  assert.deepEqual(slotSite.bindings.map((b) => [b.name, b.kind, b.pointer]), [
    ['entry', 'slot', '/surfaces/visual/views/home/body/slots/row'],
    ['position', 'slot', '/surfaces/visual/views/home/body/slots/row'],
  ]);
  assert.deepEqual(slotSite.bindings[0]!.slot, { control: 'ui:list', slot: 'row', type: 'any' });
  // A write target is a path whose selectors see the roots of the handler that holds it.
  const target = sites.find((s) => s.pointer.endsWith('/on/select/set'))!;
  assert.equal(target.kind, 'path');
  assert.equal(target.pathKind, 'write');
  assert.ok(target.roots.includes('event'));
  assert.equal(target.effects, false);
});

test('expressionSites reports the scope of every position', () => {
  const doc = definition({
    capabilities: {},
    state: {
      seed: { type: 'string', initial: '=env.locale' },
      total: { type: 'number', initial: 0 },
      double: { type: 'number', derive: 'state.total * 2' },
      items: { type: 'any[]', initial: [] },
    },
    actions: {
      save: {
        description: 'Save.',
        input: { amount: { type: 'number' } },
        allow: 'input.amount > 0',
        steps: [
          { run: 'other', as: 'result', onError: [{ fail: 'save.failed', message: '=error.message' }] },
          { each: 'state.items', do: [{ set: 'state.total', to: '=index + item' }] },
          { remove: 'state.items', where: 'item == result' },
        ],
      },
      other: { description: 'Other.', steps: [] },
    },
  });
  const result = check(doc, registry);
  assert.deepEqual(result.diagnostics, []);
  const byPointer = new Map(expressionSites(result.linked!).map((s) => [s.pointer, s]));
  assert.deepEqual(byPointer.get('/state/seed/initial')!.roots, ['env']);
  assert.equal(byPointer.get('/state/double/derive')!.effects, false);
  assert.ok(byPointer.get('/actions/save/allow')!.roots.includes('input'));
  assert.equal(byPointer.get('/actions/save/allow')!.effects, false);
  assert.ok(byPointer.get('/actions/save/steps/0/onError/0/message')!.roots.includes('error'));
  assert.deepEqual(byPointer.get('/actions/save/steps/0/onError/0/message')!.locals, []);
  assert.ok(byPointer.get('/actions/save/steps/1/do/0/to')!.roots.includes('item'));
  assert.deepEqual(byPointer.get('/actions/save/steps/2/where')!.locals, ['result']);
  assert.equal(byPointer.get('/actions/save/steps/2/where')!.effects, true);
});

test('locals do not leak out of the block that binds them', () => {
  const doc = definition({
    state: { n: { type: 'any' } },
    actions: {
      a: { description: 'A.', steps: [{ if: 'true', then: [{ run: 'b', as: 'inner' }] }, { set: 'state.n', to: '=inner' }] },
      b: { description: 'B.', steps: [] },
    },
  });
  assert.deepEqual(check(doc, registry).diagnostics.map((d) => `${d.code} ${d.pointer}`), ['expression.unknownRoot /actions/a/steps/1/to']);
});

test('reserved names and shadowing are reported even though the schema also rejects them', () => {
  const doc = definition({
    state: { null: { type: 'string' } } as Definition['state'],
    actions: { a: { description: 'A.', steps: [{ each: '[]', as: 'state', do: [] }] } },
  });
  const codes = check(doc, registry).diagnostics.map((d) => `${d.code} ${d.pointer}`);
  assert.ok(codes.includes('name.reserved /state/null'));
  assert.ok(codes.includes('name.shadowsRoot /actions/a/steps/0/as'));
});

test('staticValue unescapes literals and refuses expressions', () => {
  assert.deepEqual(staticValue({ a: ['==x', 1], b: 'plain' }), { value: { a: ['=x', 1], b: 'plain' } });
  assert.equal(staticValue({ a: ['=x'] }), undefined);
  assert.deepEqual(JSON.stringify(staticValue(JSON.parse('{"__proto__": "=="}'))!.value), '{"__proto__":"="}');
});

test('spec/0.2/validation.md lists exactly the diagnostic codes, with their severities', () => {
  const text = readFileSync(new URL('../../../spec/0.2/validation.md', import.meta.url), 'utf8');
  const rows = [...text.matchAll(/^\| `([a-z][A-Za-z]*\.[a-z][A-Za-z]*)` \| (error|warning) \| (.+) \|$/gm)];
  const documented = new Map(rows.map((m) => [m[1]!, { severity: m[2]!, rule: m[3]! }]));
  assert.deepEqual([...documented.keys()].sort(), Object.keys(DIAGNOSTIC_CODES).sort());
  for (const [code, info] of Object.entries(DIAGNOSTIC_CODES)) {
    assert.equal(documented.get(code)!.severity, info.severity, code);
    assert.equal(documented.get(code)!.rule.endsWith('*schema*'), info.schemaEnforced === true, `${code} schema marker`);
  }
  assert.ok(!text.includes(String.fromCharCode(0x2014)), 'no em dashes');
});

test('the checks give exactly the codes of spec/0.2/validation.md, and its fixtures carry the fields it names', () => {
  // Every code written in the checking sources is listed, and every listed code is given somewhere. The canonical
  // form, histories, patches and the writer of carried copies have codes of their own, which are not diagnostics of
  // the checks; the sizes of carried copies are also named in assets.ts, where every size code is.
  const src = new URL('../src/', import.meta.url);
  const own = new Set(['diagnostics.ts', 'canonical.ts', 'history.ts', 'patch.ts', 'carried.ts']);
  const given = new Set<string>();
  for (const file of readdirSync(src).filter((f) => f.endsWith('.ts') && !own.has(f))) {
    for (const m of readFileSync(new URL(file, src), 'utf8').matchAll(/'([a-z]+\.[a-z][A-Za-z]+)'/g)) given.add(m[1]!);
  }
  assert.deepEqual([...given].filter((c) => DIAGNOSTIC_CODES[c] === undefined), [], 'codes the checks give that the chapter does not list');
  assert.deepEqual(Object.keys(DIAGNOSTIC_CODES).filter((c) => !given.has(c)), [], 'codes the chapter lists that no check gives');

  const text = readFileSync(new URL('../../../spec/0.2/validation.md', import.meta.url), 'utf8');
  const named = /`invalid\/manifest\.json` lists `\{ ([^}]*) \}` for each/.exec(text);
  assert.ok(named !== null, 'section 13 names the fields of a manifest entry');
  const fields = [...named[1]!.matchAll(/"([a-z]+)"/g)].map((m) => m[1]!).sort();
  const manifest = JSON.parse(readFileSync(new URL('../../../conformance/0.2/semantic/invalid/manifest.json', import.meta.url), 'utf8')) as Record<string, unknown>[];
  assert.ok(manifest.length > 100);
  for (const entry of manifest) assert.deepEqual(Object.keys(entry).sort(), fields, String(entry['file']));
});

test('a document of another version is reported once, at its marker, and not checked further', () => {
  const old = check({ oad: '0.1', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app.' }, state: { x: { type: 'Nope' } } }, registry);
  assert.deepEqual(old.diagnostics.map((d) => `${d.code} ${d.pointer}`), ['document.version /oad']);
  assert.match(old.diagnostics[0]!.message, /reads OAD 0\.2/);
  assert.match(old.diagnostics[0]!.message, /oad upgrade/);
  const future = check({ oad: '0.3', id: 'com.example.app' }, registry);
  assert.deepEqual(future.diagnostics.map((d) => d.code), ['document.version']);
  assert.doesNotMatch(future.diagnostics[0]!.message, /upgrade/);
  assert.deepEqual(check({ oad: 2 }, registry).diagnostics.map((d) => d.code), ['document.version']);
  const cat = checkCatalog({ oadCatalog: '0.1', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'C.' }, contracts: {} });
  assert.deepEqual(cat.diagnostics.map((d) => `${d.code} ${d.pointer}`), ['document.version /oadCatalog']);
  const design = checkDesign({ oadDesign: '0.1' });
  assert.deepEqual(design.diagnostics.map((d) => `${d.code} ${d.pointer}`), ['document.version /oadDesign']);
});

test('a hostile literal under a heavy pattern is checked in bounded time', () => {
  const doc = definition({
    types: { Code: { type: 'string', pattern: '(a|b|c|d){1,1000}x' } },
    state: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`s${i}`, { type: 'Code', initial: 'a'.repeat(100_000) }])) as Definition['state'],
  });
  const started = Date.now();
  const result = check(doc, registry);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  assert.ok(result.diagnostics.length > 0);
  // Five megabytes of text is also more than every host accepts, which is a warning at the document.
  assert.deepEqual(result.diagnostics.filter((d) => d.code !== 'value.typeMismatch').map((d) => `${d.code} ${d.pointer}`), ['document.beyondFloor ']);
});

test('long paths with many selectors are checked without failing', () => {
  const selectors = Array.from({ length: 500 }, () => '[id=input.id]').join('');
  const doc = definition({
    state: { rows: { type: 'any', initial: [] } },
    actions: { a: { description: 'A.', input: { id: { type: 'string' } }, steps: [{ set: `state.rows${selectors}.x`, to: 1 }] } },
  });
  assert.deepEqual(check(doc, registry).diagnostics, []);
  const broken = definition({ state: { rows: { type: 'any', initial: [] } }, actions: { a: { description: 'A.', steps: [{ set: `state.rows${'['.repeat(5000)}`, to: 1 }] } } });
  assert.deepEqual(check(broken, registry).diagnostics.map((d) => d.code), ['expression.syntax']);
});

test('a catalog checked without a registry does not report the catalogs it uses as missing', () => {
  const doc = { oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'C.' }, uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } }, types: { T: { $ref: 'core:FileRef' } }, contracts: {} };
  assert.deepEqual(checkCatalog(doc).diagnostics, []);
  assert.deepEqual(checkCatalog(doc, new MemoryRegistry()).diagnostics.map((d) => `${d.code} ${d.pointer}`), ['uses.catalogNotFound /uses/catalogs/core']);
});

test('a catalog that uses itself is a cycle with or without a registry, and references through itself are checked', () => {
  const doc = {
    oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'C.' },
    uses: { catalogs: { self: { id: 'com.example.c', version: '^1.0.0' }, core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    types: { T: { type: 'string' }, U: { $ref: 'self:Nope' } },
    contracts: {},
  };
  const expected = ['type.unresolved /types/U/$ref', 'uses.catalogCycle /uses/catalogs/self'];
  const codes = (registry?: MemoryRegistry): string[] => checkCatalog(doc, registry).diagnostics.map((d) => `${d.code} ${d.pointer}`).sort();
  assert.deepEqual(codes(), expected);
  assert.deepEqual(codes(new MemoryRegistry()), [...expected, 'uses.catalogNotFound /uses/catalogs/core'].sort());
});

test('a refresh path breaks one rule at a time: a selector is a syntax error only, an unknown name an unknown state only', () => {
  const codes = (path: string): string[] => check(definition({
    state: { goal: { type: 'number', initial: 1 } },
    actions: { a: { description: 'A.', steps: [{ refresh: path }] } },
  }), registry).diagnostics.map((d) => d.code);
  assert.deepEqual(codes('state.goal[id=1]'), ['expression.syntax', 'schema.invalid']);
  assert.deepEqual(codes('state.nope'), ['reference.unknownState']);
  assert.deepEqual(codes('state.goal'), ['state.notSourced']);
});

test('writeTargetType follows a write target through declared types, for literal checks and for static types', async () => {
  const { writeTargetType } = await import('../src/index.ts');
  const doc = definition({
    types: { Line: { type: 'object', properties: { id: { type: 'string' }, qty: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } } } } },
    state: { lines: { type: 'Line[]', initial: [] }, profile: { type: { type: 'object', properties: { name: { type: 'string' } } }, initial: {} } },
    flows: { f: { description: 'F.', over: { collection: 'state.lines', key: 'id', field: 'qty' }, initial: 'a', states: { a: { final: true } } } },
    surfaces: { visual: { start: 'home', views: { home: { state: { draft: { type: 'string?' } }, body: { control: 'ui:text', props: { value: 'x' } } } } } },
  });
  const { linked } = check(doc, registry);
  const qty = writeTargetType(linked!, 'state.lines[id=input.id].qty')!;
  assert.equal(qty.start, 2);
  assert.equal(qty.static.kind, 'number');
  assert.equal(qty.declared?.kind, 'schema');
  assert.equal(qty.notListAt, undefined);
  const tags = writeTargetType(linked!, 'item.tags', { flow: 'f' })!;
  assert.equal(tags.start, 1);
  assert.equal(tags.static.kind, 'list');
  assert.equal(writeTargetType(linked!, 'view.draft', { view: 'home' })!.static.kind, 'string');
  assert.equal(writeTargetType(linked!, 'state.profile[name=x].name')!.notListAt, 2);
  assert.equal(writeTargetType(linked!, 'state.nope'), undefined);
  assert.equal(writeTargetType(linked!, 'state.lines[id='), undefined);
});

test('a visual handler holds only the steps of the closed list, at any depth: not fail, not return', () => {
  const doc = (step: Step): Definition => definition({
    state: { n: { type: 'number', initial: 0 } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'ui:list', props: { items: [] }, slots: { row: { control: 'ui:text', props: { value: 'x' } } }, on: { select: [{ each: '[1]', do: [step] }] } } } } } },
  });
  assert.deepEqual(check(doc({ fail: 'pick.refused', message: 'Not this one.' }), registry).diagnostics.map((d) => `${d.code} ${d.pointer}`), ['view.handlerStep /surfaces/visual/views/home/body/on/select/0/do/0']);
  assert.deepEqual(check(doc({ set: 'state.n', to: 1 }), registry).diagnostics, []);
  assert.deepEqual(check(doc({ return: 1 }), registry).diagnostics.map((d) => `${d.code} ${d.pointer}`), ['view.handlerStep /surfaces/visual/views/home/body/on/select/0/do/0']);
});

test('a type made only of references that loop is reported once, not again for its literals', () => {
  const doc = definition({ types: { A: { $ref: '#/types/B' }, B: { $ref: '#/types/A' } }, state: { x: { type: 'A', initial: 1 } } });
  assert.deepEqual(check(doc, registry).diagnostics.map((d) => `${d.code} ${d.pointer}`), ['type.cycle /types/A/$ref']);
  const types: Record<string, unknown> = {};
  for (let i = 0; i < 100; i++) types[`T${i}`] = i < 99 ? { $ref: `#/types/T${i + 1}` } : { type: 'string' };
  assert.deepEqual(check(definition({ types: types as Definition['types'], state: { s: { type: 'T0', initial: 'fine' } } }), registry).diagnostics, []);
});

test('a literal that cannot be checked to the end is reported, never taken as conforming', () => {
  const list: unknown[] = Array.from({ length: 120_000 }, () => 1);
  list.push('not a number');
  assert.deepEqual(check(definition({ state: { a: { type: 'number[]', initial: list } } }), registry).diagnostics.map((d) => `${d.code} ${d.pointer}`), ['value.typeMismatch /state/a/initial/120000']);
});

test('one pattern budget serves a whole design system check', () => {
  const heavy: Catalog = {
    oadCatalog: '0.2', id: 'com.example.heavy', version: '1.0.0', meta: { name: 'H', description: 'H.' },
    contracts: { tag: { kind: 'control', intent: 'A tag.', interface: { props: { code: { type: { type: 'string', pattern: '(a|aa|aaa|aaaa){1,500}x' }, required: false } } }, surfaces: { visual: { support: 'full' }, voice: { support: 'full' } }, accessibility: { role: 'status' } } },
  };
  const presets: Record<string, unknown> = {};
  for (let i = 0; i < 200; i++) presets[`v${i}`] = { code: 'a'.repeat(14000) };
  const design = { oadDesign: '0.2', id: 'com.example.d', version: '1.0.0', meta: { name: 'D', description: 'D.' }, tokens: { color: Object.fromEntries(['surface', 'text', 'textMuted', 'outline', 'accent', 'onAccent', 'neutral', 'info', 'success', 'warning', 'danger', 'category1', 'category2', 'category3', 'category4', 'category5', 'category6', 'category7', 'category8'].map((c) => [c, '#000000'])), space: { small: 1, medium: 2, large: 3 } }, variants: { 'com.example.heavy:tag': presets } };
  const started = Date.now();
  const result = checkDesign(design, new MemoryRegistry().add(heavy));
  assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
  assert.equal(result.diagnostics.length, 200);
  assert.ok(result.diagnostics.some((d) => /ran out of room for patterns/.test(d.message)));
});

test('requires is covered only when one capability covers every required scope', () => {
  const req: Catalog = {
    oadCatalog: '0.2', id: 'com.example.req', version: '1.0.0', meta: { name: 'R', description: 'R.' },
    contracts: {
      w: { kind: 'capability', intent: 'W.', interface: { scopes: { 'w.a': { description: 'A.', sensitivity: 'low' }, 'w.b': { description: 'B.', sensitivity: 'low' } } } },
      ctl: { kind: 'control', intent: 'C.', interface: {}, surfaces: { visual: { support: 'full' }, voice: { support: 'full' } }, accessibility: { role: 'status' }, requires: [{ contract: 'w', scopes: ['w.a', 'w.b'] }] },
    },
  };
  const doc = (grants: Record<string, unknown>): Definition => ({
    oad: '0.2', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app.' }, uses: { catalogs: { r: { id: 'com.example.req', version: '^1.0.0' } } },
    capabilities: { one: { contract: 'r:w', description: 'One.' }, two: { contract: 'r:w', description: 'Two.' } },
    grants: grants as Definition['grants'],
    surfaces: { visual: { start: 'v', views: { v: { body: { control: 'r:ctl' } } } } },
  });
  const reg = new MemoryRegistry().add(req);
  assert.deepEqual(check(doc({ g: { capability: 'one', scopes: ['w.a', 'w.b'], reason: 'R.' } }), reg).diagnostics, []);
  assert.deepEqual(check(doc({ g: { capability: 'one', scopes: ['w.a'], reason: 'R.' }, h: { capability: 'two', scopes: ['w.b'], reason: 'R.' } }), reg).diagnostics.map((d) => d.code), ['grant.requiresUncovered']);
});

test('a list type at the end of a long chain of references is still known to be a list', () => {
  const types: Record<string, unknown> = {};
  for (let i = 0; i < 20_000; i++) types[`T${i}`] = i < 19_999 ? { $ref: `#/types/T${i + 1}` } : { type: 'number' };
  const doc = definition({ types: types as Definition['types'], state: { n: { type: 'T0', initial: 1 } }, actions: { a: { description: 'A.', steps: [{ append: 'state.n', value: 2 }] } } });
  assert.deepEqual(check(doc, registry).diagnostics.map((d) => `${d.code} ${d.pointer}`), ['write.notList /actions/a/steps/0/append']);
});

test('a scope given by use is never the scope of an event, and its operations are interactive or read', () => {
  const report = (scope: Record<string, unknown>, iface: Record<string, unknown>): string[] => checkCatalog({
    oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'C.' },
    contracts: { photos: { kind: 'capability', intent: 'Photos.', interface: { scopes: { 'photos.pick': { description: 'Choose photos.', sensitivity: 'low', ...scope } }, ...iface } } },
  }).diagnostics.map((d) => `${d.code} ${d.pointer}`);
  const use = { consent: 'use' };
  const op = (effect: string, interactive?: boolean) => ({ description: 'Do it.', scope: 'photos.pick', effect, ...(interactive === undefined ? {} : { interactive }) });
  const ev = () => ({ description: 'Happened.', scope: 'photos.pick' });
  // An event under such a scope.
  assert.deepEqual(report(use, { events: { added: ev() } }), ['contract.invalidConsent /contracts/photos/interface/events/added/scope']);
  // Operations that are not interactive: write and external are at fault, read is allowed.
  assert.deepEqual(report(use, { operations: { remove: op('write') } }), ['contract.invalidConsent /contracts/photos/interface/operations/remove/scope']);
  assert.deepEqual(report(use, { operations: { post: op('external', false) } }), ['contract.invalidConsent /contracts/photos/interface/operations/post/scope']);
  assert.deepEqual(report(use, { operations: { read: op('read') } }), []);
  // An interactive operation of any effect is allowed.
  assert.deepEqual(report(use, { operations: { a: op('read', true), b: op('write', true), c: op('external', true) } }), []);
  // Reported once for each event or operation at fault.
  assert.deepEqual(report(use, { operations: { a: op('write'), b: op('external'), c: op('read') }, events: { x: ev(), y: ev() } }).sort(), [
    'contract.invalidConsent /contracts/photos/interface/events/x/scope',
    'contract.invalidConsent /contracts/photos/interface/events/y/scope',
    'contract.invalidConsent /contracts/photos/interface/operations/a/scope',
    'contract.invalidConsent /contracts/photos/interface/operations/b/scope',
  ]);
  // A scope that is asked, explicitly or by default, is never reported.
  const everything = { operations: { a: op('write'), b: op('external'), c: op('read') }, events: { x: ev() } };
  assert.deepEqual(report({ consent: 'asked' }, everything), []);
  assert.deepEqual(report({}, everything), []);
  // An operation under an undeclared scope is reported as undeclared only.
  assert.deepEqual(report(use, { operations: { a: { ...op('write'), scope: 'photos.other' } } }), ['scope.undeclared /contracts/photos/interface/operations/a/scope']);
});

test('a capability with the background or egress trait has no scope given by use', () => {
  const report = (traits: string[], scopes: Record<string, unknown>): string[] => checkCatalog({
    oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'C.' },
    contracts: {
      photos: {
        kind: 'capability', intent: 'Photos.',
        interface: {
          traits,
          config: { origin: { type: 'string', description: 'Where requests go.' } },
          scopes,
          operations: { choose: { description: 'Choose a photo.', scope: Object.keys(scopes)[0]!, effect: 'read', interactive: true } },
        },
      },
    },
  } as never).diagnostics.map((d) => `${d.code} ${d.pointer}`);
  const scope = (consent?: string) => ({ description: 'Choose photos.', sensitivity: 'low', ...(consent === undefined ? {} : { consent }) });
  // Reported once for each scope given by use, at its consent.
  for (const trait of ['background', 'egress']) {
    assert.deepEqual(report([trait], { 'photos.pick': scope('use') }), ['contract.invalidConsent /contracts/photos/interface/scopes/photos.pick/consent'], trait);
    assert.deepEqual(report([trait, 'personal'], { 'photos.pick': scope('use'), 'photos.all': scope('asked'), 'photos.some': scope('use'), 'photos.more': scope() }).sort(), [
      'contract.invalidConsent /contracts/photos/interface/scopes/photos.pick/consent',
      'contract.invalidConsent /contracts/photos/interface/scopes/photos.some/consent',
    ], trait);
  }
  // Both traits together still report each scope once.
  assert.deepEqual(report(['background', 'egress'], { 'photos.pick': scope('use') }), ['contract.invalidConsent /contracts/photos/interface/scopes/photos.pick/consent']);
  // Without those traits, or with the scope asked, nothing is reported.
  assert.deepEqual(report([], { 'photos.pick': scope('use') }), []);
  assert.deepEqual(report(['personal'], { 'photos.pick': scope('use') }), []);
  assert.deepEqual(report(['background', 'egress'], { 'photos.pick': scope('asked'), 'photos.all': scope() }), []);
});

test('each main section names a declared view that takes no required input, listed once', () => {
  const label = (value: string) => ({ body: { control: 'ui:text', props: { value } } });
  const report = (navigation: unknown[]): string[] => check(definition({
    surfaces: {
      visual: {
        start: 'home',
        navigation: navigation as never,
        views: {
          home: label('Home'),
          search: { input: { q: { type: 'string', required: false }, page: { type: 'integer', default: 1 } }, ...label('Search') },
          record: { input: { id: { type: 'string' }, note: { type: 'string', required: false } }, ...label('Record') },
        },
      },
    },
  }), registry).diagnostics.map((d) => `${d.code} ${d.pointer}`);
  const entry = (view: string) => ({ view, label: view });
  assert.deepEqual(report([entry('home'), entry('search')]), []);
  assert.deepEqual(report([entry('home'), entry('reports')]), ['view.unknown /surfaces/visual/navigation/1/view']);
  assert.deepEqual(report([entry('back')]), ['view.unknown /surfaces/visual/navigation/0/view']);
  assert.deepEqual(report([entry('record')]), ['view.invalidNavigation /surfaces/visual/navigation/0/view']);
  // A view listed twice is reported at each entry after the first.
  assert.deepEqual(report([entry('home'), entry('search'), entry('home'), entry('home')]), [
    'view.invalidNavigation /surfaces/visual/navigation/2/view',
    'view.invalidNavigation /surfaces/visual/navigation/3/view',
  ]);
  // A view that needs input and is listed twice is reported once for each entry.
  assert.deepEqual(report([entry('record'), entry('record')]), [
    'view.invalidNavigation /surfaces/visual/navigation/0/view',
    'view.invalidNavigation /surfaces/visual/navigation/1/view',
  ]);
  const message = check(definition({ surfaces: { visual: { start: 'home', navigation: [entry('record')], views: { home: label('Home'), record: { input: { id: { type: 'string' } }, ...label('R') } } } } }), registry).diagnostics[0]!.message;
  assert.match(message, /record needs the input id/);
});

test('a main section may open its view with input, show a count, repeat for each element of a list, and sit in a group; its fields see the names of its each and never view', () => {
  const label = (value: string) => ({ body: { control: 'ui:text', props: { value } } });
  const report = (navigation: unknown[]): string[] => check(definition({
    types: { Channel: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' }, unread: { type: 'integer' } }, additionalProperties: false } },
    state: {
      channels: { type: 'Channel[]', initial: [] },
      heading: { type: 'string', initial: 'Channels' },
      total: { type: 'integer', initial: 0 },
      flag: { type: 'boolean', initial: false },
    },
    surfaces: {
      visual: {
        start: 'home',
        navigation: navigation as never,
        views: {
          home: label('Home'),
          channel: { input: { id: { type: 'string' }, tab: { type: 'string', required: false } }, ...label('Channel') },
          search: { input: { q: { type: 'string', required: false } }, ...label('Search') },
        },
      },
    },
  } as never), registry).diagnostics.map((d) => `${d.code} ${d.pointer}`);
  const repeated = { each: { in: 'state.channels', as: 'c', indexAs: 'i', key: 'c.id' }, view: 'channel', with: { id: '=c.id' }, label: '=c.name', count: '=default(c.unread, 0)', when: 'i < 50' };
  // Every form, valid: a section with with and a count, a repeated section, and a group whose heading is computed.
  assert.deepEqual(report([
    { view: 'home', label: 'Home', count: '=state.total' },
    { group: '=state.heading', when: 'state.flag', sections: [repeated, { view: 'search', label: 'Search', icon: 'search' }] },
    { view: 'channel', label: 'General', with: { id: 'general', tab: 'all' } },
    { view: 'search', label: 'Unread', with: { q: 'unread' } },
    { each: { in: 'state.channels' }, view: 'channel', with: { id: '=item.id' }, label: '=`${index + 1}. ${item.name}`' },
  ]), []);
  // with gives every required input and fits the view's input, as a navigate step's with does.
  assert.deepEqual(report([{ view: 'channel', label: 'C' }]), ['view.invalidNavigation /surfaces/visual/navigation/0/view']);
  assert.deepEqual(report([{ view: 'channel', label: 'C', with: { tab: 'all' } }]), ['field.missing /surfaces/visual/navigation/0/with']);
  assert.deepEqual(report([{ view: 'channel', label: 'C', with: { id: 'x', nope: 1 } }]), ['field.unknown /surfaces/visual/navigation/0/with/nope']);
  assert.deepEqual(report([{ view: 'channel', label: 'C', with: { id: 3 } }]), ['value.typeMismatch /surfaces/visual/navigation/0/with/id']);
  assert.deepEqual(report([{ group: 'G', sections: [{ each: { in: 'state.channels', as: 'c' }, view: 'channel', label: 'C', with: { id: '=c.unread' } }] }]), ['expression.typeMismatch /surfaces/visual/navigation/0/sections/0/with/id']);
  assert.deepEqual(report([{ view: 'channel', label: 'C', with: '=state.total' }]), ['expression.typeMismatch /surfaces/visual/navigation/0/with']);
  // Two plain sections name different views; with or each lets a view be named again.
  assert.deepEqual(report([{ view: 'home', label: 'A' }, { group: 'G', sections: [{ view: 'home', label: 'B' }] }]), ['view.invalidNavigation /surfaces/visual/navigation/1/sections/0/view']);
  assert.deepEqual(report([{ view: 'search', label: 'A' }, { view: 'search', label: 'B', with: {} }, { each: { in: 'state.channels' }, view: 'search', label: 'C' }]), []);
  assert.deepEqual(report([{ group: 'G', sections: [{ view: 'nowhere', label: 'X' }] }]), ['view.unknown /surfaces/visual/navigation/0/sections/0/view']);
  // count is a whole number not below zero, or null.
  assert.deepEqual(report([{ view: 'home', label: 'H', count: -1 }]), ['value.typeMismatch /surfaces/visual/navigation/0/count']);
  assert.deepEqual(report([{ view: 'home', label: 'H', count: 1.5 }]), ['value.typeMismatch /surfaces/visual/navigation/0/count']);
  assert.deepEqual(report([{ view: 'home', label: 'H', count: null }]), []);
  assert.deepEqual(report([{ view: 'home', label: 'H', count: '=state.heading' }]), ['expression.typeMismatch /surfaces/visual/navigation/0/count']);
  // A group's heading is a string; its when a boolean.
  assert.deepEqual(report([{ group: 7, sections: [{ view: 'home', label: 'H' }] }]), ['value.typeMismatch /surfaces/visual/navigation/0/group']);
  assert.deepEqual(report([{ group: '=state.total', sections: [{ view: 'home', label: 'H' }] }]), ['expression.typeMismatch /surfaces/visual/navigation/0/group']);
  assert.deepEqual(report([{ group: 'G', when: 'state.channels', sections: [{ view: 'home', label: 'H' }] }]), ['expression.typeMismatch /surfaces/visual/navigation/0/when']);
  // each.in is a list; its names reach label, when, with, count and key, typed by the list's element.
  assert.deepEqual(report([{ each: { in: 'state.heading' }, view: 'search', label: 'S' }]), ['expression.typeMismatch /surfaces/visual/navigation/0/each/in']);
  assert.deepEqual(report([{ each: { in: 'state.channels', as: 'c' }, view: 'channel', with: { id: '=c.id' }, label: '=c.nmae' }]), ['expression.unknownMember /surfaces/visual/navigation/0/label']);
  assert.deepEqual(report([{ each: { in: 'state.channels', as: 'c', indexAs: 'c' }, view: 'search', label: 'S' }]), ['name.collision /surfaces/visual/navigation/0/each/indexAs']);
  assert.deepEqual(report([{ each: { in: 'state.channels', as: 'state' }, view: 'search', label: 'S' }]), ['name.shadowsRoot /surfaces/visual/navigation/0/each/as', 'schema.invalid /surfaces/visual/navigation/0/each/as']);
  // Names an each binds are seen by its own section only, never by the next one or a group's heading.
  assert.deepEqual(report([{ each: { in: 'state.channels', as: 'c' }, view: 'search', label: 'S' }, { view: 'home', label: '=c.name' }]), ['expression.unknownRoot /surfaces/visual/navigation/1/label']);
  // No field of a section or a group reads view.
  for (const [field, value] of [['label', '=view.id'], ['when', 'view.id == 1'], ['count', '=size(view.id)'], ['with', { id: '=view.id' }]] as const) {
    const codes = report([{ view: 'channel', label: 'C', with: { id: 'x' }, [field]: value }]);
    assert.ok(codes.some((c) => c.startsWith('expression.unknownRoot ') && c.includes(`/surfaces/visual/navigation/0/${field}`)), `${field}: ${codes.join(', ')}`);
  }
  assert.ok(report([{ group: '=view.id', sections: [{ view: 'home', label: 'H' }] }]).includes('expression.unknownRoot /surfaces/visual/navigation/0/group'));
  assert.ok(report([{ group: 'G', when: 'c.id == 1', sections: [{ each: { in: 'state.channels', as: 'c' }, view: 'search', label: 'S' }] }]).includes('expression.unknownRoot /surfaces/visual/navigation/0/when'));
});
