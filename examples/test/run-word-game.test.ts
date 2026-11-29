/**
 * Word builder, driven end to end through the reference host: rounds played
 * on the canvas with pointer and key events and by typing, a manual clock for
 * the one-second tick, the word list code module with its grant (and what the
 * game does when the module cannot run), the data folder across restarts,
 * and what the host offers of the voice surface.
 *
 * The letters are dealt at random. Every test reads the dealt letters from
 * the scene the page draws and works out the hidden word and the words the
 * round allows from them, so no test depends on the deal.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { causes, exampleDefinition, operations, start, tempFolder, within } from './drive.ts';
import type { AuditRecord, Driven, Page } from './drive.ts';

const START = '2026-11-13T12:00:00Z';
const DEFINITION = JSON.parse(readFileSync(exampleDefinition('word-game'), 'utf8')) as {
  state: { bigWords: { initial: string[] } };
  code: { findWords: { source: string } };
  surfaces: { voice: { intents: Record<string, { action: string }> } };
  actions: Record<string, { internal?: boolean }>;
};
const BIG_WORDS = DEFINITION.state.bigWords.initial;
const WORD_LIST = /const WORDS = '([^']*)'/.exec(DEFINITION.code.findWords.source)![1]!.split(' ');
const POINTS = [0, 0, 0, 1, 2, 4, 7, 10];

/** The words the module should find for some letters: the same scan, done here. */
function wordsIn(letters: string): string[] {
  const pool = new Map<string, number>();
  for (const c of letters) pool.set(c, (pool.get(c) ?? 0) + 1);
  const fits = (w: string): boolean => {
    const need = new Map<string, number>();
    for (const c of w) {
      need.set(c, (need.get(c) ?? 0) + 1);
      if (need.get(c)! > (pool.get(c) ?? 0)) return false;
    }
    return true;
  };
  return WORD_LIST.filter((w) => w.length >= 3 && w.length <= letters.length && fits(w)).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

const sorted = (s: string): string => [...s].sort().join('');

// Reading the board

interface Shape {
  kind: string;
  id?: string;
  x: number;
  y: number;
  width?: number;
  text?: string;
  fill?: string;
}

interface Tile {
  id: string;
  ch: string;
  used: boolean;
  x: number;
}

function scene(page: Page): Shape[] {
  return page.get('board').props['scene'] as unknown as Shape[];
}

/** The tiles, left to right, with their letter in lower case and whether they are picked. */
function tiles(page: Page): Tile[] {
  const s = scene(page);
  const out: Tile[] = [];
  s.forEach((r, i) => {
    if (r.kind === 'rect' && r.id?.startsWith('tile') === true) out.push({ id: r.id, ch: String(s[i + 1]!.text).toLowerCase(), used: r.fill === 'neutral', x: r.x });
  });
  return out.sort((a, b) => a.x - b.x);
}

function lettersShown(page: Page): string {
  return tiles(page).map((t) => t.ch).join('');
}

/** The hidden word: the one word of the game's list whose letters are the ones dealt. */
function hiddenWord(page: Page): string {
  const found = BIG_WORDS.filter((w) => sorted(w) === sorted(lettersShown(page)));
  assert.equal(found.length, 1, `one hidden word for ${lettersShown(page)}`);
  return found[0]!;
}

function textAt(page: Page, x: number, y: number): string | undefined {
  return scene(page).find((s) => s.kind === 'text' && s.x === x && s.y === y)?.text;
}

const building = (p: Page): string | undefined => textAt(p, 0.5, 0.33);
const message = (p: Page): string | undefined => textAt(p, 0.5, 0.46);
const tally = (p: Page): string | undefined => textAt(p, 0.95, 0.15);
const overlay = (p: Page): [string | undefined, string | undefined] => [textAt(p, 0.5, 0.34), textAt(p, 0.5, 0.64)];
const summary = (p: Page): string => String(p.get('board').props['summary']);
const timerBar = (p: Page): Shape => scene(p)[1]!;

function stat(page: Page, label: string): unknown {
  return page.get({ control: 'stat', text: label }).props['value'];
}

/**
 * The longest a tick of the clock, or what follows from it, is waited for. It only stops a test that would otherwise
 * hang: the round waits for a hundred ticks one after another, and a busy computer may take seconds to draw one.
 */
const TICK_WAIT_MS = 60_000;

/** Moves the clock on a second at a time, as a clock does, waiting for each tick to be drawn. */
async function seconds(app: Driven, page: Page, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const before = secondsLeft(page);
    app.advance(1000);
    await page.waitFor((p) => !summary(p).startsWith('Letters ') || secondsLeft(p) !== before, `the tick at ${before} seconds`, TICK_WAIT_MS);
  }
}

