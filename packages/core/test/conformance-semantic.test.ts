import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { validateDocument } from '@openappdefinition/schema';
import type { DocumentKind } from '@openappdefinition/schema';
import { DIAGNOSTIC_CODES, MemoryRegistry, check, checkCatalog, checkDesign } from '../src/index.ts';
import type { Diagnostic } from '../src/index.ts';
import { loadRegistryFromDirectory } from '../src/node.ts';

const repo = new URL('../../../', import.meta.url);
const semantic = new URL('conformance/0.1/semantic/', repo);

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

const registry = await loadRegistryFromDirectory(new URL('registry', semantic).pathname, {
  onError: (file, error) => {
    throw new Error(`cannot load ${file}: ${String(error)}`);
  },
});

function checkFile(file: string, doc: unknown): Diagnostic[] {
  switch (kindOf(file)) {
    case 'catalog': return checkCatalog(doc).diagnostics;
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
  const exempt = new Set(['document.invalid', 'schema.invalid']);
  const missing = Object.entries(DIAGNOSTIC_CODES)
    .filter(([code, info]) => !covered.has(code) && !exempt.has(code) && info.schemaEnforced !== true)
    .map(([code]) => code);
  assert.deepEqual(missing, []);
});

for (const entry of manifest) {
  test(`semantic/invalid/${entry.file} reports ${entry.code} at ${entry.pointer}`, () => {
    const doc = readJson(new URL(entry.file, invalidDir));
    const schema = validateDocument(kindOf(entry.file), doc);
    assert.ok(schema.valid, `fixture must be schema-valid:\n${schema.issues.map((i) => `  ${i.pointer}: ${i.message}`).join('\n')}`);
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

// The schema-level fixtures were written before the semantic rules. Each is
// checked against the core catalog and design system only; the diagnostics
// listed here are understood: they reference catalogs and definitions that no
// registry holds, controls the core catalog does not have, or read view
// inputs in a form the scope table does not define.
const core = readJson(new URL('catalogs/core/core.oadcatalog.json', repo));
const defaultDesign = readJson(new URL('catalogs/core/default.oaddesign.json', repo));
const coreRegistry = new MemoryRegistry().add(core as never).add(defaultDesign as never);

const expected: Record<string, string[]> = {
  'agent-only.oad.json': [],
  'catalog-types.oad.json': [
    'type.unresolved /actions/pin/input/transaction/type',
    'type.unresolved /actions/pin/output',
    'type.unresolved /state/latest/type',
    'type.unresolved /state/pinned/type/items/$ref',
    'type.unresolved /state/transactions/type',
    'slot.missing /surfaces/visual/views/statement/body/children/1',
    'type.unresolved /types/Statement/properties/settlement/oneOf/0/$ref',
    'type.unresolved /types/Statement/properties/transactions/items/$ref',
    'uses.catalogNotFound /uses/catalogs/finance',
  ],
  'code-modules.oad.json': [],
  'extensions.oad.json': [],
  'flows.oad.json': [
    'trigger.noBackground /flows/approval/states/managerReview/after/P3D',
    'trigger.noBackground /flows/onboarding/states/welcome/after/PT30S',
  ],
  'full-metadata.oad.json': ['uses.catalogNotFound /uses/catalogs/legacy'],
  'minimal.oad.json': [],
  'names.oad.json': [],
  'parts.oad.json': [
    'export.unknown /exports/events/0',
    'uses.catalogNotFound /uses/catalogs/finance',
    'uses.definitionNotFound /uses/definitions/budgetApp',
    'uses.definitionNotFound /uses/definitions/packingList',
  ],
  'rules.oad.json': [
    'contract.unknown /capabilities/notify/contract',
    'trigger.noBackground /rules/weeklyReminder/when/every',
    'uses.catalogNotFound /uses/catalogs/finance',
  ],
  'state-kinds.oad.json': ['uses.catalogNotFound /uses/catalogs/finance'],
  'steps.oad.json': ['contract.unknown /capabilities/notify/contract'],
  'types.oad.json': [],
  'visual.oad.json': [
    'reference.unknownViewInput /surfaces/visual/views/deposit/body/children/0/props/value',
    'reference.unknownViewInput /surfaces/visual/views/deposit/body/children/1/on/press/0/then/0/with/id',
    'contract.unknown /surfaces/visual/views/home/body/children/3/control',
    'slot.unknown /surfaces/visual/views/home/body/children/4/slots/empty',
    'contract.unknown /surfaces/visual/views/home/body/children/4/slots/item/control',
    'contract.unknown /surfaces/visual/views/home/body/children/5/control',
    'uses.catalogNotFound /uses/catalogs/charts',
    'uses.designNotFound /uses/design',
  ],
  'voice.oad.json': [],
};

const schemaValidDir = new URL('conformance/0.1/definitions/valid/', repo);
for (const file of readdirSync(schemaValidDir).filter((f) => f.endsWith('.json')).sort()) {
  test(`definitions/valid/${file} has only its understood semantic diagnostics`, () => {
    const { diagnostics } = check(readJson(new URL(file, schemaValidDir)), coreRegistry);
    const actual = diagnostics.map((d) => `${d.code} ${d.pointer}`).sort();
    assert.ok(Object.hasOwn(expected, file), `no expectation recorded for ${file}:\n${format(diagnostics)}`);
    assert.deepEqual(actual, [...expected[file]!].sort(), format(diagnostics));
  });
}

test('the core catalog passes checkCatalog', () => {
  const { diagnostics } = checkCatalog(core);
  assert.deepEqual(diagnostics, [], format(diagnostics));
});

test('the default design system passes checkDesign against the core catalog', () => {
  const { diagnostics } = checkDesign(defaultDesign, coreRegistry);
  assert.deepEqual(diagnostics, [], format(diagnostics));
});

test('schema-enforced codes are still rejected by the schema', () => {
  const base = { oad: '0.1', id: 'com.example.x', version: '1.0.0', meta: { name: 'x', description: 'x' } };
  const samples: Record<string, [DocumentKind, unknown]> = {
    'name.reserved': ['definition', { ...base, state: { in: { type: 'string' } } }],
    'name.shadowsRoot': ['definition', { ...base, actions: { a: { description: 'x', steps: [{ each: '[]', as: 'state', do: [] }] } } }],
    'contract.egressWithoutOrigin': ['catalog', {
      oadCatalog: '0.1', id: 'com.example.c', version: '1.0.0', meta: { name: 'x', description: 'x' },
      contracts: { web: { kind: 'capability', intent: 'x', interface: { config: {}, traits: ['egress'] } } },
    }],
    'design.missingToken': ['design', { oadDesign: '0.1', id: 'com.example.d', version: '1.0.0', meta: { name: 'x', description: 'x' }, tokens: { color: {}, space: {} } }],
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
