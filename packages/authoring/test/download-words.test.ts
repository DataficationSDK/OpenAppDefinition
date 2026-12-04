/**
 * The line the chat frame says after Download: what the file holds, in the
 * phrases the host's page and the playground use (the apps it includes and
 * the design systems it carries), then the catalogs it needs at hand, held
 * case by case to the host's own line. Both ways a count reaches the page
 * are covered: the tools' answer to `app_document`, and the file the page
 * wrote itself.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogWords, downloadWords } from '@openappdefinition/web';
import { catalogsShown, MAX_SHOWN_CATALOG } from '../src/server-page-tools.ts';
import { catalogsOfAnswer, holdsOfText } from '../src/screen/bridge.ts';
import { MAX_SAID_MS, SAID_MS, SAID_MS_PER_CHAR, saidMs } from '../src/screen/frame-run.ts';
import { lineMs, MAX_SHOWN_MS, SHOWN_MS_PER_CHAR, shownMs } from '../src/screen/frame-lines.ts';
import { DOWNLOADED, NOT_DOWNLOADED, designNotFoundWords, designNotHeldWords, downloadedWithout, downloadedWords } from '../src/screen/words.ts';
import { tempDrafts } from './drafts-fixtures.ts';
import { link } from './drafts-parts-fixtures.ts';

type App = Record<string, unknown>;

/** The example catalogs: a design system of its own and a catalog of the example finance services. */
const EXAMPLES = fileURLToPath(new URL('../../../examples/catalogs/', import.meta.url));
const DESIGN = { id: 'com.example.gridsketch.colours', version: '^1.0.0' };
const FINANCE = { id: 'com.example.finance', version: '^1.0.0' };

function put(folder: string, name: string, definition: unknown): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, 'app.oad.json'), `${JSON.stringify(definition, null, 2)}\n`);
}

/** `app` with more under `uses`. */
function using(app: App, more: Record<string, unknown>): App {
  const uses = app['uses'] as Record<string, unknown>;
  const catalogs = { ...(uses['catalogs'] as object), ...((more['catalogs'] as object | undefined) ?? {}) };
  return { ...app, uses: { ...uses, ...more, catalogs } };
}

/**
 * What a file that carries `apps` definitions and `designs` design systems
 * holds, as the host's page and `oad pack` say it (the cases of
 * `packages/web/test/carry-words.test.ts`), with the case of a file that
 * carries nothing.
 */
const HOLDS_PHRASES: [apps: number, designs: number, words: string][] = [
  [0, 0, 'the app'],
  [0, 1, 'the app and its design system'],
  [0, 2, 'the app and 2 design systems'],
  [0, 3, 'the app and 3 design systems'],
  [1, 0, 'the app and the app it includes'],
  [2, 0, 'the app and the 2 apps it includes'],
  [16, 0, 'the app and the 16 apps it includes'],
  [1, 1, 'the app, the app it includes and 1 design system'],
  [1, 2, 'the app, the app it includes and 2 design systems'],
  [2, 1, 'the app, the 2 apps it includes and 1 design system'],
  [3, 4, 'the app, the 3 apps it includes and 4 design systems'],
];

/** The catalog sentence for none, one, two and five catalogs, as the host's page says it. */
const CATALOG_PHRASES: [ids: string[], words: string][] = [
  [[], ''],
  [['com.example.finance'], 'It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.'],
  [['com.example.finance', 'com.example.maps'], 'It opens where the catalogs it uses are at hand (com.example.finance, com.example.maps): no file carries a catalog.'],
  [['com.example.a', 'com.example.b', 'com.example.c', 'com.example.d', 'com.example.e'], 'It opens where the catalogs it uses are at hand (com.example.a, com.example.b and 3 more): no file carries a catalog.'],
];

/** The host's line before its Download for the same file, with the name it is saved under. */
function hostLine(included: number, designs: number, catalogs: string[]): string {
  return downloadWords({ name: 'trip.oad.json', included, designs, catalogs });
}

