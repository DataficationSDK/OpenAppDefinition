/**
 * Five in a row, driven end to end through the reference host: whole games
 * against the computer played with pointer events on the board, by touch with
 * a press that moves before it ends, and by the keys alone; the computer's
 * move from its code module, a moment after the person's, on a manual clock;
 * a taken crossing, taking a move back, the computer moving first, the tally
 * kept across a restart, what the board says in words, and the computer's
 * stand-in move when its module cannot run.
 *
 * The computer's player is a pure function, so a game played the same way
 * always goes the same way: the games below are fixed lists of moves.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { causes, exampleDefinition, start, tempFolder } from './drive.ts';
import type { AuditRecord, Driven, Page } from './drive.ts';

const START = '2026-11-20T18:00:00Z';
const DEFINITION = JSON.parse(readFileSync(exampleDefinition('five-in-a-row'), 'utf8')) as {
  code: { chooseMove: { source: string } };
  surfaces: { visual: { views: { play: { body: { children: { props: Record<string, unknown> }[] } } } } };
};
const LETTERS = 'ABCDEFGHIJK';
const N = 11;

/** A game the person wins with a diagonal from C3 to G7, against every answer of the computer. */
const WON = ['F6', 'E7', 'D8', 'D6', 'F8', 'C5', 'E8', 'G7', 'E5', 'D4', 'C3'];
/** A game the person loses: they block the wrong end, and the computer closes a diagonal from C4 to G8. */
const LOST = ['F6', 'G7', 'G6', 'G5', 'H9', 'G4'];

interface Shape {
  kind: string;
  id?: string;
  symbol?: string;
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  scale?: number;
  opacity?: number;
  width?: number;
  height?: number;
  size?: number;
  text?: string;
  stroke?: string;
  shapes?: Shape[];
}

interface Crossing {
  col: number;
  row: number;
}

const crossing = (name: string): Crossing => ({ col: LETTERS.indexOf(name[0]!), row: N - Number(name.slice(1)) });
const nameOf = (c: Crossing): string => `${LETTERS[c.col]}${N - c.row}`;

// Reading the board

function board(page: Page): { x: number; y: number; scale: number; shapes: Shape[] } {
  const scene = page.get('board').props['scene'] as unknown as Shape[];
  assert.equal(scene.length, 1, 'the board is one group, scaled to the distance between two crossings');
  const g = scene[0]!;
  return { x: g.x!, y: g.y!, scale: g.scale!, shapes: g.shapes! };
}

/** The stones placed, by crossing name: black for the person's, white for the computer's. */
function stones(page: Page): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of board(page).shapes) {
    if (s.kind === 'use' && s.id !== undefined && Number.isInteger(s.x) && Number.isInteger(s.y) && s.opacity === undefined && s.y! <= N - 1) {
      out.set(nameOf({ col: s.x!, row: s.y! }), s.symbol!);
    }
  }
  return out;
}

/** The stone waiting to be played, with where it stands now. */
function waiting(page: Page): Shape | undefined {
  const placed = stones(page).size;
  return board(page).shapes.find((s) => s.kind === 'use' && s.id === `stone${placed}`);
}

const summary = (page: Page): string => String(page.get('board').props['summary']);
/** A line of words drawn above the board, by its id: the status or the tally. */
function drawn(page: Page, id: string): string {
  const found = board(page).shapes.filter((s) => s.kind === 'text' && s.id === id);
  assert.equal(found.length, 1, `one ${id} line above the board`);
  return found[0]!.text!;
}
const status = (page: Page): string => drawn(page, 'status');
const tally = (page: Page): string => drawn(page, 'tally');

// Acting on the board

/** Where a crossing is, as the canvas reports a pointer: fractions of its width and height. */
function at(page: Page, c: Crossing): { x: number; y: number } {
  const b = board(page);
  const aspect = Number(page.get('board').props['aspect']);
  return { x: b.x + c.col * b.scale, y: b.y + (c.row * b.scale) * aspect };
}

