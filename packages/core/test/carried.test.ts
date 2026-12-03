import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FLOOR_INCLUDED_ASSETS_DATA_CHARS,
  FLOOR_INCLUDED_ASSET_COUNT,
  FLOOR_INCLUDED_ASSET_DATA_CHARS,
  FLOOR_INCLUDED_BYTES,
  FLOOR_INCLUDED_DEFINITIONS,
  FLOOR_INCLUDED_DESIGNS,
  MAX_PART_DEPTH,
  MemoryRegistry,
  check,
  definitionDigest,
  definitionDigestSync,
  definitionSize,
  digestBytesSync,
  digestSync,
  encodeBase64,
  includedBeyondFloor,
  includedSize,
  link,
  makeAssetEntry,
  verifyDerivedFrom,
  withIncluded,
  withoutIncluded,
} from '../src/index.ts';
import type { Catalog, Definition, Design, Diagnostic } from '../src/index.ts';
import { png } from './pictures.ts';

type Doc = Record<string, unknown>;

const core = JSON.parse(readFileSync(new URL('../../../catalogs/core/core.oadcatalog.json', import.meta.url), 'utf8')) as Catalog;

/** A fresh definition each call, so no two documents share an object. */
function def(id: string, version = '1.0.0', extra: Doc = {}): Definition {
  return JSON.parse(JSON.stringify({ oad: '0.2', id, version, meta: { name: id, description: `The definition ${id}.` }, ...extra })) as Definition;
}

/** Uses and parts for the given references, one alias and one part each. */
function including(refs: Record<string, string | { id: string; version: string; digest?: string }>): Doc {
  const definitions: Doc = {};
  const parts: Doc = {};
  for (const [alias, ref] of Object.entries(refs)) {
    definitions[alias] = typeof ref === 'string' ? { id: ref, version: '^1.0.0' } : ref;
    parts[alias] = { definition: alias };
  }
  return { uses: { definitions }, parts };
}

function design(id: string, version = '1.0.0'): Design {
  const colors = ['surface', 'text', 'textMuted', 'outline', 'accent', 'onAccent', 'neutral', 'info', 'success', 'warning', 'danger', 'category1', 'category2', 'category3', 'category4', 'category5', 'category6', 'category7', 'category8'];
  return JSON.parse(JSON.stringify({
    oadDesign: '0.2', id, version, meta: { name: id, description: `The design system ${id}.` },
    tokens: { color: Object.fromEntries(colors.map((c) => [c, '#336699'])), space: { small: 4, medium: 8, large: 16 } },
  })) as Design;
}

function registry(...docs: unknown[]): MemoryRegistry {
  const r = new MemoryRegistry().add(JSON.parse(JSON.stringify(core)) as Catalog);
  for (const d of docs) r.add(JSON.parse(JSON.stringify(d)) as Definition);
  return r;
}

const codes = (list: readonly Diagnostic[]): string[] => list.map((d) => `${d.code} ${d.pointer}`);
const fresh = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Runs `fn` and fails when it takes longer than `ms`. */
function within<T>(ms: number, fn: () => T): T {
  const start = performance.now();
  const out = fn();
  const took = performance.now() - start;
  assert.ok(took < ms, `took ${Math.round(took)} ms, more than ${ms}`);
  return out;
}

// 1. The digest

test('the digest of a definition leaves out included, and pins and derivedFrom hold for both forms', async () => {
  const part = def('com.example.part');
  const app = def('com.example.app', '1.0.0', including({ part: 'com.example.part' }));
  const carried = { ...fresh(app), included: [fresh(part)] };
  assert.equal(definitionDigestSync(carried), definitionDigestSync(app));
  assert.equal(digestSync(carried), digestSync(app));
  assert.equal(await definitionDigest(carried), definitionDigestSync(app));
  assert.equal(definitionSize(carried), definitionSize(app));
  // Something other than included still changes the digest.
  assert.notEqual(definitionDigestSync({ ...carried, version: '1.0.1' }), definitionDigestSync(app));

  // A pin in uses.definitions on the app, whichever form the registry holds.
  const pin = definitionDigestSync(app);
  const parent = def('com.example.parent', '1.0.0', including({ app: { id: 'com.example.app', version: '^1.0.0', digest: pin } }));
  for (const held of [app, carried]) {
    const { diagnostics } = link(fresh(parent), registry(held));
    assert.deepEqual(codes(diagnostics), []);
  }
  // meta.derivedFrom, whichever form the registry holds.
  const fork = def('com.example.fork', '1.0.0', { meta: { name: 'Fork', description: 'A fork.', derivedFrom: { id: 'com.example.app', version: '1.0.0', digest: pin } } });
  assert.equal(verifyDerivedFrom(fork, registry(app)).status, 'verified');
  assert.equal(verifyDerivedFrom(fork, registry(carried)).status, 'verified');
  // And a fork of the carried form names the same digest.
  const forkOfCarried = def('com.example.fork', '1.0.0', { meta: { name: 'Fork', description: 'A fork.', derivedFrom: { id: 'com.example.app', version: '1.0.0', digest: definitionDigestSync(carried) } } });
  assert.equal(verifyDerivedFrom(forkOfCarried, registry(app)).status, 'verified');
});

// 2. Linking

test('a carried copy is used before the registry, even when the registry holds a higher version that fits', () => {
  const app = { ...def('com.example.app', '1.0.0', including({ part: 'com.example.part' })), included: [def('com.example.part', '1.0.0')] };
  const { linked, diagnostics } = link(app, registry(def('com.example.part', '1.5.0')));
  assert.deepEqual(codes(diagnostics), []);
  assert.equal(linked!.parts['part']!.definition.version, '1.0.0');
  assert.equal(linked!.parts['part']!.carried, true);
  assert.equal(check(app, registry(def('com.example.part', '1.5.0'))).ok, true);
});

test('included is read as it is at each call, so a document changed in place links as it now is', () => {
  const app = { ...def('com.example.app', '1.0.0', including({ part: 'com.example.part' })), included: [def('com.example.part', '1.0.0')] };
  assert.equal(link(app, registry()).linked!.parts['part']!.definition.version, '1.0.0');
  app.included.push(def('com.example.part', '1.3.0'));
  assert.equal(link(app, registry()).linked!.parts['part']!.definition.version, '1.3.0');
  app.included = [];
  assert.deepEqual(codes(link(app, registry()).diagnostics), ['uses.definitionNotFound /uses/definitions/part']);
});

