/**
 * Book club, driven end to end through the reference host, with Goal included
 * as a part: it opens asking for nothing, with the part's card at the top
 * counting the club's finished books; adding, starting and finishing a book
 * moves the list, and finishing one moves the part's bar and words; the goal
 * the person sets inside the part stays the part's own when the list
 * changes; the club reads whether the part's goal is reached to say a line
 * of its own; members are added on their own page.
 *
 * The last tests take the pair as a person hands it over: `oad pack` writes
 * the one file from the repository's layout, the file passes `oad validate`,
 * carries Goal and no document of the format itself, has Book club's digest,
 * and runs alone from an empty folder; `oad unpack` takes it apart again into
 * two files that run as the pair.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { check, definitionDigestSync, withoutIncluded } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { loadRegistryFromDirectories } from '@openappdefinition/core/node';
import { main } from '@openappdefinition/cli';
import { exampleDefinition, start, tempFolder } from './drive.ts';
import type { Page, ViewNode } from './drive.ts';

const PATH = exampleDefinition('book-club');
const GOAL_PATH = exampleDefinition('goal');
const REPO = resolve(dirname(PATH), '../..');

const BAR = { control: 'progress' };
const GOAL = { control: 'numberInput', text: 'Goal' };
const NEXT_ONE = 'Time to pick the next one';

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** The bar of the part as a person reads it: its label, and how far along it is in whole percent. */
function bar(page: Page): [unknown, number] {
  const p = page.get(BAR).props;
  assert.equal(p['max'], 1);
  return [p['label'], Math.round(Number(p['value']) * 100)];
}

function descendants(nodes: readonly ViewNode[]): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    out.push(n);
    for (const c of n.children) visit(c);
    for (const list of Object.values(n.slots)) for (const inst of list) for (const m of inst.nodes) visit(m);
  };
  for (const n of nodes) visit(n);
  return out;
}

/** The titles a list shows, in order, read from the bold start of each item's line. */
function titles(page: Page, list: string): string[] {
  const node = page.get({ control: 'list', where: (n) => n.props['label'] === list });
  return (node.slots['item'] ?? []).map((inst) => {
    const line = descendants(inst.nodes).map((n) => n.props['value']).find((v) => typeof v === 'string') as string;
    return /^\*\*(.+?)\*\*/.exec(line)![1]!;
  });
}

/** Presses the button of the item of a list that shows this book. */
async function pressFor(page: Page, list: string, book: string, label: string): Promise<void> {
  const node = page.get({ control: 'list', where: (n) => n.props['label'] === list });
  const inst = (node.slots['item'] ?? []).find((i) => descendants(i.nodes).some((n) => typeof n.props['value'] === 'string' && n.props['value'].startsWith(`**${book}**`)));
  assert.ok(inst !== undefined, `${book} is in ${list}`);
  const key = descendants(inst.nodes).find((n) => n.props['label'] === label)!.key;
  assert.deepEqual(await page.press({ where: (n) => n.key === key }), { ok: true });
}

async function setGoal(page: Page, goal: number): Promise<void> {
  assert.deepEqual(await page.event(GOAL, 'change', { value: goal }), { ok: true });
  await page.waitFor((p) => p.get(GOAL).props['value'] === goal, `the goal ${goal} to be shown`);
}

async function type(page: Page, label: string, value: unknown, control = 'textInput'): Promise<void> {
  const selector = { control, text: label };
  assert.deepEqual(await page.input(selector, value), { ok: true });
  await page.waitFor((p) => p.get(selector).props['value'] === value, `${label} to show ${String(value)}`);
}

async function addBook(page: Page, title: string, author: string, pickedBy: string): Promise<void> {
  assert.deepEqual(await page.press({ control: 'button', text: 'Add a book' }), { ok: true });
  await page.waitForView('addBook');
  await type(page, 'Title', title);
  await type(page, 'Author', author);
  await type(page, 'Picked by', pickedBy, 'choice');
  assert.deepEqual(await page.submit(), { ok: true });
}

test('the definition checks with no error and no warning, needing only the core catalog and Goal beside it', async () => {
  const definition = readJson(PATH) as { uses: { catalogs: Record<string, { id: string }>; definitions: Record<string, Record<string, unknown>> }; capabilities?: unknown };
  assert.deepEqual(Object.values(definition.uses.catalogs).map((c) => c.id), ['org.openappdefinition.core']);
  assert.equal(definition.capabilities, undefined, 'it calls no capability');
  assert.deepEqual(definition.uses.definitions['goalCard'], { id: 'com.example.goal', version: '^1.0.0', source: '../goal/goal.oad.json' }, 'Goal is named by id, a range and a relative hint, with no digest pinned');
  const registry = await loadRegistryFromDirectories([new URL('../../catalogs', import.meta.url).pathname, dirname(GOAL_PATH)]);
  const { ok, diagnostics } = check(definition, registry);
  assert.equal(ok, true);
  assert.deepEqual(diagnostics.map((d) => `${d.severity} ${d.code} ${d.pointer}`), []);
});