test('what the file holds is said for each pair of counts in the host’s phrases', () => {
  for (const [apps, designs, words] of HOLDS_PHRASES) {
    const line = downloadedWords({ included: apps, designs });
    assert.equal(line, `Downloaded. The file holds ${words}, not what you entered.`, `${apps} apps and ${designs} design systems`);
    assert.equal(hostLine(apps, designs, []), `Saved as trip.oad.json. The file holds ${words}, not what anyone entered in it.`, 'the host says the same phrase');
  }
  assert.equal(downloadedWords({ included: 0 }), DOWNLOADED, 'an app that includes nothing: the line as it was');
  assert.equal(DOWNLOADED, 'Downloaded. The file holds the app, not what you entered.');
});

test('the catalog sentence is the host’s for none, one, two and five catalogs, after what the file holds', () => {
  for (const [ids, words] of CATALOG_PHRASES) {
    assert.equal(catalogWords(ids), words);
    for (const [apps, designs, holds] of [[0, 0, 'the app'], [1, 1, 'the app, the app it includes and 1 design system']] as const) {
      const lead = `Downloaded. The file holds ${holds}, not what you entered.`;
      assert.equal(downloadedWords({ included: apps, designs, catalogs: ids }), words === '' ? lead : `${lead} ${words}`, `${ids.length} catalogs`);
      const host = hostLine(apps, designs, ids);
      assert.ok(words === '' ? !host.includes('catalog') : host.endsWith(` ${words}`), host);
    }
  }
  // The line of the example in the description of this piece.
  assert.equal(
    downloadedWords({ included: 1, designs: 1, catalogs: ['com.example.finance'] }),
    'Downloaded. The file holds the app, the app it includes and 1 design system, not what you entered. It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.',
  );
});

test('a file that will not open alone keeps its words, and no catalog is named in them', () => {
  const catalogs = ['com.example.finance'];
  assert.equal(
    downloadedWords({ included: 0, designs: 1, catalogs, notCarried: 'definition com.example.tally ^1.0.0 was not found.' }),
    'Downloaded. The file holds the app, not what you entered. It does not hold the apps it includes, so it will not open alone: definition com.example.tally ^1.0.0 was not found.',
  );
  assert.equal(
    downloadedWords({ included: 0, catalogs, notHanded: true }, 'trip'),
    'Downloaded. The file holds the app, not what you entered. It does not hold the apps it includes, so it will not open alone: this chat cannot hand this page the apps it includes. For one file that holds them, ask in the chat to open "trip" in your browser and download it there.',
  );
});

test('the file the page wrote itself: its copies counted by kind, and a catalog only a carried copy uses named', () => {
  const core = { id: 'org.openappdefinition.core', version: '^0.2.0' };
  const finance = { id: 'com.example.finance', version: '^1.0.0' };
  const maps = { id: 'com.example.maps', version: '^1.0.0' };
  const app = { oad: '0.2', id: 'com.example.trip', version: '1.0.0', uses: { catalogs: { core } } };
  const copy = { oad: '0.2', id: 'com.example.part', version: '1.0.0', uses: { catalogs: { core, maps } } };
  const look = { oadDesign: '0.2', id: 'com.example.look', version: '1.0.0', tokens: {} };
  const catalog = { oadCatalog: '0.2', id: 'com.example.maps', version: '1.0.0' };
  assert.deepEqual(holdsOfText(JSON.stringify(app)), { included: 0, designs: 0, catalogs: [] });
  assert.deepEqual(holdsOfText(JSON.stringify({ ...app, uses: { catalogs: { core, finance } } })), { included: 0, designs: 0, catalogs: ['com.example.finance'] });
  const carried = holdsOfText(`\ufeff${JSON.stringify({ ...app, included: [copy, look, catalog, 'x'] }, null, 2)}\n`);
  assert.deepEqual(carried, { included: 1, designs: 1, catalogs: ['com.example.maps'] }, 'a catalog entry is not a copy, and the copy’s catalog is named');
  assert.equal(downloadedWords(carried), 'Downloaded. The file holds the app, the app it includes and 1 design system, not what you entered. It opens where the catalog it uses is at hand (com.example.maps): no file carries a catalog.');
  for (const odd of ['', 'not json', '[]', 'null', '{"included": 3}']) assert.deepEqual(holdsOfText(odd), { included: 0, designs: 0, catalogs: [] }, odd);
});

