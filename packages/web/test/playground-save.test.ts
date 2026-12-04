/**
 * What the playground's Save writes, with no browser: the one file that
 * opens alone for a document that includes other apps (the same bytes `oad
 * pack` writes for an unedited sample), the file as before for every other
 * text (the editor's text with each held picture's data written back into
 * its entry, every other character as it stands, in every layout), and the
 * words said after Save in each case.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryRegistry, check, definitionDigestSync, makeAssetEntry } from '@openappdefinition/core';
import { fileToSave, ownFileName, picturesWritten, reasonWords, savedWarns, savedWords, wantsCopies } from '../playground/save.ts';
import { takePictures, withPictures } from '../playground/picture-bytes.ts';
import { hasPictureData, withoutDataText } from '../playground/pictures.ts';
import { downloadNameOf, downloadWords } from '../src/index.ts';
import { png } from '../../core/test/pictures.ts';
import { repo } from './helpers.ts';

type Doc = Record<string, unknown>;

function readJson(path: string): Doc {
  return JSON.parse(readFileSync(path, 'utf8')) as Doc;
}

/** Every catalog, design system and definition of the repository, as the playground holds them for a document of a visitor's own. */
function heldDocuments(): Doc[] {
  const out: Doc[] = [];
  const add = (dir: string, suffixes: string[]): void => {
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir).sort()) if (suffixes.some((x) => f.endsWith(x))) out.push(readJson(join(dir, f)));
  };
  add(join(repo, 'catalogs/core'), ['.oadcatalog.json', '.oaddesign.json']);
  add(join(repo, 'examples/catalogs'), ['.oadcatalog.json', '.oaddesign.json']);
  for (const e of readdirSync(join(repo, 'examples'), { withFileTypes: true })) if (e.isDirectory()) add(join(repo, 'examples', e.name), ['.oad.json']);
  return out;
}

const DOCUMENTS = heldDocuments();
const REGISTRY = new MemoryRegistry();
for (const d of DOCUMENTS) REGISTRY.tryAdd(d);

/** A sample as the editor shows it: its pictures out of the text and held beside it. */
function shown(name: string): { text: string; held: Map<string, Uint8Array> } {
  const taken = takePictures(readJson(join(repo, `examples/${name}/${name}.oad.json`)));
  return { text: `${JSON.stringify(taken.definition, null, 2)}\n`, held: taken.bytes };
}

