import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MemoryRegistry,
  capabilities,
  capabilityContract,
  capabilityEvent,
  catalogType,
  controlContract,
  digest,
  digestSync,
  givenByUse,
  link,
  operation,
  scopeDeclaration,
} from '../src/index.ts';
import type { CapabilityContract, Catalog, Definition } from '../src/index.ts';
import { loadRegistryFromDirectory } from '../src/node.ts';

function catalog(version: string): Catalog {
  return {
    oadCatalog: '0.2',
    id: 'com.example.cat',
    version,
    meta: { name: 'Cat', description: 'A catalog.' },
    types: { Item: { type: 'object' } },
    contracts: {
      label: {
        kind: 'control',
        intent: 'Text.',
        interface: { props: { text: { type: 'string' } } },
        surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
        accessibility: { role: 'paragraph' },
      },
      store: {
        kind: 'capability',
        intent: 'Items.',
        interface: {
          operations: { list: { description: 'List.', scope: 'store.read', effect: 'read' } },
          events: { changed: { description: 'Changed.', scope: 'store.read' } },
          scopes: { 'store.read': { description: 'Read.', sensitivity: 'low' } },
        },
      },
    },
  };
}

function definition(id: string, extra: Partial<Definition> = {}): Definition {
  return { oad: '0.2', id, version: '1.0.0', meta: { name: id, description: 'A definition.' }, ...extra };
}

test('MemoryRegistry returns the highest version in range', () => {
  const registry = new MemoryRegistry().add(catalog('1.0.0')).add(catalog('1.4.2')).add(catalog('2.0.0')).add(catalog('1.5.0-beta.1'));
  assert.equal(registry.catalog('com.example.cat', '^1.0.0')?.version, '1.4.2');
  assert.equal(registry.catalog('com.example.cat', '>=2')?.version, '2.0.0');
  assert.equal(registry.catalog('com.example.cat', '^3.0.0'), undefined);
  assert.equal(registry.catalog('com.example.other', '*'), undefined);
  assert.equal(registry.catalog('com.example.cat', 'not a range'), undefined);
  assert.equal(registry.definition('com.example.cat', '*'), undefined);
  assert.throws(() => registry.add({ hello: 'world' } as never), TypeError);
  assert.equal(registry.tryAdd({ oad: '0.2', id: 'x.y', version: 'one' }), false);
});

test('link resolves catalogs and offers lookups', () => {
  const registry = new MemoryRegistry().add(catalog('1.2.0'));
  const def = definition('com.example.app', {
    uses: { catalogs: { c: { id: 'com.example.cat', version: '^1.0.0' } } },
    capabilities: { items: { contract: 'c:store', description: 'Items.' }, label: { contract: 'c:label', description: 'Wrong kind.' } },
  });
  const { linked, diagnostics } = link(def, registry);
  assert.deepEqual(diagnostics, []);
  assert.equal(linked!.catalogs['c']!.version, '1.2.0');
  assert.equal(controlContract(linked!, 'c:label')?.name, 'label');
  assert.equal(controlContract(linked!, 'c:store'), undefined);
  assert.equal(capabilityContract(linked!, 'items')?.name, 'store');
  assert.equal(capabilityContract(linked!, 'label'), undefined);
  assert.equal(operation(linked!, 'items.list')?.operation.effect, 'read');
  assert.equal(operation(linked!, 'items.nope'), undefined);
  assert.equal(capabilityEvent(linked!, 'items.changed')?.event.scope, 'store.read');
  assert.equal(scopeDeclaration(linked!, 'items', 'store.read')?.sensitivity, 'low');
  assert.equal(catalogType(linked!, 'c:Item')?.name, 'Item');
  assert.equal(catalogType(linked!, 'c:Nope'), undefined);
  assert.deepEqual(capabilities(linked!).map((c) => [c.alias, c.contractName]), [['items', 'store'], ['label', undefined]]);
});

test('link reports unresolved references and keeps going', () => {
  const def = definition('com.example.app', {
    uses: {
      catalogs: { c: { id: 'com.example.none', version: '^1.0.0' } },
      definitions: { p: { id: 'com.example.none', version: '^1.0.0' } },
      design: { id: 'com.example.none', version: '^1.0.0' },
    },
  });
  const { linked, diagnostics } = link(def, new MemoryRegistry());
  assert.ok(linked);
  assert.deepEqual(diagnostics.map((d) => `${d.severity} ${d.code} ${d.pointer}`).sort(), [
    'error uses.catalogNotFound /uses/catalogs/c',
    'error uses.definitionNotFound /uses/definitions/p',
    'warning uses.designNotFound /uses/design',
  ]);
});