function secondsLeft(page: Page): number {
  const m = / (\d+) seconds left\.$/.exec(summary(page));
  assert.ok(m !== null, summary(page));
  return Number(m[1]);
}

// Playing

function pointer(page: Page, target: string | null, phase = 'down'): ReturnType<Page['event']> {
  return page.event('board', 'pointer', { phase, x: 0.5, y: 0.5, target });
}

function key(page: Page, k: string, phase = 'down'): ReturnType<Page['event']> {
  return page.event('board', 'key', { key: k, phase, repeat: false });
}

/** Starts a round by tapping the start screen, and waits for the letters. */
async function tapToStart(page: Page): Promise<void> {
  assert.deepEqual(await pointer(page, 'overlay'), { ok: true });
  await page.waitFor((p) => summary(p).startsWith('Letters ') && tiles(p).length === 6, 'the letters to be dealt');
}

/** Taps the tiles that spell a word, waiting for each to show as picked. */
async function tapWord(page: Page, word: string): Promise<void> {
  const picked = new Set(tiles(page).filter((t) => t.used).map((t) => t.id));
  for (const c of word) {
    const tile = tiles(page).find((t) => t.ch === c && !t.used && !picked.has(t.id));
    assert.ok(tile !== undefined, `a free tile for ${c}`);
    picked.add(tile.id);
    assert.deepEqual(await pointer(page, tile.id), { ok: true });
    await page.waitFor((p) => tiles(p).find((t) => t.id === tile.id)?.used === true, `tile ${tile.id} to be picked`);
  }
}

/** Types a word in the form and tries it; returns what the game says. */
async function typeWord(page: Page, word: string): Promise<string> {
  const before = scene(page);
  assert.deepEqual(await page.input({ control: 'textInput' }, word), { ok: true });
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === word, 'the word to be typed');
  assert.deepEqual(await page.submit({ control: 'form' }), { ok: true });
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === null && scene(p) !== before, 'the guess to be answered');
  return message(page)!;
}

function scoreFor(word: string, hidden: string): number {
  return POINTS[Math.min(word.length, 7)]! + (word === hidden ? 5 : 0);
}

/** Records of the code module running, oldest first. */
function codeRuns(records: AuditRecord[]): AuditRecord[] {
  return records.filter((r) => r.kind === 'code');
}

function flowMoves(records: AuditRecord[]): string[] {
  return records.filter((r) => r.kind === 'flow').map((r) => `${String(r.data?.['from'])}>${String(r.data?.['to'])} on ${String(r.data?.['event'])}`);
}

function emitted(records: AuditRecord[]): string[] {
  return records.filter((r) => r.kind === 'state').flatMap((r) => (r.data?.['events'] as string[] | undefined) ?? []).filter((e) => !e.includes(':'));
}

/** A copy of the game whose word list module has other source, in a folder of its own. */
function withModule(t: Parameters<typeof start>[0], source: string): string {
  const def = structuredClone(DEFINITION) as unknown as { code: { findWords: { source: string } } };
  def.code.findWords.source = source;
  const dir = tempFolder(t, 'oad-word-game-');
  const path = join(dir, 'word-game.oad.json');
  writeFileSync(path, JSON.stringify(def));
  return path;
}

/** The game with the word list's request held to one run an hour by its own definition. */
function withRate(t: Parameters<typeof start>[0]): string {
  const def = structuredClone(DEFINITION) as unknown as { grants: { wordList: { rate: { count: number; per: string } } } };
  def.grants.wordList.rate = { count: 1, per: 'PT1H' };
  const dir = tempFolder(t, 'oad-word-game-');
  const path = join(dir, 'word-game.oad.json');
  writeFileSync(path, JSON.stringify(def));
  return path;
}