/** What `oad pack` writes for an example. */
function packed(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'oad-pg-save-'));
  try {
    const out = join(dir, `${name}.oad.json`);
    execFileSync(process.execPath, [join(repo, 'packages/cli/src/bin.ts'), 'pack', join(repo, `examples/${name}/${name}.oad.json`), '--out', out], { stdio: 'pipe', timeout: 60_000 });
    return readFileSync(out, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function def(id: string, extra: Doc = {}): Doc {
  return { oad: '0.2', id, version: '1.0.0', meta: { name: id, description: 'A definition of the test.' }, ...extra };
}

function uses(refs: Record<string, string>): Doc {
  return { uses: { definitions: Object.fromEntries(Object.entries(refs).map(([alias, id]) => [alias, { id, version: '^1.0.0' }])) } };
}

function registryOf(...docs: Doc[]): MemoryRegistry {
  const r = new MemoryRegistry();
  for (const d of [...DOCUMENTS.filter((x) => String(x['id']).startsWith('org.openappdefinition.')), ...docs]) r.tryAdd(d);
  return r;
}

test('Book club, unedited: the file carries Goal and is what oad pack writes, byte for byte; the editor’s text is not that file', () => {
  const { text, held } = shown('book-club');
  const file = fileToSave(text, REGISTRY, held, DOCUMENTS);
  assert.equal(file.carried, true);
  assert.equal(file.included, 1);
  assert.equal(file.notCarried, undefined);
  assert.equal(file.text, packed('book-club'), 'the same bytes as oad pack');
  assert.equal(Buffer.byteLength(file.text), 27_262);
  const saved = JSON.parse(file.text) as Doc;
  assert.deepEqual((saved['included'] as Doc[]).map((c) => c['id']), ['com.example.goal']);
  assert.equal(Object.keys(saved).at(-1), 'included');
  assert.equal(definitionDigestSync(saved), definitionDigestSync(JSON.parse(text)), 'the digest of the app is unchanged');
  assert.equal(savedWords(file), 'Saved. The file holds the app and the app it includes.');
  assert.equal(savedWarns(file), false);
  assert.ok(!text.includes('"included"'), 'the text in the editor holds no copies');
});

test('the file Save wrote for Book club, opened again, is saved as before: the same bytes, and the words say what it carries', () => {
  const first = fileToSave(shown('book-club').text, REGISTRY, new Map(), DOCUMENTS);
  const taken = takePictures(JSON.parse(first.text));
  const again = `${JSON.stringify(taken.definition, null, 2)}\n`;
  assert.equal(again, first.text, 'the editor shows the file as it is, with its copies');
  assert.equal(wantsCopies(JSON.parse(again), REGISTRY), false, 'its own copies answer its references');
  const file = fileToSave(again, REGISTRY, taken.bytes, DOCUMENTS);
  assert.deepEqual(file, { text: again, included: 1, carried: true });
  assert.equal(savedWords(file), 'Saved. The file holds the app and the app it includes.');
  assert.equal(savedWarns(file), false);
});

test('Trip planner carries Trip savings and nothing of its catalog, as oad pack writes it', () => {
  const { text, held } = shown('trip-planner');
  const file = fileToSave(text, REGISTRY, held, DOCUMENTS);
  assert.equal(file.included, 1);
  assert.equal(file.text, packed('trip-planner'));
  assert.deepEqual((JSON.parse(file.text)['included'] as Doc[]).map((c) => c['id']), ['com.example.trip-savings']);
  assert.deepEqual(file.catalogs, ['com.example.finance']);
  assert.equal(savedWords(file), 'Saved. The file holds the app and the app it includes. It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.');
  // Opened again and saved again: the same bytes and the same words.
  const taken = takePictures(JSON.parse(file.text));
  const again = fileToSave(`${JSON.stringify(taken.definition, null, 2)}\n`, REGISTRY, taken.bytes, DOCUMENTS);
  assert.equal(again.text, file.text);
  assert.equal(savedWords(again), savedWords(file));
});

test('Grid sketch carries the design system it names, and the words count no app', () => {
  const { text, held } = shown('grid-sketch');
  const file = fileToSave(text, REGISTRY, held, DOCUMENTS);
  assert.equal(file.carried, true);
  assert.equal(file.included, 0);
  assert.equal(file.designs, 1);
  assert.equal(file.text, packed('grid-sketch'));
  assert.equal(savedWords(file), 'Saved. The file holds the app and its design system.');
  // Opened again: the design system came with the file, and the words still say so.
  const again = fileToSave(file.text, REGISTRY, new Map(), DOCUMENTS);
  assert.equal(again.text, file.text);
  assert.equal(savedWords(again), 'Saved. The file holds the app and its design system.');
});

test('a file that came with copies says what it carries, whether or not Save wrote them, and its catalogs', () => {
  const goal = readJson(join(repo, 'examples/goal/goal.oad.json'));
  const look = readJson(join(repo, 'examples/catalogs/com.example.gridsketch.colours.oaddesign.json'));
  const maps = { maps: { id: 'com.example.maps', version: '^1.0.0' } };
  const part = def('com.example.part', { uses: { catalogs: maps } });
  // A copy nothing reaches any more is still in the file the text is saved as.
  const loose = { ...def('com.example.loose'), included: [goal, look, part] };
  const text = JSON.stringify(loose);
  const file = fileToSave(text, REGISTRY, new Map(), DOCUMENTS);
  assert.equal(file.text, text);
  assert.deepEqual(file, { text, included: 2, designs: 1, catalogs: ['com.example.maps'], carried: true });
  assert.equal(savedWords(file), 'Saved. The file holds the app, the 2 apps it includes and 1 design system. It opens where the catalog it uses is at hand (com.example.maps): no file carries a catalog.');
  // With no registry yet, the same file and the same words.
  assert.equal(savedWords(fileToSave(text, undefined, new Map())), savedWords(file));
});

test('a sample that includes nothing is saved as before: pictures back in their entries, or the text as it stands, and the word Saved', () => {
  const table = shown('table-for-two');
  const file = fileToSave(table.text, REGISTRY, table.held, DOCUMENTS);
  assert.equal(file.text, readFileSync(join(repo, 'examples/table-for-two/table-for-two.oad.json'), 'utf8'), 'the sample’s own file, byte for byte');
  assert.equal(file.carried, false);
  assert.equal(savedWords(file), 'Saved');
  // Without a picture held, the text is saved exactly as it is in the editor, however it is written.
  const goal = `{"oad":"0.2","id":"com.example.goal",  "version":"1.0.0"}`;
  assert.deepEqual(fileToSave(goal, REGISTRY, new Map(), DOCUMENTS), { text: goal, included: 0, carried: false });
});

test('a text that is not JSON, a catalog, a design system, or any text while there is no registry yet, is saved as it is', () => {
  for (const text of ['{"oad": "0.2", "id": ', 'not JSON at all', '[1, 2]', readFileSync(join(repo, 'examples/catalogs/com.example.finance.oadcatalog.json'), 'utf8'), readFileSync(join(repo, 'examples/catalogs/com.example.gridsketch.colours.oaddesign.json'), 'utf8')]) {
    const file = fileToSave(text, REGISTRY, new Map(), DOCUMENTS);
    assert.deepEqual(file, { text, included: 0, carried: false });
    assert.equal(savedWords(file), 'Saved');
  }
  const book = shown('book-club').text;
  assert.deepEqual(fileToSave(book, undefined, new Map()), { text: book, included: 0, carried: false });
});

test('what decides whether Save writes copies', () => {
  const goal = readJson(join(repo, 'examples/goal/goal.oad.json'));
  const book = readJson(join(repo, 'examples/book-club/book-club.oad.json'));
  assert.equal(wantsCopies(book, REGISTRY), true, 'a reference no copy of its own answers');
  assert.equal(wantsCopies(goal, REGISTRY), false, 'the default design system and the core catalog are never carried');
  assert.equal(wantsCopies({ ...book, included: [goal] }, REGISTRY), false, 'its own copy answers the reference');
  assert.equal(wantsCopies({ ...book, included: [{ ...goal, version: '2.0.0' }] }, REGISTRY), true, 'a copy of a version that does not fit answers nothing');
  // A copy it carries has a reference of its own that no copy answers.
  const outer = def('com.example.outer', uses({ inner: 'com.example.inner' }));
  const inner = def('com.example.inner', uses({ goal: 'com.example.goal' }));
  assert.equal(wantsCopies({ ...outer, included: [inner] }, REGISTRY), true);
  assert.equal(wantsCopies({ ...outer, included: [inner, goal] }, REGISTRY), false);
  // A design system: only one the registry has and no copy answers.
  const looked = (id: string): Doc => def('com.example.looked', { uses: { design: { id, version: '^1.0.0' } } });
  assert.equal(wantsCopies(looked('com.example.gridsketch.colours'), REGISTRY), true);
  assert.equal(wantsCopies(looked('com.example.nowhere'), REGISTRY), false, 'a design system nobody has is a warning, not a copy');
  assert.equal(wantsCopies(def('com.example.plain', { uses: { design: { id: 'org.openappdefinition.design.default', version: '^0.2.0' } } }), REGISTRY), false);
  assert.equal(wantsCopies(def('com.example.format', uses({ core: 'org.openappdefinition.thing' })), REGISTRY), false, 'a reference to a document of the format itself');
  for (const odd of [null, 3, 'text', [], {}, { oad: '0.2', uses: { definitions: { a: 'x', b: null } } }]) assert.equal(wantsCopies(odd, REGISTRY), false);
});

test('two apps included: the words count them as the host’s line does', () => {
  const a = def('com.example.a');
  const b = def('com.example.b', uses({ a: 'com.example.a' }));
  const root = def('com.example.root', uses({ b: 'com.example.b' }));
  const file = fileToSave(JSON.stringify(root), registryOf(a, b), new Map());
  assert.equal(file.included, 2);
  assert.deepEqual((JSON.parse(file.text)['included'] as Doc[]).map((c) => c['id']), ['com.example.a', 'com.example.b']);
  assert.equal(savedWords(file), 'Saved. The file holds the app and the 2 apps it includes.');
  assert.ok(downloadWords({ name: 'x.oad.json', included: 2 }).includes('The file holds the app and the 2 apps it includes'), 'the same words as the host’s line');
});

test('Book club edited to name an app nobody has: the text is saved as it is, and the words say it will not open alone, and why', () => {
  const text = shown('book-club').text.replace('"id": "com.example.goal"', '"id": "com.example.goalx"');
  const file = fileToSave(text, REGISTRY, new Map(), DOCUMENTS);
  assert.equal(file.text, text);
  assert.equal(file.carried, false);
  assert.equal(savedWords(file), 'Saved. The file does not hold the apps it includes, so it will not open alone: the playground has no app com.example.goalx that fits ^1.0.0.');
  assert.equal(savedWarns(file), true, 'a warning, not a success');
});

test('each reason the copies cannot be written, in a visitor’s words, and the file as before', () => {
  // More apps than the setting every host accepts.
  const many = Array.from({ length: 17 }, (_, i) => def(`com.example.part${String(i).padStart(2, '0')}`));
  const root = def('com.example.many', uses(Object.fromEntries(many.map((d, i) => [`p${i}`, String(d['id'])]))));
  const text = `${JSON.stringify(root, null, 2)}\n`;
  const over = fileToSave(text, registryOf(...many), new Map());
  assert.equal(over.text, text);
  assert.equal(savedWords(over), 'Saved. The file does not hold the apps it includes, so it will not open alone: it includes more than 16 apps, the most every host accepts.');
  // Two different documents that claim one id and version: the document's own copy of Goal, and the one the registry's part reaches.
  const goal = readJson(join(repo, 'examples/goal/goal.oad.json'));
  const other = { ...goal, meta: { ...(goal['meta'] as Doc), name: 'Another goal' } };
  const part = def('com.example.part', uses({ goal: 'com.example.goal' }));
  const both = { ...def('com.example.both', uses({ goal: 'com.example.goal', part: 'com.example.part' })), included: [other] };
  const clash = fileToSave(JSON.stringify(both), registryOf(goal, part), new Map());
  assert.equal(clash.carried, false);
  assert.equal(clash.text, JSON.stringify(both));
  assert.equal(savedWords(clash), 'Saved. The file does not hold the apps it includes, so it will not open alone: two different apps call themselves com.example.goal 1.0.0.');
  // A pinned digest the app found does not have.
  const pinned = def('com.example.pinned', { uses: { definitions: { goal: { id: 'com.example.goal', version: '^1.0.0', digest: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } } } });
  assert.equal(savedWords(fileToSave(JSON.stringify(pinned), REGISTRY, new Map())), 'Saved. The file does not hold the apps it includes, so it will not open alone: the app com.example.goal the playground has is not the one its digest pins.');
  // Sizes, a list that does not settle, and anything else: never a bare code.
  assert.equal(reasonWords([{ code: 'carry.beyondLimit', message: 'the carried copies are 3 bytes, 1 more than the 2 in force', size: 3, limit: 2, measure: 'bytes' }], root, REGISTRY), 'the apps it includes are larger than every host accepts');
  assert.equal(reasonWords([{ code: 'carry.unsettled', message: 'x' }], root, REGISTRY), 'the versions of the apps it includes do not settle on one');
  assert.equal(reasonWords([{ code: 'carry.conflict', message: 'x', conflict: { kind: 'design', id: 'com.example.look', version: '1.0.0', reached: [] } }], root, REGISTRY), 'two different design systems call themselves com.example.look 1.0.0');
  assert.equal(reasonWords([{ code: 'carry.notFound', message: 'x' }], root, REGISTRY), 'an app it includes is not one the playground has');
  assert.equal(reasonWords([], root, REGISTRY), 'the apps it includes could not be put in the file');
});

test('a copy’s pictures: from the pictures held beside the editor, else from another document the playground holds, else left without data', () => {
  const entryOf = (rgb: [number, number, number]): Doc => {
    const made = makeAssetEntry(png(3, 2, rgb), { withData: true });
    if (!made.ok) throw new Error(made.message);
    return made.entry as unknown as Doc;
  };
  const red = entryOf([200, 10, 10]);
  const blue = entryOf([10, 10, 200]);
  const bare = (e: Doc): Doc => Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'data'));
  // The part's own entries come without data: one picture the document itself carries, one another document holds.
  const part = def('com.example.pictured', { assets: { mine: bare(red), theirs: bare(blue) } });
  const holder = def('com.example.holder', { assets: { photo: blue } });
  const root = def('com.example.app', { ...uses({ part: 'com.example.pictured' }), assets: { logo: red } });
  const taken = takePictures(root);
  const text = `${JSON.stringify(taken.definition, null, 2)}\n`;
  const registry = registryOf(part, holder);
  const file = fileToSave(text, registry, taken.bytes, [part, holder]);
  const saved = JSON.parse(file.text) as { assets: { logo: Doc }; included: { assets: Record<string, Doc> }[] };
  assert.equal(saved.assets.logo['data'], red['data'], 'the app’s own picture is back in');
  assert.equal(saved.included[0]!.assets['mine']!['data'], red['data'], 'from the pictures held beside the editor');
  assert.equal(saved.included[0]!.assets['theirs']!['data'], blue['data'], 'from another document the playground holds');
  // Held nowhere: the entry is written without data, and the copies are still written.
  const alone = fileToSave(text, registry, taken.bytes, [part]);
  const kept = JSON.parse(alone.text) as { included: { assets: Record<string, Doc> }[] };
  assert.equal(alone.carried, true);
  assert.equal(Object.hasOwn(kept.included[0]!.assets['theirs']!, 'data'), false);
  // The file is the one the pictures and the copies make, the app's own members in their order and `assets` after them.
  assert.deepEqual(Object.keys(saved), [...Object.keys(withPictures(taken.definition, taken.bytes).definition as Doc), 'included']);
  assert.deepEqual(Object.keys(saved).slice(-2), ['assets', 'included']);
});

