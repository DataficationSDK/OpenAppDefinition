import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectories } from '../src/node.ts';

test('the core catalog directory holds the core catalog and the default design system', () => {
  assert.ok(existsSync(join(CORE_CATALOG_DIRECTORY, 'core.oadcatalog.json')));
  assert.ok(existsSync(join(CORE_CATALOG_DIRECTORY, 'default.oaddesign.json')));
});

test('loadRegistryFromDirectories merges directories and reports one that cannot be read', async () => {
  const problems: string[] = [];
  const missing = join(CORE_CATALOG_DIRECTORY, 'no-such-folder');
  const examples = join(CORE_CATALOG_DIRECTORY, '../../examples/catalogs');
  const registry = await loadRegistryFromDirectories([CORE_CATALOG_DIRECTORY, missing, examples], { onError: (file) => problems.push(file) });
  assert.ok(registry.catalog('org.openappdefinition.core', '^0.1.0') !== undefined);
  assert.ok(registry.catalog('com.example.finance', '^1.0.0') !== undefined);
  assert.deepEqual(problems, [missing]);
});
