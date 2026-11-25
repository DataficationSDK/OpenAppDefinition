import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ROOTS, MemoryRegistry, ROOT_NAMES, expressionSites, link, walkDefinition } from '../src/index.ts';
import type { Catalog, Definition, ExpressionSite } from '../src/index.ts';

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
        slots: { row: { description: 'A row.', scope: { entry: 'any' } } },
      },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'list' },
    },
    field: {
      kind: 'control',
      intent: 'Text.',
      interface: { props: { value: { type: 'string?', bindable: true, required: false } } },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'textbox' },
    },
  },
};

const definition: Definition = {
  oad: '0.2',
  id: 'com.example.scope',
  version: '1.0.0',
  meta: { name: 'Scope', description: 'One expression at every position.' },
  uses: { catalogs: { ui: { id: 'com.example.ui', version: '^1.0.0' } } },
  capabilities: {},
  grants: {},
  state: {
    seed: { type: 'string', initial: '=env.locale' },
    rows: { type: 'any[]', initial: [] },
    double: { type: 'number', derive: 'size(state.rows) * 2' },
  },
  actions: {
    act: {
      description: 'Act.',
      input: { n: { type: 'number' } },
      allow: 'true',
      require: [{ that: 'input.n > 0', message: '=`n is ${input.n}`' }],
      confirm: { message: '=`Act on ${input.n}?`' },
      steps: [
        { let: 'a', to: '=uuid()' },
        { run: 'other', as: 'b', orElse: '=error.code', onError: [{ set: 'state.seed', to: '=error.message' }] },
        { each: 'state.rows', as: 'row', indexAs: 'i', do: [{ set: 'state.seed', to: '=a + b + row + i' }] },
        { each: 'state.rows', do: [{ remove: 'state.rows[x=item]', where: 'item == index' }] },
        { patch: 'state.rows', where: 'item != null', with: { v: '=item' } },
        { return: '=a' },
      ],
    },
    other: { description: 'Other.', output: 'string', steps: [{ return: 'x' }] },
  },
  rules: {
    r: { description: 'R.', when: { becomes: 'state.double > 2' }, if: 'event == null', do: [{ set: 'state.seed', to: '=random()' }] },
  },
  flows: {
    f: {
      description: 'F.',
      over: { collection: 'state.rows', key: 'id', field: 'status' },
      initial: 'a',
      states: { a: { on: { go: { to: 'b', if: 'item != null', allow: 'index >= 0', do: [{ set: 'item.v', to: '=event' }] } } }, b: { final: true } },
    },
  },
  surfaces: {
    visual: {
      start: 'home',
      navigation: [{ view: 'home', label: '=`Home (${size(state.rows)})`', when: 'size(state.rows) > 0' }],
      views: {
        home: {
          title: '=view.q',
          input: { q: { type: 'string', required: false } },
          state: { draft: { type: 'string?', initial: '=view.q' } },
          body: {
            control: 'ui:list',
            each: { in: 'state.rows', as: 'r', key: 'r' },
            props: { items: '=state.rows' },
            on: { select: [{ let: 'picked', to: '=event.item' }, { set: 'view.draft', to: '=picked' }] },
            slots: { row: { control: 'ui:field', bind: { value: 'view.draft' }, props: { value: '=entry' } } },
          },
        },
      },
    },
    voice: {
      greeting: '=`${state.seed}`',
      intents: { go: { action: 'act', examples: ['act {n}'], reply: '=`${input.n} ${output}`' } },
      announce: { 'flow:f': '=`${event.to}`' },
    },
  },
};

const { linked } = link(definition, new MemoryRegistry().add(catalog));
const sites = new Map<string, ExpressionSite>(expressionSites(linked!).map((s) => [s.pointer, s]));

function at(pointer: string): ExpressionSite {
  const site = sites.get(pointer);
  assert.ok(site, `no site at ${pointer}`);
  return site;
}

const sorted = (xs: readonly string[]): string[] => [...xs].sort();

test('the root names are those the specification reserves, and local names may not take them', () => {
  assert.deepEqual(sorted(ROOT_NAMES), sorted(['env', 'state', 'sources', 'capabilities', 'grants', 'flows', 'parts', 'user', 'input', 'output', 'event', 'view', 'item', 'index', 'error']));
  assert.deepEqual(sorted(BASE_ROOTS), sorted(['env', 'state', 'sources', 'capabilities', 'flows', 'parts', 'grants', 'user']));
});

