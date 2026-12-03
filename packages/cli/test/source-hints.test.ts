/**
 * Every command that resolves the references of an app finds them the way
 * `oad run` and `oad pack` do: the app's folder, a `catalogs` folder beside
 * it, each `--registry` folder, and then the relative `source` hints of its
 * references. Each test here has a part in another folder that only a hint
 * reaches, or a hint that leads nowhere useful.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeContext } from '../src/context.ts';
import { Registries } from '../src/registry.ts';
import { readVersion } from '../src/watch.ts';
import type { Io } from '../src/index.ts';
import { readJson, run, tempDir, writeJson } from './helpers.ts';

type Def = Record<string, any>;

const CORE = { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } };

function def(id: string, version: string, extra: Def = {}): Def {
  return { oad: '0.2', id, version, meta: { name: id, description: `The app ${id}.` }, ...extra };
}

function textView(text: string): Def {
  return { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:text', props: { value: text } } } } } };
}

/** An app that includes com.example.card through the hint `source`. */
function app(source: unknown, extra: Def = {}): Def {
  return def('com.example.hinted', '1.0.0', {
    uses: { catalogs: CORE, definitions: { card: { id: 'com.example.card', version: '^1.0.0', ...(source === undefined ? {} : { source }) } } },
    parts: { card: { definition: 'card' } },
    surfaces: textView('App'),
    ...extra,
  });
}

const CARD = def('com.example.card', '1.0.1', { uses: { catalogs: CORE }, surfaces: textView('Card') });

/** `<root>/app/app.oad.json`, which reaches `<root>/parts/card.oad.json` through a hint only. */
function layout(root: string, extra: Def = {}): string {
  writeJson(join(root, 'parts', 'card.oad.json'), CARD);
  const file = join(root, 'app', 'app.oad.json');
  writeJson(file, app('../parts/card.oad.json', extra));
  return file;
}

const NOT_FOUND = /error uses\.definitionNotFound at \/uses\/definitions\/card: definition com\.example\.card \^1\.0\.0 was not found/;

function withTemp(body: (dir: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const t = tempDir();
    try {
      await body(t.dir);
    } finally {
      t.done();
    }
  };
}

test('validate of the example Book club finds Goal through its hint, with no --registry', async () => {
  const r = await run(['validate', 'examples/book-club/book-club.oad.json']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, 'examples/book-club/book-club.oad.json: definition passes (0 errors, 0 warnings)\n');
});

test('validate, explain and manifest find a part that only a hint reaches', withTemp(async (dir) => {
  const file = layout(dir);
  const v = await run(['validate', file]);
  assert.equal(v.code, 0, v.stdout + v.stderr);
  assert.match(v.stdout, /definition passes \(0 errors, 0 warnings\)/);
  const e = await run(['explain', file]);
  assert.equal(e.code, 0, e.stderr);
  assert.match(e.stdout, /It includes 1 other app: card\./);
  assert.match(e.stdout, /Found version “1\.0\.1”/);
  const m = await run(['manifest', file]);
  assert.equal(m.code, 0, m.stderr);
  assert.equal(JSON.parse(m.stdout).id, 'com.example.hinted');
}));

test('diff compares two versions whose part only a hint reaches', withTemp(async (dir) => {
  const before = layout(dir);
  const after = join(dir, 'app', 'after.oad.json');
  writeJson(after, { ...readJson(before), version: '1.1.0', meta: { name: 'Hinted', description: 'Another description.' } });
  const r = await run(['diff', before, after]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /1\.1\.0/);
}));

test('patch and undo check the result with the part that only a hint reaches', withTemp(async (dir) => {
  const file = layout(dir);
  const ops = join(dir, 'ops.json');
  writeJson(ops, [{ op: 'replace', path: '/meta/description', value: 'Changed.' }, { op: 'replace', path: '/version', value: '1.0.1' }]);
  const p = await run(['patch', file, '--patch', ops, '--in-place', '--history', '--by', 'person:ana', '--intent', 'Describe']);
  assert.equal(p.code, 0, p.stdout + p.stderr);
  assert.equal(readJson(file).meta.description, 'Changed.');
  const u = await run(['undo', file, '--in-place']);
  assert.equal(u.code, 0, u.stdout + u.stderr);
  assert.equal(readJson(file).meta.description, 'The app com.example.hinted.');
}));

test('a patch that changes the hint is checked with what the new hint reaches', withTemp(async (dir) => {
  const file = layout(dir);
  writeJson(join(dir, 'moved', 'card.oad.json'), CARD);
  const ops = join(dir, 'ops.json');
  writeJson(ops, [{ op: 'replace', path: '/uses/definitions/card/source', value: '../moved/card.oad.json' }]);
  const ok = await run(['patch', file, '--patch', ops]);
  assert.equal(ok.code, 0, ok.stderr);
  writeJson(ops, [{ op: 'replace', path: '/uses/definitions/card/source', value: '../gone/card.oad.json' }]);
  const gone = await run(['patch', file, '--patch', ops]);
  assert.equal(gone.code, 1);
  assert.ok(gone.stderr.includes('hint: none of the folders searched holds the definition com.example.card (its source hint ../gone/card.oad.json names a file that is not there); --registry <dir> adds a folder to search\n'), gone.stderr);
}));