test('among carried copies the highest version that fits is chosen', () => {
  const app = { ...def('com.example.app', '1.0.0', including({ part: 'com.example.part' })), included: [def('com.example.part', '1.0.0'), def('com.example.part', '1.2.0'), def('com.example.part', '2.0.0')] };
  const { linked } = link(app, registry());
  assert.equal(linked!.parts['part']!.definition.version, '1.2.0');
  const result = check(app, registry());
  assert.deepEqual(codes(result.diagnostics), ['included.unused /included/0', 'included.unused /included/2']);
});

test('with no carried copy that fits, the registry is used', () => {
  const app = { ...def('com.example.app', '1.0.0', including({ part: 'com.example.part' })), included: [def('com.example.part', '2.0.0')] };
  const { linked, diagnostics } = link(app, registry(def('com.example.part', '1.5.0')));
  assert.deepEqual(codes(diagnostics), []);
  assert.equal(linked!.parts['part']!.definition.version, '1.5.0');
  assert.equal(linked!.parts['part']!.carried, undefined);
});

test('a carried copy looks its own references up among the copies of the same file', () => {
  const trip = def('com.example.trip', '1.0.0', including({ savings: 'com.example.savings' }));
  const app = { ...def('com.example.app', '1.0.0', including({ trip: 'com.example.trip' })), included: [def('com.example.savings'), trip] };
  const { linked, diagnostics } = link(app, registry());
  assert.deepEqual(codes(diagnostics), []);
  const savings = linked!.parts['trip']!.parts['savings']!;
  assert.equal(savings.definition.id, 'com.example.savings');
  assert.equal(savings.carried, true);
  assert.deepEqual(codes(check(app, registry()).diagnostics), []);
});

test('a definition from the registry does not see the copies of the app that includes it, and uses its own', () => {
  const blind = def('com.example.trip', '1.0.0', including({ savings: 'com.example.savings' }));
  const app = { ...def('com.example.app', '1.0.0', including({ trip: 'com.example.trip' })), included: [def('com.example.savings')] };
  const result = check(app, registry(blind));
  // The trip, found in the registry, cannot resolve the savings the app carries; and the copy serves nothing.
  assert.deepEqual(codes(result.diagnostics), ['included.unused /included/0', 'part.invalid /uses/definitions/trip']);
  assert.match(result.diagnostics.find((d) => d.code === 'part.invalid')!.message, /uses\.definitionNotFound/);

  const own = { ...blind, included: [def('com.example.savings')] };
  const plain = def('com.example.app', '1.0.0', including({ trip: 'com.example.trip' }));
  const { linked } = link(plain, registry(own));
  assert.equal(linked!.parts['trip']!.carried, undefined);
  assert.equal(linked!.parts['trip']!.parts['savings']!.carried, true);
  assert.deepEqual(codes(check(plain, registry(own)).diagnostics), []);
});

test('a pinned digest that does not match the carried copy is uses.digestMismatch, and the registry is not consulted', () => {
  const good = def('com.example.part', '1.0.0');
  const other = def('com.example.part', '1.0.0', { meta: { name: 'Other', description: 'Other content under the same id and version.' } });
  const app = { ...def('com.example.app', '1.0.0', including({ part: { id: 'com.example.part', version: '^1.0.0', digest: definitionDigestSync(good) } })), included: [other] };
  const result = check(app, registry(good));
  assert.deepEqual(codes(result.diagnostics), ['uses.digestMismatch /uses/definitions/part/digest']);
  // The same pin holds for a matching carried copy.
  assert.deepEqual(codes(check({ ...app, included: [fresh(good)] }, registry()).diagnostics), []);
});

test('a cycle and a depth beyond 8 through carried copies are refused', () => {
  const ring = {
    ...def('com.example.app', '1.0.0', including({ a: 'com.example.a' })),
    included: [def('com.example.a', '1.0.0', including({ b: 'com.example.b' })), def('com.example.b', '1.0.0', including({ a: 'com.example.a' }))],
  };
  assert.deepEqual(codes(check(ring, registry()).diagnostics), ['part.cycle /uses/definitions/a']);

  const chain: Definition[] = [];
  for (let i = 1; i <= MAX_PART_DEPTH + 1; i++) chain.push(def(`com.example.level-${i}`, '1.0.0', i <= MAX_PART_DEPTH ? including({ next: `com.example.level-${i + 1}` }) : {}));
  const deep = { ...def('com.example.app', '1.0.0', including({ next: 'com.example.level-1' })), included: chain };
  const found = codes(check(deep, registry()).diagnostics);
  assert.ok(found.includes('part.tooDeep /uses/definitions/next'), found.join('\n'));
  const shallow = { ...def('com.example.app', '1.0.0', including({ next: 'com.example.level-2' })), included: chain.slice(1) };
  assert.deepEqual(codes(check(shallow, registry()).diagnostics), []);
});

test('a carried design system is used, and the linked result says it came from the file', () => {
  const app = { ...def('com.example.app', '1.0.0', { uses: { design: { id: 'com.example.brand', version: '^1.0.0' } } }), included: [design('com.example.brand', '1.0.0')] };
  const higher = registry(design('com.example.brand', '1.4.0'));
  const { linked, diagnostics } = link(app, higher);
  assert.deepEqual(codes(diagnostics), []);
  assert.equal((linked!.design as unknown as Doc)['version'], '1.0.0');
  assert.equal(linked!.designCarried, true);
  const plain = link(def('com.example.app', '1.0.0', { uses: { design: { id: 'com.example.brand', version: '^1.0.0' } } }), higher);
  assert.equal((plain.linked!.design as unknown as Doc)['version'], '1.4.0');
  assert.equal(plain.linked!.designCarried, undefined);
  assert.deepEqual(codes(check(app, higher).diagnostics), []);
});

// 3. Every new diagnostic, with a document that just does not trigger it

