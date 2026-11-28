/** Every package file of the repository says where the package comes from, and none can be published by accident. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo } from './helpers.ts';

const packages = join(repo, 'packages');

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

test('every package file names its license, repository, home page, issues and Node, and is private', () => {
  const root = readJson(join(repo, 'package.json'));
  assert.equal(root['private'], true);
  assert.deepEqual(root['engines'], { node: '>=24.3' });
  const names = readdirSync(packages, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  assert.ok(names.length > 10, names.join(', '));
  for (const name of names) {
    const file = join(packages, name, 'package.json');
    assert.ok(existsSync(file), `packages/${name} has a package.json`);
    const pkg = readJson(file);
    assert.equal(pkg['name'], `@openappdefinition/${name}`, file);
    assert.equal(pkg['private'], true, `${file}: private`);
    assert.equal(pkg['license'], 'Apache-2.0', `${file}: license`);
    assert.deepEqual(
      pkg['repository'],
      { type: 'git', url: 'git+https://github.com/DataficationSDK/OpenAppDefinition.git', directory: `packages/${name}` },
      `${file}: repository`,
    );
    assert.equal(pkg['homepage'], 'https://openappdefinition.org', `${file}: homepage`);
    assert.equal(pkg['bugs'], 'https://github.com/DataficationSDK/OpenAppDefinition/issues', `${file}: bugs`);
    assert.deepEqual(pkg['engines'], root['engines'], `${file}: engines`);
  }
});