test('a document of one’s own is saved under the name a host’s Download gives the app, and under app.oad.json when its id makes no such name', () => {
  const bookClub = readFileSync(join(repo, 'examples/book-club/book-club.oad.json'), 'utf8');
  assert.equal(ownFileName(bookClub), 'com.example.book-club.oad.json');
  const named = (id: unknown, extra: Record<string, unknown> = {}): string => ownFileName(JSON.stringify({ oad: '0.2', id, version: '1.0.0', ...extra }));
  assert.equal(named('com.example.goal'), 'com.example.goal.oad.json');
  assert.equal(named('Trip_planner-2'), 'Trip_planner-2.oad.json');
  assert.equal(named('a'.repeat(64)), `${'a'.repeat(64)}.oad.json`);
  // An id a host would change to make a name of it, or none at all: the name of before.
  for (const id of ['a'.repeat(65), 'com example', 'com/example', '.hidden', '-dash', 'trailing.', 'trailing-', '', 'é', 7, null, undefined]) assert.equal(named(id), 'app.oad.json', String(id));
  // Not a definition: a catalog, a design system, other JSON, and text that is not JSON.
  assert.equal(named('com.example.look', { oadDesign: '0.2' }), 'app.oad.json');
  assert.equal(named('com.example.finance', { oadCatalog: '0.2' }), 'app.oad.json');
  assert.equal(ownFileName(JSON.stringify({ id: 'com.example.goal' })), 'app.oad.json');
  assert.equal(ownFileName('[1, 2]'), 'app.oad.json');
  assert.equal(ownFileName('{ "oad": "0.2", "id": '), 'app.oad.json');
  // The name the host's Download gives is the one its page accepts.
  assert.equal(downloadNameOf('com.example.book-club'), 'com.example.book-club.oad.json');
  assert.equal(downloadNameOf('com.example.'), undefined);
});

