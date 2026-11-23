/**
 * Golden files: the rendered text explanation and the agent manifest of
 * every definition under conformance/0.2/semantic/valid/, of every
 * definition under conformance/0.2/definitions/valid/ except those
 * `LEFT_OUT` in test/load.ts names with a reason, and of every example app.
 *
 * To regenerate after an intended change, run from packages/inspect:
 *
 *   OAD_UPDATE_GOLDEN=1 node --test test/golden.test.ts
 *
 * then read every changed file before committing it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentManifest, explain, renderExplanation } from '../src/index.ts';
import { EXAMPLES, LEFT_OUT, goldenSubjects, linkDefinition, readDefinition, registry, repo } from './load.ts';
import { check } from '@openappdefinition/core/node';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'golden');
const update = process.env['OAD_UPDATE_GOLDEN'] === '1';

function compare(file: string, actual: string): void {
  const path = join(dir, file);
  if (update) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, actual);
    return;
  }
  assert.ok(existsSync(path), `${file} is missing; regenerate the golden files`);
  assert.equal(actual, readFileSync(path, 'utf8'), `${file} differs from the golden file`);
}

const subjects = await goldenSubjects();

for (const subject of subjects) {
  test(`golden explanation and manifest: ${subject.name}`, async () => {
    const linked = await linkDefinition(readDefinition(subject.path));
    compare(`${subject.name}.txt`, renderExplanation(explain(linked), 'text'));
    compare(`${subject.name}.manifest.json`, `${JSON.stringify(agentManifest(linked), null, 2)}\n`);
  });
}

test('every golden file belongs to a current subject', () => {
  if (update || !existsSync(dir)) return;
  const names = new Set(subjects.map((s) => s.name));
  for (const file of readdirSync(dir)) {
    if (file === 'README.md') continue;
    const name = file.replace(/\.manifest\.json$|\.txt$/, '');
    assert.ok(names.has(name), `${file} has no matching definition; regenerate the golden files`);
  }
});

test('the structural fixtures left out of the golden files are exactly those that do not pass check, and every example passes', async () => {
  const reg = await registry();
  const dir = join(repo, 'conformance/0.2/definitions/valid');
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.oad.json')) continue;
    const ok = check(readDefinition(join(dir, file)), reg).ok;
    if (Object.hasOwn(LEFT_OUT, file)) assert.equal(ok, false, `${file} now passes check: give it golden files and remove it from LEFT_OUT`);
    else assert.equal(ok, true, `${file} no longer passes check: it would lose its golden files; fix it or add it to LEFT_OUT with a reason`);
  }
  for (const name of Object.keys(LEFT_OUT)) assert.ok(existsSync(join(dir, name)), `${name} in LEFT_OUT no longer exists`);
  const examples = readdirSync(join(repo, 'examples')).filter((d) => existsSync(join(repo, 'examples', d, `${d}.oad.json`))).sort();
  assert.deepEqual(examples, [...EXAMPLES].sort(), 'the examples with golden files are not the examples in the repository');
  for (const name of EXAMPLES) assert.equal(check(readDefinition(join(repo, 'examples', name, `${name}.oad.json`)), reg).ok, true, `the example ${name} does not pass check`);
});
