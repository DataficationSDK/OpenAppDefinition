import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURE_FOLDERS, SEMANTIC_DIR, semanticFixtures } from '../scripts/generate-semantic-fixtures.ts';

test('committed semantic fixtures are exactly the generator output', () => {
  const expected = semanticFixtures();
  const committed = new Set<string>();
  for (const folder of FIXTURE_FOLDERS) {
    for (const name of readdirSync(join(SEMANTIC_DIR, folder))) committed.add(`${folder}/${name}`);
  }
  const hint = 'run `node scripts/generate-semantic-fixtures.ts` in packages/core';
  assert.deepEqual([...committed].sort(), [...expected.keys()].sort(), `fixture files differ from the generator; ${hint}`);
  for (const [path, text] of expected) {
    assert.equal(readFileSync(join(SEMANTIC_DIR, path), 'utf8'), text, `${path} differs from the generator; ${hint}`);
  }
});

test('every manifest entry carries a description', () => {
  const manifest = JSON.parse(semanticFixtures().get('invalid/manifest.json')!) as { violates: string }[];
  for (const entry of manifest) assert.ok(entry.violates.length > 10);
});