test('every position has the roots of the table in validation.md', () => {
  const base = [...BASE_ROOTS];
  const cases: [string, string[]][] = [
    ['/state/seed/initial', ['env']],
    ['/state/double/derive', base],
    ['/actions/act/allow', [...base, 'input']],
    ['/actions/act/require/0/that', [...base, 'input']],
    ['/actions/act/require/0/message', [...base, 'input']],
    ['/actions/act/confirm/message', [...base, 'input']],
    ['/actions/act/steps/0/to', [...base, 'input']],
    ['/actions/act/steps/1/orElse', [...base, 'input', 'error']],
    ['/actions/act/steps/1/onError/0/to', [...base, 'input', 'error']],
    ['/rules/r/when/becomes', base],
    ['/rules/r/if', [...base, 'event']],
    ['/rules/r/do/0/to', [...base, 'event']],
    ['/flows/f/states/a/on/go/if', [...base, 'event', 'item', 'index']],
    ['/flows/f/states/a/on/go/allow', [...base, 'event', 'item', 'index']],
    ['/flows/f/states/a/on/go/do/0/to', [...base, 'event', 'item', 'index']],
    ['/surfaces/visual/views/home/state/draft/initial', ['env', 'state', 'user', 'view']],
    ['/surfaces/visual/views/home/title', [...base, 'view']],
    ['/surfaces/visual/navigation/0/label', base],
    ['/surfaces/visual/navigation/0/when', base],
    ['/surfaces/visual/views/home/body/each/in', [...base, 'view']],
    // The node's each names its element but not its position, so index is a root.
    ['/surfaces/visual/views/home/body/on/select/0/to', [...base, 'view', 'event', 'index']],
    ['/surfaces/voice/greeting', base],
    ['/surfaces/voice/intents/go/reply', [...base, 'input', 'output']],
    ['/surfaces/voice/announce/flow:f', [...base, 'event']],
  ];
  for (const [pointer, roots] of cases) assert.deepEqual(sorted(at(pointer).roots), sorted(roots), pointer);
});

test('item and index: where of remove and patch, an each without as or indexAs, but not a path selector of remove', () => {
  assert.ok(at('/actions/act/steps/3/do/0/where').roots.includes('item'));
  assert.ok(at('/actions/act/steps/4/with').roots.includes('item'), 'the with of a patch with where sees the element');
  // The each step has no as, so item and index are its element; the remove's own item hides it in where only.
  const selector = at('/actions/act/steps/3/do/0/remove');
  assert.equal(selector.kind, 'path');
  assert.equal(selector.pathKind, 'write');
  assert.ok(selector.roots.includes('item'), 'the selector sees the item of the enclosing each');
  // An each with as and indexAs adds neither item nor index.
  const named = at('/actions/act/steps/2/do/0/to');
  assert.ok(!named.roots.includes('item') && !named.roots.includes('index'));
});

test('local names carry where they were bound', () => {
  const site = at('/actions/act/steps/2/do/0/to');
  assert.deepEqual(site.locals, ['a', 'b', 'row', 'i']);
  assert.deepEqual(site.bindings.map((b) => [b.name, b.kind, b.pointer, b.owner, b.source]), [
    ['a', 'let', '/actions/act/steps/0/let', '/actions/act/steps/0', '/actions/act/steps/0/to'],
    ['b', 'run', '/actions/act/steps/1/as', '/actions/act/steps/1', undefined],
    ['row', 'each', '/actions/act/steps/2/as', '/actions/act/steps/2', '/actions/act/steps/2/each'],
    ['i', 'eachIndex', '/actions/act/steps/2/indexAs', '/actions/act/steps/2', '/actions/act/steps/2/each'],
  ]);
  // A step's own as is not visible in its own orElse or onError; a let is not visible in its own to.
  assert.deepEqual(at('/actions/act/steps/1/orElse').locals, ['a']);
  assert.deepEqual(at('/actions/act/steps/0/to').locals, []);
  // A node's each binds for the node and its slots; slot scope variables bind in the slot.
  const slot = at('/surfaces/visual/views/home/body/slots/row/props/value');
  assert.deepEqual(slot.bindings.map((b) => [b.name, b.kind]), [['r', 'nodeEach'], ['entry', 'slot']]);
  assert.deepEqual(at('/surfaces/visual/views/home/body/each/key').locals, ['r']);
  assert.deepEqual(at('/surfaces/visual/views/home/body/each/in').locals, []);
  const handler = at('/surfaces/visual/views/home/body/on/select/1/to');
  assert.deepEqual(handler.bindings.map((b) => b.name), ['r', 'picked']);
});