test('the tools’ answer names the first two catalogs and counts the others, and the page says what the host says for the whole list', () => {
  for (const [ids, words] of CATALOG_PHRASES) {
    const answer = catalogsShown(ids);
    assert.ok(JSON.stringify(answer).length <= 2 * MAX_SHOWN_CATALOG + 40, 'the answer stays small');
    assert.equal(catalogWords(catalogsOfAnswer(answer.catalogs, answer.moreCatalogs)), words, `${ids.length} catalogs`);
  }
  const many = Array.from({ length: 300 }, (_, i) => `com.example.catalog-${i}`);
  const answer = catalogsShown(many);
  assert.deepEqual(answer, { catalogs: ['com.example.catalog-0', 'com.example.catalog-1'], moreCatalogs: 298 });
  assert.equal(catalogWords(catalogsOfAnswer(answer.catalogs, answer.moreCatalogs)), catalogWords(many));
  // A long id is cut by the tools, and still shown as far as the host shows one.
  const long = `com.example.${'x'.repeat(400)}`;
  const cut = catalogsShown([long]);
  assert.equal(cut.catalogs?.[0]?.length, MAX_SHOWN_CATALOG);
  assert.equal(catalogWords(catalogsOfAnswer(cut.catalogs, cut.moreCatalogs)), catalogWords([long]));
  // What the page does not take from an answer.
  for (const [shown, more] of [[undefined, undefined], ['com.example.a', 0], [[], 3], [['a', 'b', 'c'], 0], [[3], 0], [[''], 0], [['x'.repeat(MAX_SHOWN_CATALOG + 1)], 0]] as const) {
    assert.deepEqual(catalogsOfAnswer(shown, more), [], JSON.stringify(shown));
  }
  assert.deepEqual(catalogsOfAnswer(['a'], 5), ['a'], 'more is counted only after two names');
  assert.deepEqual(catalogsOfAnswer(['a', 'b'], 1e9), ['a', 'b'], 'an unlikely count is not taken');
  assert.deepEqual(catalogsOfAnswer(['a', 'b'], 2.5), ['a', 'b']);
});

