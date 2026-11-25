/**
 * A confined load reads only what belongs to the app, whatever its options
 * say: the app's folder is the folder of the definition's real path and
 * cannot be the root, the home folder or a folder above it; the sample and
 * every included definition must lie inside it; a registry directory gives
 * registry documents and nothing else, and its search is bounded. Without
 * `confined`, the same files are read as before.
 *
 * The home folder is stood in for by setting HOME for the length of a test,
 * which is where `os.homedir()` reads it from, so no test writes in the real
 * one. What the load looks up on disk is recorded by wrapping the file
 * system functions for the length of one load.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { HostError, loadSource } from '../src/index.ts';
import type { LoadedSource } from '../src/index.ts';
import { MAX_CONFINED_DEPTH, MAX_CONFINED_ENTRIES } from '../src/source.ts';
import { counterDefinition, tempDir, writeApp } from './helpers.ts';

type T = { after(fn: () => void): void };

/** A folder `app` with the definition, and a folder `outside` beside it with a file that is not JSON. */
function layout(t: T, extra: Record<string, unknown> = {}): { dir: string; app: string; outside: string; path: string; secret: string } {
  const dir = tempDir(t);
  const app = join(dir, 'app');
  const outside = join(dir, 'outside');
  mkdirSync(app);
  mkdirSync(outside);
  const secret = join(outside, 'secret.oad.json');
  writeFileSync(secret, 'SECRETTOKEN and more');
  return { dir, app, outside, secret, path: writeApp(app, counterDefinition(extra)) };
}

/** A temporary folder that stands in for the home folder until the test ends. */
function standInHome(t: T): string {
  const home = join(tempDir(t), 'people', 'someone');
  mkdirSync(home, { recursive: true });
  const saved = process.env['HOME'];
  process.env['HOME'] = home;
  t.after(() => {
    if (saved === undefined) delete process.env['HOME'];
    else process.env['HOME'] = saved;
  });
  return home;
}

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
const including = (source: string): Record<string, unknown> => ({ uses: { catalogs: { core: CORE }, definitions: { other: { id: 'com.example.other', version: '^1.0.0', source } } } });
const other = (id = 'com.example.other'): Record<string, unknown> => ({ ...counterDefinition(), id });

async function failure(run: Promise<unknown>): Promise<HostError> {
  const e = await run.then(
    () => undefined,
    (err: unknown) => err,
  );
  assert.ok(e instanceof HostError, `expected a HostError, got ${String(e)}`);
  return e;
}

function ids(loaded: LoadedSource): string[] {
  return loaded.registry.documents().map((d) => (d as { id: string }).id);
}

const FS_PROMISES = ['realpath', 'lstat', 'stat', 'open', 'opendir', 'readdir', 'readFile', 'access'];
const FS_SYNC = ['existsSync', 'statSync', 'lstatSync', 'realpathSync', 'readFileSync', 'openSync', 'readdirSync', 'accessSync'];

/** Runs `run` while recording the first argument of every file system call it makes. */
async function touched(run: () => Promise<unknown>): Promise<{ outcome: unknown; paths: string[] }> {
  const require = createRequire(import.meta.url);
  const targets: [Record<string, unknown>, string[]][] = [
    [require('node:fs/promises') as Record<string, unknown>, FS_PROMISES],
    [require('node:fs') as Record<string, unknown>, FS_SYNC],
  ];
  const paths: string[] = [];
  const saved: [Record<string, unknown>, string, unknown][] = [];
  for (const [module, names] of targets) {
    for (const name of names) {
      const original = module[name] as (...args: unknown[]) => unknown;
      saved.push([module, name, original]);
      module[name] = function (this: unknown, ...args: unknown[]) {
        paths.push(String(args[0]));
        return original.apply(this, args);
      };
    }
  }
  syncBuiltinESMExports();
  try {
    const outcome = await run().catch((e: unknown) => e);
    return { outcome, paths };
  } finally {
    for (const [module, name, original] of saved) module[name] = original;
    syncBuiltinESMExports();
  }
}