test('opens on the start screen, asks nothing, and serves no agent', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START, agent: true });
  // The word list runs in the sandbox: its permission is given without asking.
  assert.deepEqual(app.reviewed, []);
  assert.deepEqual((await app.page.permissions()).map((p) => [p.key, p.status, p.required]), [['wordList', 'held', true]]);
  assert.equal(app.running.agent, undefined);
  assert.ok(app.log.includes('the app has no agent surface, so no agent is served'));
  await assert.rejects(app.agent(), /without an agent, or it has no agent surface/);

  const page = app.page;
  assert.deepEqual(page.titles(), ['Play']);
  assert.deepEqual(overlay(page), ['Word builder', 'Tap to start']);
  assert.equal(textAt(page, 0.5, 0.5), 'Make words from the letters before time runs out.');
  assert.equal(summary(page), 'Ready to start.');
  assert.deepEqual(tiles(page), []);
  assert.deepEqual(scene(page).filter((s) => s.id !== undefined).map((s) => s.id), ['overlay'], 'only the start screen is drawn, so nothing of the board shows through');
  assert.deepEqual(page.findAll({ control: 'button' }).map((b) => b.props['label']), ['Start']);
  assert.equal(page.find({ control: 'form' }), undefined, 'no typing before a round');
  assert.deepEqual([stat(page, 'Score'), stat(page, 'Words found'), stat(page, 'Best on this device')], [0, 0, 0]);
  assert.equal(page.get({ control: 'slider' }).props['value'], 90);
  assert.equal(codeRuns(await app.audit()).length, 0, 'the module runs only when a round is dealt');
});

test('a round on the canvas by pointer: tiles, Clear, Enter, scoring and the hidden word', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const page = app.page;
  await tapToStart(page);
  const hidden = hiddenWord(page);
  const possible = wordsIn(hidden);
  const records = await app.audit();
  const result = records.find((r) => r.kind === 'action' && r.data?.['action'] === 'wordsIn' && r.data?.['phase'] === 'result');
  assert.deepEqual(result?.data?.['output'], possible, 'the module found what the same scan finds');
  assert.equal(tally(page), `0 of ${possible.length} words`);
  assert.equal(message(page), 'Find words in these 6 letters. One word uses them all.');
  assert.equal(building(page), 'Tap the letters');
  assert.deepEqual(flowMoves(records), ['ready>playing on start']);

  const three = possible.filter((w) => w.length === 3).at(-1)!;
  const four = possible.find((w) => w.length === 4)!;

  // Picking tiles builds the word; a picked tile cannot be picked twice; Clear puts them back.
  await tapWord(page, three);
  assert.equal(building(page), three.toUpperCase());
  const first = tiles(page).find((t) => t.used)!;
  assert.deepEqual(await pointer(page, first.id), { ok: true });
  assert.equal(building(page), three.toUpperCase());
  assert.deepEqual(await pointer(page, 'clear'), { ok: true });
  await page.waitFor((p) => building(p) === 'Tap the letters' && tiles(p).every((x) => !x.used), 'the tiles to be put back');

  // Phases other than down, and a tap on nothing, do nothing; a shape that is not drawn is refused.
  for (const phase of ['up', 'move', 'cancel']) assert.deepEqual(await pointer(page, tiles(page)[0]!.id, phase), { ok: true });
  assert.deepEqual(await pointer(page, null), { ok: true });
  assert.ok(tiles(page).every((x) => !x.used));
  for (const target of ['tile9', 'overlay']) {
    const r = await pointer(page, target);
    assert.equal(!r.ok && r.error.code, 'action.invalidInput', target);
  }

  // Enter tries the word and puts the tiles back.
  await tapWord(page, three);
  assert.deepEqual(await pointer(page, 'enter'), { ok: true });
  await page.waitFor((p) => stat(p, 'Score') === 1, 'the first point');
  assert.equal(message(page), `${three.toUpperCase()}! Plus 1.`);
  assert.equal(tally(page), `1 of ${possible.length} words`);
  assert.ok(tiles(page).every((x) => !x.used));
  assert.ok(page.shows(three.toUpperCase()), 'listed under the words found');

  await tapWord(page, three);
  await pointer(page, 'enter');
  await page.waitFor((p) => message(p) === `You already found ${three.toUpperCase()}.`, 'a repeat to be noticed');
  await tapWord(page, three.slice(0, 2));
  await pointer(page, 'enter');
  await page.waitFor((p) => message(p) === 'Words need at least three letters.', 'a short word to be refused');
  const letters = lettersShown(page);
  const junk = [letters.slice(0, 3), letters.slice(1, 4), letters.slice(2, 5), letters.slice(3, 6)].find((w) => !possible.includes(w))!;
  await tapWord(page, junk);
  await pointer(page, 'enter');
  await page.waitFor((p) => message(p) === `${junk.toUpperCase()} is not in my word list. Try another!`, 'a word not in the list');
  assert.equal(stat(page, 'Score'), 1, 'nothing scored for those');

  await tapWord(page, four);
  await pointer(page, 'enter');
  await page.waitFor((p) => stat(p, 'Score') === 3, 'two more points');
  assert.equal(message(page), `${four.toUpperCase()}! Plus 2.`);

  await tapWord(page, hidden);
  await pointer(page, 'enter');
  await page.waitFor((p) => stat(p, 'Score') === 3 + 12, 'the hidden word’s points and bonus');
  assert.equal(message(page), `${hidden.toUpperCase()}! You found the hidden word!`);
  assert.equal(stat(page, 'Words found'), 3);
  assert.deepEqual(emitted(await app.audit()), ['wordFound', 'wordFound', 'wordFound']);
});

