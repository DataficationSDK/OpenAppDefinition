import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '@openappdefinition/core';
import { copyExample, repo, run, readJson, tempDir, writeJson } from './helpers.ts';
import { languagesApp } from '../../web/test/languages-fixture.ts';

const conformance = join(repo, 'conformance/0.2');
// Valid, with exactly one warning: a repeating rule that runs only while the app is open, without saying that is intended.
const oneWarning = 'packages/cli/test/fixtures/timer-without-background.oad.json';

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

test('trip-planner finds its part through its source hint, and without the folder the hint names fails with the code check reports', async () => {
  const found = await run(['validate', 'examples/trip-planner/trip-planner.oad.json']);
  assert.equal(found.code, 0, found.stdout + found.stderr);
  const t = tempDir();
  try {
    // A copy with the example catalogs beside it, and no trip-savings folder for its hint to name.
    copyExample(t.dir, 'trip-planner');
    const r = await run(['validate', 'trip-planner/trip-planner.oad.json'], { cwd: t.dir });
    assert.equal(r.code, 1);
    assert.match(r.stdout, /error uses\.definitionNotFound at \/uses\/definitions\/tripSavings: /);
    assert.match(r.stdout, /trip-planner\.oad\.json: definition fails \(1 error, 0 warnings\)/);
    const lines = r.stdout.trimEnd().split('\n');
    assert.equal(lines[1], 'hint: none of the folders searched holds the definition com.example.trip-savings (its source hint ../trip-savings/trip-savings.oad.json names a file that is not there); --registry <dir> adds a folder to search');
    assert.doesNotMatch(r.stderr, /hint/);
    const j = await run(['validate', '--json', 'trip-planner/trip-planner.oad.json'], { cwd: t.dir });
    assert.doesNotMatch(j.stdout, /hint/, 'the hint is for people only');
    for (const command of ['explain', 'manifest']) {
      const e = await run([command, 'trip-planner/trip-planner.oad.json'], { cwd: t.dir });
      assert.equal(e.code, 1);
      assert.match(e.stderr, /^hint: none of the folders searched holds the definition com\.example\.trip-savings \(its source hint \.\.\/trip-savings\/trip-savings\.oad\.json names a file that is not there\); --registry <dir> adds a folder to search$/m);
    }
    const given = await run(['validate', 'trip-planner/trip-planner.oad.json', '--registry', join(repo, 'examples', 'trip-savings')], { cwd: t.dir });
    assert.equal(given.code, 0, given.stdout);
  } finally {
    t.done();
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
  const file = oneWarning;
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
  const r = await run(['validate', '--json', 'examples/trip-savings/trip-savings.oad.json', oneWarning]);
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

test('a document written for another version of OAD is refused by every command, which says the versions it reads', async () => {
  const t = tempDir();
  try {
    const current = readJson(join(repo, 'examples/word-game/word-game.oad.json'));
    const patch = join(t.dir, 'patch.json');
    writeJson(patch, [{ op: 'replace', path: '/meta/name', value: 'Renamed' }]);
    for (const [label, value, shown] of [['0.1', '0.1', 'OAD 0.1'], ['0.3', '0.3', 'OAD 0.3'], ['number', 2, 'oad is not a version string'], ['hostile', '0.1\u001b[2J', 'OAD 0.1\\u001b[2J']] as const) {
      const file = join(t.dir, `old-${label}.oad.json`);
      writeJson(file, { ...current, oad: value });
      const before = readJson(file);
      const v = await run(['validate', file]);
      assert.equal(v.code, 1, label);
      assert.match(v.stdout, /error document\.version at \/oad: .*reads OAD 0\.2 only/);
      for (const argv of [['explain', file], ['manifest', file], ['diff', file, join(repo, 'examples/word-game/word-game.oad.json')], ['patch', file, '--patch', patch, '--in-place', '--allow-wider'], ['undo', file, '--in-place', '--allow-wider']]) {
        const r = await run(argv);
        assert.equal(r.code, 1, `${label}: ${argv[0]}`);
        assert.ok(r.stderr.includes(shown), `${label}: ${argv[0]}: ${r.stderr}`);
        assert.match(r.stderr, /this tool reads OAD 0\.2 only/);
        assert.doesNotMatch(r.stderr + r.stdout, /\u001b/);
      }
      assert.deepEqual(readJson(file), before, 'nothing was written');
      const j = await run(['explain', '--json', file]);
      assert.equal(JSON.parse(j.stdout).problems[0].diagnostics[0].code, 'document.version');
    }
  } finally {
    t.done();
  }
});

test('a history or a signature is told by its version marker and checked against its own schema, and the kind checked is named', async () => {
  const t = tempDir();
  try {
    const def = readJson(join(repo, 'examples/word-game/word-game.oad.json'));
    const entry = { version: def.version, at: '2026-01-01T00:00:00Z', by: { kind: 'person', id: 'ana' }, intent: 'Start', patch: [{ op: 'add', path: '', value: def }], digest: await digest(def) };
    const history = join(t.dir, 'app.oad.history.json');
    writeJson(history, { oadHistory: '0.2', id: def.id, entries: [entry] });
    const signature = join(repo, 'examples/catalogs/com.example.premium-charts.oadcatalog.sig.json');
    const ok = await run(['validate', history, signature]);
    assert.equal(ok.code, 0, ok.stdout);
    assert.match(ok.stdout, /app\.oad\.history\.json: history passes \(0 errors, 0 warnings\)/);
    assert.match(ok.stdout, /premium-charts\.oadcatalog\.sig\.json: signature passes \(0 errors, 0 warnings\)/);
    const j = JSON.parse((await run(['validate', '--json', history, signature])).stdout);
    assert.deepEqual(j.files.map((f: FileResult) => f.kind), ['history', 'signature']);

    // The kind comes from the marker, not the name: a file named like a definition is still checked as a history.
    const cases: [string, unknown, string, RegExp][] = [
      ['named.oad.json', { oadHistory: '0.2', id: def.id, entries: [{ ...entry, by: 'ana' }] }, 'schema.invalid', /history fails/],
      ['replay.oad.history.json', { oadHistory: '0.2', id: def.id, entries: [{ ...entry, digest: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }] }, 'history.digestMismatch', /history fails/],
      ['old.oad.history.json', { oadHistory: '0.1', id: def.id, entries: [entry] }, 'document.version', /run `oad upgrade <file>` to rewrite it as 0\.2/],
      ['bad.sig.json', { oadSignature: '0.2', digest: 'sha256-x' }, 'schema.invalid', /signature fails/],
      ['old.sig.json', { oadSignature: '0.1', digest: 'sha256-x', signatures: [] }, 'document.version', /upgrade the document it signs and sign that again/],
    ];
    for (const [name, doc, code, pattern] of cases) {
      const file = join(t.dir, name);
      writeJson(file, doc);
      const r = await run(['validate', file]);
      assert.equal(r.code, 1, name);
      assert.match(r.stdout, new RegExp(`error ${code.replace('.', '\\.')} at `), `${name}: ${r.stdout}`);
      assert.match(r.stdout, pattern, name);
      assert.doesNotMatch(r.stdout, /definition fails/, name);
    }
  } finally {
    t.done();
  }
});

test('a definition in several languages: after its diagnostics, one line for each language with how many of the default language’s keys it has a text for', async () => {
  const { dir, done } = tempDir();
  try {
    const file = join(dir, 'trips.oad.json');
    writeJson(file, languagesApp());
    const r = await run(['validate', file]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const lines = r.stdout.trim().split('\n');
    const counts = lines.filter((l) => / has a text for /.test(l)).map((l) => l.slice(l.indexOf(': ') + 2));
    assert.deepEqual(counts, ['en (the default language) has a text for 12 of the 12 keys', 'ar has a text for 11 of the 12 keys', 'ja has a text for 10 of the 12 keys']);
    const last = lines.findIndex((l) => / has a text for /.test(l));
    assert.ok(lines.slice(0, last).some((l) => l.includes('localization.untranslated')), 'after the diagnostics');
    assert.match(lines[lines.length - 1]!, /definition passes/);
    const j = JSON.parse((await run(['validate', file, '--json'])).stdout) as { files: { languages?: unknown }[] };
    assert.deepEqual(j.files[0]!.languages, [
      { language: 'en', default: true, texts: 12, keys: 12 },
      { language: 'ar', default: false, texts: 11, keys: 12 },
      { language: 'ja', default: false, texts: 10, keys: 12 },
    ]);
    // One language, or none: no such line, and the JSON as before.
    writeJson(file, languagesApp(false));
    const plain = await run(['validate', file]);
    assert.doesNotMatch(plain.stdout, / has a text for /);
    assert.equal((JSON.parse((await run(['validate', file, '--json'])).stdout) as { files: Record<string, unknown>[] }).files[0]!['languages'], undefined);
  } finally {
    done();
  }
});