async function pointer(page: Page, phase: 'down' | 'move' | 'up' | 'cancel', c: Crossing): Promise<void> {
  assert.deepEqual(await page.event('board', 'pointer', { phase, ...at(page, c), target: null }), { ok: true });
}

async function key(page: Page, k: string): Promise<void> {
  assert.deepEqual(await page.event('board', 'key', { key: k, phase: 'down', repeat: false }), { ok: true });
  assert.deepEqual(await page.event('board', 'key', { key: k, phase: 'up', repeat: false }), { ok: true });
}

/** Presses a crossing and lets go, as a click or a tap does, and waits for the stone. */
async function tap(page: Page, name: string): Promise<void> {
  const before = stones(page).size;
  await pointer(page, 'down', crossing(name));
  await pointer(page, 'up', crossing(name));
  await page.waitFor((p) => stones(p).get(name) === 'black' && stones(p).size === before + 1, `black at ${name}`);
}

/** Plays a list of moves, each answered by the computer, and returns the computer's answers. */
async function play(app: Driven, page: Page, moves: string[]): Promise<string[]> {
  const answers: string[] = [];
  for (const m of moves) {
    await tap(page, m);
    if (page.get('board').props['summary'] !== undefined && /you win/.test(summary(page))) break;
    assert.equal(status(page), 'The computer is thinking.');
    const whites = new Set([...stones(page).entries()].filter(([, s]) => s === 'white').map(([n]) => n));
    const before = stones(page).size;
    for (let i = 0; i < 10 && stones(page).size === before; i++) {
      app.advance(200);
      await new Promise((r) => setTimeout(r, 30));
    }
    await page.waitFor((p) => stones(p).size === before + 1, `the computer's answer to ${m}`);
    const answer = [...stones(page).entries()].find(([n, s]) => s === 'white' && !whites.has(n))![0];
    answers.push(answer);
    if (/the computer wins/.test(summary(page))) break;
  }
  return answers;
}

function codeRuns(records: AuditRecord[]): AuditRecord[] {
  return records.filter((r) => r.kind === 'code');
}

/** The game with another source for the computer's player, in a folder of its own. */
function withModule(t: Parameters<typeof start>[0], source: string): string {
  const def = structuredClone(DEFINITION);
  def.code.chooseMove.source = source;
  const path = join(tempFolder(t, 'oad-five-'), 'five-in-a-row.oad.json');
  writeFileSync(path, JSON.stringify(def));
  return path;
}

test('opens on an empty board with the person to move, asking nothing', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  // The computer's player runs in the sandbox: its permission is given without asking.
  assert.deepEqual(app.reviewed, []);
  assert.deepEqual((await page.permissions()).map((p) => [p.key, p.status, p.required]), [['computerPlayer', 'held', true]]);
  assert.deepEqual(page.titles(), ['Five in a row']);
  assert.equal(status(page), 'Place a stone anywhere.');
  assert.equal(tally(page), 'Won 0, lost 0, drawn 0');
  assert.equal(summary(page), 'A new game. You play black and move first. Press a crossing, or use the arrow keys and Enter.');
  assert.equal(page.get('board').props['label'], 'Board of 11 by 11 crossings');
  assert.equal(stones(page).size, 0);
  const next = waiting(page)!;
  assert.deepEqual([next.symbol, next.x, next.y! > N - 1], ['black', 0, true], 'your first stone waits beside the board, under the board on your side');
  assert.deepEqual(page.findAll({ control: 'button' }).map((b) => [b.props['label'], b.disabled === true]), [['New game', false], ['Take back', true]]);
  assert.equal(page.get({ control: 'toggle' }).props['value'], false);
  const labels = board(page).shapes.filter((s) => s.kind === 'text').map((s) => s.text);
  assert.deepEqual(labels.slice(0, N).join(''), LETTERS, 'the columns are lettered');
  assert.deepEqual(labels.slice(N, 2 * N), Array.from({ length: N }, (_, i) => String(N - i)), 'the rows are numbered, 1 at the bottom');
});