test('a sample outside the app folder is refused although its folder is listed in registry', async (t) => {
  const { app, outside, path } = layout(t);
  const sample = join(outside, 'private.json');
  writeFileSync(sample, JSON.stringify({ apiKey: 'value-of-the-key' }));
  const open = await loadSource({ definition: path, sample, registry: [outside] });
  assert.equal(open.samplePath, sample, 'without confined the sample is read');
  const { outcome, paths } = await touched(() => loadSource({ definition: path, sample, registry: [outside], confined: true }));
  assert.ok(outcome instanceof HostError && outcome.code === 'host.options', String(outcome));
  assert.equal(outcome.message, `The sample document ${sample} lies outside the app's folder, so it was not read.`);
  assert.ok(!paths.includes(sample), 'the sample is not looked up');
  // A link beside the definition that leads into a registry directory is refused the same way.
  symlinkSync(sample, join(app, 'sample-data.json'));
  const beside = await failure(loadSource({ definition: path, registry: [outside], confined: true }));
  assert.equal(beside.code, 'host.options');
  assert.equal(beside.message, "The sample document sample-data.json lies outside the app's folder, so it was not read.");
});

test('a sample that is a link to a file inside the app folder is read', async (t) => {
  const { app, path } = layout(t);
  mkdirSync(join(app, 'data'));
  writeFileSync(join(app, 'data', 'real.json'), JSON.stringify({}));
  symlinkSync(join(app, 'data', 'real.json'), join(app, 'sample-data.json'));
  const loaded = await loadSource({ definition: path, confined: true });
  assert.deepEqual(loaded.sample, {});
  assert.equal(loaded.samplePath, join(realpathSync(app), 'sample-data.json'));
});

test('a registry entry that is the root, the home folder or a folder above it is refused, and nothing is searched', async (t) => {
  const home = standInHome(t);
  const { path } = layout(t);
  writeFileSync(join(home, 'mine.oadcatalog.json'), 'HOMETEXT');
  const open = await loadSource({ definition: path, sample: false, registry: [home] });
  assert.ok(open.warnings.some((w) => w.includes('mine.oadcatalog.json')), 'without confined the home folder is searched');
  const linkToRoot = join(dirname(path), 'root-link');
  symlinkSync('/', linkToRoot);
  const cases: [string, string][] = [
    ['/', 'the root of the file system'],
    [linkToRoot, 'the root of the file system'],
    [home, 'the home folder'],
    [`${home}/`, 'the home folder'],
    [home.toUpperCase(), 'the home folder'],
    [dirname(home), 'a folder above the home folder'],
  ];
  for (const [entry, what] of cases) {
    const { outcome, paths } = await touched(() => loadSource({ definition: path, sample: false, registry: [entry], confined: true }));
    assert.ok(outcome instanceof HostError && outcome.code === 'host.options', `${entry}: ${String(outcome)}`);
    assert.equal(outcome.message, `The registry directory ${entry} is ${what}, which is too wide to search. Name a folder that holds only registry documents.`);
    assert.ok(!paths.includes(path), `${entry}: the definition is not read`);
  }
});

test('a hint that climbs out of the app folder is passed over although its target lies in a registry directory', async (t) => {
  const { outside, path } = layout(t, including('../outside/.hidden/other.oad.json'));
  // A hidden folder is not searched by the registry walk, so only the hint could add the part.
  mkdirSync(join(outside, '.hidden'));
  const target = join(outside, '.hidden', 'other.oad.json');
  writeFileSync(target, JSON.stringify(other()));
  const open = await loadSource({ definition: path, sample: false, registry: [outside] });
  assert.ok(ids(open).includes('com.example.other'), 'without confined the hint is followed');
  const { outcome, paths } = await touched(() => loadSource({ definition: path, sample: false, registry: [outside], confined: true }));
  assert.ok(outcome instanceof HostError && outcome.code === 'host.definition', String(outcome));
  assert.ok(outcome.warnings?.includes(`the included definition "../outside/.hidden/other.oad.json" lies outside the app's folder and was not read`), String(outcome.warnings));
  assert.ok(!paths.some((p) => p.includes('.hidden')), paths.filter((p) => p.includes('.hidden')).join('\n'));
});

test('a hint to a path outside that does not exist is not looked up at all', async (t) => {
  const { path } = layout(t, { uses: { catalogs: { core: CORE }, definitions: { a: { id: 'com.example.a', version: '^1.0.0', source: '../../nowhere/ghost-outside.oad.json' }, b: { id: 'com.example.b', version: '^1.0.0', source: 'sub/../ghost-inside.oad.json' } } } });
  const { outcome, paths } = await touched(() => loadSource({ definition: path, sample: false, confined: true }));
  assert.ok(outcome instanceof HostError && outcome.code === 'host.definition', String(outcome));
  assert.ok(!paths.some((p) => p.includes('ghost-outside')), paths.filter((p) => p.includes('ghost')).join('\n'));
  // The hint inside is looked up, which shows that the recording sees the load's calls.
  assert.ok(paths.some((p) => p.includes('ghost-inside')));
  assert.deepEqual(outcome.warnings, [`the included definition "../../nowhere/ghost-outside.oad.json" lies outside the app's folder and was not read`, 'the included definition "sub/../ghost-inside.oad.json" does not exist']);
});

