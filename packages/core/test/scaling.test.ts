/**
 * Checking time grows in proportion to the document. For each family of
 * generated documents, a document of about a megabyte checks in a few
 * seconds, and a document four times as large takes far less than the
 * sixteen times as long that work growing with the square of the size would
 * take. Each timing is the best of three runs, and the band between four
 * (proportional) and sixteen (square) is wide, so that a busy machine does
 * not fail the test.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryRegistry, check, checkCatalog } from '../src/index.ts';
import type { Catalog, Definition } from '../src/index.ts';

const MAX_SECONDS = 20;
/** The larger document is this many times the smaller one. */
const GROWTH = 4;
/** Proportional work gives about GROWTH; work growing with the square gives GROWTH squared. */
const MAX_RATIO = 10;
/** Below this, timings are too small to compare. */
const FLOOR_MS = 10;
const RUNS = 3;

const ui: Catalog = {
  oadCatalog: '0.2',
  id: 'com.example.ui',
  version: '1.0.0',
  meta: { name: 'UI', description: 'Controls and a store.' },
  types: { Item: { type: 'object', properties: { id: { type: 'string' }, n: { type: 'number' } } } },
  contracts: {
    box: { kind: 'control', intent: 'Group.', interface: { children: 'many' }, surfaces: { visual: { support: 'full' }, voice: { support: 'full' } }, accessibility: { role: 'group' } },
    label: { kind: 'control', intent: 'Text.', interface: { props: { text: { type: 'string' } } }, surfaces: { visual: { support: 'full' }, voice: { support: 'full' } }, accessibility: { role: 'note' } },
    button: {
      kind: 'control',
      intent: 'Press.',
      interface: { props: { label: { type: 'string' } }, events: { press: { description: 'Pressed.' } } },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'button' },
    },
    store: {
      kind: 'capability',
      intent: 'Store.',
      interface: {
        operations: {
          list: { description: 'List.', output: 'Item[]', scope: 'store.read', effect: 'read' },
          save: { description: 'Save.', input: { item: { type: 'Item' } }, scope: 'store.write', effect: 'write' },
        },
        scopes: { 'store.read': { description: 'Read.', sensitivity: 'low' }, 'store.write': { description: 'Write.', sensitivity: 'low' } },
      },
    },
  },
};

function definition(extra: Partial<Definition>, id = 'com.example.big'): Definition {
  return { oad: '0.2', id, version: '1.0.0', meta: { name: 'Big', description: 'A large definition.' }, uses: { catalogs: { ui: { id: 'com.example.ui', version: '^1.0.0' } } }, ...extra };
}

interface Family {
  /** A document, its registry, and how it is checked, for a size parameter. */
  make(n: number): { run(): unknown; bytes: number };
  /** The size parameter that gives about half a megabyte. */
  n: number;
}

function measure(f: Family, n: number): { ms: number; bytes: number } {
  let best = Infinity;
  let size = 0;
  for (let i = 0; i < RUNS; i++) {
    const { run, bytes } = f.make(n);
    const started = performance.now();
    run();
    best = Math.min(best, performance.now() - started);
    size = bytes;
  }
  return { ms: best, bytes: size };
}

function scales(name: string, family: Family): void {
  test(`checking scales with the document: ${name}`, () => {
    const large = family.n * 2;
    const small = Math.max(1, Math.floor(large / GROWTH));
    measure(family, Math.max(1, Math.floor(family.n / 20)));
    const a = measure(family, small);
    const b = measure(family, large);
    assert.ok(b.bytes > 800_000, `${name}: the larger document is ${b.bytes} bytes; make it about a megabyte`);
    assert.ok(b.ms < MAX_SECONDS * 1000, `${name}: ${b.bytes} bytes took ${Math.round(b.ms)} ms`);
    if (a.ms > FLOOR_MS) {
      const ratio = b.ms / a.ms;
      assert.ok(ratio < MAX_RATIO, `${name}: a document ${GROWTH} times as large took ${ratio.toFixed(2)} times as long (${Math.round(a.ms)} ms, then ${Math.round(b.ms)} ms)`);
    }
  });
}

