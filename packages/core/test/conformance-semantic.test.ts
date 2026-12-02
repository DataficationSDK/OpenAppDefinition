import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { validateDocument } from '@openappdefinition/schema';
import type { DocumentKind } from '@openappdefinition/schema';
import { DIAGNOSTIC_CODES, MemoryRegistry, check, checkCatalog, checkDesign } from '../src/index.ts';
import type { Diagnostic } from '../src/index.ts';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectories } from '../src/node.ts';

const repo = new URL('../../../', import.meta.url);
const semantic = new URL('conformance/0.2/semantic/', repo);

function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(url, 'utf8'));
}

function format(list: Diagnostic[]): string {
  return list.map((d) => `  ${d.severity} ${d.code} at ${d.pointer || '/'}: ${d.message}`).join('\n');
}

function kindOf(file: string): DocumentKind {
  if (file.endsWith('.oadcatalog.json')) return 'catalog';
  if (file.endsWith('.oaddesign.json')) return 'design';
  return 'definition';
}

// The fixtures resolve against their registry and the core catalog, which every validator has.
const registry = await loadRegistryFromDirectories([new URL('registry', semantic).pathname, CORE_CATALOG_DIRECTORY], {
  onError: (file, error) => {
    throw new Error(`cannot load ${file}: ${String(error)}`);
  },
});

function checkFile(file: string, doc: unknown): Diagnostic[] {
  switch (kindOf(file)) {
    case 'catalog': return checkCatalog(doc, registry).diagnostics;
    case 'design': return checkDesign(doc, registry).diagnostics;
    default: return check(doc, registry).diagnostics;
  }
}

interface ManifestEntry {
  file: string;
  code: string;
  pointer: string;
}

const invalidDir = new URL('invalid/', semantic);
const manifest = readJson(new URL('manifest.json', invalidDir)) as ManifestEntry[];
const invalidFiles = readdirSync(invalidDir).filter((f) => f.endsWith('.json') && f !== 'manifest.json').sort();

test('semantic manifest lists every invalid fixture once, with known codes', () => {
  assert.deepEqual(manifest.map((m) => m.file).sort(), invalidFiles);
  for (const entry of manifest) {
    assert.ok(Object.hasOwn(DIAGNOSTIC_CODES, entry.code), `${entry.file}: unknown code ${entry.code}`);
    assert.match(entry.pointer, /^(?:\/(?:[^~/]|~[01])*)*$/, `${entry.file}: pointer must be a JSON Pointer`);
  }
});

test('every code that a schema-valid document can break has an invalid fixture', () => {
  const covered = new Set(manifest.map((m) => m.code));
  // The size warnings other than the count of assets need documents of megabytes; the tests of core build them in memory.
  const exempt = new Set(['document.invalid', 'schema.invalid', 'document.beyondFloor', 'asset.dataBeyondFloor', 'asset.totalBeyondFloor', 'included.sizeBeyondFloor', 'included.assetDataBeyondFloor', 'included.assetTotalBeyondFloor']);
  const missing = Object.entries(DIAGNOSTIC_CODES)
    .filter(([code, info]) => !covered.has(code) && !exempt.has(code) && info.schemaEnforced !== true)
    .map(([code]) => code);
  assert.deepEqual(missing, []);
});

for (const entry of manifest) {
  test(`semantic/invalid/${entry.file} reports ${entry.code} at ${entry.pointer}`, () => {
    const doc = readJson(new URL(entry.file, invalidDir));
    const schema = validateDocument(kindOf(entry.file), doc);
    if (entry.code === 'document.version') {
      // A document of another version is not read further, so its schema reports only the version marker.
      assert.deepEqual(schema.issues.map((i) => i.pointer), [entry.pointer]);
    } else {
      assert.ok(schema.valid, `fixture must be schema-valid:\n${schema.issues.map((i) => `  ${i.pointer}: ${i.message}`).join('\n')}`);
    }
    const diagnostics = checkFile(entry.file, doc);
    assert.equal(diagnostics.length, 1, `expected exactly one diagnostic:\n${format(diagnostics)}`);
    assert.equal(diagnostics[0]!.code, entry.code, format(diagnostics));
    assert.equal(diagnostics[0]!.pointer, entry.pointer, format(diagnostics));
    assert.equal(diagnostics[0]!.severity, DIAGNOSTIC_CODES[entry.code]!.severity);
  });
}