test('a hint with a scheme or an absolute path is passed over with a warning, and nothing is looked up for it', async (t) => {
  const { path } = layout(t);
  const absolute = '/ghost-absolute.oad.json';
  writeFileSync(path, JSON.stringify(counterDefinition({ uses: { catalogs: { core: CORE }, definitions: { a: { id: 'com.example.a', version: '^1.0.0', source: 'file:///ghost-scheme.oad.json' }, b: { id: 'com.example.b', version: '^1.0.0', source: absolute } } } })));
  const open = await failure(loadSource({ definition: path, sample: false }));
  assert.ok(!open.message.includes('ghost'), 'without confined these hints are passed over in silence');
  const { outcome, paths } = await touched(() => loadSource({ definition: path, sample: false, confined: true }));
  assert.ok(outcome instanceof HostError);
  assert.ok(!paths.some((p) => p.includes('ghost')), paths.join('\n'));
  assert.deepEqual(outcome.warnings, [
    `the included definition "file:///ghost-scheme.oad.json" is an address, not a file in the app's folder, and was not read`,
    `the included definition ${JSON.stringify(absolute)} is not a path relative to the app's folder, and was not read`,
  ]);
});

test('a hint inside the app folder that is a link out is passed over; a link inside is followed', async (t) => {
  const { app, outside, path } = layout(t, including('part.oad.json'));
  writeFileSync(join(outside, 'part.oad.json'), JSON.stringify(other()));
  symlinkSync(join(outside, 'part.oad.json'), join(app, 'part.oad.json'));
  const err = await failure(loadSource({ definition: path, sample: false, confined: true }));
  assert.ok(err.warnings?.includes(`the included definition "part.oad.json" leads outside the app's folder and was not read`), String(err.warnings));
  const { app: app2, path: path2 } = layout(t, including('link.oad.json'));
  mkdirSync(join(app2, 'parts'));
  writeFileSync(join(app2, 'parts', 'part.oad.json'), JSON.stringify(other()));
  symlinkSync(join(app2, 'parts', 'part.oad.json'), join(app2, 'link.oad.json'));
  const loaded = await loadSource({ definition: path2, sample: false, confined: true });
  assert.ok(ids(loaded).includes('com.example.other'));
});

test('a definition in the home folder, above it or in the root is refused', async (t) => {
  const home = standInHome(t);
  const inHome = writeApp(home, counterDefinition());
  const above = writeApp(dirname(home), counterDefinition());
  assert.equal((await loadSource({ definition: inHome, sample: false })).definition.id, 'com.example.hostcounter', 'without confined it is read');
  const own = (name: string, what: string): string => `The definition file ${name} is in ${what}, which is not a folder of the app's own, so it was not read. Put the definition in a folder of its own.`;
  const inHomeErr = await failure(loadSource({ definition: inHome, sample: false, confined: true }));
  assert.equal(inHomeErr.code, 'host.options');
  assert.equal(inHomeErr.message, own(inHome, 'the home folder'));
  assert.equal((await failure(loadSource({ definition: above, sample: false, confined: true }))).message, own(above, 'a folder above the home folder'));
  const root = await failure(loadSource({ definition: '/app.oad.json', sample: false, confined: true }));
  assert.equal(root.code, 'host.options');
  assert.equal(root.message, own('/app.oad.json', 'the root of the file system'));
  // A link from a folder of its own to a definition in the home folder: the app's folder is where the link leads.
  const { app } = layout(t);
  const link = join(app, 'link.oad.json');
  symlinkSync(inHome, link);
  assert.equal((await failure(loadSource({ definition: link, sample: false, confined: true }))).message, own(link, 'the home folder'));
});