const registry = new MemoryRegistry().add(ui);
const size = (doc: unknown): number => JSON.stringify(doc).length;
const plain = (doc: Definition, reg: MemoryRegistry = registry) => ({ run: () => check(doc, reg), bytes: size(doc) });

scales('many steps', {
  n: 12_000,
  make: (n) => plain(definition({
    state: { total: { type: 'number', initial: 0 } },
    actions: { a: { description: 'A.', steps: Array.from({ length: n }, (_, i) => ({ set: 'state.total', to: `=state.total + ${i}` })) } },
  })),
});

scales('many local names in scope, read from deep in the scope', {
  n: 12_000,
  make: (n) => plain(definition({
    state: { total: { type: 'number', initial: 0 } },
    actions: { a: { description: 'A.', steps: Array.from({ length: n }, (_, i) => (i === 0 ? { let: 'v0', to: 1 } : { let: `v${i}`, to: `=v0 + v${i - 1} + nope${i % 3}` })) } },
  })),
});

scales('many grants and calls', {
  n: 5_000,
  make: (n) => {
    const grants: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) grants[`g${i}`] = { capability: 's', scopes: ['store.write'], operations: ['save'], reason: 'Save.' };
    return plain(definition({
      capabilities: { s: { contract: 'ui:store', description: 'S.' } },
      grants: grants as Definition['grants'],
      actions: { a: { description: 'A.', steps: Array.from({ length: n }, () => ({ call: 's.list' })) } },
    }));
  },
});

function chain(n: number): Record<string, unknown> {
  const types: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) types[`T${i}`] = i < n - 1 ? { $ref: `#/types/T${i + 1}` } : { type: 'string', minLength: 1 };
  return types;
}

scales('a long chain of type references, with a literal of its first type', {
  n: 15_000,
  make: (n) => plain(definition({ types: chain(n) as Definition['types'], state: { s: { type: 'T0', initial: 'x' } } })),
});

scales('a long chain of type references in a catalog', {
  n: 15_000,
  make: (n) => {
    const doc = { oadCatalog: '0.2', id: 'com.example.chain', version: '1.0.0', meta: { name: 'C', description: 'C.' }, types: chain(n), contracts: {} };
    return { run: () => checkCatalog(doc, registry), bytes: size(doc) };
  },
});

scales('many collection flows and many writes', {
  n: 3_000,
  make: (n) => {
    const state: Record<string, unknown> = {};
    const flows: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      state[`l${i}`] = { type: 'ui:Item[]', initial: [] };
      flows[`f${i}`] = { description: 'F.', over: { collection: `state.l${i}`, key: 'id', field: 'n' }, initial: 'a', states: { a: {} } };
    }
    const steps = Array.from({ length: n }, (_, i) => ({ set: `state.l${i}[id=input.id].id`, to: 'x' }));
    return plain(definition({ state: state as Definition['state'], flows: flows as Definition['flows'], actions: { a: { description: 'A.', input: { id: { type: 'string' } }, steps } } }));
  },
});

scales('many state entries, each read by many expressions', {
  n: 2_400,
  make: (n) => {
    const state: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) state[`s${i}`] = { type: 'number', initial: i };
    for (let i = 0; i < n; i++) state[`d${i}`] = { type: 'number', derive: Array.from({ length: 10 }, (_, k) => `state.s${(i + k * 7) % n}`).join(' + ') + (i > 0 ? ` + state.d${i - 1}` : '') };
    return plain(definition({ state: state as Definition['state'] }));
  },
});

scales('many views and nodes', {
  n: 1_500,
  make: (n) => {
    const views: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      views[`v${i}`] = {
        title: `=\`View ${i}\``,
        state: { draft: { type: 'string', initial: '' } },
        body: {
          control: 'ui:box',
          children: [
            { control: 'ui:label', id: 'a', props: { text: '=view.draft' } },
            { control: 'ui:button', id: 'b', props: { label: 'Go' }, on: { press: [{ set: 'view.draft', to: 'x' }, { navigate: `v${(i + 1) % n}` }] } },
          ],
        },
      };
    }
    return plain(definition({ surfaces: { visual: { start: 'v0', views } } as Definition['surfaces'] }));
  },
});

