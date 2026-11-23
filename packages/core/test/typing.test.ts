import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANY, BOOLEAN, NULL, NUMBER, STRING, isCompatible, listOf, mapOf, mapOfRest, sameType, typeFromRef, unionAll } from '@openappdefinition/expr';
import type { MapType, StaticType } from '@openappdefinition/expr';
import { MemoryRegistry, TypeComparer, USER_TYPE, check, definitionTypeContext, staticTypes, unionMany } from '../src/index.ts';
import type { Catalog, Definition, Diagnostic } from '../src/index.ts';

// The comparer

const named = (types: Record<string, unknown>) => (ref: unknown): StaticType => typeFromRef(ref, (name) => types[name.replace(/^#\/types\//, '')]);

test('the comparer agrees with the compatibility of expressions.md on small types', () => {
  const tree = named({ Tree: { type: 'object', properties: { name: { type: 'string' }, kids: { type: 'array', items: { $ref: '#/types/Tree' } } }, additionalProperties: false } });
  const looseTree = named({ Tree: { type: 'object', properties: { name: { type: 'string' }, kids: { type: 'array', items: { $ref: '#/types/Tree' } } } } });
  const types: StaticType[] = [
    ANY,
    NULL,
    BOOLEAN,
    NUMBER,
    STRING,
    listOf(NUMBER),
    listOf(STRING),
    listOf(ANY),
    listOf(listOf(NUMBER)),
    mapOf({}),
    mapOf({ a: NUMBER }),
    mapOf({ a: STRING }),
    mapOf({ a: NUMBER, b: STRING }),
    mapOf({ a: NUMBER }, STRING),
    mapOfRest(NUMBER),
    mapOfRest(ANY),
    mapOf({ a: mapOf({ b: NUMBER }) }),
    mapOf({ a: mapOf({ b: STRING }) }),
    tree('Tree'),
    looseTree('Tree'),
    tree('Tree[]'),
    unionAll([mapOf({ a: NUMBER }), mapOf({ b: STRING })]),
  ];
  for (const v of types) {
    for (const d of types) {
      const expected = isCompatible(v, d) ? 'compatible' : 'incompatible';
      assert.equal(new TypeComparer().compare(v, d), expected, `${JSON.stringify(v.kind)} against ${JSON.stringify(d.kind)}`);
    }
  }
});

test('the comparer ends on types that refer to themselves and to each other', () => {
  const ring = (n: number, member: StaticType): MapType[] => {
    const nodes: MapType[] = [];
    for (let i = 0; i < n; i++) nodes.push(mapOf({ value: member, next: () => nodes[(i + 1) % n]! }));
    return nodes;
  };
  const a = ring(2, NUMBER);
  const b = ring(3, NUMBER);
  const c = ring(5, STRING);
  const comparer = new TypeComparer();
  assert.equal(comparer.compare(a[0]!, b[0]!), 'compatible');
  assert.equal(comparer.compare(a[0]!, c[0]!), 'incompatible');
  // Mutually referring named types.
  const mutual = named({
    A: { type: 'object', properties: { b: { $ref: '#/types/B' }, n: { type: 'number' } }, additionalProperties: false },
    B: { type: 'object', properties: { a: { $ref: '#/types/A' } }, additionalProperties: false },
  });
  assert.equal(comparer.compare(mutual('A'), mutual('A')), 'compatible');
  assert.equal(comparer.compare(mutual('A'), mutual('B')), 'incompatible');
});

test('a comparison that would go deeper than its limit is not decided, rather than taken as compatible', () => {
  // Rings of 37 and 29 types meet again only after 1073 steps.
  const ring = (n: number): MapType[] => {
    const nodes: MapType[] = [];
    for (let i = 0; i < n; i++) nodes.push(mapOf({ next: () => nodes[(i + 1) % n]! }));
    return nodes;
  };
  assert.equal(new TypeComparer().compare(ring(37)[0]!, ring(29)[0]!), 'incomplete');
  // A difference found before the limit is still certain.
  let deepA: StaticType = NUMBER;
  let deepB: StaticType = STRING;
  for (let i = 0; i < 2000; i++) {
    deepA = listOf(deepA);
    deepB = listOf(deepB);
  }
  assert.equal(new TypeComparer().compare(mapOf({ a: NUMBER, b: deepA }), mapOf({ a: STRING, b: deepB })), 'incompatible');
  assert.equal(new TypeComparer().compare(deepA, deepB), 'incomplete');
});

test('a comparison past the pairs it may examine is not decided', () => {
  const wide = (member: StaticType): MapType => {
    const members: Record<string, StaticType> = {};
    for (let i = 0; i < 100; i++) members[`m${i}`] = mapOf({ x: member });
    return mapOf(members);
  };
  assert.equal(new TypeComparer(50).compare(wide(NUMBER), wide(NUMBER)), 'incomplete');
  assert.equal(new TypeComparer(1000).compare(wide(NUMBER), wide(NUMBER)), 'compatible');
  // The budget of a comparer is shared by its comparisons.
  const shared = new TypeComparer(1000, 150);
  assert.equal(shared.compare(wide(NUMBER), wide(NUMBER)), 'compatible');
  assert.equal(shared.examined, 101);
  assert.equal(shared.compare(wide(NUMBER), wide(NUMBER)), 'incomplete');
});

test('the comparer compares each pair of types once, however many places compare them', () => {
  let reads = 0;
  const big = (): MapType => {
    const names = Array.from({ length: 500 }, (_, i) => `p${i}`);
    const inner = mapOf({ v: NUMBER });
    return {
      kind: 'map',
      closed: true,
      rest: ANY,
      names: () => names,
      member: (n: string) => {
        reads++;
        return names.includes(n) ? inner : undefined;
      },
    };
  };
  const a = big();
  const b = big();
  const comparer = new TypeComparer();
  for (let i = 0; i < 200; i++) assert.equal(comparer.compare(listOf(a), listOf(b)), 'compatible');
  // One full comparison reads each member of both types once; the other 199 read nothing.
  assert.equal(reads, 1000);
});

test('unionMany gives the union, whatever the number of parts', () => {
  const parts: StaticType[] = [];
  for (let i = 0; i < 1000; i++) parts.push(mapOf({ [`k${i % 50}`]: i % 2 === 0 ? NUMBER : NUMBER, shared: STRING }));
  const u = unionMany(parts) as MapType;
  assert.equal(u.kind, 'map');
  assert.equal(u.closed, true);
  assert.equal(u.names().length, 51);
  assert.equal(u.member('shared'), STRING);
  assert.equal(u.member('k7'), NUMBER);
  assert.equal(u.member('nope'), undefined);
  assert.ok(sameType(unionMany(parts.slice(0, 10)), unionAll(parts.slice(0, 10))));
  assert.equal(unionMany([NUMBER, NULL, NUMBER]), NUMBER);
  assert.equal(unionMany([NUMBER, STRING]), ANY);
  assert.equal(unionMany([...parts, ANY]), ANY);
  assert.equal(unionMany([]), NULL);
});

test('user refers to itself through onBehalfOf', () => {
  const onBehalf = USER_TYPE.member('onBehalfOf') as MapType;
  assert.equal(onBehalf, USER_TYPE);
  assert.deepEqual(USER_TYPE.names(), ['id', 'kind', 'name', 'roles', 'onBehalfOf', 'person']);
});

// Static types in a definition

const catalog: Catalog = {
  oadCatalog: '0.2',
  id: 'com.example.typed',
  version: '1.0.0',
  meta: { name: 'Typed', description: 'Controls and a store with closed types.' },
  types: {
    Item: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } }, additionalProperties: false },
    Pair: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, additionalProperties: false },
  },
  contracts: {
    box: { kind: 'control', intent: 'Group.', interface: { children: 'many' }, surfaces: { visual: { support: 'full' }, voice: { support: 'full' } }, accessibility: { role: 'group' } },
    text: {
      kind: 'control',
      intent: 'Text.',
      interface: { props: { value: { type: 'string' } } },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'paragraph' },
    },
    pairs: {
      kind: 'control',
      intent: 'Edit a pair.',
      interface: { props: { pair: { type: 'Pair?', bindable: true, required: false } }, outputs: { last: { type: 'Pair?' } } },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'group' },
    },
    store: {
      kind: 'capability',
      intent: 'Store.',
      interface: {
        operations: { get: { description: 'Get.', input: { id: { type: 'string' } }, output: 'Item', scope: 'store.read', effect: 'read' } },
        scopes: { 'store.read': { description: 'Read.', sensitivity: 'low' } },
      },
    },
  },
};
const registry = new MemoryRegistry().add(catalog);