test('the board is the card: its buttons in the head, the switch under it, and the same margin round the board on every side', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  const canvas = page.get('board');
  // The canvas is the view's whole body, so the host fits it to the window with its head and the line under it.
  const names = (slot: string): string[] => (canvas.slots[slot] ?? []).flatMap((inst) => inst.nodes).flatMap((n) => [n, ...n.children]).filter((n) => /:(button|toggle)$/.test(String(n.control))).map((n) => String(n.props['label']));
  assert.deepEqual(names('actions'), ['New game', 'Take back'], 'New game and Take back are in the head of the card');
  assert.deepEqual(names('tools'), ['Computer moves first'], 'the switch is a setting under the board');
  const b = board(page);
  const edge = b.shapes.find((s) => s.kind === 'rect')!;
  const margins = [-edge.x!, edge.x! + edge.width! - (N - 1), -edge.y!, edge.y! + edge.height! - (N - 1)];
  assert.ok(margins.every((m) => Math.abs(m - margins[0]!) < 1e-9), `the same margin on all four sides: ${margins.join(', ')}`);
  assert.ok(margins[0]! - 0.46 >= 0.7, 'an edge stone keeps most of a cell clear of the board\'s edge');
  // Everything drawn lies inside the canvas: the group's x and scale are fractions of the width.
  const aspect = Number(canvas.props['aspect']);
  const xs = b.shapes.flatMap((s) => (s.kind === 'rect' ? [s.x!, s.x! + s.width!] : s.kind === 'use' ? [s.x! - 0.46, s.x! + 0.46] : []));
  assert.ok(b.x + Math.min(...xs) * b.scale >= 0 && b.x + Math.max(...xs) * b.scale <= 1, 'the board and the stones stay inside the sides of the canvas');
  const lowest = Math.max(...b.shapes.filter((s) => s.kind === 'use').map((s) => s.y! + 0.46));
  assert.ok(lowest > edge.y! + edge.height! && b.y + lowest * b.scale * aspect <= 1, 'the stones waiting under the board stay on the canvas');
  const top = Math.min(...b.shapes.filter((s) => s.kind === 'text').map((s) => s.y! - s.size! / 2));
  assert.ok(b.y + top * b.scale * aspect >= 0, 'the words above the board stay on the canvas');
  // At a phone's width of about 356 pixels for the canvas, the letters and numbers are drawn 12 pixels or more.
  const label = b.shapes.find((s) => s.kind === 'text' && s.text === 'A')!;
  assert.ok(label.size! * b.scale * 356 >= 12, `labels of ${(label.size! * b.scale * 356).toFixed(1)} pixels`);
});

