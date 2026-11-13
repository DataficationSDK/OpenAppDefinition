import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, run, readJson, tempDir, writeJson } from './helpers.ts';

const conformance = join(repo, 'conformance/0.2');

interface FileResult {
  file: string;
  kind: string | null;
  ok: boolean;
  errors: number;
  warnings: number;
  diagnostics: { code: string; severity: string; pointer: string; message: string }[];
}

async function validateJson(files: string[], extra: string[] = []): Promise<{ code: number; files: Map<string, FileResult> }> {
  const r = await run(['validate', '--json', ...extra, ...files]);
  const parsed = JSON.parse(r.stdout) as { ok: boolean; files: FileResult[] };
  assert.equal(parsed.files.length, files.length);
  return { code: r.code, files: new Map(parsed.files.map((f) => [f.file, f])) };
}

function exampleApps(): string[] {
  return readdirSync(join(repo, 'examples'))
    .filter((name) => existsSync(join(repo, 'examples', name, `${name}.oad.json`)))
    .sort();
}

test('every example passes validate', async () => {
  for (const name of exampleApps()) {
    const file = `examples/${name}/${name}.oad.json`;
    // trip-planner includes trip-savings as a part, which lives in a sibling folder.
    const extra = name === 'trip-planner' ? ['--registry', 'examples/trip-savings'] : [];
    const r = await run(['validate', ...extra, file]);
    assert.equal(r.code, 0, `${file}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, new RegExp(`${file}: definition passes`));
  }
});

test('the example catalogs pass validate', async () => {
  const dir = join(repo, 'examples/catalogs');
  const files = readdirSync(dir).filter((f) => f.endsWith('.oadcatalog.json')).map((f) => `examples/catalogs/${f}`);
  const r = await run(['validate', ...files]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  for (const f of files) assert.match(r.stdout, new RegExp(`${f}: catalog passes`));
});

test('the core catalog and default design system pass validate', async () => {
  const r = await run(['validate', 'catalogs/core/core.oadcatalog.json', 'catalogs/core/default.oaddesign.json']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /core\.oadcatalog\.json: catalog passes/);
  assert.match(r.stdout, /default\.oaddesign\.json: design passes/);
});

test('trip-planner without the folder that holds its part fails with the code check reports', async () => {
  const r = await run(['validate', 'examples/trip-planner/trip-planner.oad.json']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /error uses\.definitionNotFound at \/uses\/definitions\/tripSavings: /);
  assert.match(r.stdout, /trip-planner\.oad\.json: definition fails \(1 error, 0 warnings\)/);
  const lines = r.stdout.trimEnd().split('\n');
  assert.equal(lines[1], 'hint: none of the folders searched holds the definition com.example.trip-savings; --registry <dir> adds a folder to search');
  assert.doesNotMatch(r.stderr, /hint/);
  const j = await run(['validate', '--json', 'examples/trip-planner/trip-planner.oad.json']);
  assert.doesNotMatch(j.stdout, /hint/, 'the hint is for people only');
  for (const command of ['explain', 'manifest']) {
    const e = await run([command, 'examples/trip-planner/trip-planner.oad.json']);
    assert.equal(e.code, 1);
    assert.match(e.stderr, /^hint: none of the folders searched holds the definition com\.example\.trip-savings; --registry <dir> adds a folder to search$/m);
  }
});

test('the hint names every missing catalog, design system and definition once, and is made safe to print', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'lonely', 'lonely.oad.json');
    const esc = String.fromCharCode(0x1b);
    writeJson(file, {
      oad: '0.2', id: 'com.example.lonely', version: '1.0.0', meta: { name: 'Lonely', description: 'Uses things nobody has.' },
      uses: {
        catalogs: { a: { id: `com.example.missing${esc}[2J`, version: '^1.0.0' }, b: { id: 'com.example.other', version: '^1.0.0' } },
        design: { id: 'com.example.design', version: '^1.0.0' },
      },
    });
    const r = await run(['validate', file]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^hint: none of the folders searched holds the catalog com\.example\.missing\\u001b\[2J, the catalog com\.example\.other and the design system com\.example\.design; --registry <dir> adds a folder to search$/m);
    const ok = await run(['validate', 'examples/trip-savings/trip-savings.oad.json']);
    assert.doesNotMatch(ok.stdout, /hint/);
  } finally {
    t.done();
  }
});

test('a file named on the command line gets its diagnostics, not a registry note as well', async () => {
  const t = tempDir();
  try {
    const broken = join(t.dir, 'app', 'broken.oad.json');
    const sibling = join(t.dir, 'app', 'sibling.oad.json');
    writeJson(join(t.dir, 'app', 'good.oad.json'), readJson(join(repo, 'examples/trip-savings/trip-savings.oad.json')));
    // JSON, so it is checked against a registry, but without an id it is no registry document.
    writeFileSync(broken, '{ "oad": "0.2", "meta": { "name": "Broken" } }');
    writeFileSync(sibling, '{ also broken');
    const r = await run(['validate', broken]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /error schema\.invalid at /);
    assert.doesNotMatch(r.stderr, /broken\.oad\.json/, 'no note for the file being validated');
    assert.match(r.stderr, /note: skipped .*sibling\.oad\.json while loading the registry/, 'other unusable files are still noted');
    const both = await run(['validate', sibling, broken]);
    assert.doesNotMatch(both.stderr, /skipped/, 'neither named file gets a note, whichever is checked first');
    const d = await run(['diff', broken, sibling]);
    assert.equal(d.code, 1);
    assert.doesNotMatch(d.stderr, /skipped/);
    const e = await run(['explain', broken]);
    assert.doesNotMatch(e.stderr, /skipped .*broken/);
  } finally {
    t.done();
  }
});

function fixtures(folder: string): string[] {
  return readdirSync(join(conformance, folder)).filter((f) => f.endsWith('.json') && f !== 'manifest.json').sort().map((f) => `conformance/0.2/${folder}/${f}`);
}

for (const [folder, registry] of [
  ['semantic/valid', 'conformance/0.2/semantic/registry'],
  ['definitions/valid', 'conformance/0.2/definitions/registry'],
  ['catalogs/valid', undefined],
] as const) {
  test(`every file under conformance ${folder} passes validate`, async () => {
    const files = fixtures(folder);
    assert.ok(files.length > 0);
    const { code, files: results } = await validateJson(files, registry === undefined ? [] : ['--registry', registry]);
    for (const file of files) {
      const r = results.get(file)!;
      assert.equal(r.ok, true, `${file}: ${JSON.stringify(r.diagnostics, null, 2)}`);
      assert.equal(r.errors, 0);
    }
    assert.equal(code, 0);
  });
}

test('every file under conformance semantic/invalid fails validate with the code and pointer its manifest gives', async () => {
  const manifest = readJson(join(conformance, 'semantic/invalid/manifest.json')) as { file: string; code: string; pointer: string }[];
  const files = fixtures('semantic/invalid');
  assert.deepEqual(manifest.map((m) => `conformance/0.2/semantic/invalid/${m.file}`).sort(), files);
  const { code, files: results } = await validateJson(files, ['--registry', 'conformance/0.2/semantic/registry']);
  assert.equal(code, 1);
  for (const entry of manifest) {
    const file = `conformance/0.2/semantic/invalid/${entry.file}`;
    const r = results.get(file)!;
    const found = r.diagnostics.some((d) => d.code === entry.code && d.pointer === entry.pointer);
    assert.ok(found, `${file}: expected ${entry.code} at ${entry.pointer}, got ${JSON.stringify(r.diagnostics)}`);
    // Warning-level fixtures fail only with --strict.
    if (r.errors === 0) assert.ok(r.warnings > 0, file);
    else assert.equal(r.ok, false, file);
  }
  const warningOnly = manifest.filter((m) => results.get(`conformance/0.2/semantic/invalid/${m.file}`)!.errors === 0).map((m) => `conformance/0.2/semantic/invalid/${m.file}`);
  if (warningOnly.length > 0) {
    const strict = await validateJson(warningOnly, ['--strict', '--registry', 'conformance/0.2/semantic/registry']);
    assert.equal(strict.code, 1);
    for (const file of warningOnly) assert.equal(strict.files.get(file)!.ok, false, file);
  }
});

for (const folder of ['definitions/invalid', 'catalogs/invalid']) {
  test(`every file under conformance ${folder} fails validate, as its manifest lists`, async () => {
    const manifest = readJson(join(conformance, folder, 'manifest.json')) as { file: string; code?: string; pointer?: string }[];
    const files = fixtures(folder);
    assert.deepEqual(manifest.map((m) => `conformance/0.2/${folder}/${m.file}`).sort(), files);
    const { code, files: results } = await validateJson(files);
    assert.equal(code, 1);
    for (const entry of manifest) {
      const file = `conformance/0.2/${folder}/${entry.file}`;
      const r = results.get(file)!;
      assert.equal(r.ok, false, file);
      assert.ok(r.errors > 0, file);
      if (entry.code !== undefined) assert.ok(r.diagnostics.some((d) => d.code === entry.code), `${file}: expected ${entry.code}`);
    }
  });
}

test('diagnostics are printed sorted, each with severity, code, pointer and message', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'bad.oad.json');
    writeJson(file, {
      oad: '0.2', id: 'com.example.bad', version: '1.0.0', meta: { name: 'Bad', description: 'Bad.' },
      state: { n: { type: 'integer', initial: 0 } },
      actions: { b: { description: 'B.', steps: [{ set: 'state.missing', to: 1 }] }, a: { description: 'A.', steps: [{ set: 'state.other', to: 1 }] } },
    });
    const r = await run(['validate', file]);
    assert.equal(r.code, 1);
    const lines = r.stdout.trimEnd().split('\n');
    const diag = lines.filter((l) => l.startsWith('  '));
    assert.ok(diag.length >= 2, r.stdout);
    for (const l of diag) assert.match(l, /^  (error|warning) [a-zA-Z.]+ at \S+: .+/);
    const pointers = diag.map((l) => / at (\S+):/.exec(l)![1]!);
    assert.deepEqual(pointers, [...pointers].sort());
    assert.match(lines[lines.length - 1]!, /bad\.oad\.json: definition fails \(\d+ errors?, \d+ warnings?\)$/);
    const j = await run(['validate', '--json', file]);
    assert.equal(j.code, 1);
    const parsed = JSON.parse(j.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.files[0].kind, 'definition');
    assert.equal(parsed.files[0].diagnostics.length, diag.length);
  } finally {
    t.done();
  }
});

test('warnings alone pass, and fail with --strict', async () => {
  const file = 'examples/word-game/word-game.oad.json';
  const a = await run(['validate', file]);
  assert.equal(a.code, 0);
  assert.match(a.stdout, /warning trigger\.noBackground/);
  const b = await run(['validate', '--strict', file]);
  assert.equal(b.code, 1);
  assert.match(b.stdout, /definition fails \(0 errors, 1 warning\) \(warnings count as failures with --strict\)/);
  const c = await run(['validate', '--strict', '--json', file]);
  assert.equal(c.code, 1);
  assert.equal(JSON.parse(c.stdout).files[0].ok, false);
});

test('--json prints one JSON document and nothing else on standard output', async () => {
  const r = await run(['validate', '--json', 'examples/trip-savings/trip-savings.oad.json', 'examples/word-game/word-game.oad.json']);
  assert.equal(r.code, 0);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[1].warnings, 1);
});

test('a file that cannot be read is reported and the other files are still checked', async () => {
  const r = await run(['validate', 'examples/missing.oad.json', 'examples/trip-savings/trip-savings.oad.json']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /cannot read examples\/missing\.oad\.json: no such file/);
  assert.match(r.stdout, /trip-savings\.oad\.json: definition passes/);
});

test('registry files that cannot be read are reported on standard error and do not stop the command', async () => {
  const t = tempDir();
  try {
    const reg = join(t.dir, 'reg');
    writeJson(join(reg, 'ok.oadcatalog.json'), readJson(join(repo, 'examples/catalogs/com.example.finance.oadcatalog.json')));
    writeFileSync(join(reg, 'broken.oadcatalog.json'), '{ not json');
    const r = await run(['validate', '--registry', reg, 'examples/trip-savings/trip-savings.oad.json']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /note: skipped .*broken\.oadcatalog\.json while loading the registry/);
    assert.match(r.stdout, /definition passes/);
    const j = await run(['validate', '--json', '--registry', reg, 'examples/trip-savings/trip-savings.oad.json']);
    assert.doesNotThrow(() => JSON.parse(j.stdout));
  } finally {
    t.done();
  }
});

test('a missing --registry directory is reported and the command goes on', async () => {
  const r = await run(['validate', '--registry', 'no/such/dir', 'examples/trip-savings/trip-savings.oad.json']);
  assert.equal(r.code, 0);
  assert.match(r.stderr, /skipped .*no\/such\/dir/);
});

test('the kind is read from the document, not the file name', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'named-like-a-definition.oad.json');
    writeJson(file, readJson(join(repo, 'examples/catalogs/com.example.finance.oadcatalog.json')));
    const r = await run(['validate', file]);
    assert.equal(r.code, 0, r.stdout);
    assert.match(r.stdout, /catalog passes/);
  } finally {
    t.done();
  }
});
