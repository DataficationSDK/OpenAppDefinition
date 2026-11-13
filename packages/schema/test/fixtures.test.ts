import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { validateDocument } from '../src/index.ts';
import type { DocumentKind, SchemaIssue } from '../src/index.ts';

const conformance = new URL('../../../conformance/0.1/', import.meta.url);

interface ManifestEntry {
  file: string;
  violates: string;
  pointer: string;
}

function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(url, 'utf8'));
}

function format(issues: SchemaIssue[]): string {
  return issues.map((i) => `  ${i.pointer || '/'}: ${i.message} [${i.keyword}]`).join('\n');
}

function within(pointer: string, root: string): boolean {
  return pointer === root || pointer.startsWith(`${root}/`);
}

const suites: { folder: string; kind: DocumentKind; suffix: string; minValid: number; minInvalid: number }[] = [
  { folder: 'definitions', kind: 'definition', suffix: '.oad.json', minValid: 12, minInvalid: 40 },
  { folder: 'catalogs', kind: 'catalog', suffix: '.oadcatalog.json', minValid: 3, minInvalid: 15 },
];

for (const suite of suites) {
  const validDir = new URL(`${suite.folder}/valid/`, conformance);
  const invalidDir = new URL(`${suite.folder}/invalid/`, conformance);
  const validFiles = readdirSync(validDir).filter((f) => f.endsWith('.json')).sort();
  const invalidFiles = readdirSync(invalidDir).filter((f) => f.endsWith('.json') && f !== 'manifest.json').sort();
  const manifest = readJson(new URL('manifest.json', invalidDir)) as ManifestEntry[];

  test(`${suite.folder}: fixture counts and naming`, () => {
    assert.ok(validFiles.length >= suite.minValid, `expected at least ${suite.minValid} valid fixtures`);
    assert.ok(invalidFiles.length >= suite.minInvalid, `expected at least ${suite.minInvalid} invalid fixtures`);
    for (const file of [...validFiles, ...invalidFiles]) assert.ok(file.endsWith(suite.suffix), `${file} should end with ${suite.suffix}`);
  });

  test(`${suite.folder}: manifest lists every invalid fixture exactly once`, () => {
    const listed = manifest.map((entry) => entry.file).sort();
    assert.deepEqual(listed, invalidFiles);
    for (const entry of manifest) {
      assert.equal(typeof entry.violates, 'string');
      assert.ok(entry.violates.length > 0, `${entry.file} needs a description`);
      assert.match(entry.pointer, /^(?:\/(?:[^~/]|~[01])*)*$/, `${entry.file} pointer must be a JSON Pointer`);
    }
  });

  for (const file of validFiles) {
    test(`${suite.folder}/valid/${file} validates`, () => {
      const { valid, issues } = validateDocument(suite.kind, readJson(new URL(file, validDir)));
      assert.ok(valid, `unexpected issues:\n${format(issues)}`);
    });
  }

  for (const entry of manifest) {
    test(`${suite.folder}/invalid/${entry.file} fails at ${entry.pointer || '/'}`, () => {
      const { valid, issues } = validateDocument(suite.kind, readJson(new URL(entry.file, invalidDir)));
      assert.equal(valid, false, 'fixture should be invalid');
      assert.ok(issues.length > 0, 'an invalid document must report issues');
      assert.ok(
        issues.some((issue) => within(issue.pointer, entry.pointer)),
        `no issue at or under ${entry.pointer}:\n${format(issues)}`,
      );
      // Each fixture violates exactly one rule, so nothing else may be reported.
      assert.ok(
        issues.every((issue) => within(issue.pointer, entry.pointer)),
        `issues outside ${entry.pointer}:\n${format(issues)}`,
      );
    });
  }
}