test('a whole game won by pointer: the computer answers a moment later, the five are marked and the win is counted', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  await tap(page, 'F6');
  assert.equal(summary(page), 'Black at F6. The computer is thinking.');
  assert.equal(waiting(page)?.symbol, 'white', 'the computer\'s stone waits beside the board');
  app.advance(200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(stones(page).size, 1, 'the computer does not answer at once');
  for (let i = 0; i < 3; i++) app.advance(200);
  await page.waitFor((p) => stones(p).size === 2, 'the first answer');
  assert.equal(stones(page).get('F7'), 'white');
  assert.equal(summary(page), 'White at F7. Your turn.');
  assert.equal(status(page), 'Your turn.');

  const rest = await play(app, page, WON.slice(1));
  assert.deepEqual(rest, ['G5', 'C9', 'G6', 'G9', 'B4', 'G8', 'C8', 'E6', 'H8']);
  assert.equal(summary(page), 'Black at C3. Five in a row from C3 to G7: you win. Won 1, lost 0, drawn 0.');
  assert.equal(status(page), 'You win!');
  assert.equal(tally(page), 'Won 1, lost 0, drawn 0');
  const line = board(page).shapes.find((s) => s.kind === 'line' && s.stroke === 'category8')!;
  assert.deepEqual([nameOf({ col: line.x!, row: line.y! }), nameOf({ col: line.x2!, row: line.y2! })], ['C3', 'G7'], 'a line runs through the five');
  assert.equal(waiting(page), undefined, 'no stone waits once the game is over');
  assert.equal(page.get({ control: 'button', text: 'New game' }).props['emphasis'], 'high');
  assert.equal(page.get({ control: 'button', text: 'Take back' }).disabled, true);

  // The board takes no more stones, and says why.
  await pointer(page, 'down', crossing('A1'));
  await pointer(page, 'up', crossing('A1'));
  await page.waitFor((p) => summary(p) === 'The game is over. Press New game to play again.', 'the board to say the game is over');
  assert.equal(stones(page).has('A1'), false);
  for (let i = 0; i < 10; i++) app.advance(200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(stones(page).size, WON.length + rest.length + 1, 'the computer does not play after the end');

  // Each computer move ran the module once, under its grant, started by the timer of the rule that gives the computer its turn.
  const records = await app.audit();
  const runs = codeRuns(records);
  assert.equal(runs.length, rest.length + 1);
  assert.ok(runs.every((r) => r.data?.['module'] === 'chooseMove' && r.outcome === 'ok'));
  const chain = causes(records, runs.at(-1)!);
  assert.deepEqual(chain, ['code:', 'action:computerPlays', 'rule:computerTurn', 'timer:computerTurn'], chain.join(' < '));
});

test('a whole game lost, then a new game; the tally is kept when the app is opened again', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  const answers = await play(app, page, LOST);
  assert.deepEqual(answers, ['F7', 'E5', 'E6', 'G8', 'D5', 'C4']);
  assert.equal(summary(page), 'White at C4. Five in a row from C4 to G8: the computer wins. Won 0, lost 1, drawn 0.');
  assert.equal(status(page), 'The computer wins.');
  assert.equal(tally(page), 'Won 0, lost 1, drawn 0');

  assert.deepEqual(await page.press({ control: 'button', text: 'New game' }), { ok: true });
  await page.waitFor((p) => stones(p).size === 0, 'an empty board');
  assert.equal(summary(page), 'A new game. You play black and move first. Press a crossing, or use the arrow keys and Enter.');
  await tap(page, 'E5');

  const again = await app.restart();
  const later = again.page;
  assert.equal(tally(later), 'Won 0, lost 1, drawn 0', 'the tally is kept between visits');
  assert.deepEqual([...stones(later).keys()], ['E5'], 'so is the game being played');
});

test('by touch, a press that moves shows the stone where it will go, and the stone goes where the press ends', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  await pointer(page, 'down', crossing('D4'));
  await page.waitFor((p) => waiting(p)?.x === 3 && waiting(p)?.y === 7, 'the stone to stand at D4');
  assert.equal(waiting(page)!.opacity, 0.6, 'lighter, as not yet placed');
  await pointer(page, 'move', crossing('E5'));
  await page.waitFor((p) => waiting(p)?.x === 4 && waiting(p)?.y === 6, 'the stone to follow to E5');
  assert.equal(stones(page).size, 0, 'nothing is placed while the press lasts');
  await pointer(page, 'up', crossing('E5'));
  await page.waitFor((p) => stones(p).get('E5') === 'black', 'black at E5');

  // A press that the system takes away places nothing.
  for (let i = 0; i < 3; i++) app.advance(200);
  await page.waitFor((p) => stones(p).size === 2, 'the answer');
  await pointer(page, 'down', crossing('B2'));
  await pointer(page, 'cancel', crossing('B2'));
  await page.waitFor((p) => waiting(p)?.y! > N - 1, 'the stone to go back beside the board');
  assert.equal(stones(page).has('B2'), false);

  // A press outside the crossings, below the letters, places nothing either.
  await page.event('board', 'pointer', { phase: 'down', x: 0.5, y: 0.97, target: null });
  await page.event('board', 'pointer', { phase: 'up', x: 0.5, y: 0.97, target: null });
  assert.equal(stones(page).size, 2);
});