const validDir = new URL('valid/', semantic);
for (const file of readdirSync(validDir).filter((f) => f.endsWith('.json')).sort()) {
  test(`semantic/valid/${file} is clean`, () => {
    const doc = readJson(new URL(file, validDir));
    assert.ok(validateDocument(kindOf(file), doc).valid, 'fixture must be schema-valid');
    const diagnostics = checkFile(file, doc);
    assert.deepEqual(diagnostics, [], format(diagnostics));
  });
}

// Registry documents are themselves conforming, except the ones built to fail.
const registryDir = new URL('registry/', semantic);
const deliberatelyBroken: Record<string, string[]> = {
  'broken-part.oad.json': ['reference.unknownState'],
  // A later version of a part that a valid fixture carries; it is there to show that the carried copy is used.
  'carried-part-newer.oad.json': ['reference.unknownState'],
  // It uses the catalog of the invalid catalog-cycle fixture, which the registry does not hold.
  'catalog-cycle.oadcatalog.json': ['uses.catalogNotFound'],
  'cycle-a.oad.json': ['part.cycle'],
  'cycle-b.oad.json': ['part.cycle'],
};
for (const file of readdirSync(registryDir).filter((f) => f.endsWith('.json')).sort()) {
  test(`semantic/registry/${file} is ${Object.hasOwn(deliberatelyBroken, file) ? 'broken as intended' : 'clean'}`, () => {
    const doc = readJson(new URL(file, registryDir));
    assert.ok(validateDocument(kindOf(file), doc).valid, 'registry documents must be schema-valid');
    const codes = checkFile(file, doc).map((d) => d.code);
    assert.deepEqual(codes, deliberatelyBroken[file] ?? []);
  });
}

// The schema-level fixtures are valid at both levels. Each is checked against
// the published core catalog and design system plus the fixture registry that
// holds the catalogs, design system and definitions they use. None may report
// an error. The timer warnings listed here are deliberate, since those timers
// are meant to run only while a surface is active; two fixtures name an icon
// outside the icon vocabulary, which is valid and warned.
const core = readJson(new URL('catalogs/core/core.oadcatalog.json', repo));
const defaultDesign = readJson(new URL('catalogs/core/default.oaddesign.json', repo));
const coreRegistry = new MemoryRegistry().add(core as never).add(defaultDesign as never);

const fixtureRegistryDir = new URL('conformance/0.2/definitions/registry/', repo);
const fixtureRegistry = new MemoryRegistry().add(core as never).add(defaultDesign as never);
for (const file of readdirSync(fixtureRegistryDir).filter((f) => f.endsWith('.json')).sort()) {
  fixtureRegistry.add(readJson(new URL(file, fixtureRegistryDir)) as never);
}

const expectedWarnings: Record<string, string[]> = {
  'flows.oad.json': [
    'trigger.noBackground /flows/approval/states/managerReview/after/P3D',
    'trigger.noBackground /flows/onboarding/states/welcome/after/PT30S',
  ],
  'rules.oad.json': ['trigger.noBackground /rules/weeklyReminder/when/every'],
};

const schemaValidDir = new URL('conformance/0.2/definitions/valid/', repo);
for (const file of readdirSync(schemaValidDir).filter((f) => f.endsWith('.json')).sort()) {
  test(`definitions/valid/${file} has no semantic errors and only its deliberate warnings`, () => {
    const { ok, diagnostics } = check(readJson(new URL(file, schemaValidDir)), fixtureRegistry);
    assert.equal(ok, true, format(diagnostics));
    const actual = diagnostics.map((d) => `${d.code} ${d.pointer}`).sort();
    assert.deepEqual(actual, [...(expectedWarnings[file] ?? [])].sort(), format(diagnostics));
  });
}