test('keys and typing: letters pick tiles, Backspace takes one back, Enter tries; other keys are refused', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const page = app.page;
  await tapToStart(page);
  const hidden = hiddenWord(page);
  const possible = wordsIn(hidden);
  const four = possible.find((w) => w.length === 4)!;

  for (const c of four.slice(0, 3)) assert.deepEqual(await key(page, c), { ok: true });
  await page.waitFor((p) => building(p) === four.slice(0, 3).toUpperCase(), 'three letters by key');
  assert.deepEqual(await key(page, 'Backspace'), { ok: true });
  await page.waitFor((p) => building(p) === four.slice(0, 2).toUpperCase(), 'the last letter to be taken back');
  assert.deepEqual(await key(page, four[2]!, 'up'), { ok: true });
  assert.equal(building(page), four.slice(0, 2).toUpperCase(), 'a key going up does nothing');
  const absent = 'abcdefghijklmnopqrstuvwxyz'.split('').find((c) => !hidden.includes(c))!;
  assert.deepEqual(await key(page, absent), { ok: true });
  for (const c of four.slice(2)) await key(page, c);
  await page.waitFor((p) => building(p) === four.toUpperCase(), 'the whole word by key');
  for (const refused of ['A', 'Escape', 'Tab', 'ArrowLeft']) {
    const r = await key(page, refused);
    assert.equal(!r.ok && r.error.code, 'action.invalidInput', refused);
  }
  assert.deepEqual(await key(page, 'Enter'), { ok: true });
  await page.waitFor((p) => stat(p, 'Score') === 2, 'the word by key to score');

  // Typing instead: case and spaces do not matter, and the box is cleared after each try.
  const three = possible.find((w) => w.length === 3)!;
  assert.equal(await typeWord(page, `  ${three.toUpperCase()} `), `${three.toUpperCase()}! Plus 1.`);
  assert.equal(stat(page, 'Score'), 3);
  assert.equal(await typeWord(page, 'zzz'), 'ZZZ cannot be made from these letters.');
  assert.equal(await typeWord(page, hidden + hidden[0]), `${(hidden + hidden[0]).toUpperCase()} cannot be made from these letters.`);
  assert.equal(await typeWord(page, ''), 'Words need at least three letters.');
  await page.input({ control: 'textInput' }, 'x'.repeat(13));
  await page.waitFor((p) => p.get({ control: 'textInput' }).problems.some((x) => x.code === 'maxLength'), 'a long word to be flagged');
  const refused = await page.submit({ control: 'form' });
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  assert.equal(stat(page, 'Score'), 3);
});

test('hints cost a point but never below zero, point at the longest word not found, and stop when every word is found', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const page = app.page;
  await page.press({ control: 'button', text: 'Start' });
  await page.waitFor((p) => tiles(p).length === 6, 'the letters');
  const hidden = hiddenWord(page);
  const possible = wordsIn(hidden);
  const clue = (w: string): string => `Try a ${w.length} letter word that starts with ${w[0]!.toUpperCase()}.`;

  assert.deepEqual(await page.press({ control: 'button', text: 'Hint' }), { ok: true });
  await page.waitFor((p) => message(p) === clue(possible[0]!), 'a clue');
  assert.equal(stat(page, 'Score'), 0, 'nothing to take away');

  const three = possible.find((w) => w.length === 3)!;
  await typeWord(page, three);
  assert.equal(stat(page, 'Score'), 1);
  await page.press({ control: 'button', text: 'Hint' });
  await page.waitFor((p) => stat(p, 'Score') === 0, 'a point to be taken');
  assert.equal(message(page), clue(possible[0]!));

  // Found longest first, the clue moves on to the next word not found.
  await typeWord(page, possible[0]!);
  let expected = scoreFor(possible[0]!, hidden);
  await page.press({ control: 'button', text: 'Hint' });
  expected -= 1;
  await page.waitFor((p) => stat(p, 'Score') === expected, 'the second hint');
  assert.equal(message(page), clue(possible.filter((w) => w !== three && w !== possible[0])[0]!));

  for (const w of possible.filter((x) => x !== three && x !== possible[0])) {
    await typeWord(page, w);
    expected += scoreFor(w, hidden);
  }
  assert.equal(stat(page, 'Score'), expected);
  assert.equal(tally(page), `${possible.length} of ${possible.length} words`);
  await page.press({ control: 'button', text: 'Hint' });
  await page.waitFor((p) => message(p) === 'You have found every word!', 'nothing left to hint');
  assert.equal(stat(page, 'Score'), expected, 'free when there is nothing to find');
  await page.press({ control: 'button', text: 'End round' });
  await page.waitFor((p) => p.shows('Play again'), 'the end of the round');
  assert.equal(page.shows('Words you missed'), false);
  assert.equal(stat(page, 'Best on this device'), expected);
});