test('a taken crossing takes nothing and says so once, quietly', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  await tap(page, 'F6');
  for (let i = 0; i < 3; i++) app.advance(200);
  await page.waitFor((p) => stones(p).size === 2, 'the answer');
  for (const name of ['F6', 'F7']) {
    await pointer(page, 'down', crossing(name));
    await pointer(page, 'up', crossing(name));
    await page.waitFor((p) => summary(p) === `${name} is taken. Your turn.`, `the board to say ${name} is taken`);
    assert.equal(status(page), `${name} is taken.`, 'the line above the board says it in fewer words');
    assert.equal(stones(page).size, 2);
  }
  await tap(page, 'G7');
  assert.equal(status(page), 'The computer is thinking.', 'the words go with the next move');
});

test('by the keys alone: the arrows move a marker that says what is under it, and Enter or Space places the stone', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  assert.deepEqual(page.get('board').props['keys'], ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Space']);
  const marker = (p: Page): Shape | undefined => board(p).shapes.find((s) => s.id === 'cursor');
  assert.equal(marker(page), undefined, 'no marker until a key is pressed');
  await key(page, 'ArrowRight');
  await page.waitFor((p) => marker(p) !== undefined, 'the marker');
  assert.equal(summary(page), 'F6, empty.', 'the first key shows the marker in the middle without moving it');
  await key(page, 'ArrowRight');
  await page.waitFor((p) => summary(p) === 'G6, empty.', 'the marker to move right');
  await key(page, 'ArrowUp');
  await page.waitFor((p) => summary(p) === 'G7, empty.', 'the marker to move up');
  await key(page, 'Enter');
  await page.waitFor((p) => stones(p).get('G7') === 'black', 'black at G7');
  for (let i = 0; i < 3; i++) app.advance(200);
  await page.waitFor((p) => stones(p).size === 2, 'the answer');
  assert.equal(stones(page).get('F6'), 'white');
  assert.equal(summary(page), 'White at F6. Your turn.');

  // Over a stone, the marker says whose it is; a key on it says it is taken.
  await key(page, 'ArrowDown');
  await page.waitFor((p) => summary(p) === 'G6, empty.', 'the marker to move down');
  await key(page, 'ArrowLeft');
  await page.waitFor((p) => summary(p) === 'F6, a white stone of the computer.', 'the marker on the white stone');
  await key(page, 'ArrowUp');
  await key(page, 'ArrowRight');
  await page.waitFor((p) => summary(p) === 'G7, your black stone.', 'the marker on the black stone');
  await key(page, 'Space');
  await page.waitFor((p) => summary(p) === 'G7 is taken. Your turn.', 'the board to say G7 is taken');

  // The marker stops at the edge of the board.
  for (let i = 0; i < 8; i++) await key(page, 'ArrowLeft');
  await page.waitFor((p) => summary(p) === 'A7, empty.', 'the marker at the left edge');
  await key(page, 'Space');
  await page.waitFor((p) => stones(p).get('A7') === 'black', 'black at A7');

  // A press on the board hides the marker until the next key.
  for (let i = 0; i < 3; i++) app.advance(200);
  await page.waitFor((p) => stones(p).size === 4, 'the answer');
  await pointer(page, 'down', crossing('B2'));
  await pointer(page, 'cancel', crossing('B2'));
  await page.waitFor((p) => marker(p) === undefined, 'the marker to go');
});

