import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DIAGNOSTIC_CODES, MemoryRegistry, check, checkCatalog, checkDesign, expressionSites, staticValue } from '../src/index.ts';
import type { Catalog, Definition } from '../src/index.ts';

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
  const bind = sites.find((s) => s.pointer.endsWith('/on/select/set'))!;
  assert.equal(bind.kind, 'path');
  assert.deepEqual(bind.roots, ['state']);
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