function definition(extra: Partial<Definition> & Record<string, unknown>): Definition {
  return { oad: '0.2', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app.' }, uses: { catalogs: { ui: { id: 'com.example.typed', version: '^1.0.0' } } }, ...extra } as Definition;
}

const found = (list: Diagnostic[]): string[] => list.map((d) => `${d.code} ${d.pointer}`);

const store = { contract: 'ui:store', description: 'Items.' };
const read = { capability: 'store', scopes: ['store.read'], reason: 'Read items.' };

test('an unknown name that a reference rule covers is reported once, by that rule', () => {
  const { diagnostics } = check(definition({
    state: {
      goal: { type: 'number', initial: 1 },
      a: { type: 'number', derive: 'state.goall + 1' },
      b: { type: 'string', derive: "sources.goal.status + ''" },
      c: { type: 'number', derive: "state['goall']" },
    },
    actions: { act: { description: 'Act.', input: { n: { type: 'number' } }, allow: 'input.m > 0', steps: [] } },
  }), registry);
  assert.deepEqual(found(diagnostics).sort(), [
    'reference.notSourced /state/b/derive',
    'reference.unknownInput /actions/act/allow',
    'reference.unknownState /state/a/derive',
    'reference.unknownState /state/c/derive',
  ]);
});

test('a macro variable named like a root is typed as the variable, and an unknown member of it is reported', () => {
  const { diagnostics } = check(definition({
    types: { Line: { type: 'object', properties: { qty: { type: 'number' } }, additionalProperties: false } },
    state: {
      lines: { type: 'Line[]', initial: [] },
      total: { type: 'number', derive: 'state.lines.sumBy(state, state.qyt)' },
      fine: { type: 'number', derive: 'state.lines.sumBy(state, state.qty)' },
    },
  }), registry);
  assert.deepEqual(found(diagnostics), ['expression.unknownMember /state/total/derive']);
});

test('what is not certain is not reported (the worked examples of expressions.md)', () => {
  const { diagnostics } = check(definition({
    types: {
      Transaction: { type: 'object', required: ['id', 'amount', 'date'], properties: { id: { type: 'string' }, memo: { type: 'string' }, amount: { type: 'number' }, date: { type: 'string', format: 'date' } }, additionalProperties: false },
    },
    state: {
      goal: { type: 'number', initial: 1 },
      note: { type: 'string?', initial: null },
      deposits: { type: 'Transaction[]', initial: [] },
      extra: { type: 'any', initial: null },
      settings: { type: { type: 'object' }, initial: {} },
      a: { type: 'boolean', derive: 'state.deposits[0].memo.size() > 0' },
      b: { type: 'string', derive: "state.note + '!'" },
      c: { type: 'number', derive: 'state.extra.anything + 1' },
      d: { type: 'any', derive: 'state.settings.theme' },
      e: { type: 'number', derive: 'state.goal + state.extra' },
      f: { type: 'number', derive: "type(state.extra) == 'string' ? state.extra.size() : 0" },
      g: { type: 'string', derive: '`${state.goal} left`' },
      h: { type: 'integer', derive: 'state.goal / 2' },
    },
    actions: { act: { description: 'Act.', input: { label: { type: 'string' } }, steps: [{ set: 'state.goal', to: '=null' }, { set: 'state.note', to: '=input.label' }] } },
  }), registry);
  assert.deepEqual(diagnostics, []);
});

test('the reported worked examples of expressions.md, each once', () => {
  const { diagnostics } = check(definition({
    types: { Transaction: { type: 'object', properties: { id: { type: 'string' }, memo: { type: 'string' }, amount: { type: 'number' } }, additionalProperties: false } },
    state: {
      goal: { type: 'number', initial: 1 },
      deposits: { type: 'Transaction[]', initial: [] },
      a: { type: 'any', derive: 'state.deposits.map(d, d.amont)' },
      b: { type: 'any', derive: "state.goal + ' left'" },
      c: { type: 'any', derive: 'state.deposits.sumBy(d, d.memo)' },
      d: { type: 'any', derive: 'state.deposits.filter(d, d.amount)' },
      e: { type: 'any', derive: 'size(state.goal)' },
      f: { type: 'any', derive: '{a: 1}.b' },
    },
    actions: { act: { description: 'Act.', input: { amount: { type: 'number' } }, allow: 'input.amount > 0 && input.amount', steps: [] } },
  }), registry);
  assert.deepEqual(found(diagnostics), [
    'expression.typeMismatch /actions/act/allow',
    'expression.unknownMember /state/a/derive',
    'expression.typeMismatch /state/b/derive',
    'expression.typeMismatch /state/c/derive',
    'expression.typeMismatch /state/d/derive',
    'expression.typeMismatch /state/e/derive',
    'expression.unknownMember /state/f/derive',
  ]);
});

test('roots are typed at every position', () => {
  const { diagnostics } = check(definition({
    capabilities: { store },
    grants: { read: { ...read, where: "input.id != ''" } },
    state: {
      goal: { type: 'number', initial: 1 },
      item: { type: 'ui:Item?', source: { call: 'store.get', with: { id: 'a' } } },
      a: { type: 'any', derive: 'sources.item.stauts' },
      b: { type: 'any', derive: 'capabilities.store.availble' },
      c: { type: 'any', derive: 'flows.tour.stat' },
      d: { type: 'any', derive: 'user.onBehalfOf.onBehalfOf.person.nme' },
      e: { type: 'any', derive: 'env.host.nme' },
      f: { type: 'any', derive: 'grants.read.hld' },
      g: { type: 'any', derive: 'sources.item.error.cod' },
    },
    flows: { tour: { description: 'A tour.', initial: 'a', states: { a: { on: { go: { to: 'b' } } }, b: { final: true } } } },
    actions: { act: { description: 'Act.', output: 'number', steps: [{ return: 1 }] } },
    rules: {
      onAct: { description: 'After act.', when: { event: 'action:act' }, if: 'event.output.x > 0', do: [] },
      onTour: { description: 'After the tour.', when: { event: 'flow:tour' }, if: "event.too == 'b'", do: [] },
    },
    surfaces: {
      voice: { intents: { go: { action: 'act', examples: ['go'], reply: '=`${output.x}`' } }, announce: { 'flow:tour': '=`${event.form}`' } },
    },
  }), registry);
  assert.deepEqual(found(diagnostics), [
    'expression.unknownMember /rules/onTour/if',
    'expression.typeMismatch /rules/onAct/if',
    'expression.unknownMember /state/a/derive',
    'expression.unknownMember /state/b/derive',
    'expression.unknownMember /state/c/derive',
    'expression.unknownMember /state/d/derive',
    'expression.unknownMember /state/e/derive',
    'expression.unknownMember /state/f/derive',
    'expression.unknownMember /state/g/derive',
    'expression.unknownMember /surfaces/voice/announce/flow:tour',
    'expression.typeMismatch /surfaces/voice/intents/go/reply',
  ].sort((x, y) => (x.split(' ')[1]! < y.split(' ')[1]! ? -1 : x.split(' ')[1]! > y.split(' ')[1]! ? 1 : 0)));
});

test('each grant request is typed as held and declined, both boolean', () => {
  const derive = (expr: string): string[] => found(check(definition({
    capabilities: { store },
    grants: { read },
    state: { flag: { type: 'boolean', derive: expr } },
  }), registry).diagnostics);
  assert.deepEqual(derive('grants.read.held'), []);
  assert.deepEqual(derive('grants.read.declined'), []);
  assert.deepEqual(derive('!grants.read.declined && !grants.read.held'), []);
  assert.deepEqual(derive("grants.read['declined']"), []);
  assert.deepEqual(derive('grants.read.declined + 1'), ['expression.typeMismatch /state/flag/derive']);
  assert.deepEqual(derive('grants.read.asked'), ['expression.unknownMember /state/flag/derive']);
  assert.deepEqual(derive('grants.read.decline'), ['expression.unknownMember /state/flag/derive']);
  assert.deepEqual(derive('grants.write.declined'), ['expression.unknownMember /state/flag/derive']);
});

test('a main section: a computed label is a string, a condition a boolean, a literal label a string, and view is not in scope', () => {
  const run = (entry: Record<string, unknown>): string[] => found(check(definition({
    state: { count: { type: 'number', initial: 0 }, names: { type: 'string[]', initial: [] } },
    surfaces: { visual: { start: 'home', navigation: [{ view: 'home', ...entry } as never], views: { home: { body: { control: 'ui:box' } } } } },
  }), registry).diagnostics);
  assert.deepEqual(run({ label: '=`Home (${state.count})`', when: 'state.count > 0' }), []);
  assert.deepEqual(run({ label: '=state.names[0]', when: "'admin' in user.roles" }), []);
  assert.deepEqual(run({ label: 'Home' }), []);
  assert.deepEqual(run({ label: '==Home' }), []);
  assert.deepEqual(run({ label: '=state.count' }), ['expression.typeMismatch /surfaces/visual/navigation/0/label']);
  assert.deepEqual(run({ label: '=state.names' }), ['expression.typeMismatch /surfaces/visual/navigation/0/label']);
  assert.deepEqual(run({ label: 7 }), ['value.typeMismatch /surfaces/visual/navigation/0/label']);
  assert.deepEqual(run({ label: { text: 'Home' } }), ['value.typeMismatch /surfaces/visual/navigation/0/label']);
  assert.deepEqual(run({ label: 'Home', when: 'state.count' }), ['expression.typeMismatch /surfaces/visual/navigation/0/when']);
  // A main section sees the base roots and no view.
  assert.deepEqual(run({ label: '=view.title' }), ['expression.unknownRoot /surfaces/visual/navigation/0/label']);
  assert.deepEqual(run({ label: 'Home', when: 'view.open' }), ['expression.unknownRoot /surfaces/visual/navigation/0/when']);
  assert.deepEqual(run({ label: 'Home', when: 'input.x' }), ['expression.unknownRoot /surfaces/visual/navigation/0/when']);
  // Every reference rule applies.
  assert.deepEqual(run({ label: '=state.cuont' }), ['reference.unknownState /surfaces/visual/navigation/0/label']);
  assert.deepEqual(run({ label: 'Home', when: 'flows.tour.state == "a"' }), ['reference.unknownFlow /surfaces/visual/navigation/0/when']);
  assert.deepEqual(run({ label: '=nope(1)' }), ['expression.unknownFunction /surfaces/visual/navigation/0/label']);
});

test('the local name of a step with orElse is the union of its output and its fallback', () => {
  const steps = (orElse: unknown): unknown[] => [{ call: 'store.get', with: { id: 'a' }, as: 'x', ...(orElse === undefined ? {} : { orElse }) }, { set: 'state.name', to: '=x.nme' }];
  const run = (orElse: unknown): string[] => found(check(definition({
    capabilities: { store },
    grants: { read },
    state: { name: { type: 'any', initial: null } },
    actions: { act: { description: 'Act.', steps: steps(orElse) as never } },
  }), registry).diagnostics);
  assert.deepEqual(run(undefined), ['expression.unknownMember /actions/act/steps/1/to']);
  assert.deepEqual(run(null), ['expression.unknownMember /actions/act/steps/1/to']);
  // The fallback names its own members, so the union is still closed.
  assert.deepEqual(run({ id: '', name: '' }), ['expression.unknownMember /actions/act/steps/1/to']);
  assert.deepEqual(run({ nme: '' }), []);
  // A map and a string have no common kind, so nothing is known.
  assert.deepEqual(run('none'), []);
});

test('a patch compares its literal members as values and its computed members as types, each once', () => {
  const { diagnostics } = check(definition({
    types: { Line: { type: 'object', properties: { id: { type: 'string' }, qty: { type: 'number' }, note: { type: 'string' } }, additionalProperties: false } },
    state: { lines: { type: 'Line[]', initial: [] } },
    actions: {
      act: {
        description: 'Act.',
        steps: [
          { patch: 'state.lines', where: 'item.qty > 0', with: { qty: 'many', note: '=item.qty' } },
          { patch: 'state.lines', where: 'item.qty > 0', with: { qty: 1, note: '=`${item.qty}`' } },
          { patch: 'state.lines', where: 'item.qty > 0', with: '={qty: item.note}' },
          { patch: 'state.lines', where: 'item.qty > 0', with: '={qty: item.qty}' },
        ],
      },
    },
  }), registry);
  assert.deepEqual(found(diagnostics), [
    'expression.typeMismatch /actions/act/steps/0/with',
    'value.typeMismatch /actions/act/steps/0/with/qty',
    'expression.typeMismatch /actions/act/steps/2/with',
  ]);
});

test('a binding needs compatible types both ways', () => {
  const run = (target: string): string[] => found(check(definition({
    types: { Wide: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' }, c: { type: 'number' } }, additionalProperties: false }, Narrow: { type: 'object', properties: { a: { type: 'number' } }, additionalProperties: false } },
    state: { wide: { type: 'Wide?', initial: null }, narrow: { type: 'Narrow?', initial: null }, open: { type: { type: 'object' }, initial: {} } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'ui:pairs', bind: { pair: target } } } } } },
  }), registry).diagnostics);
  // A pair written into a narrower closed type, or a wider closed type read into the pair, fails one way.
  assert.deepEqual(run('state.narrow'), ['expression.typeMismatch /surfaces/visual/views/home/body/bind/pair']);
  assert.deepEqual(run('state.wide'), ['expression.typeMismatch /surfaces/visual/views/home/body/bind/pair']);
  assert.deepEqual(run('state.open'), []);
});