test('the file Download writes for a draft: the tools count its design systems and name the catalogs it needs at hand', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  mkdirSync(join(folder, 'catalogs'), { recursive: true });
  copyFileSync(join(EXAMPLES, 'com.example.gridsketch.colours.oaddesign.json'), join(folder, 'catalogs', 'com.example.gridsketch.colours.oaddesign.json'));
  copyFileSync(join(EXAMPLES, 'com.example.finance.oadcatalog.json'), join(folder, 'catalogs', 'com.example.finance.oadcatalog.json'));
  put(folder, 'leaf', link('com.example.leaf'));
  put(folder, 'alone', link('com.example.alone'));
  put(folder, 'money', using(link('com.example.money'), { catalogs: { finance: FINANCE } }));
  put(folder, 'styled', using(link('com.example.styled'), { design: DESIGN }));
  put(folder, 'trip', using(link('com.example.trip', 'com.example.leaf'), { design: DESIGN, catalogs: { finance: FINANCE } }));
  // A catalog only the app it includes uses.
  put(folder, 'banked', using(link('com.example.banked'), { catalogs: { finance: FINANCE } }));
  put(folder, 'outer', link('com.example.outer', 'com.example.banked'));
  const expected: Record<string, [included: number, designs: number, catalogs: string[], line: string]> = {
    alone: [0, 0, [], 'Downloaded. The file holds the app, not what you entered.'],
    money: [0, 0, ['com.example.finance'], 'Downloaded. The file holds the app, not what you entered. It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.'],
    styled: [0, 1, [], 'Downloaded. The file holds the app and its design system, not what you entered.'],
    trip: [1, 1, ['com.example.finance'], 'Downloaded. The file holds the app, the app it includes and 1 design system, not what you entered. It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.'],
    outer: [1, 0, ['com.example.finance'], 'Downloaded. The file holds the app and the app it includes, not what you entered. It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.'],
  };
  for (const [name, [included, designs, catalogs, line]] of Object.entries(expected)) {
    const doc = await drafts.documentFile(name);
    assert.ok(doc.ok, `${name}: ${doc.ok ? '' : doc.message}`);
    assert.deepEqual({ included: doc.included, designs: doc.designs, catalogs: doc.catalogs, notCarried: doc.notCarried }, { included, designs, catalogs, notCarried: undefined }, name);
    // What the page makes of the tools' answer, and of the file itself, is the same line.
    const answer = catalogsShown(doc.catalogs);
    assert.equal(downloadedWords({ included: doc.included, designs: doc.designs, catalogs: catalogsOfAnswer(answer.catalogs, answer.moreCatalogs) }), line, name);
    assert.equal(downloadedWords(holdsOfText(doc.text)), line, `${name}, counted from the file`);
  }
});

test('the strip holds a line as long as it takes to read: 70 ms for each character, at least 5 and at most 20 seconds', () => {
  assert.equal(SAID_MS, 5000);
  assert.equal(MAX_SAID_MS, 20_000);
  // Short lines keep the time they had.
  for (const short of [DOWNLOADED, NOT_DOWNLOADED, downloadedWithout(1), downloadedWithout(2)]) assert.equal(saidMs(short), SAID_MS, short);
  assert.equal(saidMs(''), SAID_MS);
  assert.equal(saidMs('x'.repeat(71)), SAID_MS, '71 characters: still the shortest time');
  assert.equal(saidMs('x'.repeat(72)), 5040);
  assert.equal(saidMs('x'.repeat(100)), 7000, '100 characters');
  assert.equal(saidMs('é'.repeat(100)), 7000, 'a character is counted once, whatever its encoding');
  // The longest line of the example: three lines at the width of a phone.
  const trip = downloadedWords({ included: 1, designs: 1, catalogs: ['com.example.finance'] });
  assert.equal([...trip].length, 194);
  assert.equal(saidMs(trip), 13_580);
  // The line for a file saved without the tools that will not open alone is longer still.
  const notHanded = downloadedWords({ included: 0, notHanded: true }, 'trip');
  assert.equal([...notHanded].length, 277);
  assert.equal(saidMs(notHanded), 19_390);
  // Beyond 20 seconds: that line for an app name of 64 characters, the most a draft's name has, and a reason of the tools as long as the page takes one.
  const longName = downloadedWords({ included: 0, notHanded: true }, 'a'.repeat(64));
  assert.equal([...longName].length, 337);
  assert.equal(saidMs(longName), MAX_SAID_MS);
  const reason = downloadedWords({ included: 0, notCarried: 'r'.repeat(400) });
  assert.ok([...reason].length * 70 > MAX_SAID_MS);
  assert.equal(saidMs(reason), MAX_SAID_MS);
  assert.equal(saidMs('x'.repeat(10_000)), MAX_SAID_MS);
});