test('a definition that is a link is read by its real path, and its folder is where the link leads', async (t) => {
  const { app, outside } = layout(t);
  const real = writeApp(outside, counterDefinition(), 'real', { from: 'beside the real file' });
  writeFileSync(join(app, 'sample-data.json'), JSON.stringify({ from: 'beside the link' }));
  const link = join(app, 'linked.oad.json');
  symlinkSync(real, link);
  const loaded = await loadSource({ definition: link, confined: true });
  assert.equal(loaded.definition.id, 'com.example.hostcounter');
  assert.deepEqual(loaded.sample, { from: 'beside the real file' });
  assert.equal(loaded.path, link);
  // Without confined, the sample beside the link is used, as before.
  assert.deepEqual((await loadSource({ definition: link })).sample, { from: 'beside the link' });
});

test('a file in the app folder that is a link to a registry directory is not read', async (t) => {
  const { app, outside, path } = layout(t);
  writeFileSync(join(outside, 'shared.oad.json'), JSON.stringify(other('com.example.shared')));
  mkdirSync(join(outside, 'deep'));
  writeFileSync(join(outside, 'deep', 'listed.oad.json'), JSON.stringify(other('com.example.listed')));
  symlinkSync(join(outside, 'deep', 'listed.oad.json'), join(app, 'shared.oad.json'));
  const open = await loadSource({ definition: path, sample: false });
  assert.ok(ids(open).includes('com.example.listed'), 'without confined the link is followed');
  const confined = await loadSource({ definition: path, sample: false, confined: true, registry: [join(outside, 'deep')] });
  assert.ok(confined.warnings.includes(`"shared.oad.json" lies outside the app's folder and was not read`), confined.warnings.join('\n'));
  // The registry directory still supplies its own documents.
  assert.ok(ids(confined).includes('com.example.listed'));
});

test('a file in a registry directory that is a link to a file outside it is not read', async (t) => {
  const { dir, path } = layout(t);
  const reg = join(dir, 'reg');
  mkdirSync(reg);
  writeFileSync(join(dir, 'far.oad.json'), JSON.stringify(other('com.example.far')));
  symlinkSync(join(dir, 'far.oad.json'), join(reg, 'far.oad.json'));
  const loaded = await loadSource({ definition: path, sample: false, confined: true, registry: [reg] });
  assert.ok(!ids(loaded).includes('com.example.far'));
});

test('the search of a registry directory stops at its bounds, with a warning, and keeps what it found before', async (t) => {
  const { dir, path } = layout(t);
  const wide = join(dir, 'wide');
  mkdirSync(join(wide, 'z'), { recursive: true });
  writeFileSync(join(wide, 'a.oad.json'), JSON.stringify(other('com.example.first')));
  for (let i = 0; i < MAX_CONFINED_ENTRIES - 3; i++) writeFileSync(join(wide, 'z', `f${i}.txt`), '');
  writeFileSync(join(wide, 'z', 'last.oad.json'), JSON.stringify(other('com.example.last')));
  // Exactly at the bound: everything is read.
  const at = await loadSource({ definition: path, sample: false, confined: true, registry: [wide] });
  assert.ok(ids(at).includes('com.example.last'), at.warnings.join('\n'));
  assert.ok(!at.warnings.some((w) => w.includes('stopped')));
  writeFileSync(join(wide, 'z', 'one-more.txt'), '');
  const over = await loadSource({ definition: path, sample: false, confined: true, registry: [wide] });
  assert.ok(over.warnings.includes(`the search of the registry directory ${wide} stopped after ${MAX_CONFINED_ENTRIES} entries, so what lies beyond them was not read`), over.warnings.join('\n'));
  assert.ok(ids(over).includes('com.example.first'));
  assert.ok(!ids(over).includes('com.example.last'));

  const deep = join(dir, 'deep');
  const levels = Array.from({ length: MAX_CONFINED_DEPTH }, (_, i) => `d${i + 1}`);
  mkdirSync(join(deep, ...levels), { recursive: true });
  writeFileSync(join(deep, ...levels, 'bottom.oad.json'), JSON.stringify(other('com.example.bottom')));
  const deepest = await loadSource({ definition: path, sample: false, confined: true, registry: [deep] });
  assert.ok(ids(deepest).includes('com.example.bottom'), deepest.warnings.join('\n'));
  mkdirSync(join(deep, ...levels, 'd9'));
  const tooDeep = await loadSource({ definition: path, sample: false, confined: true, registry: [deep] });
  assert.ok(tooDeep.warnings.includes(`the search of the registry directory ${deep} stopped at a folder more than ${MAX_CONFINED_DEPTH} levels deep, so what lies beyond it was not read`), tooDeep.warnings.join('\n'));
});

