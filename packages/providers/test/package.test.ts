import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { here } from './helpers.ts';

const src = join(here, '../src');

test('src imports nothing from node except the node entry point', () => {
  for (const file of readdirSync(src).filter((f) => f.endsWith('.ts'))) {
    const text = readFileSync(join(src, file), 'utf8');
    const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]!);
    for (const spec of imports) {
      const allowed = spec.startsWith('./') || spec === '@openappdefinition/core' || spec === '@openappdefinition/runtime' || (file === 'node.ts' && spec.startsWith('node:'));
      assert.ok(allowed, `${file} imports ${spec}`);
    }
    if (file !== 'node.ts') assert.ok(!/\bprocess\.|\bBuffer\b|\brequire\(/.test(text), `${file} uses a Node global`);
  }
});

test('the package exports its browser entry and its node entry', async () => {
  const pkg = JSON.parse(readFileSync(join(here, '../package.json'), 'utf8')) as { exports: Record<string, string> };
  assert.deepEqual(pkg.exports, { '.': './src/index.ts', './node': './src/node.ts' });
  const main = (await import('@openappdefinition/providers')) as Record<string, unknown>;
  const node = (await import('@openappdefinition/providers/node')) as Record<string, unknown>;
  for (const name of ['notifyProvider', 'schedulerProvider', 'httpProvider', 'filesProvider', 'mediaProvider', 'locationProvider', 'directoryProvider', 'recordsProvider', 'shareProvider', 'clipboardProvider', 'scriptedProviders', 'validateSample', 'providersFor', 'FileStore', 'RecordStore']) {
    assert.equal(typeof main[name], 'function', name);
  }
  for (const name of ['readSample', 'readSampleBeside', 'loadRecords', 'saveRecords', 'loadWakes', 'saveWakes']) assert.equal(typeof node[name], 'function', name);
});