test('Take back removes your last move and the answer to it, and the stone goes back beside the board', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  await play(app, page, ['F6', 'G7']);
  assert.equal(stones(page).size, 4);
  assert.deepEqual(await page.press({ control: 'button', text: 'Take back' }), { ok: true });
  await page.waitFor((p) => stones(p).size === 2, 'two stones fewer');
  assert.deepEqual([...stones(page).entries()], [['F6', 'black'], ['F7', 'white']]);
  assert.equal(summary(page), 'Taken back. Last stone: White at F7. Your turn.');
  assert.deepEqual([waiting(page)!.id, waiting(page)!.x, waiting(page)!.y! > N - 1], ['stone2', 0, true], 'the stone taken back is the one that waits, beside the board');
  assert.deepEqual(await page.press({ control: 'button', text: 'Take back' }), { ok: true });
  await page.waitFor((p) => stones(p).size === 0, 'an empty board');
  assert.equal(summary(page), 'Taken back. The board is empty. Your turn.');
  assert.equal(page.get({ control: 'button', text: 'Take back' }).disabled, true);

  // While the computer thinks, Take back removes only your move.
  await tap(page, 'D4');
  assert.deepEqual(await page.press({ control: 'button', text: 'Take back' }), { ok: true });
  await page.waitFor((p) => stones(p).size === 0, 'D4 taken back');
  for (let i = 0; i < 5; i++) app.advance(200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(stones(page).size, 0, 'and the computer does not play into the empty board');
});

test('the computer moves first when that is chosen, in the middle of the board, and a change before your first move starts again', async (t) => {
  const app = await start(t, { example: 'five-in-a-row', clock: START });
  const page = app.page;
  assert.deepEqual(await page.input({ control: 'toggle' }, true), { ok: true });
  await page.waitFor((p) => summary(p) === 'A new game. The computer plays white and moves first.', 'the computer to move first');
  assert.equal(status(page), 'The computer is thinking.');
  for (let i = 0; i < 3; i++) app.advance(200);
  await page.waitFor((p) => stones(p).get('F6') === 'white', 'white in the middle');
  assert.equal(summary(page), 'White at F6. Your turn.');

  // Back to you first, before you have played: the board starts again.
  assert.deepEqual(await page.input({ control: 'toggle' }, false), { ok: true });
  await page.waitFor((p) => stones(p).size === 0, 'an empty board');
  assert.equal(status(page), 'Place a stone anywhere.');

  // Once you have played, the choice waits for the next game.
  await tap(page, 'E5');
  assert.deepEqual(await page.input({ control: 'toggle' }, true), { ok: true });
  await page.waitFor((p) => p.get({ control: 'toggle' }).props['value'] === true, 'the switch');
  assert.ok(stones(page).has('E5'), 'the game goes on');
  assert.deepEqual(await page.press({ control: 'button', text: 'New game' }), { ok: true });
  await page.waitFor((p) => stones(p).size === 0 && status(p) === 'The computer is thinking.', 'a new game, the computer first');
});

test('a full board is a draw: it is counted, and the whole board is still drawn', async (t) => {
  // A board with no five in any line: stripes two crossings wide, shifted by two on each row. A1 is left free.
  const full: { col: number; row: number; side: string }[] = [];
  for (let row = 0; row < N; row++) for (let col = 0; col < N; col++) if (!(col === 0 && row === N - 1)) full.push({ col, row, side: (col + 2 * row) % 4 < 2 ? 'you' : 'computer' });
  const def = structuredClone(DEFINITION) as unknown as { state: { moves: { initial: unknown } } };
  def.state.moves.initial = full;
  const path = join(tempFolder(t, 'oad-five-'), 'five-in-a-row.oad.json');
  writeFileSync(path, JSON.stringify(def));
  const app = await start(t, { definition: path, clock: START, sample: false });
  const page = app.page;
  assert.equal(status(page), 'Your turn.');
  assert.equal(stones(page).size, N * N - 1, 'every stone is drawn');
  await tap(page, 'A1');
  assert.equal(summary(page), 'Black at A1. The board is full: a draw. Won 0, lost 0, drawn 1.');
  assert.equal(status(page), 'A draw.');
  assert.equal(tally(page), 'Won 0, lost 0, drawn 1');
  assert.equal(waiting(page), undefined);
});