/* The editor's text, saved with its pictures written back in place. */

/** An entry of `assets` with its data, for a square of one color; `pad` makes the picture longer. */
function square(rgb: [number, number, number], pad = 0): Doc {
  const made = makeAssetEntry(png(3, 2, rgb, pad), { withData: true });
  if (!made.ok) throw new Error(made.message);
  return made.entry as unknown as Doc;
}

const RED = square([200, 10, 10]);
const BLUE = square([10, 10, 200]);

/** An entry without its data. */
function bare(entry: Doc): Doc {
  return Object.fromEntries(Object.entries(entry).filter(([k]) => k !== 'data'));
}

const CORE = { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } };

/** A view that shows each named picture, and the parts named, in order. */
function showing(pictures: string[], parts: string[] = []): Doc {
  const children = [...parts.map((part) => ({ part, view: 'home' })), ...pictures.map((n) => ({ control: 'core:image', props: { source: `asset:${n}`, alt: `The picture ${n}.` } }))];
  return { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:stack', props: { gap: 'medium' }, children } } } } };
}

/** A definition that shows its pictures, `assets` after the other members, or before the views when `early`. */
function pictured(id: string, assets: Record<string, Doc>, early = false): Doc {
  const head = { oad: '0.2', id, version: '1.0.0', meta: { name: 'Pictured', description: 'Shows its pictures.' }, uses: { catalogs: CORE } };
  const surfaces = showing(Object.keys(assets));
  return early ? { ...head, assets, surfaces } : { ...head, surfaces, assets };
}

/** An entry written on one line, with `colon` between each name and its value. */
function oneLine(entry: Doc, colon = ': '): string {
  return `{ ${Object.entries(entry).map(([k, v]) => `${JSON.stringify(k)}${colon}${JSON.stringify(v)}`).join(', ')} }`;
}

/** A two-space text whose asset entries are each written on one line: `red` with a space after each colon, `blue` with none. */
function entriesOnOneLine(doc: Doc): string {
  let text = `${JSON.stringify(doc, null, 2)}\n`;
  const assets = doc['assets'] as Record<string, Doc>;
  for (const [name, entry] of Object.entries(assets)) {
    const written = JSON.stringify(entry, null, 2).split('\n').join('\n    ');
    assert.ok(text.includes(written));
    text = text.replace(written, oneLine(entry, name === 'blue' ? ':' : ': '));
  }
  return text;
}

/**
 * The layouts a file may come in, each from the definition, with the file
 * Save gives back for it. Each gives the file byte for byte: an entry on
 * one line gets its data after a comma written as the entry writes its own,
 * with a space after it or with none.
 */
const LAYOUTS: [string, (doc: Doc) => string, (file: string) => string][] = [
  ['two spaces', (d) => `${JSON.stringify(d, null, 2)}\n`, (f) => f],
  ['four spaces', (d) => `${JSON.stringify(d, null, 4)}\n`, (f) => f],
  ['tabs', (d) => `${JSON.stringify(d, null, '\t')}\n`, (f) => f],
  ['CRLF line endings', (d) => `${JSON.stringify(d, null, 2)}\n`.replace(/\n/g, '\r\n'), (f) => f],
  ['no final line feed', (d) => JSON.stringify(d, null, 2), (f) => f],
  ['all on one line', (d) => JSON.stringify(d), (f) => f],
  ['each entry on one line', entriesOnOneLine, (f) => f],
];

/** A file as the playground opens it: the text the editor shows, without any data, and the pictures held beside it. */
function opened(file: string): { text: string; held: Map<string, Uint8Array> } {
  const parsed = JSON.parse(file) as unknown;
  const text = withoutDataText(file, parsed);
  assert.ok(text !== undefined, 'the data leaves the text in place');
  return { text, held: takePictures(parsed).bytes };
}

/** What Save writes still reads as the same app: the editor's text read with its pictures joined, and it passes the check. */
function sameApp(saved: string, text: string, held: ReadonlyMap<string, Uint8Array>, label: string): void {
  assert.deepEqual(JSON.parse(saved), withPictures(JSON.parse(text), held).definition, `${label}: the file reads as the editor's text with its pictures`);
  const r = check(JSON.parse(saved), REGISTRY);
  assert.deepEqual(r.diagnostics.map((d) => d.code), [], `${label}: the file passes the check`);
  assert.equal(r.ok, true, label);
}

test('Save writes the editor’s text with each held picture’s data back in its entry as its last member, every other character as it stands, in every layout', () => {
  for (const early of [false, true]) {
    for (const [layout, write, back] of LAYOUTS) {
      const label = `${layout}${early ? ', assets before the views' : ''}`;
      const file = write(pictured('com.example.pictured', { red: RED, blue: BLUE }, early));
      const { text, held } = opened(file);
      assert.equal(held.size, 2, label);
      assert.ok(!/"data"/.test(text), `${label}: the editor holds no data`);
      const before = text;
      const saved = fileToSave(text, REGISTRY, held, DOCUMENTS);
      assert.equal(saved.text, back(file), `${label}: the file as it came`);
      assert.deepEqual(saved, { text: back(file), included: 0, carried: false });
      assert.equal(text, before, `${label}: the editor's text is not changed`);
      sameApp(saved.text, text, held, label);
    }
  }
});

test('an edit stays as it was made, and the data goes in after the entry’s last member, on a line of its own indented as the others', () => {
  const file = `${JSON.stringify(pictured('com.example.pictured', { red: RED, blue: BLUE }), null, 4)}\n`;
  const { text, held } = opened(file);
  // The name changed, and the members of the meta written on one line, as a person may write them.
  const meta = '"meta": {\n        "name": "Pictured",\n        "description": "Shows its pictures."\n    }';
  assert.ok(text.includes(meta));
  const edited = text.replace(meta, '"meta": { "name": "Pictured, edited", "description": "Shows its pictures." }');
  const saved = fileToSave(edited, REGISTRY, held, DOCUMENTS).text;
  assert.equal(saved, file.replace(meta, '"meta": { "name": "Pictured, edited", "description": "Shows its pictures." }'));
  const members = Object.entries(bare(RED)).map(([k, v]) => `            ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join('\n');
  assert.ok(saved.includes(`"red": {\n${members}\n            "data": ${JSON.stringify(RED['data'])}\n        }`));
  sameApp(saved, edited, held, 'edited');
});

test('a picture held for one entry of two: only that entry gets its data; an entry whose data is already in the text keeps it as written', () => {
  for (const [layout, write, back] of LAYOUTS) {
    const both = write(pictured('com.example.pictured', { red: RED, blue: BLUE }));
    const { text, held } = opened(both);
    // Only the red picture is held: the blue entry is written as it stands.
    const redOnly = new Map([...held].filter(([digest]) => digest === RED['digest']));
    const saved = fileToSave(text, REGISTRY, redOnly, DOCUMENTS).text;
    assert.equal(saved, back(write(pictured('com.example.pictured', { red: RED, blue: bare(BLUE) }))), `${layout}: the red entry with its data, the blue one as it stands`);
    sameApp(saved, text, redOnly, `${layout}, one held`);
    // The blue entry's data is in the text, the red one's is held: the red entry gets it, the blue one is not touched.
    const mixed = write(pictured('com.example.pictured', { red: bare(RED), blue: BLUE }));
    const again = fileToSave(mixed, REGISTRY, redOnly, DOCUMENTS).text;
    // The blue entry keeps its data as written, and the red one gets its own written the same way.
    assert.equal(again, both, `${layout}: both entries with their data, each as written`);
    sameApp(again, mixed, redOnly, `${layout}, one already in the text`);
  }
});

test('the copies a text carries in `included` get their pictures back in place, as the document’s own do', () => {
  const part = pictured('com.example.pictured-part', { red: RED, blue: BLUE });
  const root = {
    oad: '0.2',
    id: 'com.example.holder',
    version: '1.0.0',
    meta: { name: 'Holder', description: 'Shows a part that carries pictures.' },
    uses: { catalogs: CORE, definitions: { pic: { id: 'com.example.pictured-part', version: '^1.0.0' } } },
    parts: { pic: { definition: 'pic' } },
    surfaces: showing(['own'], ['pic']),
    assets: { own: RED },
    included: [{ ...part, exports: { views: ['home'] } }],
  };
  for (const [layout, write, back] of LAYOUTS) {
    const file = write(root);
    const { text, held } = opened(file);
    assert.equal(wantsCopies(JSON.parse(text), REGISTRY), false, `${layout}: its own copy answers its reference`);
    const saved = fileToSave(text, REGISTRY, held, DOCUMENTS);
    assert.equal(saved.text, back(file), `${layout}: the file as it came, the copy's pictures in its own entries`);
    assert.equal(saved.carried, true);
    assert.equal(savedWords(saved), 'Saved. The file holds the app and the app it includes.');
    sameApp(saved.text, text, held, `${layout}, with a copy`);
  }
});

test('where a member cannot be placed in the text, Save writes the definition anew as before', () => {
  const file = `${JSON.stringify(pictured('com.example.pictured', { red: RED, blue: BLUE }), null, 4)}\n`;
  const { text, held } = opened(file);
  const anew = (t: string): string => `${JSON.stringify(withPictures(JSON.parse(t), held).definition, null, 2)}\n`;
  // A name written twice: in a view, and in an entry.
  const twiceInView = text.replace('"title": "Home",', '"title": "Home",\n                "title": "Home",');
  const twiceInEntry = text.replace(`"digest": ${JSON.stringify(RED['digest'])}`, `"type": "image/png",\n            "digest": ${JSON.stringify(RED['digest'])}`);
  for (const [label, t] of [['a name twice in a view', twiceInView], ['a name twice in an entry', twiceInEntry]] as const) {
    assert.notEqual(t, text, label);
    const saved = fileToSave(t, REGISTRY, held, DOCUMENTS);
    assert.deepEqual(saved, { text: anew(t), included: 0, carried: false }, label);
    assert.equal(savedWords(saved), 'Saved', `${label}: nothing new is said`);
    sameApp(saved.text, t, held, label);
  }
  // An entry the text does not write as an object, and a text the reader cannot follow: nothing is placed.
  const parsed = JSON.parse(text) as Doc;
  const joined = withPictures(parsed, held).definition;
  assert.equal(picturesWritten(text.replace(/"red": \{[^}]*\}/, '"red": "a word"'), parsed, joined), undefined);
  assert.equal(picturesWritten(`${text}}`, parsed, joined), undefined);
  assert.equal(typeof picturesWritten(text, parsed, joined), 'string');
  // A text that is not JSON is saved as it stands, pictures held or not.
  const broken = text.slice(0, -3);
  assert.deepEqual(fileToSave(broken, REGISTRY, held, DOCUMENTS), { text: broken, included: 0, carried: false });
});