test('the clock: a second a tick, a warning at ten, nothing while paused, and the round ends at zero', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const page = app.page;
  await tapToStart(page);
  const hidden = hiddenWord(page);
  const possible = wordsIn(hidden);
  assert.equal(secondsLeft(page), 90);
  assert.deepEqual([timerBar(page).width, timerBar(page).fill], [0.9, 'accent']);
  const three = possible.find((w) => w.length === 3)!;
  await typeWord(page, three);

  await seconds(app, page, 1);
  assert.equal(secondsLeft(page), 89);
  assert.ok(Math.abs(timerBar(page).width! - 0.89) < 1e-9);
  await seconds(app, page, 78);
  assert.equal(secondsLeft(page), 11);
  assert.notEqual(message(page), 'Ten seconds left!');
  await seconds(app, page, 1);
  await page.waitFor((p) => secondsLeft(p) === 10 && message(p) === 'Ten seconds left!', 'the warning', TICK_WAIT_MS);
  assert.equal(timerBar(page).fill, 'warning');

  // Paused, the clock stands still and the board is covered; tapping the cover plays on.
  const tile = tiles(page)[0]!;
  assert.deepEqual(await page.press({ control: 'button', text: 'Pause' }), { ok: true });
  await page.waitFor((p) => summary(p) === 'Paused.', 'the pause', TICK_WAIT_MS);
  assert.deepEqual(overlay(page), ['Paused', 'Tap to keep playing']);
  assert.deepEqual(page.findAll({ control: 'button' }).map((b) => b.props['label']), ['Keep going', 'End round']);
  assert.equal(page.find({ control: 'form' }), undefined);
  const covered = await pointer(page, tile.id);
  assert.equal(!covered.ok && covered.error.code, 'action.invalidInput', 'a tile under the cover is not drawn, so it cannot be tapped');
  app.advance(30_000);
  assert.deepEqual(await pointer(page, 'overlay'), { ok: true });
  await page.waitFor((p) => summary(p).startsWith('Letters '), 'play to go on', TICK_WAIT_MS);
  assert.equal(secondsLeft(page), 10);
  assert.equal(message(page), 'Ten seconds left!');

  await seconds(app, page, 9);
  assert.equal(secondsLeft(page), 1);
  await seconds(app, page, 1);
  await page.waitFor((p) => summary(p) === 'Round over with 1 points.', 'the end of the round', TICK_WAIT_MS);
  assert.deepEqual(overlay(page), ['Time is up! 1 point', 'Tap to play again']);
  const said = scene(page).filter((x) => x.kind === 'text').map((x) => x.text);
  assert.deepEqual(said, ['Time is up! 1 point', `You found 1 of ${possible.length} words.`, 'Tap to play again']);
  assert.equal(page.get({ control: 'text', text: /,/ }).props['value'], possible.filter((w) => w !== three).map((w) => w.toUpperCase()).join(', '), 'the words missed');
  assert.equal(stat(page, 'Best on this device'), 1);
  assert.deepEqual(page.findAll({ control: 'button' }).map((b) => b.props['label']), ['Play again']);
  assert.ok(page.find({ control: 'slider' }) !== undefined);
  app.advance(5000);
  assert.equal(summary(page), 'Round over with 1 points.', 'the clock does not run between rounds');
  const records = await app.audit();
  assert.deepEqual(flowMoves(records), ['ready>playing on start', 'playing>paused on pause', 'paused>playing on resume', 'playing>roundOver on timeUp']);
  assert.deepEqual(emitted(records), ['wordFound', 'roundEnded']);
  const ticks = records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === 'tick' && r.data?.['phase'] === 'fire').reduce((n, r) => n + (r.count ?? 1), 0);
  assert.equal(ticks, 90, 'one tick a second while playing, none while paused or after');
  // The warning's condition includes the phase, so it holds again when play resumes at ten seconds.
  assert.equal(records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === 'tenSecondWarning' && r.data?.['phase'] === 'fire').length, 2);
});