test('when its player cannot run, the computer still plays a legal move next to the last stone', async (t) => {
  for (const source of [
    'export default function () { throw new Error("broken"); }',
    'export default function () { for (;;) {} }',
    'export default function () { return { col: 5, row: 5 }; }',
    'export default function () { return { col: 40, row: -1 }; }',
  ]) {
    const app = await start(t, { definition: withModule(t, source), clock: START, sample: false });
    const page = app.page;
    await tap(page, 'F6');
    for (let i = 0; i < 5 && stones(page).size === 1; i++) {
      app.advance(200);
      await page.waitFor((p) => stones(p).size === 2, 'the stand-in move', 3000).catch(() => {});
    }
    await page.waitFor((p) => stones(p).size === 2, `an answer with ${source}`);
    const white = [...stones(page).entries()].find(([, s]) => s === 'white')![0];
    const c = crossing(white);
    assert.ok(Math.abs(c.col - 5) + Math.abs(c.row - 5) === 1, `${white} is next to F6 (${source})`);
    await app.close();
  }
});

test('the computer\'s player is a pure function: the same board gets the same move, well inside its time, on a board of 15', async () => {
  const url = `data:text/javascript;base64,${Buffer.from(DEFINITION.code.chooseMove.source).toString('base64')}`;
  const choose = (await import(url)).default as (input: { size: number; stones: { col: number; row: number; side: string }[] }) => Crossing;
  // It takes a five of its own, blocks a four of yours, and blocks an open three of yours.
  const own = [0, 1, 2, 3].map((i) => ({ col: 2 + i, row: 8, side: 'computer' }));
  assert.deepEqual(choose({ size: N, stones: [...own, { col: 1, row: 8, side: 'you' }, { col: 5, row: 2, side: 'you' }, { col: 6, row: 2, side: 'you' }, { col: 7, row: 2, side: 'you' }, { col: 8, row: 2, side: 'you' }] }), { col: 6, row: 8 });
  const four = [3, 4, 5, 6].map((i) => ({ col: i, row: 4, side: 'you' }));
  assert.deepEqual(choose({ size: N, stones: [...four, { col: 2, row: 4, side: 'computer' }, { col: 0, row: 0, side: 'computer' }, { col: 10, row: 10, side: 'computer' }] }), { col: 7, row: 4 });
  const three = [4, 5, 6].map((i) => ({ col: 5, row: i, side: 'you' }));
  const block = choose({ size: N, stones: [...three, { col: 0, row: 0, side: 'computer' }, { col: 10, row: 0, side: 'computer' }] });
  assert.ok(block.col === 5 && (block.row === 3 || block.row === 7), `an end of the open three, not ${JSON.stringify(block)}`);

  // A crowded board of 15: every answer is legal, the same each time, and quick.
  const stones: { col: number; row: number; side: string }[] = [];
  let slowest = 0;
  for (let i = 0; i < 120; i++) {
    const side = i % 2 === 0 ? 'computer' : 'you';
    const t0 = performance.now();
    const m = choose({ size: 15, stones: side === 'computer' ? stones : stones.map((s) => ({ ...s, side: s.side === 'you' ? 'computer' : 'you' })) });
    slowest = Math.max(slowest, performance.now() - t0);
    assert.deepEqual(choose({ size: 15, stones: side === 'computer' ? stones : stones.map((s) => ({ ...s, side: s.side === 'you' ? 'computer' : 'you' })) }), m);
    assert.ok(m.col >= 0 && m.col < 15 && m.row >= 0 && m.row < 15 && !stones.some((s) => s.col === m.col && s.row === m.row), `a free crossing at move ${i}`);
    stones.push({ ...m, side });
  }
  assert.ok(slowest < 50, `the slowest answer took ${slowest.toFixed(1)} ms`);
});
