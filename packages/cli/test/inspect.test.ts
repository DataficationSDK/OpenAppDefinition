import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, diff, digest } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { loadRegistryFromDirectories } from '@openappdefinition/core/node';
import { agentManifest, explain, explainChange, renderChange, renderExplanation } from '@openappdefinition/inspect';
import { registryDirectories } from '../src/index.ts';
import { copyExample, readJson, repo, run, tempDir, writeJson } from './helpers.ts';

function examples(): string[] {
  return readdirSync(join(repo, 'examples'))
    .filter((name) => existsSync(join(repo, 'examples', name, `${name}.oad.json`)))
    .sort();
}

function extra(name: string): string[] {
  return name === 'trip-planner' ? [join(repo, 'examples/trip-savings')] : [];
}

/** Links a definition the way the command does: same directories, same order. */
async function linked(path: string, more: string[] = []): Promise<Linked> {
  const registry = await loadRegistryFromDirectories(await registryDirectories(path, more));
  const result = check(readJson(path), registry);
  assert.ok(result.ok && result.linked !== undefined, path);
  return result.linked;
}

function registryArgs(name: string): string[] {
  return extra(name).flatMap((d) => ['--registry', d]);
}

for (const name of examples()) {
  const file = join(repo, 'examples', name, `${name}.oad.json`);

  test(`explain ${name} matches the inspect package, in text and Markdown, with and without steps and pointers`, async () => {
    const l = await linked(file, extra(name));
    const plain = await run(['explain', ...registryArgs(name), file]);
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal(plain.stdout, renderExplanation(explain(l, { steps: false }), 'text'));
    const md = await run(['explain', ...registryArgs(name), '--format', 'markdown', '--steps', '--pointers', file]);
    assert.equal(md.code, 0);
    assert.equal(md.stdout, renderExplanation(explain(l, { steps: true }), 'markdown', { pointers: true }));
    const asJson = await run(['explain', ...registryArgs(name), '--json', '--steps', file]);
    assert.deepEqual(JSON.parse(asJson.stdout), JSON.parse(JSON.stringify(explain(l, { steps: true }))));
  });

  test(`manifest ${name} matches the inspect package`, async () => {
    const l = await linked(file, extra(name));
    const r = await run(['manifest', ...registryArgs(name), file]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), JSON.parse(JSON.stringify(agentManifest(l))));
  });

  test(`digest ${name} matches the core package, and --verify checks it`, async () => {
    const expected = await digest(readJson(file));
    const r = await run(['digest', file]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, `${expected}\n`);
    const ok = await run(['digest', file, '--verify', expected]);
    assert.equal(ok.code, 0);
    const bad = await run(['digest', file, '--verify', 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /does not match/);
    const j = await run(['digest', '--json', file, '--verify', expected]);
    assert.deepEqual(JSON.parse(j.stdout), { file, digest: expected, expected, matches: true });
  });
}

test('diff of an example against an edited copy matches the inspect package, permission changes first', async () => {
  const t = tempDir();
  try {
    const before = copyExample(t.dir, 'trip-savings');
    const afterDoc = readJson(before);
    afterDoc.version = '1.1.0';
    afterDoc.meta.name = 'Trip Savings Plus';
    afterDoc.grants.readSavingsDeposits.scopes.push('balance.read');
    const after = join(t.dir, 'trip-savings', 'edited.oad.json');
    writeJson(after, afterDoc);
    const change = explainChange(await linked(before), await linked(after));
    const r = await run(['diff', before, after]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, renderChange(change, 'text'));
    const wider = r.stdout.indexOf('WIDER: ');
    const other = r.stdout.indexOf('Changed: The app is now called');
    assert.ok(wider > 0 && other > wider, r.stdout);
    const md = await run(['diff', '--format', 'markdown', '--pointers', before, after]);
    assert.equal(md.stdout, renderChange(change, 'markdown', { pointers: true }));
    const j = await run(['diff', '--json', before, after]);
    assert.deepEqual(JSON.parse(j.stdout), JSON.parse(JSON.stringify(change)));
    const p = await run(['diff', '--patch', before, after]);
    assert.equal(p.code, 0);
    assert.deepEqual(JSON.parse(p.stdout), diff(readJson(before), afterDoc));
  } finally {
    t.done();
  }
});

test('diff of each example against itself has no changes and exits 0', async () => {
  for (const name of examples()) {
    const file = join(repo, 'examples', name, `${name}.oad.json`);
    const r = await run(['diff', ...registryArgs(name), file, file]);
    assert.equal(r.code, 0, `${name}: ${r.stderr}`);
    const l = await linked(file, extra(name));
    assert.equal(r.stdout, renderChange(explainChange(l, l)));
    assert.match(r.stdout, /There are no other changes\./);
    const p = await run(['diff', '--patch', file, file]);
    assert.deepEqual(JSON.parse(p.stdout), []);
  }
});

test('--patch cannot be combined with the explanation options', async () => {
  const f = 'examples/trip-savings/trip-savings.oad.json';
  const r = await run(['diff', '--patch', '--json', f, f]);
  assert.equal(r.code, 2);
});

test('a definition that fails its checks is not explained, diffed or given a manifest', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'broken.oad.json');
    writeJson(file, { oad: '0.2', id: 'com.example.broken', version: '1.0.0', meta: { name: 'Broken', description: 'Broken.' }, actions: { go: { description: 'Go.', steps: [{ set: 'state.nothing', to: 1 }] } } });
    for (const argv of [['explain', file], ['manifest', file], ['diff', file, file]]) {
      const r = await run(argv);
      assert.equal(r.code, 1, argv[0]);
      assert.equal(r.stdout, '', argv[0]);
      assert.match(r.stderr, /error write\.invalidTarget at \/actions\/go\/steps\/0\/set: /);
      assert.match(r.stderr, /broken\.oad\.json: fails its checks \(1 error, 0 warnings\)/);
      const j = await run([argv[0]!, '--json', ...argv.slice(1)]);
      assert.equal(j.code, 1);
      const parsed = JSON.parse(j.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.problems[0].file, file);
      assert.equal(parsed.problems[0].diagnostics[0].code, 'write.invalidTarget');
    }
  } finally {
    t.done();
  }
});

test('explain refuses a catalog, since only definitions are explained', async () => {
  const r = await run(['explain', 'examples/catalogs/com.example.finance.oadcatalog.json']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /this is a catalog, not a definition/);
});

test('digest works for any JSON document and refuses one that has no canonical form', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'any.json');
    writeFileSync(file, '{"b": [1, 2.50, "x"], "a": null}');
    const r = await run(['digest', file]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, `${await digest({ a: null, b: [1, 2.5, 'x'] })}\n`);
    const lone = join(t.dir, 'lone.json');
    writeFileSync(lone, '"\\ud800"');
    const bad = await run(['digest', lone]);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /has no digest/);
  } finally {
    t.done();
  }
});