scales('many catalogs, each using the one before', {
  n: 1_500,
  make: (n) => {
    const reg = new MemoryRegistry();
    let bytes = 0;
    for (let i = 0; i < n; i++) {
      const cat = {
        oadCatalog: '0.2',
        id: `com.example.c${i}`,
        version: '1.0.0',
        meta: { name: `C${i}`, description: 'A catalog in a chain.' },
        ...(i > 0 ? { uses: { catalogs: { prev: { id: `com.example.c${i - 1}`, version: '^1.0.0' } } } } : {}),
        types: { T: i > 0 ? { type: 'object', properties: { p: { $ref: 'prev:T' } } } : { type: 'string' } },
        contracts: { x: { kind: 'capability', intent: 'X.', interface: { scopes: { 'x.use': { description: 'X.', sensitivity: 'low' } } } } },
      };
      bytes += size(cat);
      reg.add(cat as unknown as Catalog);
    }
    const catalogs: Record<string, unknown> = {};
    for (let i = 0; i < n; i += 10) catalogs[`c${i}`] = { id: `com.example.c${i}`, version: '^1.0.0' };
    const doc = definition({ uses: { catalogs } as Definition['uses'], state: { s: { type: `c${Math.floor((n - 1) / 10) * 10}:T?`, initial: null } } });
    return { run: () => check(doc, reg), bytes: bytes + size(doc) };
  },
});

scales('many parts', {
  n: 800,
  make: (n) => {
    const reg = new MemoryRegistry().add(ui);
    let bytes = 0;
    const uses: Record<string, unknown> = {};
    const parts: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      const part = definition({
        state: { goal: { type: 'number', initial: 1 }, left: { type: 'number', derive: 'state.goal - 1' } },
        actions: { add: { description: 'Add.', input: { n: { type: 'number' } }, steps: [{ set: 'state.goal', to: '=state.goal + input.n' }] } },
        exports: { inputs: { goal: 'state.goal' }, state: ['left'], actions: ['add'] },
      }, `com.example.part${i}`);
      bytes += size(part);
      reg.add(part);
      uses[`d${i}`] = { id: `com.example.part${i}`, version: '^1.0.0' };
      parts[`p${i}`] = { definition: `d${i}`, with: { goal: i } };
    }
    const doc = definition({ uses: { catalogs: { ui: { id: 'com.example.ui', version: '^1.0.0' } }, definitions: uses } as Definition['uses'], parts: parts as Definition['parts'] });
    return { run: () => check(doc, reg), bytes: bytes + size(doc) };
  },
});

scales('a long literal list under a type with unique items and a pattern', {
  n: 45_000,
  make: (n) => plain(definition({
    state: { tags: { type: { type: 'array', items: { type: 'string', pattern: '^[a-z]+-[0-9]+$' }, uniqueItems: true }, initial: Array.from({ length: n }, (_, i) => `tag-${i}`) } },
  })),
});

// Static types: what typing could make expensive

scales('many expressions reading and comparing the same large types', {
  n: 4_000,
  make: (n) => {
    const props: Record<string, unknown> = {};
    for (let i = 0; i < n / 4; i++) props[`p${i}`] = { type: 'object', properties: { v: { type: 'number' }, tags: { type: 'array', items: { type: 'string' } } }, additionalProperties: false };
    // Two closed types with the same members, written apart, so each comparison of them has to look inside.
    const types = { Big: { type: 'object', properties: props, additionalProperties: false }, Copy: { type: 'object', properties: JSON.parse(JSON.stringify(props)), additionalProperties: false } };
    const state: Record<string, unknown> = { big: { type: 'Big', initial: {} } };
    for (let i = 0; i < n; i++) {
      state[`d${i}`] = i % 2 === 0
        ? { type: 'Copy[]', derive: `[state.big].filter(b, b.p${i % (n / 4)}.v > ${i})` }
        : { type: 'number', derive: `state.big.p${i % (n / 4)}.v + size(state.big.p${(i * 7) % (n / 4)}.tags)` };
    }
    return plain(definition({ types: types as Definition['types'], state: state as Definition['state'] }));
  },
});