test('a confined load that fails its checks gives the warnings it gathered', async (t) => {
  const { path } = layout(t, including('../outside/secret.oad.json'));
  const err = await failure(loadSource({ definition: path, sample: false, confined: true }));
  assert.equal(err.code, 'host.definition');
  assert.ok(err.diagnostics?.some((d) => d.code === 'uses.definitionNotFound'));
  assert.deepEqual(err.warnings, [`the included definition "../outside/secret.oad.json" lies outside the app's folder and was not read`]);
  assert.doesNotMatch(err.message + (err.warnings ?? []).join('\n'), /SECRETTOKE/);
  // An error before anything was gathered carries none.
  assert.equal((await failure(loadSource({ definition: join(dirname(path), 'missing.oad.json'), confined: true }))).warnings, undefined);
});

test('no message of a confined load names a path of the machine or repeats what a file holds', async (t) => {
  const { dir, app } = layout(t, including('../outside/secret.oad.json'));
  writeFileSync(join(app, 'broken.oaddesign.json'), '{"tokens": SECRETDESIGN}');
  mkdirSync(join(dir, 'reg', 'deep'), { recursive: true });
  writeFileSync(join(dir, 'reg', 'deep', 'bad.oadcatalog.json'), 'PASSWDLIKE: root');
  writeFileSync(join(dir, 'reg', 'big.oadcatalog.json'), '{}');
  mkdirSync(join(app, 'sub'));
  writeFileSync(join(app, 'sub', 'draft.oad.json'), 'SECRETDRAFT { json');
  writeFileSync(join(app, 'notes.json'), JSON.stringify({ oad: 'SECRETVERSION', client_secret: 'SECRETVALUE' }));
  writeFileSync(join(app, 'bad-sample.json'), 'SECRETSAMPLE');
  const cwd = process.cwd();
  process.chdir(dir);
  t.after(() => process.chdir(cwd));
  const messages: string[] = [];
  const keep = async (run: Promise<unknown>): Promise<void> => {
    const r = await run.catch((e: unknown) => e);
    if (r instanceof HostError) messages.push(r.message, ...(r.warnings ?? []));
    else messages.push(...(r as LoadedSource).warnings);
  };
  await keep(loadSource({ definition: 'app/app.oad.json', sample: false, registry: ['reg'], confined: true }));
  await keep(loadSource({ definition: 'app/sub/draft.oad.json', confined: true }));
  await keep(loadSource({ definition: 'app/notes.json', confined: true }));
  await keep(loadSource({ definition: 'app/app.oad.json', sample: 'app/bad-sample.json', confined: true }));
  await keep(loadSource({ definition: 'app/app.oad.json', sample: 'app/none.json', confined: true }));
  await keep(loadSource({ definition: 'app/app.oad.json', registry: ['no-such-folder'], confined: true }));
  await keep(loadSource({ definition: 'app/none.oad.json', confined: true }));
  const all = messages.join('\n');
  assert.ok(all.includes('"reg/deep/bad.oadcatalog.json" is not valid JSON'), all);
  assert.ok(all.includes('"broken.oaddesign.json" is not valid JSON'), all);
  assert.ok(all.includes('The definition file app/sub/draft.oad.json is not valid JSON.'), all);
  assert.ok(all.includes('The definition file app/notes.json is not an OAD 0.2 definition: its oad field is not "0.2".'), all);
  assert.ok(all.includes('The sample document app/bad-sample.json is not valid JSON.'), all);
  assert.ok(all.includes('The sample document app/none.json does not exist.'), all);
  assert.ok(all.includes('The registry directory no-such-folder does not exist.'), all);
  assert.ok(all.includes('The definition file app/none.oad.json does not exist.'), all);
  assert.doesNotMatch(all, /SECRET|PASSWDLIKE|Unexpected token/);
  for (const machine of [dir, realpathSync(dir)]) assert.ok(!all.includes(machine), all);
});