test('ending a round early from play and from a pause; playing again deals another word, and the best score stays', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const page = app.page;
  await page.press({ control: 'button', text: 'Start' });
  await page.waitFor((p) => tiles(p).length === 6, 'the letters');
  const first = hiddenWord(page);
  await typeWord(page, wordsIn(first).find((w) => w.length === 4)!);
  assert.equal(stat(page, 'Score'), 2);

  // A control that is no longer drawn cannot be used, so the guards are never reached the wrong way.
  const pause = page.get({ control: 'button', text: 'Pause' });
  assert.deepEqual(await page.press({ control: 'button', text: 'Pause' }), { ok: true });
  await page.waitFor((p) => summary(p) === 'Paused.', 'the pause');
  const again = await within(page.headless.session!.event(pause.key, 'press', {}), 'a second press');
  assert.equal(!again.ok && again.error.code, 'action.forbidden');

  await page.press({ control: 'button', text: 'End round' });
  await page.waitFor((p) => summary(p) === 'Round over with 2 points.', 'the round to end');
  assert.equal(stat(page, 'Best on this device'), 2);

  await page.press({ control: 'button', text: 'Play again' });
  await page.waitFor((p) => summary(p).startsWith('Letters '), 'a new round');
  const second = hiddenWord(page);
  assert.notEqual(second, first, 'the last hidden word is not dealt again straight away');
  assert.deepEqual([stat(page, 'Score'), stat(page, 'Words found')], [0, 0]);
  assert.ok(page.shows('No words yet.'));
  assert.equal(secondsLeft(page), 90);
  await page.press({ control: 'button', text: 'End round' });
  await page.waitFor((p) => summary(p) === 'Round over with 0 points.', 'the second round to end');
  assert.equal(stat(page, 'Best on this device'), 2, 'a lower score does not replace the best');
  // Tapping the end screen plays again too.
  await tapToStart(page);
  assert.notEqual(hiddenWord(page), second);
  const records = await app.audit();
  assert.deepEqual(flowMoves(records), ['ready>playing on start', 'playing>paused on pause', 'paused>roundOver on giveUp', 'roundOver>playing on playAgain', 'playing>roundOver on giveUp', 'roundOver>playing on playAgain']);
  assert.equal(codeRuns(records).length, 3, 'the word list runs once a round');
});

test('the round length: set with the slider between rounds, used by the next round, and kept on the device with the best score', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const page = app.page;
  const refused = await page.input({ control: 'slider' }, 200);
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  const low = await page.input({ control: 'slider' }, 15);
  assert.equal(!low.ok && low.error.code, 'action.invalidInput');
  assert.deepEqual(await page.input({ control: 'slider' }, 30), { ok: true });
  await page.waitFor((p) => p.get({ control: 'slider' }).props['value'] === 30, 'the new length');
  await tapToStart(page);
  assert.equal(secondsLeft(page), 30);
  assert.equal(page.find({ control: 'slider' }), undefined, 'not while playing');
  await typeWord(page, wordsIn(hiddenWord(page)).find((w) => w.length === 3)!);
  await seconds(app, page, 30);
  await page.waitFor((p) => summary(p) === 'Round over with 1 points.', 'the short round to end');
  await tapToStart(page);
  const letters = lettersShown(page);
  const three = wordsIn(hiddenWord(page)).find((w) => w.length === 3)!;
  await typeWord(page, three);
  // A word typed but not tried is kept only for the session.
  await page.input({ control: 'textInput' }, 'half');
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === 'half', 'the typing');

  const later = await app.restart();
  assert.deepEqual(later.reviewed, [], 'the permission given before is kept');
  const p2 = later.page;
  assert.equal(lettersShown(p2), letters, 'the round goes on where it was');
  assert.deepEqual([stat(p2, 'Score'), stat(p2, 'Words found'), stat(p2, 'Best on this device')], [1, 1, 1]);
  assert.equal(secondsLeft(p2), 30);
  assert.equal(p2.get({ control: 'textInput' }).props['value'], null, 'the session’s typing is gone');
  await seconds(later, p2, 2);
  assert.equal(secondsLeft(p2), 28, 'two seconds after a restart are two ticks');
  await p2.press({ control: 'button', text: 'End round' });
  await p2.waitFor((p) => p.find({ control: 'slider' }) !== undefined, 'the slider between rounds');
  assert.equal(p2.get({ control: 'slider' }).props['value'], 30, 'the length is kept on the device');
  assert.equal(stat(p2, 'Best on this device'), 1);
});