scales('a long chain of let and as names, each typed from the one before', {
  n: 6_000,
  make: (n) => {
    const steps: unknown[] = [{ let: 'v0', to: { a: 1, prev: null } }];
    for (let i = 1; i < n; i++) {
      steps.push(i % 2 === 1
        ? { let: `v${i}`, to: `={a: v${i - 1}.a + 1, prev: v${i - 1}}` }
        : { run: 'next', with: { n: `=v${i - 1}.a` }, as: `v${i}`, orElse: { a: 0, prev: null } });
    }
    steps.push({ set: 'state.total', to: `=v${n - 1}.a + v${n - 1}.prev.a` });
    return plain(definition({
      state: { total: { type: 'number', initial: 0 } },
      actions: {
        a: { description: 'A.', steps: steps as never },
        next: { description: 'Next.', input: { n: { type: 'number' } }, output: { type: 'object', properties: { a: { type: 'number' }, prev: {} }, additionalProperties: false }, steps: [{ return: '={a: input.n + 1, prev: null}' }] },
      },
    }));
  },
});

scales('deeply nested member reads of a type that refers to itself', {
  n: 3_000,
  make: (n) => {
    const types = { Node: { type: 'object', properties: { value: { type: 'number' }, next: { $ref: '#/types/Node' } }, additionalProperties: false } };
    const state: Record<string, unknown> = { node: { type: 'Node?', initial: null } };
    for (let i = 0; i < n; i++) state[`d${i}`] = { type: 'number', derive: `state.node${'.next'.repeat(20 + (i % 70))}.value` };
    return plain(definition({ types: types as Definition['types'], state: state as Definition['state'] }));
  },
});

scales('a large union of closed types, read at a different member by each expression', {
  n: 4_000,
  make: (n) => {
    const oneOf = Array.from({ length: n }, (_, i) => ({ type: 'object', properties: { [`p${i}`]: { type: 'number' } }, additionalProperties: false }));
    const state: Record<string, unknown> = { u: { type: { oneOf }, initial: { p0: 1 } } };
    for (let i = 0; i < n; i++) state[`d${i}`] = { type: 'number', derive: `default(state.u.p${i}, 0) + 1` };
    return plain(definition({ state: state as Definition['state'] }));
  },
});

scales('many computed writes to typed targets', {
  n: 6_000,
  make: (n) => {
    const types = { Line: { type: 'object', properties: { id: { type: 'string' }, qty: { type: 'integer' }, note: { type: 'string' } }, additionalProperties: false } };
    const steps: unknown[] = [];
    for (let i = 0; i < n; i++) {
      steps.push(i % 3 === 0
        ? { set: `state.lines[id=input.id].qty`, to: `=input.qty + ${i}` }
        : i % 3 === 1
          ? { patch: 'state.lines', where: `item.qty > ${i}`, with: { note: `=\`${i}: \${item.id}\``, qty: '=item.qty - 1' } }
          : { append: 'state.lines', value: { id: `=input.id + '${i}'`, qty: '=input.qty', note: 'new' } });
    }
    return plain(definition({
      types: types as Definition['types'],
      state: { lines: { type: 'Line[]', initial: [] } },
      actions: { a: { description: 'A.', input: { id: { type: 'string' }, qty: { type: 'integer' } }, steps: steps as never } },
    }));
  },
});

scales('wide with maps of computed members', {
  n: 8_000,
  make: (n) => {
    const input: Record<string, unknown> = {};
    const withMap: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      input[`f${i}`] = { type: i % 2 === 0 ? 'number' : 'string' };
      withMap[`f${i}`] = i % 2 === 0 ? `=input.f${i} + 1` : `=\`\${input.f${i}}!\``;
    }
    return plain(definition({
      actions: {
        take: { description: 'Take.', input: structuredClone(input) as never, steps: [] },
        give: { description: 'Give.', input: input as never, steps: [{ run: 'take', with: withMap }, { run: 'take', with: '=input' }] },
      },
    }));
  },
});