test('included.kind: an entry that is not a definition or a design system of 0.2 with an id and a version', () => {
  const app = (entries: unknown): Doc => ({ ...def('com.example.app'), included: entries });
  const kinds = (doc: Doc): string[] => codes(check(doc, registry()).diagnostics).filter((c) => c.startsWith('included.'));
  assert.deepEqual(kinds(app({ a: 1 })), ['included.kind /included']);
  assert.deepEqual(kinds(app([5, null, [], 'text'])), ['included.kind /included/0', 'included.kind /included/1', 'included.kind /included/2', 'included.kind /included/3']);
  assert.deepEqual(kinds(app([{ oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'C.' }, contracts: {} }])), ['included.kind /included/0']);
  assert.deepEqual(kinds(app([{ ...def('com.example.old'), oad: '0.1' }])), ['included.kind /included/0']);
  assert.deepEqual(kinds(app([{ ...def('com.example.nover'), version: 'one' }])), ['included.kind /included/0']);
  assert.deepEqual(kinds(app([{ ...design('com.example.d'), oad: '0.2' }])), ['included.kind /included/0']);
  // Just not: a definition and a design system, each unused.
  assert.deepEqual(kinds(app([def('com.example.x'), design('com.example.d')])), ['included.unused /included/0', 'included.unused /included/1']);
});

test('included.duplicate: two entries of one kind, id and version', () => {
  const app = (entries: unknown[]): Doc => ({ ...def('com.example.app', '1.0.0', including({ part: 'com.example.part' })), included: entries });
  assert.deepEqual(codes(check(app([def('com.example.part'), def('com.example.part')]), registry()).diagnostics), ['included.duplicate /included/1']);
  // Just not: another version.
  assert.deepEqual(codes(check(app([def('com.example.part'), def('com.example.part', '1.0.1')]), registry()).diagnostics), ['included.unused /included/0']);
  // Just not: a design system with the same id and version is another kind.
  assert.deepEqual(codes(check(app([def('com.example.part'), design('com.example.part')]), registry()).diagnostics), ['included.unused /included/1']);
});

test('included.nested: a carried definition with an included of its own', () => {
  const app = (copy: Doc): Doc => ({ ...def('com.example.app', '1.0.0', including({ part: 'com.example.part' })), included: [copy] });
  const found = codes(check(app({ ...def('com.example.part'), included: [] }), registry()).diagnostics);
  assert.deepEqual(found, ['included.nested /included/0/included', 'schema.invalid /included/0/included']);
  assert.deepEqual(codes(check(app({ ...def('com.example.part') }), registry()).diagnostics), []);
});

test('included.unused: a copy that no reference of the app, or of a copy it uses, resolves to', () => {
  const unused = { ...def('com.example.app'), included: [def('com.example.part')] };
  assert.deepEqual(codes(check(unused, registry()).diagnostics), ['included.unused /included/0']);
  // A copy reached only through another copy is used.
  const trip = def('com.example.trip', '1.0.0', including({ savings: 'com.example.savings' }));
  const used = { ...def('com.example.app', '1.0.0', including({ trip: 'com.example.trip' })), included: [trip, def('com.example.savings')] };
  assert.deepEqual(codes(check(used, registry()).diagnostics), []);
  // A copy named only by an unused copy is not.
  const orphanChain = { ...def('com.example.app'), included: [fresh(trip), def('com.example.savings')] };
  assert.deepEqual(codes(check(orphanChain, registry()).diagnostics), ['included.unused /included/0', 'included.unused /included/1']);
  // A design system named by the app is used.
  const styled = { ...def('com.example.app', '1.0.0', { uses: { design: { id: 'com.example.brand', version: '^1.0.0' } } }), included: [design('com.example.brand')] };
  assert.deepEqual(codes(check(styled, registry()).diagnostics), []);
});

test('the sizes of included warn beyond what every host accepts, and not at it', () => {
  const sizes = (doc: Doc): string[] => codes(check(doc, registry()).diagnostics).filter((c) => /BeyondFloor/.test(c));
  const many = (n: number): Definition[] => Array.from({ length: n }, (_, i) => def(`com.example.part-${i}`));
  const designs = (n: number): Design[] => Array.from({ length: n }, (_, i) => design(`com.example.brand-${i}`));
  const app = (included: unknown[]): Doc => ({ ...def('com.example.app'), included });
  assert.deepEqual(sizes(app(many(FLOOR_INCLUDED_DEFINITIONS))), []);
  assert.deepEqual(sizes(app(many(FLOOR_INCLUDED_DEFINITIONS + 1))), ['included.countBeyondFloor /included']);
  assert.deepEqual(sizes(app(designs(FLOOR_INCLUDED_DESIGNS))), []);
  assert.deepEqual(sizes(app(designs(FLOOR_INCLUDED_DESIGNS + 1))), ['included.countBeyondFloor /included']);

  // Bytes: one copy padded to exactly the floor, then one byte more.
  const padded = (bytes: number): Definition => {
    const copy = def('com.example.big', '1.0.0', { extensions: { 'com.example.pad': { text: '' } } });
    const base = includedSize({ included: [copy] }).bytes;
    (copy as unknown as { extensions: Record<string, Record<string, string>> }).extensions['com.example.pad']!['text'] = 'a'.repeat(bytes - base);
    return copy;
  };
  assert.equal(includedSize({ included: [padded(FLOOR_INCLUDED_BYTES)] }).bytes, FLOOR_INCLUDED_BYTES);
  assert.deepEqual(sizes(app([padded(FLOOR_INCLUDED_BYTES)])), []);
  assert.deepEqual(sizes(app([padded(FLOOR_INCLUDED_BYTES + 1)])), ['included.sizeBeyondFloor /included']);

  // Assets: counted over every copy together.
  const entry = makeAssetEntry(png(2, 2));
  assert.ok(entry.ok);
  const withAssets = (id: string, n: number, data?: string[]): Definition => def(id, '1.0.0', {
    assets: Object.fromEntries(Array.from({ length: n }, (_, i) => [`picture${i}`, data === undefined ? entry.entry : { ...entry.entry, data: data[i] }])),
  });
  assert.deepEqual(sizes(app([withAssets('com.example.a', 32), withAssets('com.example.b', 32)])), []);
  assert.deepEqual(sizes(app([withAssets('com.example.a', 32), withAssets('com.example.b', 33)])), ['included.assetCountBeyondFloor /included']);

  // The data of one asset, and of all together.
  const text = (n: number): string => 'A'.repeat(n);
  assert.deepEqual(sizes(app([withAssets('com.example.a', 1, [text(FLOOR_INCLUDED_ASSET_DATA_CHARS)])])), []);
  assert.deepEqual(sizes(app([withAssets('com.example.a', 1, [text(FLOOR_INCLUDED_ASSET_DATA_CHARS + 4)])])), ['included.assetDataBeyondFloor /included/0/assets/picture0/data']);
  const third = FLOOR_INCLUDED_ASSETS_DATA_CHARS / 4;
  assert.deepEqual(sizes(app([withAssets('com.example.a', 2, [text(third), text(third)]), withAssets('com.example.b', 2, [text(third), text(third)])])), []);
  assert.deepEqual(sizes(app([withAssets('com.example.a', 2, [text(third), text(third)]), withAssets('com.example.b', 2, [text(third), text(third + 4)])])), ['included.assetTotalBeyondFloor /included']);
  // The pictures of copies never count toward the definition's own sizes.
  assert.deepEqual(codes(check(app([withAssets('com.example.a', 2, [text(third), text(third)]), withAssets('com.example.b', 2, [text(third), text(third + 4)])]), registry()).diagnostics).filter((c) => c.startsWith('asset.') || c.startsWith('document.')), []);
});