test('without confined, the load reads and words its messages as it always has', async (t) => {
  const home = standInHome(t);
  const { app, outside, path } = layout(t, including('../outside/secret.oad.json'));
  writeFileSync(join(app, 'broken.oaddesign.json'), '{"tokens": SECRETDESIGN}');
  const err = await failure(loadSource({ definition: path, sample: false }));
  // The hint that climbs out is followed, and the parser's words about the files come back.
  assert.match(err.message, /does not pass its checks/);
  const warned = err.warnings ?? [];
  assert.ok(warned.some((w) => w.startsWith(`the included definition ${JSON.stringify(join(outside, 'secret.oad.json'))} could not be read: `) && w.includes('SECRETTOKE')), warned.join('\n'));
  assert.ok(warned.some((w) => w.startsWith(`${JSON.stringify(join(app, 'broken.oaddesign.json'))} could not be read: `) && w.includes('SECRETDESI')), warned.join('\n'));
  // A definition in the home folder, a sample anywhere and the home folder as a registry directory are read.
  const inHome = writeApp(home, counterDefinition());
  writeFileSync(join(outside, 'sample.json'), JSON.stringify({}));
  const loaded = await loadSource({ definition: inHome, sample: join(outside, 'sample.json'), registry: [home] });
  assert.equal(loaded.samplePath, join(outside, 'sample.json'));
  // A definition that is not OAD 0.2 is checked and its diagnostics given.
  writeFileSync(join(app, 'old.oad.json'), JSON.stringify({ ...counterDefinition(), oad: '0.1' }));
  const old = await failure(loadSource({ definition: join(app, 'old.oad.json'), sample: false }));
  assert.ok(old.diagnostics?.some((d) => d.pointer === '/oad'), old.message);
  assert.ok(old.message.includes(join(app, 'old.oad.json')));
  // A file that is not JSON is named by its absolute path, with the parser's words.
  writeFileSync(join(app, 'bad.oad.json'), 'not json');
  const bad = await failure(loadSource({ definition: join(app, 'bad.oad.json') }));
  assert.match(bad.message, new RegExp(`^The definition file ${join(app, 'bad.oad.json').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not valid JSON: .+`));
});

test('confined must be true or false', async (t) => {
  const { path } = layout(t);
  const err = await failure(loadSource({ definition: path, confined: 'yes' as unknown as boolean }));
  assert.equal(err.code, 'host.options');
  assert.equal(err.message, 'confined must be true or false.');
});

test('a catalogs folder beside that is a link is not searched by a confined load', async (t) => {
  const { app, outside, path } = layout(t);
  writeFileSync(join(outside, 'leak.oadcatalog.json'), 'LEAKED words');
  symlinkSync(outside, join(app, '..', 'catalogs'));
  const open = await loadSource({ definition: path, sample: false });
  assert.ok(open.warnings.some((w) => w.includes('leak.oadcatalog.json')), 'without confined the linked folder is searched');
  const confined = await loadSource({ definition: path, sample: false, confined: true });
  assert.ok(!confined.warnings.some((w) => w.includes('leak.oadcatalog.json') || w.includes('LEAKED')), confined.warnings.join('\n'));
});

test('a catalogs folder beside the app folder is searched by a confined load, file by file inside it', async (t) => {
  const { dir, path } = layout(t);
  mkdirSync(join(dir, 'catalogs', 'more'), { recursive: true });
  writeFileSync(join(dir, 'catalogs', 'more', 'cat.oad.json'), JSON.stringify(other('com.example.cataloged')));
  writeFileSync(join(dir, 'catalogs', 'broken.oadcatalog.json'), 'SECRETCATALOG');
  const loaded = await loadSource({ definition: path, sample: false, confined: true });
  assert.ok(ids(loaded).includes('com.example.cataloged'));
  assert.ok(loaded.warnings.includes('"broken.oadcatalog.json" is not valid JSON'), loaded.warnings.join('\n'));
});

test('a confined load of a definition that is not there says it does not exist', async () => {
  const err = await failure(loadSource({ definition: '/no/such/folder/app.oad.json', confined: true }));
  assert.equal(err.code, 'host.definition');
  assert.equal(err.message, 'The definition file /no/such/folder/app.oad.json does not exist.');
});

/** A folder `apps` that the caller keeps its apps in, with one app in `apps/app`, and a folder `outside` beside it with a definition that says it is OAD 0.2. */
function kept(t: T): { dir: string; apps: string; app: string; path: string; outside: string; stray: string } {
  const dir = tempDir(t);
  const apps = join(dir, 'apps');
  const app = join(apps, 'app');
  const outside = join(dir, 'outside');
  mkdirSync(app, { recursive: true });
  mkdirSync(outside);
  const stray = join(outside, 'stray.oad.json');
  writeFileSync(stray, JSON.stringify({ ...counterDefinition(), types: { SECRETTYPE: { kind: 'SECRETKIND' } } }));
  return { dir, apps, app, outside, stray, path: writeApp(app, counterDefinition()) };
}

