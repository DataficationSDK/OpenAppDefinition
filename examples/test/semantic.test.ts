import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, checkCatalog } from '@openappdefinition/core';
import type { Diagnostic } from '@openappdefinition/core';
import { loadRegistryFromDirectory } from '@openappdefinition/core/node';

// Every example must pass the semantic checks with no error, resolved against
// the published catalogs, the example catalogs and the other examples. The
// warnings listed here are deliberate.

const examplesDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoDir = resolve(examplesDir, '..');

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function format(list: Diagnostic[]): string {
  return list.map((d) => `  ${d.severity} ${d.code} at ${d.pointer || '/'}: ${d.message}`).join('\n');
}

const apps = readdirSync(examplesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(examplesDir, entry.name, `${entry.name}.oad.json`)))
  .map((entry) => entry.name)
  .sort();

const catalogDir = join(examplesDir, 'catalogs');
const catalogs = readdirSync(catalogDir).filter((file) => file.endsWith('.oadcatalog.json')).sort();

const registry = await loadRegistryFromDirectory(join(repoDir, 'catalogs'), {
  onError: (file, error) => {
    throw new Error(`cannot load ${file}: ${String(error)}`);
  },
});
for (const file of catalogs) registry.add(readJson(join(catalogDir, file)) as never);
for (const name of apps) registry.add(readJson(join(examplesDir, name, `${name}.oad.json`)) as never);

const expectedWarnings: Record<string, string[]> = {
  // The game clock runs only while someone is looking at the game.
  'word-game': ['trigger.noBackground /rules/tick/when/every'],
};

test('there are eight example apps', () => {
  assert.equal(apps.length, 8);
});

for (const file of catalogs) {
  test(`catalogs/${file} passes the catalog checks`, () => {
    const { diagnostics } = checkCatalog(readJson(join(catalogDir, file)));
    assert.deepEqual(diagnostics, [], format(diagnostics));
  });
}

for (const name of apps) {
  test(`${name} has no semantic errors and only its deliberate warnings`, () => {
    const { ok, diagnostics } = check(readJson(join(examplesDir, name, `${name}.oad.json`)), registry);
    assert.equal(ok, true, format(diagnostics));
    const actual = diagnostics.map((d) => `${d.code} ${d.pointer}`).sort();
    assert.deepEqual(actual, [...(expectedWarnings[name] ?? [])].sort(), format(diagnostics));
  });
}