test('includedSize counts what every tool reports, and includedBeyondFloor says by how much', () => {
  const copy = def('com.example.part', '1.0.0', { assets: { logo: { ...(makeAssetEntry(png(2, 2), { withData: true }) as unknown as { entry: Doc }).entry } } });
  const doc = { ...def('com.example.app'), included: [copy, design('com.example.brand'), 7] };
  const size = includedSize(doc);
  assert.equal(size.definitions, 1);
  assert.equal(size.designs, 1);
  assert.equal(size.assets, 1);
  const data = String((copy as unknown as { assets: { logo: { data: string } } }).assets.logo.data);
  assert.equal(size.assetData, data.length);
  assert.equal(size.largestAssetData, data.length);
  assert.equal(size.bytes, definitionSize(copy) + definitionSize(design('com.example.brand')));
  assert.deepEqual(includedSize({}), { definitions: 0, designs: 0, bytes: 0, assets: 0, assetData: 0, largestAssetData: 0 });
  const over = includedBeyondFloor({ included: Array.from({ length: 18 }, (_, i) => def(`com.example.p${i}`)) });
  assert.deepEqual(over.map((e) => [e.code, e.size, e.floor]), [['included.countBeyondFloor', 18, 16]]);
  assert.match(over[0]!.message, /18 definitions, 2 more than the 16 every host accepts/);
});

// 4. The writer

function tripRegistry(): MemoryRegistry {
  const savings = def('com.example.savings', '1.0.0', { exports: { state: ['saved'] }, state: { saved: { type: 'number', initial: 0 } } });
  const savings2 = def('com.example.savings', '2.0.0', { exports: { state: ['saved'] }, state: { saved: { type: 'number', initial: 0 } } });
  const trip = def('com.example.trip', '1.0.0', { ...including({ savings: 'com.example.savings' }), uses: { definitions: { savings: { id: 'com.example.savings', version: '^1.0.0' } }, design: { id: 'com.example.trip-look', version: '^1.0.0' } } });
  return registry(savings, savings2, trip, design('com.example.brand'), design('com.example.trip-look'));
}

function tripApp(): Doc {
  return {
    ...def('com.example.app', '1.0.0', { uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { trip: { id: 'com.example.trip', version: '^1.0.0' }, later: { id: 'com.example.savings', version: '^2.0.0' } }, design: { id: 'com.example.brand', version: '^1.0.0' } }, parts: { trip: { definition: 'trip' }, later: { definition: 'later' } } }),
    assets: { logo: { ...(makeAssetEntry(png(3, 3), { withData: true }) as unknown as { entry: Doc }).entry } },
  };
}

test('the writer carries every part and part of a part once, and each design system, in the fixed order', () => {
  const result = withIncluded(tripApp(), tripRegistry());
  assert.ok(result.ok, JSON.stringify(result));
  const list = (result.definition as unknown as Doc)['included'] as Doc[];
  assert.deepEqual(list.map((d) => `${String(d['id'])} ${String(d['version'])}`), [
    'com.example.savings 1.0.0',
    'com.example.savings 2.0.0',
    'com.example.trip 1.0.0',
    'com.example.brand 1.0.0',
    'com.example.trip-look 1.0.0',
  ]);
  assert.deepEqual(result.carried.map((c) => c.kind), ['definition', 'definition', 'definition', 'design', 'design']);
  assert.equal(result.carried[0]!.digest, definitionDigestSync(list[0]));
  assert.equal(result.size.definitions, 3);
  assert.equal(result.size.designs, 2);
  assert.deepEqual(result.missingPictures, []);
  assert.deepEqual(Object.keys(result.definition as unknown as Doc).at(-1), 'included');
  for (const copy of list) assert.equal(Object.hasOwn(copy, 'included'), false);
});

test('the writer changes no other member, keeps the digest, and writing twice gives the same bytes', () => {
  const app = tripApp();
  const before = JSON.stringify(app);
  const once = withIncluded(app, tripRegistry());
  assert.ok(once.ok);
  assert.equal(JSON.stringify(app), before, 'the input is untouched');
  assert.equal(definitionDigestSync(once.definition), definitionDigestSync(app));
  assert.equal(JSON.stringify(withoutIncluded(once.definition)), before);
  const twice = withIncluded(once.definition, tripRegistry());
  assert.ok(twice.ok);
  assert.equal(JSON.stringify(twice.definition), JSON.stringify(once.definition));
  // The carried form writes itself again with a registry that holds nothing but the core catalog.
  const alone = withIncluded(once.definition, registry());
  assert.ok(alone.ok, JSON.stringify(alone));
  assert.equal(JSON.stringify(alone.definition), JSON.stringify(once.definition));
});

test('the written form links and passes its checks against a registry that holds the core catalog only', () => {
  const written = withIncluded(tripApp(), tripRegistry());
  assert.ok(written.ok);
  const coreOnly = registry();
  const result = check(fresh(written.definition), coreOnly);
  // The app's own logo is shown by no view; nothing else is reported.
  assert.deepEqual(codes(result.diagnostics), ['asset.unused /assets/logo']);
  assert.equal(result.linked!.parts['trip']!.carried, true);
  assert.equal(result.linked!.parts['trip']!.parts['savings']!.definition.version, '1.0.0');
  assert.equal(result.linked!.parts['later']!.definition.version, '2.0.0');
  assert.equal(result.linked!.designCarried, true);
  // Without the copies the same app does not open alone.
  assert.deepEqual(codes(check(tripApp(), coreOnly).diagnostics).filter((c) => c.startsWith('uses.')), ['uses.definitionNotFound /uses/definitions/later', 'uses.definitionNotFound /uses/definitions/trip', 'uses.designNotFound /uses/design']);
});

