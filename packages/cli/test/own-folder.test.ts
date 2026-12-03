/**
 * Every command reads the app's own folder as `oad run` does: the files
 * directly in it, not the folders below. A `catalogs` folder beside it and
 * each `--registry` folder are read with their subfolders. A relative
 * `source` hint adds a document only when nothing found before it has the
 * same kind, id and version.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Registries } from '../src/registry.ts';
import { readJson, run, tempDir, writeJson } from './helpers.ts';

type Def = Record<string, any>;

const CORE = { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } };

function def(id: string, version: string, extra: Def = {}): Def {
  return { oad: '0.2', id, version, meta: { name: id, description: `The app ${id}.` }, ...extra };
}

function textView(text: string): Def {
  return { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:text', props: { value: text } } } } } };
}

/** The card, saying `text`. */
function card(version: string, text: string): Def {
  return def('com.example.card', version, { uses: { catalogs: CORE }, surfaces: textView(text) });
}

/** An app that includes com.example.card, through the hint `source` when one is given. */
function app(source?: string, extra: Def = {}): Def {
  return def('com.example.app', '1.0.0', {
    uses: { catalogs: CORE, definitions: { card: { id: 'com.example.card', version: '^1.0.0', ...(source === undefined ? {} : { source }) } } },
    parts: { card: { definition: 'card' } },
    surfaces: textView('App'),
    ...extra,
  });
}

/** What the card the app resolves to says, as the file `oad pack` writes carries it, with the file it came from. */
let written = 0;

async function packed(file: string, extra: string[] = []): Promise<{ says: string; from: string; version: string }> {
  const out = join(file, '..', '..', 'written', `one-${++written}.oad.json`);
  mkdirSync(join(out, '..'), { recursive: true });
  const r = await run(['pack', file, '--out', out, '--json', ...extra]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const said = JSON.parse(r.stdout) as { carried: { id: string; version: string; from: { file?: string } }[] };
  const copy = said.carried.find((c) => c.id === 'com.example.card')!;
  const one = readJson(out) as Def;
  const carried = (one.included as Def[]).find((d) => d.id === 'com.example.card')!;
  return { says: carried.surfaces.visual.views.home.body.props.value, from: copy.from.file ?? JSON.stringify(copy.from), version: copy.version };
}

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

const NOT_FOUND = /error uses\.definitionNotFound at \/uses\/definitions\/card: definition com\.example\.card \^1\.0\.0 was not found/;

test('a part in a folder below the app\'s folder is found by no command', withTemp(async (dir) => {
  const file = join(dir, 'app', 'app.oad.json');
  writeJson(file, app());
  writeJson(join(dir, 'app', 'parts', 'card.oad.json'), card('1.0.0', 'Below'));
  const validate = await run(['validate', file]);
  assert.equal(validate.code, 1);
  assert.match(validate.stdout, NOT_FOUND);
  const explain = await run(['explain', file]);
  assert.equal(explain.code, 1);
  assert.match(explain.stderr, NOT_FOUND);
  const pack = await run(['pack', file, '--dry-run']);
  assert.equal(pack.code, 1);
  assert.match(pack.stderr, /com\.example\.card \^1\.0\.0/);
  // A hint to it, a --registry folder or the folder beside reach it.
  assert.equal((await run(['validate', file, '--registry', join(dir, 'app', 'parts')])).code, 0);
}));

test('the folders below the app\'s folder are not read; a catalogs folder beside it and a --registry folder are read with theirs', withTemp(async (dir) => {
  const file = join(dir, 'app', 'app.oad.json');
  writeJson(file, def('com.example.app', '1.0.0', { uses: { catalogs: CORE }, surfaces: textView('App') }));
  // Two hundred folders below the app, each with a file that is not an OAD document: one read would print a note.
  for (let i = 0; i < 200; i++) {
    mkdirSync(join(dir, 'app', `folder${i}`, 'deeper'), { recursive: true });
    writeFileSync(join(dir, 'app', `folder${i}`, 'deeper', 'broken.oad.json'), '{ "oad": ');
  }
  writeJson(join(dir, 'catalogs', 'shelf', 'beside.oad.json'), def('com.example.beside', '1.0.0', { uses: { catalogs: CORE }, surfaces: textView('Beside') }));
  writeJson(join(dir, 'listed', 'shelf', 'listed.oad.json'), def('com.example.listed', '1.0.0', { uses: { catalogs: CORE }, surfaces: textView('Listed') }));
  const notes: string[] = [];
  const located = await new Registries([join(dir, 'listed')], (line) => notes.push(line)).located(file, readJson(file));
  assert.deepEqual(notes, []);
  assert.ok(!located.documents.some((d) => d.path.includes('folder')));
  assert.ok(located.registry.definition('com.example.beside', '1.0.0') !== undefined);
  assert.ok(located.registry.definition('com.example.listed', '1.0.0') !== undefined);
  const r = await run(['validate', file]);
  assert.equal(r.code, 0);
  assert.equal(r.stderr, '');
}));

test('of the app\'s folder, a file whose name begins with a dot is not read, as the host passes it over', withTemp(async (dir) => {
  const file = join(dir, 'app', 'app.oad.json');
  writeJson(file, app());
  writeJson(join(dir, 'app', '.card.oad.json'), card('1.0.0', 'Hidden'));
  const r = await run(['validate', file]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, NOT_FOUND);
}));

test('a hint never replaces what the app\'s folder or a --registry folder holds of the same id and version', withTemp(async (dir) => {
  const file = join(dir, 'app', 'app.oad.json');
  writeJson(file, app('../parts/card.oad.json'));
  writeJson(join(dir, 'parts', 'card.oad.json'), card('1.0.0', 'From the hint'));
  writeJson(join(dir, 'app', 'card.oad.json'), card('1.0.0', 'From the folder'));
  const beside = await packed(file);
  assert.equal(beside.says, 'From the folder');
  assert.match(beside.from, /app[/\\]card\.oad\.json$/);
  const located = await new Registries([], () => {}).located(file, readJson(file));
  assert.deepEqual(located.hints.map((h) => h.outcome), [{ read: true, kind: 'definition', id: 'com.example.card', version: '1.0.0', held: true }]);
  assert.ok(!located.documents.some((d) => d.path === join(dir, 'parts', 'card.oad.json')));

  // A --registry folder outranks the hint the same way.
  const other = join(dir, 'other', 'app.oad.json');
  writeJson(other, app('../parts/card.oad.json'));
  writeJson(join(dir, 'listed', 'card.oad.json'), card('1.0.0', 'From the registry'));
  const listed = await packed(other, ['--registry', join(dir, 'listed')]);
  assert.equal(listed.says, 'From the registry');
  assert.match(listed.from, /listed[/\\]card\.oad\.json$/);

  // A hint that holds a higher version that fits is added, and that version is used.
  writeJson(join(dir, 'parts', 'card.oad.json'), card('1.1.0', 'From the hint'));
  const higher = await packed(file);
  assert.deepEqual([higher.says, higher.version], ['From the hint', '1.1.0']);
  assert.match(higher.from, /parts[/\\]card\.oad\.json$/);

  // A copy the file carries answers before either.
  const carrying = join(dir, 'carrying', 'app.oad.json');
  writeJson(carrying, app('../parts/card.oad.json', { included: [card('1.0.0', 'From the file')] }));
  writeJson(join(dir, 'carrying', 'card.oad.json'), card('1.0.0', 'From the folder'));
  const carried = await packed(carrying);
  assert.deepEqual([carried.says, carried.version], ['From the file', '1.0.0']);
}));