test('a can input map literal is compared member by member, with the names bound around the call typed', () => {
  const run = (expr: string): string[] => found(check(definition({
    types: { Row: { type: 'object', properties: { qty: { type: 'integer' }, name: { type: 'string' } }, additionalProperties: false } },
    state: { goal: { type: 'number', initial: 1 }, list: { type: 'string[]', initial: [] }, rows: { type: 'Row[]', initial: [] }, grid: { type: { type: 'array', items: { type: 'array', items: { $ref: '#/types/Row' } } }, initial: [] } },
    actions: { add: { description: 'Add.', input: { amount: { type: 'number' } }, steps: [] } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'ui:text', props: { value: `=${expr}` } } } } } },
  }), registry).diagnostics);
  assert.deepEqual(run("`${can('add', { amount: 'x' })}`"), ['expression.typeMismatch /surfaces/visual/views/home/body/props/value']);
  assert.deepEqual(run("`${can('add', { amount: state.goal })}`"), []);
  // Members that read list-macro and let variables are typed with those variables bound.
  assert.deepEqual(run("`${state.list.all(s, can('add', { amount: size(s) }))}`"), []);
  assert.deepEqual(run("`${state.list.all(s, can('add', { amount: s }))}`"), ['expression.typeMismatch /surfaces/visual/views/home/body/props/value']);
  assert.deepEqual(run("`${size(state.rows.filter(r, can('add', { 'amount': r.name })))}`"), ['expression.typeMismatch /surfaces/visual/views/home/body/props/value']);
  assert.deepEqual(run("`${size(state.rows.filter(r, can('add', { 'amount': r.qty })))}`"), []);
  assert.deepEqual(run("`${let(row, state.rows[0], can('add', { amount: row.name }))}`"), ['expression.typeMismatch /surfaces/visual/views/home/body/props/value']);
  assert.deepEqual(run("`${state.grid.all(line, line.exists(cell, can('add', { amount: cell.name })))}`"), ['expression.typeMismatch /surfaces/visual/views/home/body/props/value']);
  // One diagnostic for each wrong member.
  assert.equal(check(definition({
    state: { list: { type: 'string[]', initial: [] } },
    actions: { add: { description: 'Add.', input: { amount: { type: 'number' }, n: { type: 'number' } }, steps: [] } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'ui:text', props: { value: "=`${state.list.all(s, can('add', { amount: s, n: s }))}`" } } } } } },
  }), registry).diagnostics.length, 2);
});