test('link verifies pinned digests, synchronously and in agreement with digest()', async () => {
  const part = definition('com.example.part');
  const pinned = await digest(part);
  assert.equal(digestSync(part), pinned);
  const registry = new MemoryRegistry().add(part);
  const uses = (d: string) => definition('com.example.app', { uses: { definitions: { p: { id: 'com.example.part', version: '1.0.0', digest: d } } }, parts: { inner: { definition: 'p' } } });
  const good = link(uses(pinned), registry);
  assert.deepEqual(good.diagnostics, []);
  assert.equal(good.linked!.parts['inner']!.definition.id, 'com.example.part');
  const bad = link(uses('sha256-RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o'), registry);
  assert.deepEqual(bad.diagnostics.map((d) => d.code), ['uses.digestMismatch']);
  assert.equal(bad.linked!.parts['inner'], undefined);
});

test('link detects include cycles, including a definition that includes itself', () => {
  const include = (id: string, target: string) => definition(id, { uses: { definitions: { next: { id: target, version: '^1.0.0' } } }, parts: { inner: { definition: 'next' } } });
  const registry = new MemoryRegistry().add(include('com.example.a', 'com.example.b')).add(include('com.example.b', 'com.example.a')).add(include('com.example.self', 'com.example.self'));
  assert.deepEqual(link(include('com.example.root', 'com.example.a'), registry).diagnostics.map((d) => `${d.code} ${d.pointer}`), ['part.cycle /uses/definitions/next']);
  assert.deepEqual(link(include('com.example.self', 'com.example.self'), registry).diagnostics.map((d) => d.code), ['part.cycle']);
});

test('link enforces the depth limit of 8 levels of parts', () => {
  const chain = (n: number) => {
    const registry = new MemoryRegistry();
    for (let i = 1; i <= n; i++) {
      registry.add(i < n ? definition(`com.example.d${i}`, { uses: { definitions: { next: { id: `com.example.d${i + 1}`, version: '1.0.0' } } }, parts: { inner: { definition: 'next' } } }) : definition(`com.example.d${i}`));
    }
    const root = definition('com.example.root', { uses: { definitions: { next: { id: 'com.example.d1', version: '1.0.0' } } }, parts: { inner: { definition: 'next' } } });
    return link(root, registry).diagnostics.map((d) => `${d.code} ${d.pointer}`);
  };
  assert.deepEqual(chain(8), []);
  assert.deepEqual(chain(9), ['part.tooDeep /uses/definitions/next']);
});

test('link survives hostile registries and inputs', () => {
  const throwing = {
    catalog(): never { throw new Error('boom'); },
    definition(): never { throw new Error('boom'); },
    design(): never { throw new Error('boom'); },
  };
  const def = definition('com.example.app', { uses: { catalogs: { c: { id: 'x.y', version: '1' } } } });
  assert.deepEqual(link(def, throwing).diagnostics.map((d) => d.code), ['uses.catalogNotFound']);
  assert.deepEqual(link(null as never, new MemoryRegistry()).diagnostics.map((d) => d.code), ['document.invalid']);
  const proto = JSON.parse('{"oad":"0.2","id":"a.b","version":"1.0.0","meta":{},"uses":{"catalogs":{"__proto__":{"id":"x.y","version":"1"}}}}');
  const result = link(proto, new MemoryRegistry());
  assert.deepEqual(result.diagnostics.map((d) => d.pointer), ['/uses/catalogs/__proto__']);
  assert.equal(({} as Record<string, unknown>)['id'], undefined);
});