test('the slider refuses a length between its steps', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const r = await app.page.input({ control: 'slider' }, 37);
  assert.equal(!r.ok && r.error.code, 'action.invalidInput');
});

test('the word list runs only under its grant, once per round, and each run is in the audit log', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  await tapToStart(app.page);
  const records = await app.audit();
  const grant = records.find((r) => r.kind === 'grant.issue' && r.data?.['request'] === 'wordList')!.data!['grant'] as Record<string, unknown>;
  assert.deepEqual([grant['kind'], grant['code'], grant['rate']], ['code', 'findWords', { count: 120, per: 'PT1H' }]);
  const runs = codeRuns(records);
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0]!.data?.['module'], runs[0]!.data?.['grant'], runs[0]!.outcome], ['findWords', grant['id'], 'ok']);
  assert.equal(runs[0]!.principal?.kind, 'person');
  // From the code run back to the tap that started the round.
  const chain = causes(records, runs[0]!);
  assert.deepEqual(chain.slice(0, 5), ['code:', 'action:wordsIn', 'action:dealRound', 'action:startGame', 'action:tapBoard'], chain.join(' < '));
  assert.match(chain.at(-1)!, /^handler:/, 'started by the tap on the board');
  assert.deepEqual(operations(records), [], 'the game calls no capability');
});

test('the word list turned off in App info: the next round counts only the hidden word, and turned on again the list runs', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const page = app.page;
  assert.deepEqual(await page.setPermission('wordList', false), { ok: true });
  assert.deepEqual((await page.permissions()).map((p) => [p.key, p.status]), [['wordList', 'declined']]);
  await tapToStart(page);
  assert.equal(tally(page), '0 of 1 words', 'without the list, the hidden word alone');
  assert.deepEqual(codeRuns(await app.audit()).map((r) => r.error?.code ?? r.outcome), ['grant.denied']);
  assert.deepEqual(await page.setPermission('wordList', true), { ok: true });
  await page.press({ control: 'button', text: 'End round' });
  await page.press({ control: 'button', text: 'Play again' });
  await page.waitFor((p) => summary(p).startsWith('Letters ') && tally(p) !== '0 of 1 words', 'a full round');
  assert.equal(tally(page), `0 of ${wordsIn(hiddenWord(page)).length} words`);
});

test('the word list held to one run an hour: the next round counts only the hidden word', async (t) => {
  const app = await start(t, { definition: withRate(t), clock: START });
  const page = app.page;
  await tapToStart(page);
  assert.equal(tally(page), `0 of ${wordsIn(hiddenWord(page)).length} words`);
  await page.press({ control: 'button', text: 'End round' });
  await page.press({ control: 'button', text: 'Play again' });
  await page.waitFor((p) => summary(p).startsWith('Letters '), 'the second round');
  const hidden = hiddenWord(page);
  assert.equal(tally(page), '0 of 1 words');
  const three = wordsIn(hidden).find((w) => w.length === 3)!;
  assert.equal(await typeWord(page, three), `${three.toUpperCase()} is not in my word list. Try another!`);
  assert.equal(await typeWord(page, hidden), `${hidden.toUpperCase()}! You found the hidden word!`);
  assert.equal(stat(page, 'Score'), 12);
  const runs = codeRuns(await app.audit());
  assert.deepEqual(runs.map((r) => r.error?.code ?? r.outcome), ['ok', 'grant.rateLimited']);
  // An hour later the list runs again.
  await page.press({ control: 'button', text: 'End round' });
  app.advance('PT1H');
  await page.press({ control: 'button', text: 'Play again' });
  await page.waitFor((p) => summary(p).startsWith('Letters ') && tally(p) !== '0 of 1 words', 'a full round');
  assert.equal(tally(page), `0 of ${wordsIn(hiddenWord(page)).length} words`);
});