test('an each that names its element leaves item as the element of the collection flow', () => {
  const { diagnostics } = check(definition({
    types: { Order: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' } }, additionalProperties: false } },
    state: { orders: { type: 'Order[]', initial: [] }, words: { type: 'string[]', initial: [] }, log: { type: 'string[]', initial: [] } },
    flows: {
      ship: {
        description: 'Ship.',
        over: { collection: 'state.orders', key: 'id', field: 'status' },
        initial: 'open',
        states: {
          open: { on: { go: { to: 'done', do: [{ each: 'state.words', as: 'w', do: [{ append: 'state.log', value: '=`${item.id} ${w} ${index}`' }] }] } } },
          done: { final: true },
        },
      },
    },
  }), registry);
  assert.deepEqual(diagnostics, []);
});

test('a literal through a type of alternatives is checked by its kind', () => {
  const { diagnostics } = check(definition({
    types: { Choice: { oneOf: [{ type: 'object', properties: { n: { type: 'number' } }, additionalProperties: false }, { type: 'object', properties: { s: { type: 'string' } }, additionalProperties: false }] } },
    state: { choice: { type: 'Choice?', initial: null } },
    actions: { act: { description: 'Act.', steps: [{ set: 'state.choice.n', to: 'one' }, { set: 'state.choice.s', to: 'one' }, { set: 'state.choice.t', to: 1 }] } },
  }), registry);
  assert.deepEqual(found(diagnostics), ['value.typeMismatch /actions/act/steps/0/to', 'expression.unknownMember /actions/act/steps/2/set']);
});

test('types that refer to themselves and to each other are typed as far as expressions read them', () => {
  const { diagnostics } = check(definition({
    types: {
      Node: { type: 'object', properties: { name: { type: 'string' }, kids: { type: 'array', items: { $ref: '#/types/Node' } }, owner: { $ref: '#/types/Person' } }, additionalProperties: false },
      Person: { type: 'object', properties: { name: { type: 'string' }, root: { $ref: '#/types/Node' } }, additionalProperties: false },
      Copy: { type: 'object', properties: { name: { type: 'string' }, kids: { type: 'array', items: { $ref: '#/types/Copy' } }, owner: { $ref: '#/types/Person' } }, additionalProperties: false },
    },
    state: {
      tree: { type: 'Node?', initial: null },
      copy: { type: 'Copy?', derive: 'state.tree' },
      deep: { type: 'string', derive: 'state.tree.kids[0].owner.root.kids[1].owner.root.name' },
      typo: { type: 'string', derive: 'state.tree.kids[0].owner.root.nme' },
    },
  }), registry);
  assert.deepEqual(found(diagnostics), ['expression.unknownMember /state/typo/derive']);
});

test('a comparison that reaches its limit is not certain, so it reports nothing', () => {
  // Two rings of named types, of 37 and 29 members, are compatible, but a comparison meets the same pair again only after 1073 steps.
  const types: Record<string, unknown> = {};
  for (let i = 0; i < 37; i++) types[`A${i}`] = { type: 'object', properties: { next: { $ref: `#/types/A${(i + 1) % 37}` } }, additionalProperties: false };
  for (let i = 0; i < 29; i++) types[`B${i}`] = { type: 'object', properties: { next: { $ref: `#/types/B${(i + 1) % 29}` } }, additionalProperties: false };
  const { diagnostics } = check(definition({ types: types as never, state: { a: { type: 'A0?', initial: null }, b: { type: 'B0?', derive: 'state.a' } } }), registry);
  assert.deepEqual(diagnostics, []);
  // The same rings with a member of a different kind are still found incompatible before the limit.
  types['B0'] = { type: 'object', properties: { next: { $ref: '#/types/B1' }, x: { type: 'string' } }, additionalProperties: false };
  types['A0'] = { type: 'object', properties: { next: { $ref: '#/types/A1' }, x: { type: 'number' } }, additionalProperties: false };
  assert.deepEqual(found(check(definition({ types: types as never, state: { a: { type: 'A0?', initial: null }, b: { type: 'B0?', derive: 'state.a' } } }), registry).diagnostics), ['expression.typeMismatch /state/b/derive']);
});

test('the same definition gives the same diagnostics every time', () => {
  const doc = definition({
    types: { Line: { type: 'object', properties: { id: { type: 'string' }, qty: { type: 'number' } }, additionalProperties: false } },
    state: {
      lines: { type: 'Line[]', initial: [] },
      a: { type: 'any', derive: 'state.lines.map(l, l.qyt) + state.lines.filter(l, l.qty)' },
      b: { type: 'number', derive: 'state.lines.map(l, {x: l.id, y: l.qty})' },
      c: { type: 'string', derive: "[{a: 1}, {b: 'x'}][0].c" },
    },
    actions: { act: { description: 'Act.', input: { id: { type: 'string' } }, steps: [{ set: 'state.lines[idd=input.id].qyt', to: '=input.id' }] } },
  });
  const first = check(doc, registry).diagnostics;
  assert.ok(first.length >= 5);
  for (let i = 0; i < 3; i++) assert.deepEqual(check(structuredClone(doc), registry).diagnostics, first);
});

test('inside a slot of a control that did not resolve, every name may be a slot variable, so nothing is typed', () => {
  const { diagnostics } = check(definition({
    uses: { catalogs: { ui: { id: 'com.example.typed', version: '^1.0.0' }, gone: { id: 'com.example.gone', version: '^1.0.0' } } },
    types: { Line: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false } },
    state: { lines: { type: 'Line[]', initial: [] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'ui:box',
              each: { in: 'state.lines', key: 'item.id' },
              children: [{ control: 'gone:table', slots: { row: { control: 'ui:text', props: { value: '=item.label' } } } }],
            },
          },
        },
      },
    },
  }), registry);
  assert.deepEqual(found(diagnostics), ['uses.catalogNotFound /uses/catalogs/gone']);
});