test('with within, a definition that lies outside it is refused and nothing is looked up for it', async (t) => {
  const { apps, app, outside, stray, path } = kept(t);
  // Without within, the same file is opened and its checks quote it.
  const open = await failure(loadSource({ definition: stray, sample: false, confined: true }));
  assert.ok(open.message.includes('SECRETTYPE') || open.message.includes('SECRETKIND') || (open.diagnostics ?? []).length > 0, open.message);
  const { outcome, paths } = await touched(() => loadSource({ definition: stray, within: apps, confined: true }));
  assert.ok(outcome instanceof HostError && outcome.code === 'host.options', String(outcome));
  assert.equal(outcome.message, `The definition file ${stray} lies outside the folder the apps are kept in (within), so it was not opened.`);
  assert.equal(outcome.diagnostics, undefined);
  assert.ok(!paths.some((p) => p.startsWith(outside)), paths.join('\n'));
  // A path that climbs out of within as written is outside too.
  const climbed = join(apps, '..', 'outside', 'stray.oad.json');
  const up = await touched(() => loadSource({ definition: climbed, within: apps, confined: true }));
  assert.ok(up.outcome instanceof HostError && up.outcome.code === 'host.options', String(up.outcome));
  assert.ok(!up.paths.some((p) => p.startsWith(outside)), up.paths.join('\n'));
  // within itself is not inside within: a definition must lie below it.
  const atTop = writeApp(apps, counterDefinition(), 'top');
  const top = await failure(loadSource({ definition: atTop, within: join(apps, 'app'), confined: true, sample: false }));
  assert.equal(top.code, 'host.options');
  // The positive control: the definition inside is read, whether within is written with a trailing separator or not.
  assert.equal((await loadSource({ definition: path, within: apps, confined: true })).definition.id, 'com.example.hostcounter');
  assert.equal((await loadSource({ definition: path, within: `${apps}/`, confined: true })).definition.id, 'com.example.hostcounter');
  // The app's folder may be within itself.
  assert.equal((await loadSource({ definition: path, within: app, confined: true })).definition.id, 'com.example.hostcounter');
});

test('with within, a definition inside it that is a link out is refused before the file it leads to is read', async (t) => {
  const { apps, app, stray } = kept(t);
  const link = join(app, 'link.oad.json');
  symlinkSync(stray, link);
  const { outcome, paths } = await touched(() => loadSource({ definition: link, within: apps, confined: true, sample: false }));
  assert.ok(outcome instanceof HostError && outcome.code === 'host.options', String(outcome));
  assert.equal(outcome.message, `The definition file ${link} leads outside the folder the apps are kept in (within), so it was not opened.`);
  const real = realpathSync(stray);
  assert.ok(!paths.includes(real) && !paths.includes(stray), paths.join('\n'));
  // A link inside within that leads to a definition inside it is followed.
  const inner = join(apps, 'other');
  mkdirSync(inner);
  const target = writeApp(inner, counterDefinition());
  const good = join(app, 'good.oad.json');
  symlinkSync(target, good);
  assert.equal((await loadSource({ definition: good, within: apps, confined: true, sample: false })).definition.id, 'com.example.hostcounter');
});

test('with within given through a link, a definition written by either path is read, and one outside both is not', async (t) => {
  const { dir, apps, path, stray } = kept(t);
  const alias = join(dir, 'alias');
  symlinkSync(apps, alias);
  assert.equal((await loadSource({ definition: realpathSync(path), within: alias, confined: true })).definition.id, 'com.example.hostcounter');
  assert.equal((await loadSource({ definition: join(alias, 'app', 'app.oad.json'), within: alias, confined: true })).definition.id, 'com.example.hostcounter');
  assert.equal((await failure(loadSource({ definition: stray, within: alias, confined: true }))).code, 'host.options');
});