test('the writer drops a copy nothing reaches and lifts the copies a found definition carries', () => {
  const stale = { ...tripApp(), included: [def('com.example.gone'), def('com.example.trip', '1.0.0', including({ savings: 'com.example.savings' }))] };
  const result = withIncluded(stale, tripRegistry());
  assert.ok(result.ok);
  const ids = ((result.definition as unknown as Doc)['included'] as Doc[]).map((d) => String(d['id']));
  assert.ok(!ids.includes('com.example.gone'));
  // The carried trip was used before the registry's, so the trip's design system is not reached.
  assert.ok(!ids.includes('com.example.trip-look'));

  const own = { ...def('com.example.widget', '1.0.0', including({ inner: 'com.example.inner' })), included: [def('com.example.inner')] };
  const app = def('com.example.app', '1.0.0', including({ widget: 'com.example.widget' }));
  const lifted = withIncluded(app, registry(own));
  assert.ok(lifted.ok, JSON.stringify(lifted));
  const list = (lifted.definition as unknown as Doc)['included'] as Doc[];
  assert.deepEqual(list.map((d) => String(d['id'])), ['com.example.inner', 'com.example.widget']);
  assert.equal(Object.hasOwn(list[1]!, 'included'), false);
  assert.deepEqual(codes(check(lifted.definition, registry()).diagnostics), []);
});

test('the writer refuses an unresolved reference by name, a pin that does not hold, and more than maxIncluded', () => {
  const app = def('com.example.app', '1.0.0', including({ trip: 'com.example.trip' }));
  const missing = withIncluded(app, registry(def('com.example.trip', '1.0.0', including({ savings: 'com.example.savings' }))));
  assert.equal(missing.ok, false);
  assert.ok(!missing.ok);
  assert.deepEqual(missing.problems.map((p) => p.code), ['carry.notFound']);
  assert.match(missing.problems[0]!.message, /com\.example\.savings \^1\.0\.0, named at \/uses\/definitions\/savings of com\.example\.trip 1\.0\.0, was not found/);
  assert.deepEqual(missing.problems[0]!.reference, { id: 'com.example.trip', version: '1.0.0', pointer: '/uses/definitions/savings' });

  const pinned = def('com.example.app', '1.0.0', including({ part: { id: 'com.example.part', version: '^1.0.0', digest: `sha256-${'A'.repeat(43)}` } }));
  const mismatch = withIncluded(pinned, registry(def('com.example.part')));
  assert.ok(!mismatch.ok);
  assert.deepEqual(mismatch.problems.map((p) => p.code), ['carry.digestMismatch']);

  const three = def('com.example.app', '1.0.0', including({ a: 'com.example.a', b: 'com.example.b', c: 'com.example.c' }));
  const reg = registry(def('com.example.a'), def('com.example.b'), def('com.example.c'));
  assert.ok(withIncluded(three, reg, { maxIncluded: 3 }).ok);
  const over = withIncluded(three, reg, { maxIncluded: 2 });
  assert.ok(!over.ok);
  assert.deepEqual(over.problems.map((p) => [p.code, p.size, p.limit]), [['carry.beyondLimit', 3, 2]]);
  assert.match(over.problems[0]!.message, /the setting maxIncluded/);
  assert.throws(() => withIncluded(three, reg, { maxIncluded: 1025 }), RangeError);
  assert.throws(() => withIncluded(three, reg, { maxIncluded: 1.5 }), RangeError);

  const big = def('com.example.big', '1.0.0', { extensions: { 'com.example.pad': { text: 'a'.repeat(5000) } } });
  const bytes = withIncluded(def('com.example.app', '1.0.0', including({ big: 'com.example.big' })), registry(big), { maxDefinitionBytes: 1000 });
  assert.ok(!bytes.ok);
  assert.equal(bytes.problems[0]!.code, 'carry.beyondLimit');
  assert.match(bytes.problems[0]!.message, /bytes together, \d+ more than the 1000 in force \(the setting maxDefinitionBytes\)/);

  // A design system that does not resolve is left out, as it only warns.
  const styled = def('com.example.app', '1.0.0', { uses: { design: { id: 'com.example.nowhere', version: '^1.0.0' } } });
  const plain = withIncluded(styled, registry());
  assert.ok(plain.ok);
  assert.equal(Object.hasOwn(plain.definition as unknown as Doc, 'included'), false);
});

test('the writer puts the pictures it holds bytes for into the carried copies', () => {
  const bytes = png(5, 5);
  const made = makeAssetEntry(bytes);
  assert.ok(made.ok);
  const part = def('com.example.part', '1.0.0', { assets: { logo: made.entry } });
  const app = def('com.example.app', '1.0.0', including({ part: 'com.example.part' }));
  const without = withIncluded(app, registry(part));
  assert.ok(without.ok);
  assert.deepEqual(without.missingPictures, [{ id: 'com.example.part', version: '1.0.0', name: 'logo', digest: made.entry.digest }]);
  const wrong = withIncluded(app, registry(part), { pictures: new Map([[made.entry.digest, png(6, 6)]]) });
  assert.ok(wrong.ok);
  assert.equal(wrong.missingPictures.length, 1, 'bytes of another digest are not used');
  const filled = withIncluded(app, registry(part), { pictures: new Map([[digestBytesSync(bytes), bytes]]) });
  assert.ok(filled.ok);
  assert.deepEqual(filled.missingPictures, []);
  const copy = ((filled.definition as unknown as Doc)['included'] as Doc[])[0]!;
  assert.equal(((copy['assets'] as Doc)['logo'] as Doc)['data'], encodeBase64(bytes));
  assert.equal(filled.carried[0]!.digest, definitionDigestSync(part), 'the data of a picture does not change the copy\'s digest');
  assert.deepEqual(codes(check(filled.definition, registry()).diagnostics), []);
});