test('a large oneOf or enum gives the same static type as its union, built in groups', () => {
  const oneOf = Array.from({ length: 1500 }, (_, i) => ({ type: 'object', properties: { [`p${i % 700}`]: { type: 'number' }, kind: { const: `k${i}` } }, additionalProperties: false }));
  const values = Array.from({ length: 1500 }, (_, i) => ({ [`p${i % 700}`]: i, kind: `k${i}` }));
  const types = staticTypes(definitionTypeContext({ oad: '0.2', id: 'com.example.x', version: '1.0.0', meta: { name: 'X', description: 'X.' } } as Definition));
  for (const schema of [{ oneOf }, { enum: values }, { type: 'object', properties: { nested: { oneOf } } }]) {
    const grouped = types.fromRef(schema);
    const plain = typeFromRef(schema);
    assert.ok(sameType(grouped, plain));
    assert.notEqual(grouped, plain);
  }
  const u = types.fromRef({ oneOf }) as MapType;
  assert.equal(u.closed, true);
  assert.equal(u.names().length, 701);
  assert.equal(u.member('p699'), NUMBER);
  // A small list is used as it is written.
  assert.ok(sameType(types.fromRef({ oneOf: oneOf.slice(0, 3) }), typeFromRef({ oneOf: oneOf.slice(0, 3) })));
});

