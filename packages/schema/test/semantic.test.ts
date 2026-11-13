import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// This test, and only this test, uses @openappdefinition/core. Core depends on
// this package, so core is deliberately not listed in package.json; the import
// resolves through the npm workspace link at node_modules/@openappdefinition/core.
import { check, checkCatalog, checkDesign } from '@openappdefinition/core';
import type { Diagnostic } from '@openappdefinition/core';
import { loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { validateDocument } from '../src/index.ts';

// Valid definition fixtures must be valid at both levels: they pass the schema
// and produce no error-severity diagnostic from the semantic checks, resolved
// against the published catalogs plus the fixture registry.

const repo = new URL('../../../', import.meta.url);
const validDir = new URL('conformance/0.1/definitions/valid/', repo);
const registryDir = new URL('conformance/0.1/definitions/registry/', repo);

function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(url, 'utf8'));
}

function format(list: Diagnostic[]): string {
  return list.map((d) => `  ${d.severity} ${d.code} at ${d.pointer || '/'}: ${d.message}`).join('\n');
}

const registry = await loadRegistryFromDirectory(fileURLToPath(new URL('catalogs/', repo)), {
  onError: (file, error) => {
    throw new Error(`cannot load ${file}: ${String(error)}`);
  },
});
const registryFiles = readdirSync(registryDir).filter((f) => f.endsWith('.json')).sort();
for (const file of registryFiles) registry.add(readJson(new URL(file, registryDir)) as never);

for (const file of registryFiles) {
  test(`definitions/registry/${file} is schema-valid and semantically clean`, () => {
    const doc = readJson(new URL(file, registryDir));
    const kind = file.endsWith('.oadcatalog.json') ? 'catalog' : file.endsWith('.oaddesign.json') ? 'design' : 'definition';
    const { issues } = validateDocument(kind, doc);
    assert.deepEqual(issues, []);
    const { diagnostics } = kind === 'catalog' ? checkCatalog(doc) : kind === 'design' ? checkDesign(doc, registry) : check(doc, registry);
    assert.deepEqual(diagnostics, [], format(diagnostics));
  });
}

const validFiles = readdirSync(validDir).filter((f) => f.endsWith('.oad.json')).sort();

test('every valid definition fixture is checked', () => {
  assert.ok(validFiles.length >= 12);
});

for (const file of validFiles) {
  test(`definitions/valid/${file} has no semantic errors`, () => {
    const { diagnostics } = check(readJson(new URL(file, validDir)), registry);
    const errors = diagnostics.filter((d) => d.severity === 'error');
    assert.deepEqual(errors, [], format(errors));
  });
}