test('the written list resolves as it is written when two documents bring different versions of one definition', () => {
  // The app carries savings 1.0.0; the trip from the registry finds savings 1.5.0. In one list the app's range fits 1.5.0 too.
  const trip = def('com.example.trip', '1.0.0', including({ savings: 'com.example.savings' }));
  const app = { ...def('com.example.app', '1.0.0', including({ trip: 'com.example.trip', savings: 'com.example.savings' })), included: [def('com.example.savings', '1.0.0')] };
  const result = withIncluded(app, registry(trip, def('com.example.savings', '1.5.0')));
  assert.ok(result.ok, JSON.stringify(result));
  const list = ((result.definition as unknown as Doc)['included'] as Doc[]).map((d) => `${String(d['id'])} ${String(d['version'])}`);
  assert.deepEqual(list, ['com.example.savings 1.5.0', 'com.example.trip 1.0.0']);
  assert.deepEqual(codes(check(result.definition, registry()).diagnostics), []);
  const again = withIncluded(result.definition, registry());
  assert.ok(again.ok);
  assert.equal(JSON.stringify(again.definition), JSON.stringify(result.definition));
});

test('withoutIncluded removes only included, in place of order', () => {
  const doc = { oad: '0.2', id: 'com.example.a', included: [], version: '1.0.0' };
  assert.deepEqual(Object.keys(withoutIncluded(doc)), ['oad', 'id', 'version']);
  assert.equal(Object.hasOwn(doc, 'included'), true, 'the input is untouched');
  const plain = { oad: '0.2' };
  assert.equal(withoutIncluded(plain), plain);
  assert.equal(withoutIncluded(5), 5);
});

// 5. Hostile included

test('a hostile included is answered with diagnostics in bounded time and never with a throw', () => {
  const app = (included: unknown, extra: Doc = {}): Doc => ({ ...def('com.example.app', '1.0.0', extra), included });
  const all = (doc: Doc): Diagnostic[] => {
    const result = check(doc, registry());
    assert.doesNotThrow(() => link(doc as unknown as Definition, registry()));
    assert.doesNotThrow(() => includedSize(doc));
    assert.doesNotThrow(() => includedBeyondFloor(doc));
    assert.doesNotThrow(() => withIncluded(doc, registry()));
    return result.diagnostics;
  };

  // Not an array.
  for (const value of [{ a: 1 }, 'text', 7, null, true]) {
    const found = within(2000, () => all(app(value)));
    assert.ok(codes(found).includes('included.kind /included'), codes(found).join('\n'));
  }

  // Entries that are not objects.
  const odd = within(2000, () => all(app([1, 'two', null, [3], false])));
  assert.equal(odd.filter((d) => d.code === 'included.kind').length, 5);

  // Ten thousand entries, of nothing and of valid copies.
  const empties = within(20000, () => all(app(Array.from({ length: 10_000 }, () => ({})))));
  assert.equal(empties.filter((d) => d.code === 'included.kind').length, 10_000);
  const copies = within(20000, () => all(app(Array.from({ length: 10_000 }, (_, i) => def(`com.example.p${i}`)))));
  assert.equal(copies.filter((d) => d.code === 'included.unused').length, 10_000);
  assert.ok(codes(copies).includes('included.countBeyondFloor /included'));
  const writer = within(20000, () => withIncluded(app(Array.from({ length: 10_000 }, (_, i) => def(`com.example.p${i}`)), including(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`d${i}`, `com.example.p${i}`])))), registry()));
  assert.ok(!writer.ok);
  assert.equal(writer.problems[0]!.code, 'carry.beyondLimit');

  // A copy that names itself, copies that name each other in a ring, a copy with the root's own id.
  const self = within(2000, () => all(app([def('com.example.loop', '1.0.0', including({ me: 'com.example.loop' }))], including({ loop: 'com.example.loop' }))));
  assert.deepEqual(codes(self), ['part.cycle /uses/definitions/loop']);
  const ring = within(2000, () => all(app([
    def('com.example.r1', '1.0.0', including({ next: 'com.example.r2' })),
    def('com.example.r2', '1.0.0', including({ next: 'com.example.r3' })),
    def('com.example.r3', '1.0.0', including({ next: 'com.example.r1' })),
  ], including({ first: 'com.example.r1' }))));
  assert.deepEqual(codes(ring), ['part.cycle /uses/definitions/first']);
  const rootId = within(2000, () => all(app([def('com.example.app', '1.0.0')])));
  assert.deepEqual(codes(rootId), ['included.unused /included/0']);
  const rootIdUsed = within(2000, () => all(app([def('com.example.app', '1.0.0')], including({ me: 'com.example.app' }))));
  assert.deepEqual(codes(rootIdUsed), ['part.cycle /uses/definitions/me']);

  // A document nested to the depth limit inside a copy, and one level deeper.
  const nest = (levels: number): unknown => {
    let value: unknown = 'bottom';
    for (let i = 0; i < levels; i++) value = { n: value };
    return value;
  };
  // The root is level 0, included 1, the copy 2, extensions 3; the objects of the namespace's value are levels 4 to 256.
  const atLimit = within(2000, () => all(app([def('com.example.deep', '1.0.0', { extensions: { 'com.example.x': nest(253) } })])));
  assert.deepEqual(codes(atLimit), ['included.unused /included/0']);
  const beyond = within(2000, () => all(app([def('com.example.deep', '1.0.0', { extensions: { 'com.example.x': nest(254) } })])));
  assert.deepEqual(codes(beyond), ['document.invalid ']);
});

// 5. The format's own documents, two documents of one id and version, and the bounds the setting moves