test('every sample whose file holds picture data comes back byte for byte from the text the playground shows for it', () => {
  const found: string[] = [];
  for (const e of readdirSync(join(repo, 'examples'), { withFileTypes: true })) {
    const path = join(repo, 'examples', e.name, `${e.name}.oad.json`);
    if (!e.isDirectory() || !existsSync(path)) continue;
    const file = readFileSync(path, 'utf8');
    const parsed = JSON.parse(file) as unknown;
    if (!hasPictureData(parsed)) continue;
    found.push(e.name);
    const { text, held } = opened(file);
    const saved = fileToSave(text, REGISTRY, held, DOCUMENTS);
    assert.equal(saved.text, file, `${e.name}: the sample's own file`);
    sameApp(saved.text, text, held, e.name);
  }
  assert.deepEqual(found, ['table-for-two']);
});

test('a text with 4 MB of picture data, in its own entries and in a copy’s, is written in place', () => {
  const big = (rgb: [number, number, number]): Doc => square(rgb, 750_000);
  const part = { ...pictured('com.example.pictured-part', { p2: big([10, 200, 10]), p3: big([10, 10, 200]) }), exports: { views: ['home'] } };
  const root = {
    ...pictured('com.example.holder', { p0: big([200, 10, 10]), p1: big([200, 200, 10]) }),
    uses: { catalogs: CORE, definitions: { pic: { id: 'com.example.pictured-part', version: '^1.0.0' } } },
    parts: { pic: { definition: 'pic' } },
    surfaces: showing(['p0', 'p1'], ['pic']),
    included: [part],
  };
  const file = JSON.stringify(root, null, '\t').replace(/\n/g, '\r\n');
  const { text, held } = opened(file);
  assert.equal(held.size, 4);
  const data = [...held.values()].reduce((n, b) => n + Math.ceil(b.length / 3) * 4, 0);
  assert.ok(data > 4_000_000, `${data} characters of data`);
  const saved = fileToSave(text, REGISTRY, held, DOCUMENTS);
  assert.equal(saved.text, file);
  sameApp(saved.text, text, held, '4 MB');
});