test('with within, every registry directory must lie inside it, and so must the catalogs folder beside the app', async (t) => {
  const { dir, apps, app, outside, path } = kept(t);
  writeFileSync(join(outside, 'leak.oadcatalog.json'), 'LEAKED words');
  const outsideErr = await touched(() => loadSource({ definition: path, within: apps, registry: [outside], confined: true }));
  assert.ok(outsideErr.outcome instanceof HostError && outsideErr.outcome.code === 'host.options', String(outsideErr.outcome));
  assert.equal(outsideErr.outcome.message, `The registry directory ${outside} lies outside the folder the apps are kept in (within), so it was not searched.`);
  assert.ok(!outsideErr.paths.some((p) => p.startsWith(outside)), outsideErr.paths.join('\n'));
  // A registry directory inside within as written that leads out is refused by its real path.
  symlinkSync(outside, join(apps, 'shared'));
  const linked = await failure(loadSource({ definition: path, within: apps, registry: [join(apps, 'shared')], confined: true }));
  assert.equal(linked.code, 'host.options');
  assert.equal(linked.message, `The registry directory ${join(apps, 'shared')} lies outside the folder the apps are kept in (within), so it was not searched.`);
  // within itself is not a registry directory inside it.
  assert.equal((await failure(loadSource({ definition: path, within: apps, registry: [apps], confined: true }))).code, 'host.options');
  // A registry directory inside within is searched.
  mkdirSync(join(apps, 'parts'));
  writeFileSync(join(apps, 'parts', 'part.oad.json'), JSON.stringify(other('com.example.part')));
  assert.ok(ids(await loadSource({ definition: path, within: apps, registry: [join(apps, 'parts')], confined: true })).includes('com.example.part'));
  // The catalogs folder beside the app is searched when it lies inside within, and not when the app's folder is within itself.
  mkdirSync(join(apps, 'catalogs'));
  writeFileSync(join(apps, 'catalogs', 'cat.oad.json'), JSON.stringify(other('com.example.cataloged')));
  assert.ok(ids(await loadSource({ definition: path, within: apps, confined: true })).includes('com.example.cataloged'));
  mkdirSync(join(dir, 'catalogs'));
  writeFileSync(join(dir, 'catalogs', 'cat.oad.json'), JSON.stringify(other('com.example.beyond')));
  const atTop = await touched(() => loadSource({ definition: join(apps, 'catalogs', '..', 'app', 'app.oad.json'), within: app, confined: true }));
  assert.ok(!(atTop.outcome instanceof Error), String(atTop.outcome));
  assert.ok(!ids(atTop.outcome as LoadedSource).includes('com.example.cataloged'));
  assert.ok(!atTop.paths.some((p) => p.startsWith(join(apps, 'catalogs'))), atTop.paths.join('\n'));
  // Without within, the same catalogs folder beside the app is searched as before.
  assert.ok(ids(await loadSource({ definition: path, confined: true })).includes('com.example.cataloged'));
});

test('within must be an absolute path of a folder that is not too wide, and needs confined', async (t) => {
  const home = standInHome(t);
  const { apps, path } = kept(t);
  const refused = async (source: Parameters<typeof loadSource>[0], message: string): Promise<void> => {
    const err = await failure(loadSource(source));
    assert.equal(err.code, 'host.options');
    assert.equal(err.message, message);
  };
  const needs = 'within needs confined: true; it names the folder a confined load keeps to.';
  await refused({ definition: path, within: apps }, needs);
  await refused({ definition: path, within: apps, confined: false }, needs);
  const form = 'within must be the absolute path of a folder, at most 4096 characters.';
  await refused({ definition: path, within: 'apps', confined: true }, form);
  await refused({ definition: path, within: 42 as unknown as string, confined: true }, form);
  await refused({ definition: path, within: `/${'a'.repeat(4096)}`, confined: true }, form);
  await refused({ definition: path, within: `${apps}\0`, confined: true }, form);
  await refused({ definition: path, within: '/', confined: true }, 'within names /, which is the root of the file system. Name the folder the apps are kept in.');
  await refused({ definition: path, within: home, confined: true }, `within names ${home}, which is the home folder. Name the folder the apps are kept in.`);
  await refused({ definition: path, within: dirname(home), confined: true }, `within names ${dirname(home)}, which is a folder above the home folder. Name the folder the apps are kept in.`);
  // A link to the home folder is judged by where it leads.
  const toHome = join(apps, 'home');
  symlinkSync(home, toHome);
  await refused({ definition: path, within: toHome, confined: true }, `within names ${toHome}, which is the home folder. Name the folder the apps are kept in.`);
  await refused({ definition: path, within: join(apps, 'missing'), confined: true }, `within names ${join(apps, 'missing')}, which does not exist.`);
  await refused({ definition: path, within: path, confined: true }, `within names ${path}, which is not a folder.`);
});