test('a file saved without the tools whose app names a design system the file does not hold: said after what it holds, before the catalog sentence', () => {
  const tail = 'It does not hold its design system, so it opens with the default look. For one file that holds it, ask in the chat to open "trip" in your browser and download it there.';
  assert.equal(designNotHeldWords('trip'), tail);
  assert.equal(downloadedWords({ included: 0, designNotHeld: true }, 'trip'), `Downloaded. The file holds the app, not what you entered. ${tail}`);
  assert.equal(
    downloadedWords({ included: 0, catalogs: ['com.example.finance'], designNotHeld: true }, 'trip'),
    `Downloaded. The file holds the app, not what you entered. ${tail} It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.`,
  );
  assert.equal(downloadedWords({ included: 2, designs: 1, designNotHeld: true }, 'trip'), `Downloaded. The file holds the app, the 2 apps it includes and 1 design system, not what you entered. ${tail}`, 'a file that carries the design systems of its parts and not its own');
  // The name is cleaned, cut and quoted as in the line of a file that will not open alone.
  assert.equal(designNotHeldWords('tr\u202eip\n"x"'), 'It does not hold its design system, so it opens with the default look. For one file that holds it, ask in the chat to open "trip \\"x\\"" in your browser and download it there.');
  assert.ok(designNotHeldWords('a'.repeat(200)).includes(`"${'a'.repeat(63)}…"`));
  // A file that will not open alone keeps its words, to the letter.
  const notHanded = 'Downloaded. The file holds the app, not what you entered. It does not hold the apps it includes, so it will not open alone: this chat cannot hand this page the apps it includes. For one file that holds them, ask in the chat to open "trip" in your browser and download it there.';
  assert.equal(downloadedWords({ included: 0, notHanded: true }, 'trip'), notHanded);
  assert.equal(downloadedWords({ included: 0, catalogs: ['com.example.finance'], notHanded: true, designNotHeld: true }, 'trip'), notHanded);
  // Without the mark, nothing is added.
  assert.equal(downloadedWords({ included: 0 }, 'trip'), DOWNLOADED);
});

test('the strip and the lines above it are timed by one rule, each with its own shortest time', () => {
  assert.equal(SAID_MS_PER_CHAR, SHOWN_MS_PER_CHAR);
  assert.equal(MAX_SAID_MS, MAX_SHOWN_MS);
  for (const n of [0, 1, 71, 72, 85, 86, 100, 285, 286, 1000]) {
    const text = 'x'.repeat(n);
    assert.equal(saidMs(text), shownMs(text, SAID_MS), `${n} characters in the strip`);
    assert.equal(lineMs(text), shownMs(text, 6000), `${n} characters above it`);
  }
  // Between the two shortest times a line above the strip stays longer than the same words in the strip.
  assert.equal(saidMs('x'.repeat(80)), 5600);
  assert.equal(lineMs('x'.repeat(80)), 6000);
  assert.equal(saidMs('x'.repeat(286)), MAX_SAID_MS);
  assert.equal(lineMs('x'.repeat(286)), MAX_SHOWN_MS);
});

test('the words for a design system found nowhere: its id in brackets as the catalog sentence shows one, the default look, and nothing to do that cannot help', () => {
  assert.equal(designNotFoundWords('com.example.look'), 'The design system the app names was not found (com.example.look), so the app opens with the default look.');
  assert.equal(designNotFoundWords(''), 'The design system the app names was not found, so the app opens with the default look.');
  const line = downloadedWords({ included: 0, designNotFound: 'com.example.look' }, 'tasks');
  assert.equal(line, 'Downloaded. The file holds the app, not what you entered. The design system the app names was not found (com.example.look), so the app opens with the default look.');
  assert.doesNotMatch(line, /ask in the chat|browser|download it there/iu);
  assert.equal(saidMs(line), [...line].length * 70);
  // It takes the place of the line for a design system the file does not hold, and the catalog sentence still follows.
  assert.equal(downloadedWords({ included: 0, designNotHeld: true, designNotFound: 'com.example.look', catalogs: ['com.example.finance'] }, 'tasks'), `${line} It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.`);
  // A file that will not open alone keeps that line, word for word.
  assert.match(downloadedWords({ included: 0, notHanded: true, designNotFound: 'com.example.look' }, 'tasks'), /will not open alone: this chat cannot hand this page the apps it includes/u);
});