test('the writer leaves the default design system out, and the written file links against the core catalog folder', async () => {
  const { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectories } = await import('../src/node.ts');
  const coreFolder = await loadRegistryFromDirectories([CORE_CATALOG_DIRECTORY]);
  const app = def('com.example.app', '1.0.0', { ...including({ trip: 'com.example.trip' }), uses: { definitions: { trip: { id: 'com.example.trip', version: '^1.0.0' } }, design: { id: 'org.openappdefinition.design.default', version: '^0.2.0' } } });
  const trip = def('com.example.trip', '1.0.0', { uses: { design: { id: 'org.openappdefinition.design.default', version: '^0.2.0' } } });
  const reg = registry(trip, JSON.parse(readFileSync(new URL('../../../catalogs/core/default.oaddesign.json', import.meta.url), 'utf8')));
  const written = withIncluded(app, reg);
  assert.ok(written.ok, JSON.stringify(written));
  const list = (written.definition as unknown as Doc)['included'] as Doc[];
  assert.deepEqual(list.map((d) => String(d['id'])), ['com.example.trip']);
  assert.deepEqual(written.carried.map((c) => c.kind), ['definition']);
  const { linked, diagnostics } = link(fresh(written.definition), coreFolder);
  assert.deepEqual(codes(diagnostics), []);
  assert.equal((linked!.design as unknown as Doc)['id'], 'org.openappdefinition.design.default');
  assert.equal(linked!.designCarried, undefined);
  assert.equal(linked!.parts['trip']!.carried, true);
  assert.equal(linked!.parts['trip']!.designCarried, undefined);
  // A copy of the default design system the file already had is dropped, not written again.
  const stale = { ...app, included: [design('org.openappdefinition.design.default', '0.2.0')] };
  const again = withIncluded(stale, reg);
  assert.ok(again.ok);
  assert.deepEqual(((again.definition as unknown as Doc)['included'] as Doc[]).map((d) => String(d['id'])), ['com.example.trip']);
  // A definition with the format's id is left out as well, and what it uses is not followed.
  const formatPart = def('org.openappdefinition.example', '1.0.0', including({ inner: 'com.example.inner' }));
  const usesFormat = withIncluded(def('com.example.app', '1.0.0', including({ part: { id: 'org.openappdefinition.example', version: '^1.0.0' } })), registry(formatPart));
  assert.ok(usesFormat.ok, JSON.stringify(usesFormat));
  assert.equal(Object.hasOwn(usesFormat.definition as unknown as Doc, 'included'), false);
});

test('included.reserved: a carried copy with an id of the format itself is refused by the checks', () => {
  const app = { ...def('com.example.app', '1.0.0', { uses: { design: { id: 'org.openappdefinition.design.default', version: '^0.2.0' } } }), included: [design('org.openappdefinition.design.default', '0.2.0')] };
  const found = check(app, registry(design('org.openappdefinition.design.default', '0.2.0')));
  // The schema says it too, at the same place.
  assert.deepEqual(codes(found.diagnostics), ['included.reserved /included/0/id', 'schema.invalid /included/0/id']);
  assert.equal(found.ok, false);
  assert.match(found.diagnostics[0]!.message, /begins with org\.openappdefinition\., which names a document of the format itself/);
  // A definition with such an id is refused the same way; a similar id of another publisher is not.
  const part = { ...def('com.example.app'), included: [def('org.openappdefinition.part')] };
  assert.deepEqual(codes(check(part, registry()).diagnostics).filter((c) => c.startsWith('included.')), ['included.reserved /included/0/id']);
  const lookalike = { ...def('com.example.app'), included: [def('org.openappdefinitions.part')] };
  assert.deepEqual(codes(check(lookalike, registry()).diagnostics).filter((c) => c.startsWith('included.')), ['included.unused /included/0']);
});

test('a lookup of an id of the format itself ignores a carried copy, even when the file is linked anyway', () => {
  const own = design('org.openappdefinition.design.default', '0.3.0');
  const app = { ...def('com.example.app', '1.0.0', { ...including({ part: { id: 'org.openappdefinition.part', version: '^1.0.0' } }), uses: { definitions: { part: { id: 'org.openappdefinition.part', version: '^1.0.0' } }, design: { id: 'org.openappdefinition.design.default', version: '>=0.2.0' } } }), included: [own, def('org.openappdefinition.part', '1.0.0', { meta: { name: 'Carried', description: 'Carried.' } })] };
  const host = registry(design('org.openappdefinition.design.default', '0.2.0'), def('org.openappdefinition.part', '1.0.0', { meta: { name: 'Host', description: 'Provided by the host.' } }));
  const { linked } = link(app, host);
  assert.equal((linked!.design as unknown as Doc)['version'], '0.2.0');
  assert.equal(linked!.designCarried, undefined);
  assert.equal(linked!.parts['part']!.definition.meta.name, 'Host');
  assert.equal(linked!.parts['part']!.carried, undefined);
  // With nothing where the host looks, the reference is not found: the carried copy never stands in.
  const bare = link(app, registry());
  assert.equal(bare.linked!.design, undefined);
  assert.deepEqual(codes(bare.diagnostics), ['uses.designNotFound /uses/design', 'uses.definitionNotFound /uses/definitions/part']);
});

test('carry.conflict: two different documents of one id and version are refused and both are named', () => {
  // The app carries its own savings 1.0.0; the widget the registry gives carries another savings 1.0.0.
  const ours = def('com.example.savings', '1.0.0', { meta: { name: 'Ours', description: 'The app\'s savings.' } });
  const theirs = def('com.example.savings', '1.0.0', { meta: { name: 'Theirs', description: 'The widget\'s savings.' } });
  const widget = { ...def('com.example.widget', '1.0.0', including({ savings: 'com.example.savings' })), included: [theirs] };
  const app = { ...def('com.example.app', '1.0.0', including({ savings: 'com.example.savings', widget: 'com.example.widget' })), included: [ours] };
  const result = withIncluded(app, registry(widget));
  assert.ok(!result.ok);
  assert.deepEqual(result.problems.map((p) => p.code), ['carry.conflict']);
  const problem = result.problems[0]!;
  assert.deepEqual(problem.conflict, {
    kind: 'definition',
    id: 'com.example.savings',
    version: '1.0.0',
    reached: [
      { digest: definitionDigestSync(ours), reference: { id: 'com.example.app', version: '1.0.0', pointer: '/uses/definitions/savings' } },
      { digest: definitionDigestSync(theirs), reference: { id: 'com.example.widget', version: '1.0.0', pointer: '/uses/definitions/savings' } },
    ],
  });
  assert.match(problem.message, /two different documents claim to be the definition com\.example\.savings 1\.0\.0: one, with digest sha256-\S+, is reached at \/uses\/definitions\/savings of com\.example\.app 1\.0\.0, the other, with digest sha256-\S+, at \/uses\/definitions\/savings of com\.example\.widget 1\.0\.0/);

  // Equal digests are one document: two objects with the same content are carried once.
  const same = { ...def('com.example.widget', '1.0.0', including({ savings: 'com.example.savings' })), included: [fresh(ours)] };
  const one = withIncluded(app, registry(same));
  assert.ok(one.ok, JSON.stringify(one));
  assert.deepEqual(one.carried.map((c) => `${c.id} ${c.version}`), ['com.example.savings 1.0.0', 'com.example.widget 1.0.0']);

  // Design systems are held to the same rule.
  const brandA = design('com.example.brand');
  const brandB = { ...design('com.example.brand'), meta: { name: 'Other', description: 'Another brand.' } };
  const styled = { ...def('com.example.widget', '1.0.0', { uses: { design: { id: 'com.example.brand', version: '^1.0.0' } } }), included: [brandB] };
  const styledApp = { ...def('com.example.app', '1.0.0', { ...including({ widget: 'com.example.widget' }), uses: { definitions: { widget: { id: 'com.example.widget', version: '^1.0.0' } }, design: { id: 'com.example.brand', version: '^1.0.0' } } }), included: [brandA] };
  const designs = withIncluded(styledApp, registry(styled));
  assert.ok(!designs.ok);
  assert.deepEqual(designs.problems.map((p) => [p.code, p.conflict?.kind, p.conflict?.reached.map((r) => r.reference.pointer)]), [['carry.conflict', 'design', ['/uses/design', '/uses/design']]]);
  assert.match(designs.problems[0]!.message, /the design system com\.example\.brand 1\.0\.0/);
});