test('the element that item and index stand for is recorded', () => {
  const elements = new Map<string, unknown>();
  walkDefinition(linked!, { site: (site, ctx) => elements.set(site.pointer, ctx.element) });
  assert.deepEqual(elements.get('/actions/act/steps/3/do/0/where'), { kind: 'remove', pointer: '/actions/act/steps/3/do/0/remove' });
  assert.deepEqual(elements.get('/actions/act/steps/3/do/0/remove'), { kind: 'each', pointer: '/actions/act/steps/3/each' });
  assert.deepEqual(elements.get('/actions/act/steps/4/with'), { kind: 'patch', pointer: '/actions/act/steps/4/patch' });
  assert.deepEqual(elements.get('/flows/f/states/a/on/go/if'), { kind: 'flow', pointer: '/flows/f/over/collection' });
  assert.equal(elements.get('/actions/act/steps/2/do/0/to'), undefined);
  // The node's each names its element, so item is not its element even though index is a root there.
  assert.ok(at('/surfaces/visual/views/home/body/on/select/0/to').roots.includes('index'));
  assert.equal(elements.get('/surfaces/visual/views/home/body/on/select/0/to'), undefined);
});

test('random and uuid only in step expressions, never in path selectors; can and canSend wherever user is a root, except derive and the guards they evaluate', () => {
  const effects: [string, boolean][] = [
    ['/state/double/derive', false],
    ['/actions/act/allow', false],
    ['/actions/act/steps/0/to', true],
    ['/actions/act/steps/1/orElse', true],
    ['/actions/act/steps/3/do/0/where', true],
    ['/actions/act/steps/3/do/0/remove', false],
    ['/rules/r/do/0/to', true],
    ['/rules/r/if', false],
    ['/flows/f/states/a/on/go/do/0/to', true],
    ['/surfaces/visual/views/home/body/on/select/0/to', true],
    ['/surfaces/visual/views/home/title', false],
    ['/surfaces/visual/navigation/0/label', false],
    ['/surfaces/visual/navigation/0/when', false],
  ];
  for (const [pointer, allowed] of effects) assert.equal(at(pointer).effects, allowed, `effects at ${pointer}`);
  const questions: [string, boolean][] = [
    ['/state/seed/initial', false],
    ['/state/double/derive', false],
    ['/actions/act/allow', false],
    ['/actions/act/require/0/that', false],
    ['/actions/act/require/0/message', true],
    ['/actions/act/confirm/message', true],
    ['/actions/act/steps/0/to', true],
    ['/rules/r/when/becomes', true],
    ['/rules/r/if', true],
    ['/flows/f/states/a/on/go/if', false],
    ['/flows/f/states/a/on/go/allow', false],
    ['/flows/f/states/a/on/go/do/0/to', true],
    ['/surfaces/visual/views/home/state/draft/initial', true],
    ['/surfaces/visual/views/home/title', true],
    ['/surfaces/visual/navigation/0/label', true],
    ['/surfaces/visual/navigation/0/when', true],
    ['/surfaces/voice/intents/go/reply', true],
  ];
  for (const [pointer, allowed] of questions) assert.equal(at(pointer).questions, allowed, `questions at ${pointer}`);
});

test('positions are named', () => {
  assert.equal(at('/actions/act/require/0/that').position, 'requireThat');
  assert.equal(at('/surfaces/visual/views/home/state/draft/initial').position, 'viewStateInitial');
  assert.equal(at('/surfaces/visual/views/home/body/on/select/0/to').position, 'step');
  assert.equal(at('/surfaces/voice/announce/flow:f').position, 'announce');
  assert.equal(at('/surfaces/visual/navigation/0/label').position, 'navigationLabel');
  assert.equal(at('/surfaces/visual/navigation/0/label').kind, 'dynamic');
  assert.equal(at('/surfaces/visual/navigation/0/when').position, 'navigationWhen');
  assert.equal(at('/surfaces/visual/navigation/0/when').kind, 'expression');
  assert.equal(at('/surfaces/visual/views/home/body/slots/row/bind/value').pathKind, 'bind');
});