test('loadRegistryFromDirectory loads every document kind recursively', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oad-registry-'));
  try {
    mkdirSync(join(dir, 'nested', 'deeper'), { recursive: true });
    writeFileSync(join(dir, 'cat.oadcatalog.json'), JSON.stringify(catalog('1.0.0')));
    writeFileSync(join(dir, 'nested', 'app.oad.json'), JSON.stringify(definition('com.example.app')));
    writeFileSync(join(dir, 'nested', 'deeper', 'style.oaddesign.json'), JSON.stringify({ oadDesign: '0.2', id: 'com.example.style', version: '1.0.0', meta: { name: 's', description: 's' } }));
    writeFileSync(join(dir, 'nested', 'broken.oad.json'), '{ not json');
    writeFileSync(join(dir, 'ignored.json'), JSON.stringify(definition('com.example.ignored')));
    const errors: string[] = [];
    const registry = await loadRegistryFromDirectory(dir, { onError: (file) => errors.push(file) });
    assert.equal(registry.catalog('com.example.cat', '*')?.version, '1.0.0');
    assert.equal(registry.definition('com.example.app', '1.0.0')?.id, 'com.example.app');
    assert.equal(registry.design('com.example.style', '^1.0.0')?.id, 'com.example.style');
    assert.equal(registry.definition('com.example.ignored', '*'), undefined);
    assert.deepEqual(errors, [join(dir, 'nested', 'broken.oad.json')]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('linking follows the catalogs that catalogs use, and ends on cycles', async () => {
  const { catalogContext, catalogContract, definitionTypeContext, resolveTypeRef, validateValue, staticTypes } = await import('../src/index.ts');
  const base: Catalog = {
    oadCatalog: '0.2', id: 'com.example.base', version: '1.0.0', meta: { name: 'Base', description: 'Base types.' },
    types: { File: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^f-[0-9]+$' } }, additionalProperties: false } },
    contracts: { files: { kind: 'capability', intent: 'Files.', interface: { scopes: { 'files.read': { description: 'Read.', sensitivity: 'low' } } } } },
  };
  const vendor: Catalog = {
    oadCatalog: '0.2', id: 'com.example.vendor', version: '1.0.0', meta: { name: 'Vendor', description: 'Uses base.' },
    uses: { catalogs: { base: { id: 'com.example.base', version: '^1.0.0' }, loop: { id: 'com.example.vendor', version: '^1.0.0' }, gone: { id: 'com.example.gone', version: '^1.0.0' } } },
    types: { Claim: { type: 'object', properties: { receipt: { $ref: 'base:File' }, later: { $ref: 'gone:Thing' } } } },
    contracts: { claims: { kind: 'capability', intent: 'Claims.', interface: { scopes: { 'claims.read': { description: 'Read.', sensitivity: 'low' } } }, requires: [{ contract: 'base:files', scopes: ['files.read'] }] } },
  };
  const def: Definition = { oad: '0.2', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app.' }, uses: { catalogs: { v: { id: 'com.example.vendor', version: '^1.0.0' } } } };
  const { linked } = link(def, new MemoryRegistry().add(base).add(vendor));
  const v = linked!.catalogs['v']!;
  assert.deepEqual(Object.keys(linked!.catalogLinks.get(v)!.catalogs), ['base', 'loop']);
  assert.deepEqual(linked!.catalogLinks.get(v)!.missing, ['gone']);
  // A definition type that names a catalog type follows the catalog's own aliases.
  assert.deepEqual(validateValue(linked!, 'v:Claim', { receipt: { id: 'f-1' } }), []);
  assert.equal(validateValue(linked!, 'v:Claim', { receipt: { id: 'nope' } })[0]!.pointer, '/receipt/id');
  // A reference through an alias whose catalog did not resolve is any.
  assert.deepEqual(validateValue(linked!, 'v:Claim', { later: 42 }), []);
  const ctx = catalogContext(linked!, v);
  assert.equal(resolveTypeRef(ctx, 'gone:Thing').unavailable, true);
  assert.equal((catalogContract(linked!.catalogLinks, v, 'base:files') as { name: string }).name, 'files');
  assert.equal(catalogContract(linked!.catalogLinks, v, 'gone:files'), 'unresolved');
  assert.equal(catalogContract(linked!.catalogLinks, v, 'nope:files'), undefined);
  // Static types of a catalog type resolve each $ref where it was written.
  const st = staticTypes(definitionTypeContext(linked!)).fromRef('v:Claim');
  assert.equal(st.kind, 'map');
  const receipt = (st as { member(n: string): { kind: string; closed?: boolean; names(): readonly string[] } | undefined }).member('receipt')!;
  assert.equal(receipt.kind, 'map');
  assert.equal(receipt.closed, true);
  assert.deepEqual(receipt.names(), ['id']);
});

test('verifyDerivedFrom checks the digest of the definition a fork names', async () => {
  const { verifyDerivedFrom } = await import('../src/index.ts');
  const origin: Definition = { oad: '0.2', id: 'com.example.origin', version: '1.2.0', meta: { name: 'Origin', description: 'The original.' } };
  const registry = new MemoryRegistry().add(origin).add({ ...origin, version: '1.3.0' });
  const fork = (digestValue?: string, version = '1.2.0'): Definition => ({
    oad: '0.2', id: 'com.example.fork', version: '1.0.0',
    meta: { name: 'Fork', description: 'A fork.', derivedFrom: { id: 'com.example.origin', version, ...(digestValue === undefined ? {} : { digest: digestValue }) } },
  });
  assert.deepEqual(verifyDerivedFrom(fork(), registry), { status: 'none' });
  assert.equal(verifyDerivedFrom(fork(digestSync(origin)), registry).status, 'verified');
  assert.equal(verifyDerivedFrom(fork(digestSync({ ...origin, version: '1.3.0' })), registry).status, 'mismatch');
  assert.equal(verifyDerivedFrom(fork(digestSync(origin), '9.9.9'), registry).status, 'unverified');
});

test('part.tooDeep does not depend on the order in which includes are met', () => {
  const mk = (id: string, includes: string[]): Definition => ({
    oad: '0.2', id, version: '1.0.0', meta: { name: id, description: 'D.' },
    ...(includes.length > 0 ? { uses: { definitions: Object.fromEntries(includes.map((inc, i) => [`d${i}`, { id: inc, version: '^1.0.0' }])) }, parts: Object.fromEntries(includes.map((_, i) => [`p${i}`, { definition: `d${i}` }])) } : {}),
  });
  const reg = new MemoryRegistry();
  reg.add(mk('com.example.y', []));
  reg.add(mk('com.example.x', ['com.example.y']));
  for (let i = 7; i >= 1; i--) reg.add(mk(`com.example.b${i}`, [i === 7 ? 'com.example.x' : `com.example.b${i + 1}`]));
  const codes = (includes: string[]): string[] => link(mk('com.example.root', includes), reg).diagnostics.map((d) => `${d.code} ${d.pointer}`);
  assert.deepEqual(codes(['com.example.x', 'com.example.b1']), ['part.tooDeep /uses/definitions/d1']);
  assert.deepEqual(codes(['com.example.b1', 'com.example.x']), ['part.tooDeep /uses/definitions/d0']);
  assert.deepEqual(codes(['com.example.b1']), ['part.tooDeep /uses/definitions/d0']);
  assert.deepEqual(codes(['com.example.x']), []);
});

test('givenByUse is true exactly when a request names scopes and every one is given by use', () => {
  const contract = {
    kind: 'capability',
    intent: 'Files a person chooses.',
    interface: {
      scopes: {
        'files.pick': { description: 'Choose files.', sensitivity: 'low', consent: 'use' },
        'files.save': { description: 'Save files.', sensitivity: 'low', consent: 'use' },
        'files.list': { description: 'List files.', sensitivity: 'medium', consent: 'asked' },
        'files.watch': { description: 'Watch files.', sensitivity: 'medium' },
      },
    },
  } as CapabilityContract;
  assert.equal(givenByUse(contract, { scopes: ['files.pick'] }), true);
  assert.equal(givenByUse(contract, { scopes: ['files.pick', 'files.save'], operations: ['pick'] }), true);
  assert.equal(givenByUse(contract, { scopes: ['files.pick', 'files.list'] }), false);
  assert.equal(givenByUse(contract, { scopes: ['files.watch'] }), false);
  assert.equal(givenByUse(contract, { scopes: ['files.list'] }), false);
  assert.equal(givenByUse(contract, { scopes: [] }), false);
  // A scope the contract does not declare makes it false.
  assert.equal(givenByUse(contract, { scopes: ['files.pick', 'files.delete'] }), false);
  assert.equal(givenByUse(contract, { scopes: ['__proto__'] }), false);
  // A contract with the background or egress trait is never given by use, whatever its scopes say.
  for (const traits of [['background'], ['egress'], ['personal', 'egress']]) {
    assert.equal(givenByUse({ ...contract, interface: { ...contract.interface, traits } } as CapabilityContract, { scopes: ['files.pick'] }), false, traits.join());
  }
  assert.equal(givenByUse({ ...contract, interface: { ...contract.interface, traits: ['personal'] } } as CapabilityContract, { scopes: ['files.pick'] }), true);
  // A contract with no scopes, or a malformed request, is never given by use.
  assert.equal(givenByUse({ kind: 'capability', intent: 'None.', interface: {} }, { scopes: ['files.pick'] }), false);
  assert.equal(givenByUse(contract, { scopes: 'files.pick' } as never), false);
});