test('an output is only written by its control, so only its type is compared with the target', () => {
  const run = (target: string): string[] => found(check(definition({
    types: { Wide: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' }, c: { type: 'number' } }, additionalProperties: false }, Narrow: { type: 'object', properties: { a: { type: 'number' } }, additionalProperties: false } },
    state: { wide: { type: 'Wide?', initial: null }, narrow: { type: 'Narrow?', initial: null }, word: { type: 'string?', initial: null } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'ui:pairs', bind: { last: target } } } } } },
  }), registry).diagnostics);
  // Written into a wider closed type: every member the output names has a place there.
  assert.deepEqual(run('state.wide'), []);
  assert.deepEqual(run('state.narrow'), ['expression.typeMismatch /surfaces/visual/views/home/body/bind/last']);
  assert.deepEqual(run('state.word'), ['expression.typeMismatch /surfaces/visual/views/home/body/bind/last']);
});

test('what an action or a code module gives back, when it declares no output', () => {
  const run = (extra: Record<string, unknown>, steps: unknown[], reply?: string): string[] => found(check(definition({
    state: { n: { type: 'any', initial: null } },
    code: { score: { description: 'Scores.', runtime: 'js', input: {}, source: 'export default () => ({ score: 1, bonus: 2 })' }, typed: { description: 'Typed.', runtime: 'js', input: {}, output: 'number', source: 'export default () => 1' } },
    grants: { scoring: { code: 'score', reason: 'Scores.' }, typing: { code: 'typed', reason: 'Types.' } },
    actions: {
      quiet: { description: 'Gives nothing back.', steps: [] },
      gives: { description: 'Returns without declaring an output.', steps: [{ if: 'true', then: [{ return: { score: 1, bonus: 2 } }] }] },
      act: { description: 'Act.', steps: steps as never },
      ...extra,
    },
    ...(reply === undefined ? {} : { surfaces: { voice: { intents: { go: { action: 'gives', examples: ['go'], reply } , stay: { action: 'quiet', examples: ['stay'], reply: "=`${default(output, {score: 0}).bonus}`" } } } } }),
  }), registry).diagnostics);
  // A module without an output gives back anything: a read beyond the fallback's shape is not refused.
  assert.deepEqual(run({}, [{ code: 'score', as: 'r', orElse: { score: 0 } }, { set: 'state.n', to: '=default(r.bonus, 0)' }]), []);
  // A declared output is still known.
  assert.deepEqual(run({}, [{ code: 'typed', as: 'r' }, { set: 'state.n', to: '=r.bonus' }]), ['expression.typeMismatch /actions/act/steps/1/to']);
  // An action without an output that returns gives back anything, as run, as output and in a reply.
  assert.deepEqual(run({}, [{ run: 'gives', as: 'r', orElse: { score: 0 } }, { set: 'state.n', to: '=default(r.bonus, 0)' }]), []);
  // An action without an output and without a return gives back null, so the fallback's shape is certain.
  assert.deepEqual(run({}, [{ run: 'quiet', as: 'r', orElse: { score: 0 } }, { set: 'state.n', to: '=r.bonus' }]), ['expression.unknownMember /actions/act/steps/1/to']);
  assert.deepEqual(run({}, [], "=`${default(output, {score: 0}).bonus}`"), ['expression.unknownMember /surfaces/voice/intents/stay/reply']);
});