test('it opens asking for nothing, with the part counting the finished books and no steppers, and the list by stage', async (t) => {
  const app = await start(t, { example: 'book-club' });
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  assert.deepEqual(page.sections(), ['Books', 'Members']);
  assert.ok(page.shows('Books this year'), 'the part shows the label the club gives it');
  assert.deepEqual(bar(page), ['5 of 8 books', 63]);
  assert.ok(page.shows('3 to go'));
  assert.equal(page.find({ control: 'button', text: 'One more' }), undefined, 'the count is given by the club, so the part has no steppers');
  assert.equal(page.find({ control: 'button', text: 'One less' }), undefined);
  assert.equal(page.get(GOAL).props['value'], 8, 'the goal is the part’s own, set in the part');
  assert.ok(!page.shows(NEXT_ONE));
  assert.deepEqual(titles(page, 'Reading now'), ['Middlemarch']);
  assert.deepEqual(titles(page, 'Up next'), ['Moby-Dick', 'Jane Eyre']);
  assert.deepEqual(titles(page, 'Finished'), ['Anna Karenina', 'The Odyssey', 'Great Expectations', 'Frankenstein', 'Pride and Prejudice']);
});

test('adding a book puts it up next; a title of spaces is refused on the form', async (t) => {
  const app = await start(t, { example: 'book-club' });
  const page = app.page;
  assert.deepEqual(await page.press({ control: 'button', text: 'Add a book' }), { ok: true });
  await page.waitForView('addBook');
  await type(page, 'Title', '   ');
  await type(page, 'Author', 'Jules Verne');
  await type(page, 'Picked by', 'Priya', 'choice');
  const refused = await page.submit();
  assert.equal(refused.ok ? 'ok' : refused.error.code, 'action.invalidInput', 'a title of spaces is no title');
  assert.ok(page.views.includes('addBook'), 'the form stays open');
  assert.deepEqual(await page.cancel(), { ok: true });
  await page.waitFor((p) => !p.views.includes('addBook'), 'the form to close');

  await addBook(page, 'Around the World in Eighty Days', 'Jules Verne', 'Priya');
  await page.waitFor((p) => !p.views.includes('addBook'), 'the form to close');
  assert.deepEqual(titles(page, 'Up next'), ['Moby-Dick', 'Jane Eyre', 'Around the World in Eighty Days']);
  assert.deepEqual(bar(page), ['5 of 8 books', 63], 'a book up next is not counted');
});

test('starting and finishing books: each finished book moves the part’s bar and words', async (t) => {
  const app = await start(t, { example: 'book-club' });
  const page = app.page;
  await pressFor(page, 'Reading now', 'Middlemarch', 'Finished');
  assert.deepEqual(bar(page), ['6 of 8 books', 75]);
  assert.ok(page.shows('2 to go'));
  assert.deepEqual(titles(page, 'Reading now'), []);
  assert.ok(page.shows('Nothing is being read. Start a book from the ones up next.'));
  assert.equal(titles(page, 'Finished')[0], 'Middlemarch', 'the last finished first');

  await pressFor(page, 'Up next', 'Jane Eyre', 'Start');
  assert.deepEqual(titles(page, 'Reading now'), ['Jane Eyre']);
  assert.deepEqual(titles(page, 'Up next'), ['Moby-Dick']);
  assert.deepEqual(bar(page), ['6 of 8 books', 75], 'starting a book counts nothing');

  await pressFor(page, 'Reading now', 'Jane Eyre', 'Finished');
  assert.deepEqual(bar(page), ['7 of 8 books', 88]);
  assert.ok(page.shows('1 to go'));
});

test('the goal set inside the part stays the part’s own while the list changes, and the club’s line reads whether it is reached', async (t) => {
  const app = await start(t, { example: 'book-club' });
  const page = app.page;
  await setGoal(page, 6);
  assert.deepEqual(bar(page), ['5 of 6 books', 83]);
  assert.ok(!page.shows(NEXT_ONE), 'not reached yet');

  await pressFor(page, 'Reading now', 'Middlemarch', 'Finished');
  assert.deepEqual(bar(page), ['6 of 6 books', 100], 'the goal set in the part is still 6');
  assert.ok(page.shows('Goal reached.'), 'the part says it');
  assert.ok(page.shows(NEXT_ONE), 'the club reads the part’s value and says its own line');

  await addBook(page, 'Little Women', 'Louisa May Alcott', 'Jonah');
  await page.waitFor((p) => !p.views.includes('addBook'), 'the form to close');
  assert.equal(page.get(GOAL).props['value'], 6, 'adding a book leaves the goal alone');

  await setGoal(page, 10);
  assert.ok(!page.shows(NEXT_ONE), 'a higher goal is not reached, and the club’s line is gone');
  assert.ok(page.shows('4 to go'));

  const later = await app.restart();
  assert.deepEqual(bar(later.page), ['6 of 10 books', 60], 'the part keeps its goal and the club its books when the app opens again');
});