test('the core catalog passes checkCatalog', () => {
  const { diagnostics } = checkCatalog(core, coreRegistry);
  assert.deepEqual(diagnostics, [], format(diagnostics));
});

test('the core catalog gives by use exactly the scopes of choosing, capturing, saving and sharing', () => {
  const byUse: string[] = [];
  for (const contract of Object.values((core as { contracts: Record<string, { interface: { scopes?: Record<string, { consent?: string }> } }> }).contracts)) {
    for (const [name, scope] of Object.entries(contract.interface.scopes ?? {})) if (scope.consent === 'use') byUse.push(name);
  }
  assert.deepEqual(byUse.sort(), ['files.pick', 'files.read', 'files.save', 'media.camera', 'media.microphone', 'share.send']);
});

// The schema-level catalog fixtures, including those that use other catalogs,
// are semantically clean against the core catalog.
const catalogValidDir = new URL('conformance/0.2/catalogs/valid/', repo);
for (const file of readdirSync(catalogValidDir).filter((f) => f.endsWith('.oadcatalog.json')).sort()) {
  test(`catalogs/valid/${file} is semantically clean`, () => {
    const { diagnostics } = checkCatalog(readJson(new URL(file, catalogValidDir)), coreRegistry);
    assert.deepEqual(diagnostics, [], format(diagnostics));
  });
}

test('the default design system passes checkDesign against the core catalog', () => {
  const { diagnostics } = checkDesign(defaultDesign, coreRegistry);
  assert.deepEqual(diagnostics, [], format(diagnostics));
});

test('schema-enforced codes are still rejected by the schema', () => {
  const base = { oad: '0.2', id: 'com.example.x', version: '1.0.0', meta: { name: 'x', description: 'x' } };
  const samples: Record<string, [DocumentKind, unknown]> = {
    'name.reserved': ['definition', { ...base, state: { in: { type: 'string' } } }],
    'name.shadowsRoot': ['definition', { ...base, actions: { a: { description: 'x', steps: [{ each: '[]', as: 'state', do: [] }] } } }],
    'contract.egressWithoutOrigin': ['catalog', {
      oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'x', description: 'x' },
      contracts: { web: { kind: 'capability', intent: 'x', interface: { config: {}, traits: ['egress'] } } },
    }],
    'asset.dataInvalid': ['definition', { ...base, assets: { logo: { type: 'image/png', digest: `sha256-${'A'.repeat(43)}`, data: 'QR==' } } }],
    'included.kind': ['definition', { ...base, included: [{ oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'x', description: 'x' } }] }],
    'included.nested': ['definition', { ...base, included: [{ ...base, id: 'com.example.y', meta: { name: 'y', description: 'y' }, included: [] }] }],
    'included.reserved': ['definition', { ...base, included: [{ ...base, id: 'org.openappdefinition.example', meta: { name: 'y', description: 'y' } }] }],
    'design.missingToken': ['design', { oadDesign: '0.2', id: 'com.example.d', version: '1.0.0', meta: { name: 'x', description: 'x' }, tokens: { color: {}, space: {} } }],
  };
  for (const [code, info] of Object.entries(DIAGNOSTIC_CODES)) {
    if (info.schemaEnforced !== true) continue;
    assert.ok(Object.hasOwn(samples, code), `no schema sample for ${code}`);
    const [kind, doc] = samples[code]!;
    assert.equal(validateDocument(kind, doc).valid, false, `the schema no longer rejects ${code}; add a semantic fixture`);
    const diagnostics = kind === 'catalog' ? checkCatalog(doc).diagnostics : kind === 'design' ? checkDesign(doc).diagnostics : check(doc, new MemoryRegistry()).diagnostics;
    assert.ok(diagnostics.some((d) => d.code === code), `checker does not report ${code}:\n${format(diagnostics)}`);
  }
});