test('a word list module that runs too long, throws, uses too much memory or returns the wrong thing: the round starts with the hidden word alone', async (t) => {
  const cases: [string, string, string, RegExp][] = [
    ['too long', 'export default function () { for (;;) {} }', 'code.limit', /time limit/],
    ['throws', "export default function () { throw new Error('the list is missing'); }", 'code.failed', /the list is missing/],
    ['too much memory', "export default function () { return ['x'.repeat(16 * 1024 * 1024)]; }", 'code.limit', /8 MB/],
    ['wrong output', 'export default function () { return 42; }', 'code.failed', /./],
  ];
  // Each case is its own app, so they run side by side; the press itself has a time limit, so a module that hangs fails the test.
  await Promise.all(
    cases.map(async ([what, source, code, detail]) => {
      const app = await start(t, { definition: withModule(t, source), clock: START, sample: false });
      const page = app.page;
      assert.deepEqual(await page.press({ control: 'button', text: 'Start' }), { ok: true }, what);
      await page.waitFor((p) => summary(p).startsWith('Letters '), `the round with a module that ${what}`);
      assert.equal(tally(page), '0 of 1 words', what);
      const run = codeRuns(await app.audit())[0]!;
      assert.equal(run.error?.code, code, what);
      assert.match(String(run.error?.message), detail, what);
      if (what === 'too long') {
        const hidden = hiddenWord(page);
        assert.equal(await typeWord(page, hidden), `${hidden.toUpperCase()}! You found the hidden word!`);
        assert.equal(stat(page, 'Score'), 12);
      }
      await app.close();
    }),
  );
});

test('nobody looking: with the page closed the clock stops, and on return it takes the one tick that fell due', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  await tapToStart(app.page);
  app.page.close();
  await app.waitForLog(/^a page disconnected for You \(0 open\)$/);
  app.advance(30_000);
  const back = await app.pageOf(app.running.people[0]!.id);
  // Thirty seconds passed with nobody looking. A schedule that fell due while the app was not open fires once when it is open again, not once a second missed.
  await back.waitFor((p) => secondsLeft(p) === 89, 'the one tick taken on return');
  app.advance(1000);
  await back.waitFor((p) => secondsLeft(p) === 88, 'the next tick, a second after the return');
});

test('the voice surface: described, but not served by this host', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  assert.deepEqual(app.running.people.map((p) => Object.keys(p.urls)), [['browser']], 'a page address and nothing for voice');
  assert.equal(app.running.agent, undefined);
  const explanation = JSON.stringify(await app.page.info('explanation'));
  assert.ok(explanation.includes('It can be used by voice.'));
  // Every intent names an action a person may run, so the same moves exist on the page or the canvas.
  for (const [name, intent] of Object.entries(DEFINITION.surfaces.voice.intents)) {
    assert.ok(DEFINITION.actions[intent.action] !== undefined && DEFINITION.actions[intent.action]!.internal !== true, name);
  }
});

test('the resolution report says the voice surface is not served', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START, developer: true });
  const report = await app.page.info<{ items: { kind: string; name: string; status: string }[] }>('report');
  assert.equal(report.items.find((i) => i.kind === 'surface' && i.name === 'voice')?.status, 'missing');
});

test('the best score and the round length are kept per device: the same person on another device starts from their own', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START, people: [{ id: 'kai', name: 'Kai', devices: ['tablet', 'phone'] }] });
  const tablet = app.page;
  assert.deepEqual(await tablet.input({ control: 'slider' }, 30), { ok: true });
  await tapToStart(tablet);
  await typeWord(tablet, wordsIn(hiddenWord(tablet)).find((w) => w.length === 3)!);
  await tablet.press({ control: 'button', text: 'End round' });
  await tablet.waitFor((p) => stat(p, 'Best on this device') === 1, 'the best score on the tablet');
  const phone = await app.pageOf('kai', 'phone', { shown: 1 });
  await phone.waitFor((p) => summary(p) === 'Round over with 1 points.', 'the round, which is shared');
  assert.equal(stat(phone, 'Best on this device'), 0, 'the phone keeps its own best');
  assert.equal(phone.get({ control: 'slider' }).props['value'], 90, 'and its own round length');
});

test('Shuffle moves the tiles and keeps the letters, by the drawn button and by Space', async (t) => {
  const app = await start(t, { example: 'word-game', clock: START });
  const page = app.page;
  await tapToStart(page);
  const hidden = hiddenWord(page);
  const order = (): string => tiles(page).map((x) => x.id).join(',');
  for (const shuffle of [() => pointer(page, 'shuffle'), () => key(page, 'Space')]) {
    const before = order();
    for (let i = 0; i < 6 && order() === before; i++) {
      assert.deepEqual(await shuffle(), { ok: true });
      await page.waitFor(() => order() !== before, 'the tiles to move', 500).catch(() => {});
    }
    assert.notEqual(order(), before, 'six shuffles in a row left every tile where it was');
    assert.equal(sorted(lettersShown(page)), sorted(hidden));
  }
});