test('members: added on their own page with how many books each picked; a name already there is refused', async (t) => {
  const app = await start(t, { example: 'book-club' });
  const page = app.page;
  assert.deepEqual(await page.chooseSection('Members'), { ok: true });
  assert.ok(page.shows('**Ana** picked 2 books.'));
  await type(page, 'First name', 'Wren');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => p.shows('**Wren** picked 0 books.'), 'the new member');
  await type(page, 'First name', 'Ana');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => p.shows('There is a member by that name already.'), 'the refusal');

  assert.deepEqual(await page.chooseSection('Books'), { ok: true });
  await addBook(page, 'The Time Machine', 'H. G. Wells', 'Wren');
  await page.waitFor((p) => !p.views.includes('addBook'), 'the form to close');
  assert.deepEqual(await page.chooseSection('Members'), { ok: true });
  assert.ok(page.shows('**Wren** picked 1 book.'));
});

/** Runs the command line in the repository's root, as a person there would. */
async function oad(...argv: string[]): Promise<{ code: number; out: string }> {
  let out = '';
  const code = await main(argv, { stdout: (s) => { out += s; }, stderr: (s) => { out += s; }, stdin: Readable.from([]), cwd: REPO, isTTY: {}, env: {} });
  return { code, out };
}

test('oad pack writes the one file: it passes validation, carries Goal and nothing of the format itself, has Book club’s digest, and opens alone', async (t) => {
  const alone = tempFolder(t, 'oad-book-club-alone-');
  const file = join(alone, 'book-club.oad.json');
  const packed = await oad('pack', 'examples/book-club/book-club.oad.json', '--out', file);
  assert.equal(packed.code, 0, packed.out);
  assert.match(packed.out, /com\.example\.goal 1\.0\.0 +from examples\/goal\/goal\.oad\.json/);
  assert.match(packed.out, /The file opens alone; its digest is the app's \(sha256-/);
  assert.deepEqual(readdirSync(alone), ['book-club.oad.json'], 'one file and nothing beside it');

  const validated = await oad('validate', file);
  assert.equal(validated.code, 0, validated.out);
  assert.match(validated.out, /carried in the file: com\.example\.goal 1\.0\.0 at \/included\/0/);
  assert.match(validated.out, /definition passes \(0 errors, 0 warnings\)/);

  const source = readJson(PATH);
  const one = readJson(file);
  const included = one['included'] as Record<string, unknown>[];
  assert.deepEqual(included.map((d) => d['id']), ['com.example.goal'], 'Goal and nothing else');
  assert.ok(!included.some((d) => String(d['id']).startsWith('org.openappdefinition.')), 'no document of the format itself');
  assert.deepEqual(included[0], readJson(GOAL_PATH), 'the copy is Goal as it lies beside the club');
  assert.deepEqual(withoutIncluded(one as unknown as Definition), source, 'nothing but the copies was added');
  assert.equal(definitionDigestSync(one), definitionDigestSync(source), 'one definition, one digest');
  assert.ok(Object.keys(one).at(-1) === 'included', 'the copies come last');

  // The folder holds nothing but the file, and the hint of the reference leads nowhere from it.
  assert.equal(existsSync(resolve(alone, '../goal/goal.oad.json')), false);
  const app = await start(t, { definition: file, sample: false });
  assert.deepEqual(app.reviewed, []);
  assert.deepEqual(bar(app.page), ['5 of 8 books', 63], 'the part is drawn from the copy the file carries');
  await pressFor(app.page, 'Reading now', 'Middlemarch', 'Finished');
  assert.deepEqual(bar(app.page), ['6 of 8 books', 75]);
});

test('oad unpack takes the one file apart into two files that run as the pair', async (t) => {
  const alone = tempFolder(t, 'oad-book-club-alone-');
  const file = join(alone, 'book-club.oad.json');
  assert.equal((await oad('pack', 'examples/book-club/book-club.oad.json', '--out', file)).code, 0);
  const pair = join(tempFolder(t, 'oad-book-club-pair-'), 'pair');
  const unpacked = await oad('unpack', file, '--out', pair);
  assert.equal(unpacked.code, 0, unpacked.out);
  assert.deepEqual(readdirSync(pair).sort(), ['book-club.oad.json', 'com.example.goal-1.0.0.oad.json']);
  assert.deepEqual(readJson(join(pair, 'book-club.oad.json')), readJson(PATH), 'the app without its copies');
  assert.deepEqual(readJson(join(pair, 'com.example.goal-1.0.0.oad.json')), readJson(GOAL_PATH));

  const app = await start(t, { definition: join(pair, 'book-club.oad.json'), sample: false });
  assert.deepEqual(bar(app.page), ['5 of 8 books', 63], 'the part is found beside the app');
  const goal = await start(t, { definition: join(pair, 'com.example.goal-1.0.0.oad.json'), sample: false });
  assert.deepEqual(bar(goal.page), ['0 of 8 books', 0], 'and Goal runs on its own');
});