test('walkDefinition visits the label and condition of each main section, outside every view', () => {
  const seen = new Map<string, { view?: string; roots: string[] }>();
  walkDefinition(linked!, { site: (site, ctx) => seen.set(site.pointer, { ...(ctx.view === undefined ? {} : { view: ctx.view }), roots: [...ctx.roots] }) });
  for (const key of ['label', 'when']) {
    const visit = seen.get(`/surfaces/visual/navigation/0/${key}`);
    assert.ok(visit, key);
    assert.equal(visit.view, undefined, key);
    assert.equal(visit.roots.includes('view'), false, key);
  }
});

test('a repeated main section binds the names of its each for its own fields; a group\'s heading and condition see the base roots only', () => {
  const nav: Definition = {
    ...definition,
    surfaces: {
      visual: {
        start: 'home',
        navigation: [
          { group: '=state.seed', when: 'size(state.rows) > 0', sections: [
            { each: { in: 'state.rows', as: 'r', indexAs: 'i', key: 'r.id' }, view: 'home', with: { id: '=r.id' }, label: '=r.name', when: 'i < 9', count: '=r.unread' },
            { each: { in: 'state.rows' }, view: 'home', label: '=item.name' },
          ] },
          { view: 'home', label: 'Home', count: 1 },
        ],
        views: { home: { input: { id: { type: 'string', required: false } }, body: { control: 'ui:text', props: { value: 'x' } } } },
      },
    },
  } as never;
  const { linked: l } = link(nav, new MemoryRegistry().add(catalog));
  const found = new Map(expressionSites(l!).map((s) => [s.pointer, s]));
  const site = (p: string): ExpressionSite => {
    const s = found.get(p);
    assert.ok(s, p);
    return s;
  };
  const g = '/surfaces/visual/navigation/0';
  const r = `${g}/sections/0`;
  assert.equal(site(`${g}/group`).position, 'navigationGroup');
  assert.equal(site(`${g}/when`).position, 'navigationWhen');
  assert.deepEqual(site(`${g}/group`).locals, []);
  assert.deepEqual(site(`${g}/group`).roots.sort(), [...BASE_ROOTS].sort());
  assert.equal(site(`${r}/each/in`).position, 'navigationEach');
  assert.deepEqual(site(`${r}/each/in`).locals, [], 'the list is evaluated outside the names it binds');
  assert.equal(site(`${r}/each/key`).position, 'navigationEach');
  for (const [field, position] of [['label', 'navigationLabel'], ['when', 'navigationWhen'], ['with', 'navigationWith'], ['count', 'navigationCount'], ['each/key', 'navigationEach']] as const) {
    const s = site(`${r}/${field}`);
    assert.equal(s.position, position, field);
    assert.deepEqual(s.locals, ['r', 'i'], field);
    assert.deepEqual(s.bindings.map((b) => [b.kind, b.pointer, b.source]), [['sectionEach', `${r}/each/as`, `${r}/each/in`], ['sectionEachIndex', `${r}/each/indexAs`, `${r}/each/in`]], field);
    assert.equal(s.roots.includes('view'), false, field);
    assert.equal(s.roots.includes('item'), false, field);
  }
  const plain = `${g}/sections/1`;
  assert.ok(site(`${plain}/label`).roots.includes('item') && site(`${plain}/label`).roots.includes('index'), 'without as and indexAs, item and index stand for the element');
  const elements = new Map<string, unknown>();
  walkDefinition(l!, { site: (s, ctx) => elements.set(s.pointer, ctx.element) });
  assert.deepEqual(elements.get(`${plain}/label`), { kind: 'sectionEach', pointer: `${plain}/each/in` });
  assert.deepEqual(site('/surfaces/visual/navigation/1/label').locals, [], 'names of an each do not reach the next entry');
  assert.equal(site('/surfaces/visual/navigation/1/count').position, 'navigationCount');
});