/** The bytes of a picture one pixel square. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('asset remove checks the result with the part that only a hint reaches', withTemp(async (dir) => {
  const file = layout(dir);
  const picture = join(dir, 'pixel.png');
  writeFileSync(picture, PIXEL);
  const add = await run(['asset', 'add', file, 'spare', picture]);
  assert.equal(add.code, 0, add.stdout + add.stderr);
  const r = await run(['asset', 'remove', file, 'spare']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(readJson(file).assets?.spare, undefined);
}));

test('upgrade checks the upgraded app with the part that only a hint reaches', withTemp(async (dir) => {
  writeJson(join(dir, 'parts', 'card.oad.json'), CARD);
  const file = join(dir, 'app', 'app.oad.json');
  writeJson(file, {
    oad: '0.1', id: 'com.example.hinted', version: '1.0.0', meta: { name: 'Hinted', description: 'An app to upgrade.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.1.0' } }, definitions: { card: { id: 'com.example.card', version: '^1.0.0', source: '../parts/card.oad.json' } } },
    parts: { card: { definition: 'card' } },
    surfaces: textView('App'),
  });
  const r = await run(['upgrade', file, '--json']);
  const outcome = JSON.parse(r.stdout);
  assert.deepEqual(outcome.diagnostics.filter((d: Def) => d.severity === 'error'), []);
  assert.equal(outcome.ok, true, r.stdout + r.stderr);
}));

test('unpack checks a file whose other part only a hint reaches', withTemp(async (dir) => {
  const file = layout(dir);
  const doc = readJson(file);
  const note = def('com.example.note', '1.0.0', { uses: { catalogs: CORE }, surfaces: textView('Note') });
  doc.uses.definitions.note = { id: 'com.example.note', version: '^1.0.0' };
  doc.parts.note = { definition: 'note' };
  doc.included = [note];
  writeJson(file, doc);
  const r = await run(['unpack', file, '--out', join(dir, 'apart')]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /com\.example\.note/);
}));

test('the check oad run --watch makes before each start finds a part that only a hint reaches', withTemp(async (dir) => {
  const file = layout(dir);
  let err = '';
  const io: Io = { stdout: () => {}, stderr: (t) => (err += t), stdin: process.stdin, cwd: dir, isTTY: {}, env: {} };
  const read = await readVersion(makeContext(io), { definition: file, label: 'app.oad.json', sample: undefined, sampleGiven: false, registry: [] }, false);
  assert.equal(read.ok, true, err);
}));

test('a hint to a file that is not there, is not JSON or holds another app leaves the reference to the folders, and the hint line says so', withTemp(async (dir) => {
  writeJson(join(dir, 'parts', 'other.oad.json'), def('com.example.other', '1.0.0', { uses: { catalogs: CORE }, surfaces: textView('Other') }));
  writeJson(join(dir, 'parts', 'later.oad.json'), { ...CARD, version: '2.0.0' });
  writeFileSync(join(dir, 'parts', 'broken.oad.json'), '{ not json');
  const cases: [string, string][] = [
    ['../parts/missing.oad.json', 'its source hint ../parts/missing.oad.json names a file that is not there'],
    ['../parts/broken.oad.json', 'its source hint ../parts/broken.oad.json names a file that is not JSON'],
    ['../parts/other.oad.json', 'its source hint ../parts/other.oad.json names a file that holds com.example.other 1.0.0'],
    ['../parts/later.oad.json', 'its source hint ../parts/later.oad.json names a file that holds com.example.card 2.0.0'],
  ];
  const file = join(dir, 'app', 'app.oad.json');
  for (const [source, words] of cases) {
    writeJson(file, app(source));
    const r = await run(['validate', file]);
    assert.equal(r.code, 1, source);
    assert.equal(r.stderr, '', source);
    assert.match(r.stdout, NOT_FOUND, source);
    assert.ok(r.stdout.includes(`hint: none of the folders searched holds the definition com.example.card (${words}); --registry <dir> adds a folder to search\n`), r.stdout);
  }
  // A hint is printed as any text taken from the document is: made safe to print.
  writeJson(file, app(`../parts/${String.fromCharCode(0x1b)}[2J.oad.json`));
  const hostile = await run(['validate', file]);
  assert.ok(hostile.stdout.includes('(its source hint ../parts/\\u001b[2J.oad.json names a file that is not there)'), hostile.stdout);
  writeJson(file, app('../parts/later.oad.json'));
  // The commands that report a failure on standard error say it the same way.
  const e = await run(['explain', file]);
  assert.equal(e.code, 1);
  assert.ok(e.stderr.includes('(its source hint ../parts/later.oad.json names a file that holds com.example.card 2.0.0)'), e.stderr);
  // The folders still answer the reference.
  writeJson(join(dir, 'app', 'card.oad.json'), CARD);
  const beside = await run(['validate', file]);
  assert.equal(beside.code, 0, beside.stdout);
}));

test('an absolute path, an address and a path that does not end in .oad.json are not followed', withTemp(async (dir) => {
  writeJson(join(dir, 'parts', 'card.oad.json'), CARD);
  writeJson(join(dir, 'parts', 'card.json'), CARD);
  for (const source of [join(dir, 'parts', 'card.oad.json'), 'https://example.invalid/card.oad.json', 'file:../parts/card.oad.json', '../parts/card.json']) {
    const file = join(dir, 'app', 'app.oad.json');
    writeJson(file, app(source));
    const started = Date.now();
    const r = await run(['validate', file]);
    assert.ok(Date.now() - started < 10_000, source);
    assert.equal(r.code, 1, source);
    assert.match(r.stdout, NOT_FOUND, source);
    assert.match(r.stdout, /^hint: none of the folders searched holds the definition com\.example\.card; --registry <dir> adds a folder to search$/m, source);
    const located = await new Registries([], () => {}).located(file, readJson(file));
    assert.deepEqual(located.hints, [], source);
  }
}));

test('hints that lead round in a circle are each read once', withTemp(async (dir) => {
  const a = join(dir, 'a', 'a.oad.json');
  const b = join(dir, 'b', 'b.oad.json');
  writeJson(a, def('com.example.a', '1.0.0', { uses: { catalogs: CORE, definitions: { b: { id: 'com.example.b', version: '^1.0.0', source: '../b/b.oad.json' } } }, parts: { b: { definition: 'b' } }, surfaces: textView('A') }));
  writeJson(b, def('com.example.b', '1.0.0', { uses: { catalogs: CORE, definitions: { a: { id: 'com.example.a', version: '^1.0.0', source: '../a/a.oad.json' } } }, parts: { a: { definition: 'a' } }, surfaces: textView('B') }));
  const located = await new Registries([], () => {}).located(a, readJson(a));
  // a names b and b names a: two files, each read once. The folder of a already gave a, so the hint back to it adds nothing and is not followed further.
  assert.deepEqual(located.hints.map((h) => h.path), [b, a]);
  assert.deepEqual(located.hints.map((h) => (h.outcome.read ? h.outcome.held === true : 'unread')), [false, true]);
  assert.equal(located.documents.filter((d) => d.path === b).length, 1);
  const r = await run(['validate', a]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /error part\.cycle at \/uses\/definitions\/b: parts include each other in a cycle: com\.example\.a -> com\.example\.b -> com\.example\.a/);
}));

test('forty hints in a chain, and forty side by side, stop at 32 files read', withTemp(async (dir) => {
  for (let i = 0; i < 40; i++) {
    const next = i + 1 < 40 ? { uses: { catalogs: CORE, definitions: { next: { id: `com.example.link${i + 1}`, version: '^1.0.0', source: `../link${i + 1}/link.oad.json` } } }, parts: { next: { definition: 'next' } } } : { uses: { catalogs: CORE } };
    writeJson(join(dir, `link${i}`, 'link.oad.json'), def(`com.example.link${i}`, '1.0.0', { ...next, surfaces: textView(`Link ${i}`) }));
  }
  const chain = join(dir, 'link0', 'link.oad.json');
  const started = Date.now();
  const located = await new Registries([], () => {}).located(chain, readJson(chain));
  assert.equal(new Set(located.hints.map((h) => h.path)).size, 32);
  const r = await run(['validate', chain]);
  assert.ok(Date.now() - started < 20_000);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /part\.tooDeep/);

  const refs: Def = {};
  const parts: Def = {};
  for (let i = 0; i < 40; i++) {
    writeJson(join(dir, 'side', `p${i}.oad.json`), def(`com.example.p${i}`, '1.0.0', { uses: { catalogs: CORE }, surfaces: textView(`P ${i}`) }));
    refs[`p${i}`] = { id: `com.example.p${i}`, version: '^1.0.0', source: `../side/p${i}.oad.json` };
    parts[`p${i}`] = { definition: `p${i}` };
  }
  const wide = join(dir, 'wide', 'wide.oad.json');
  writeJson(wide, def('com.example.wide', '1.0.0', { uses: { catalogs: CORE, definitions: refs }, parts, surfaces: textView('Wide') }));
  const w = await run(['validate', wide, '--json']);
  const missing = JSON.parse(w.stdout).files[0].diagnostics.filter((d: Def) => d.code === 'uses.definitionNotFound').map((d: Def) => d.pointer);
  assert.deepEqual(missing, [32, 33, 34, 35, 36, 37, 38, 39].map((i) => `/uses/definitions/p${i}`));
}));

test('a reference a carried copy answers has its hint ignored: the file it names is not read', withTemp(async (dir) => {
  writeFileSync(join(dir, 'broken.oad.json'), '{ not json');
  const file = join(dir, 'app', 'app.oad.json');
  writeJson(file, app('../broken.oad.json', { included: [CARD] }));
  const r = await run(['validate', file]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, '');
  assert.doesNotMatch(r.stdout, /broken|hint/);
  const located = await new Registries([], () => {}).located(file, readJson(file));
  assert.deepEqual(located.hints, []);
  assert.equal(located.documents.some((d) => d.path.endsWith('broken.oad.json')), false);
}));