test('the bound on design systems is maxIncluded plus one, and FLOOR_INCLUDED_DESIGNS stays what the checks warn beyond', () => {
  // Eighteen parts, each with a design system of its own, and the app's: nineteen design systems.
  const refs: Record<string, string> = {};
  const docs: unknown[] = [];
  for (let i = 1; i <= 18; i++) {
    refs[`p${i}`] = `com.example.p${i}`;
    docs.push(def(`com.example.p${i}`, '1.0.0', { uses: { design: { id: `com.example.look${i}`, version: '^1.0.0' } } }), design(`com.example.look${i}`));
  }
  const parts = including(refs);
  const app = def('com.example.app', '1.0.0', { ...parts, uses: { ...(parts['uses'] as Doc), design: { id: 'com.example.look0', version: '^1.0.0' } } });
  const reg = registry(...docs, design('com.example.look0'));
  const written = withIncluded(app, reg, { maxIncluded: 18 });
  assert.ok(written.ok, JSON.stringify(written));
  assert.equal(written.size.designs, 19);
  assert.ok(19 > FLOOR_INCLUDED_DESIGNS);
  assert.deepEqual(codes(check(written.definition, registry()).diagnostics).filter((c) => c.startsWith('included.')), ['included.countBeyondFloor /included', 'included.countBeyondFloor /included']);
});

test('more than maxIncluded definitions is said as "more than", since the count stops at the first one past it', () => {
  const refs: Record<string, string> = {};
  const docs: unknown[] = [];
  for (let i = 1; i <= 6; i++) {
    refs[`p${i}`] = `com.example.p${i}`;
    docs.push(def(`com.example.p${i}`));
  }
  const over = withIncluded(def('com.example.app', '1.0.0', including(refs)), registry(...docs), { maxIncluded: 2 });
  assert.ok(!over.ok);
  assert.deepEqual(over.problems.map((p) => [p.code, p.size, p.limit]), [['carry.beyondLimit', 3, 2]]);
  assert.equal(over.problems[0]!.message, 'the app includes more than 2 definitions in all, counting the parts of its parts once each, and 2 is the most in force (the setting maxIncluded); raise the setting to include more');
});

test('carry.beyondLimit names the size it is about in measure, at every size the writer holds the copies to', () => {
  const measures = (result: ReturnType<typeof withIncluded>): unknown[] => (result.ok ? [] : result.problems.map((p) => [p.code, p.measure]));

  // More definitions than the setting maxIncluded.
  const three = def('com.example.app', '1.0.0', including({ a: 'com.example.a', b: 'com.example.b', c: 'com.example.c' }));
  assert.deepEqual(measures(withIncluded(three, registry(def('com.example.a'), def('com.example.b'), def('com.example.c')), { maxIncluded: 2 })), [['carry.beyondLimit', 'definitions']]);

  // More bytes than the setting maxDefinitionBytes.
  const big = def('com.example.big', '1.0.0', { extensions: { 'com.example.pad': { text: 'a'.repeat(5000) } } });
  assert.deepEqual(measures(withIncluded(def('com.example.app', '1.0.0', including({ big: 'com.example.big' })), registry(big), { maxDefinitionBytes: 1000 })), [['carry.beyondLimit', 'bytes']]);

  // The sizes of the copies' assets that every host accepts: how many, the longest data, and all data together.
  const entry = makeAssetEntry(png(2, 2));
  assert.ok(entry.ok);
  const withAssets = (id: string, n: number, data?: string[]): Definition => def(id, '1.0.0', {
    assets: Object.fromEntries(Array.from({ length: n }, (_, i) => [`picture${i}`, data === undefined ? entry.entry : { ...entry.entry, data: data[i] }])),
  });
  const two = def('com.example.app', '1.0.0', including({ a: 'com.example.a', b: 'com.example.b' }));
  const one = def('com.example.app', '1.0.0', including({ a: 'com.example.a' }));
  assert.deepEqual(measures(withIncluded(two, registry(withAssets('com.example.a', 32), withAssets('com.example.b', 33)))), [['carry.beyondLimit', 'assets']]);
  const text = (n: number): string => 'A'.repeat(n);
  assert.deepEqual(measures(withIncluded(one, registry(withAssets('com.example.a', 1, [text(FLOOR_INCLUDED_ASSET_DATA_CHARS + 4)])))), [['carry.beyondLimit', 'largestAssetData']]);
  const quarter = FLOOR_INCLUDED_ASSETS_DATA_CHARS / 4;
  const all = withIncluded(two, registry(withAssets('com.example.a', 2, [text(quarter), text(quarter)]), withAssets('com.example.b', 2, [text(quarter), text(quarter + 4)])));
  assert.deepEqual(measures(all), [['carry.beyondLimit', 'assetData']]);
  // The message is what it was: the member is beside it, not in it.
  assert.ok(!all.ok);
  assert.match(all.problems[0]!.message, /^the data of all assets of the carried copies is \d+ characters together, 4 more than the 2621440 in force, which every host accepts$/);

  // Within every size, nothing is said.
  assert.ok(withIncluded(two, registry(withAssets('com.example.a', 32), withAssets('com.example.b', 32))).ok);
});
