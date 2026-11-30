/**
 * Stackfall, driven end to end through the reference host: it opens on its
 * start card asking for nothing; pieces are slid, turned and dropped with the
 * canvas's keys and with the buttons under the card's title; the clock drops
 * the piece a row a step and stands still while paused; full rows clear and
 * score; a star in a cleared row clears its column above it; whole games are
 * played to their end, one with a new best and one without, and the best is
 * kept across a restart.
 *
 * Pieces come at random. The tests read the well, the falling piece and the
 * next piece from the scene and the summary the page is given, so no test
 * depends on the draw. Where a test needs a known well, it runs a copy of the
 * definition whose start lays out a stack and a first piece.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '@openappdefinition/core';
import { loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { exampleDefinition, start, tempFolder } from './drive.ts';
import type { Page } from './drive.ts';

const START = '2026-11-13T12:00:00Z';
const W = 9;
const H = 17;

interface Definition {
  state: Record<string, { derive?: string; initial?: unknown }>;
  actions: { start: { steps: { let?: string; set?: string; to?: unknown }[] } };
  rules: { fall: { when: { every: string } } };
  surfaces: { visual: { views: { home: { body: { props: { symbols: Record<string, { fill?: unknown }[]> } } } } } };
}

const DEFINITION = JSON.parse(readFileSync(exampleDefinition('stackfall'), 'utf8')) as Definition;

/** A list written in the definition's expressions, such as `[{x: 0, y: 1}]` or `['star']`, read as JSON. */
function literal<T>(expression: string): T {
  return JSON.parse(expression.replace(/'/g, '"').replace(/([{,]\s*)([a-z]+):/g, '$1"$2":')) as T;
}

const SHAPES = literal<{ x: number; y: number }[][]>(DEFINITION.state['shapes']!.derive!);
const BOX = literal<number[]>(DEFINITION.state['boxSize']!.derive!);
const NAMES = literal<string[]>(DEFINITION.state['names']!.derive!);
const COLORS = literal<string[]>(DEFINITION.state['colors']!.derive!);
const STAR = NAMES.indexOf('star');
const POLE = NAMES.indexOf('pole');

// Reading the canvas

interface Shape {
  kind: string;
  id?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  rotation?: number;
  symbol?: string;
  color?: string;
  opacity?: number;
  fill?: unknown;
  text?: string;
  shapes?: Shape[];
}

function scene(page: Page): Shape[] {
  return page.get('well').props['scene'] as unknown as Shape[];
}

function summary(page: Page): string {
  return String(page.get('well').props['summary']);
}

function inWell(page: Page): Shape[] {
  return scene(page).find((s) => s.kind === 'group' && s.id === 'board')!.shapes!;
}

/** The settled blocks, cell by cell from the top left: `star`, a color name, or null for an empty cell. */
function well(page: Page): (string | null)[] {
  const cells: (string | null)[] = new Array<string | null>(W * H).fill(null);
  for (const s of inWell(page)) if (s.kind === 'use' && s.id?.startsWith('b') === true) cells[(s.y - 0.5) * W + (s.x - 0.5)] = s.symbol === 'star' ? 'star' : s.color!;
  return cells;
}

function settled(page: Page): number {
  return well(page).filter((c) => c !== null).length;
}

interface Falling {
  id: string;
  kind: number;
  rot: number;
  x: number;
  y: number;
}

/** The falling piece as the scene draws it: its group's place gives the row, its turn the box's column and the quarter turns. */
function falling(page: Page): Falling | null {
  const group = inWell(page).find((s) => s.id?.startsWith('fall') === true);
  if (group === undefined) return null;
  const turn = group.shapes![0]!;
  const kind = COLORS.indexOf(String(turn.shapes![0]!.color));
  return { id: group.id!, kind, rot: ((Math.round(turn.rotation! / 90) % 4) + 4) % 4, x: turn.x - BOX[kind]! / 2, y: group.y };
}

/** The cells a piece covers, turned as the game turns it in its box. */
function cellsOf(kind: number, rot: number, px: number, py: number): [number, number][] {
  const n = BOX[kind]!;
  return SHAPES[kind]!.map(({ x, y }) => (rot === 0 ? [x, y] : rot === 1 ? [n - 1 - y, x] : rot === 2 ? [n - 1 - x, n - 1 - y] : [y, n - 1 - x])).map(([x, y]) => [x! + px, y! + py] as [number, number]);
}

function columns(page: Page): number[] {
  const p = falling(page)!;
  return cellsOf(p.kind, p.rot, p.x, p.y).map(([x]) => x);
}

function text(page: Page): string[] {
  return scene(page).filter((s) => s.kind === 'text').map((s) => String(s.text));
}

// Acting

async function key(page: Page, name: string): Promise<void> {
  assert.deepEqual(await page.event('well', 'key', { key: name, phase: 'down', repeat: false }), { ok: true });
}

function button(label: string): { control: string; where: (n: { props: Record<string, unknown> }) => boolean } {
  return { control: 'button', where: (n) => n.props['label'] === label };
}

async function press(page: Page, label: string): Promise<void> {
  assert.deepEqual(await page.press(button(label)), { ok: true });
}

// A player who places each piece where it leaves the stack lowest and flattest, with the fewest covered holes.

function fits(cells: (string | null)[], cs: [number, number][]): boolean {
  return cs.every(([x, y]) => x >= 0 && x < W && y < H && (y < 0 || cells[y * W + x] === null));
}

function landed(cells: (string | null)[], cs: [number, number][]): [number, number][] {
  let at = cs;
  while (fits(cells, at.map(([x, y]) => [x, y + 1]))) at = at.map(([x, y]) => [x, y + 1]);
  return at;
}

function worth(cells: (string | null)[], cs: [number, number][]): number {
  const placed = cells.slice();
  for (const [x, y] of cs) if (y >= 0) placed[y * W + x] = 'x';
  const full = [...Array(H).keys()].filter((r) => placed.slice(r * W, r * W + W).every((c) => c !== null));
  const kept = [...Array(H).keys()].filter((r) => !full.includes(r)).flatMap((r) => placed.slice(r * W, r * W + W));
  const rows = [...Array<null>(full.length * W).fill(null), ...kept];
  let height = 0;
  let holes = 0;
  let bumps = 0;
  let last = -1;
  for (let c = 0; c < W; c++) {
    let top = H;
    for (let r = 0; r < H; r++) if (rows[r * W + c] !== null) { top = r; break; }
    for (let r = top + 1; r < H; r++) if (rows[r * W + c] === null) holes++;
    height += H - top;
    if (last >= 0) bumps += Math.abs(last - (H - top));
    last = H - top;
  }
  return -0.51 * height + 0.76 * full.length - 0.36 * holes - 0.18 * bumps - (cs.some(([, y]) => y < 0) ? 1000 : 0);
}

/** Turns, slides and drops the falling piece where it is worth most, with the arrow keys and Space. */
async function placeWell(page: Page): Promise<void> {
  const p = falling(page)!;
  const cells = well(page);
  let best: { value: number; rot: number; x: number } | undefined;
  for (let rot = 0; rot < 4; rot++) {
    for (let x = -4; x < W; x++) {
      const cs = cellsOf(p.kind, rot, x, p.y);
      if (!fits(cells, cs)) continue;
      const value = worth(cells, landed(cells, cs));
      if (best === undefined || value > best.value) best = { value, rot, x };
    }
  }
  assert.ok(best !== undefined, 'the piece has a place');
  for (let i = 0; i < 4 && falling(page)!.rot !== best.rot; i++) await key(page, 'ArrowUp');
  for (let i = 0; i < W + 4 && falling(page)!.x !== best.x; i++) await key(page, falling(page)!.x < best.x ? 'ArrowRight' : 'ArrowLeft');
  await key(page, 'Space');
}

/** Drops pieces where they come in until the game is over. */
async function dropToTheEnd(page: Page): Promise<number> {
  let dropped = 0;
  while (!summary(page).startsWith('Game over')) {
    await key(page, 'Space');
    dropped++;
    assert.ok(dropped < 60, 'a well filled in the middle ends the game');
  }
  return dropped;
}

/** A copy of the definition whose start lays out this well and gives this first piece. */
function prepared(t: Parameters<typeof start>[0], rows: string[], first: number): string {
  const def = structuredClone(DEFINITION);
  // Each row is written as nine characters: `.` empty, `#` a block, `*` a star.
  const cells = rows.join('').split('');
  assert.equal(cells.length, W * H);
  const values = cells.map((c, i) => (c === '.' ? 0 : (1000 + i) * 16 + (c === '*' ? STAR + 1 : 2)));
  const steps = def.actions.start.steps;
  steps.find((s) => s.set === 'state.board')!.to = values;
  steps.find((s) => s.let === 'k')!.to = first;
  const dir = tempFolder(t, 'oad-stackfall-');
  const path = join(dir, 'stackfall.oad.json');
  writeFileSync(path, JSON.stringify(def));
  return path;
}

const EMPTY = '.........';

test('the definition checks clean, and its pieces have one, two, three or five blocks', async () => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const registry = await loadRegistryFromDirectory(join(repo, 'catalogs'), {
    onError: (file, error) => {
      throw new Error(`cannot load ${file}: ${String(error)}`);
    },
  });
  const { ok, diagnostics } = check(DEFINITION, registry);
  assert.equal(ok, true);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(SHAPES.map((s) => s.length), [1, 2, 3, 3, 5, 5, 5, 5]);
  assert.deepEqual(NAMES, ['star', 'pair', 'rod', 'corner', 'flag', 'cup', 'hook', 'pole']);
  assert.equal(DEFINITION.state['board']!.initial, `=range(${W * H}).map(i, 0)`);
  assert.equal(DEFINITION.rules.fall.when.every, 'PT0.1S');
  // A block is its color with a fine edge and no shine: no named color is lighter than every block in both modes.
  const symbols = DEFINITION.surfaces.visual.views.home.body.props.symbols;
  for (const name of ['block', 'star']) assert.equal(symbols[name]!.filter((s) => typeof s.fill === 'object').length, 0, `${name} has no gradient`);
});

test('it opens on the start card with the eight pieces, asking for nothing', async (t) => {
  const app = await start(t, { example: 'stackfall', clock: START });
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  assert.equal(summary(page), 'Stackfall. Press Enter or Start to play.');
  assert.ok(text(page).includes('STACKFALL'));
  assert.ok(text(page).includes('Press Enter or Start'));
  const parade = scene(page).filter((s) => s.kind === 'group' && s.id === undefined && s.shapes!.every((u) => u.kind === 'use'));
  assert.deepEqual(parade.map((g) => g.shapes!.length), [1, 2, 3, 3, 5, 5, 5, 5], 'the eight pieces stand on the card');
  assert.equal(falling(page), null);
  assert.equal(page.find(button('Pause')), undefined, 'nothing to pause yet');
  for (const label of ['Start', 'Left', 'Turn', 'Right', 'Down', 'Drop']) assert.ok(page.find(button(label)), `${label} is there`);
});

test('keys and buttons slide, turn, step and drop the piece, and it stops at the walls', async (t) => {
  const app = await start(t, { example: 'stackfall', clock: START });
  const page = app.page;
  await key(page, 'Enter');
  let p = falling(page)!;
  assert.match(summary(page), /^Score 0, stage 1, 0 rows\. The [a-z]+ is over columns? \d( to \d)?; next, the [a-z]+\.$/);
  // A pole is turned upright first, so that it can reach both walls.
  if (BOX[p.kind]! > 1 && SHAPES[p.kind]!.every(({ y }) => y === SHAPES[p.kind]![0]!.y)) await press(page, 'Turn');
  for (let i = 0; i < W; i++) await key(page, 'ArrowLeft');
  assert.equal(Math.min(...columns(page)), 0, 'at the left wall');
  for (let i = 0; i < W; i++) await press(page, 'Right');
  assert.equal(Math.max(...columns(page)), W - 1, 'at the right wall');
  assert.match(summary(page), new RegExp(`over columns? (\\d to )?${W}; `), 'the summary says where it is');
  await press(page, 'Left');
  assert.equal(Math.max(...columns(page)), W - 2);

  p = falling(page)!;
  await key(page, 'ArrowUp');
  assert.equal(falling(page)!.rot, (p.rot + 1) % 4, 'the up arrow turns it a quarter');
  await key(page, 'x');
  assert.equal(falling(page)!.rot, (p.rot + 2) % 4, 'and so does x');
  await key(page, 'ArrowDown');
  await press(page, 'Down');
  assert.equal(falling(page)!.y, p.y + 2, 'down steps it a row at a time');

  const size = SHAPES[falling(page)!.kind]!.length;
  const id = falling(page)!.id;
  await key(page, 'Space');
  assert.equal(settled(page), size, 'Space drops it to the floor, where it settles');
  assert.ok(well(page).slice((H - 1) * W).some((c) => c !== null), 'on the bottom row');
  assert.notEqual(falling(page)!.id, id, 'and the next piece comes in');
  const next = falling(page)!;
  await press(page, 'Drop');
  assert.equal(settled(page), size + SHAPES[next.kind]!.length, 'the Drop button does the same');
  assert.equal(summary(page).startsWith('Score 0, stage 1, 0 rows.'), true);

  // The mark under the well spans the piece's columns.
  const foot = inWell(page).find((s) => s.id === 'foot')!;
  const cols = columns(page);
  assert.ok(Math.abs(foot.x - (Math.min(...cols) + 0.12)) < 1e-9 && Math.abs(foot.width! - (Math.max(...cols) - Math.min(...cols) + 0.76)) < 1e-9, 'the foot mark is under the piece');
  // It runs in a track of its own, a groove as wide as the well, in a color apart from the well's and the canvas's.
  const track = inWell(page).find((s) => s.kind === 'rect' && s.id === undefined && s.y === foot.y)!;
  assert.deepEqual([track.x, track.width, track.height, track.fill], [0.12, 8.76, foot.height, 'border']);
  assert.ok(inWell(page).indexOf(track) < inWell(page).indexOf(foot), 'the mark is drawn over its track');
});

test('the clock drops the piece a row each step, settles it on the floor, and stands still while paused', async (t) => {
  const app = await start(t, { example: 'stackfall', clock: START });
  const page = app.page;
  await press(page, 'Start');
  const first = falling(page)!;
  const tick = async (): Promise<void> => {
    app.advance(100);
    await new Promise((r) => setTimeout(r, 15));
  };
  for (let i = 0; i < 8; i++) await tick();
  assert.equal(falling(page)!.y, first.y, 'nothing before the step of stage 1, 0.9 seconds');
  await tick();
  await page.waitFor(() => falling(page)!.y === first.y + 1, 'the first step after 0.9 seconds');

  // Paused, the clock moves the piece no more, and the keys that move it do nothing.
  await key(page, 'p');
  assert.match(summary(page), /^Paused at 0 points\./);
  assert.ok(text(page).includes('PAUSED'));
  assert.equal(page.get(button('Carry on')).props['icon'], 'play');
  const y = falling(page)!.y;
  for (let i = 0; i < 30; i++) await tick();
  await key(page, 'ArrowDown');
  assert.equal(falling(page)!.y, y, 'still where it was');
  await press(page, 'Carry on');
  assert.match(summary(page), /^Score 0/);

  // Carrying on, the piece falls to the floor and settles there on the step after it lands.
  const id = falling(page)!.id;
  for (let i = 0; i < 300 && falling(page)!.id === id; i++) await tick();
  assert.notEqual(falling(page)!.id, id, 'the next piece came in');
  assert.ok(settled(page) > 0 && well(page).slice((H - 1) * W).some((c) => c !== null), 'the first settled on the floor');

  const records = await app.audit();
  const fired = records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === 'fall' && r.data?.['phase'] === 'fire').reduce((n, r) => n + (r.count ?? 1), 0);
  assert.ok(fired > 0, 'the rule fired');
});

test('a full row clears for its blocks, and a star in it clears its column above it', async (t) => {
  // The bottom row is full but for its first cell, with a star in its fifth; three blocks stand on the star.
  const rows = [...Array<string>(H - 4).fill(EMPTY), '....#....', '....#....', '....#....', '.###*####'];
  const app = await start(t, { definition: prepared(t, rows, STAR), clock: START, sample: false });
  const page = app.page;
  await press(page, 'Start');
  assert.equal(settled(page), 11);
  assert.equal(falling(page)!.kind, STAR);
  for (let i = 0; i < W; i++) await key(page, 'ArrowLeft');
  await key(page, 'Space');

  // The star that finished the row has nothing over it, so only the buried star clears its column.
  assert.equal(settled(page), 0, 'the row and the three blocks over the star are gone');
  assert.match(summary(page), /^1 row cleared for 12 points, and the star cleared column 5\. Score 12, stage 1, 1 row\./);
  const beams = inWell(page).filter((s) => s.id?.startsWith('beam') === true);
  assert.deepEqual(beams.map((b) => [b.x, b.height]), [[4.1, H]], 'a beam rises from the star to the top');
  const beam = beams[0]!;
  assert.equal(beam.opacity, 0.95, 'lit');
  const flash = inWell(page).find((s) => s.id?.startsWith('row') === true)!;
  assert.equal(flash.y, H - 1, 'and the cleared row flashes');

  // The flash fades on the next tick of the clock.
  app.advance(200);
  await page.waitFor(() => inWell(page).find((s) => s.id === beam.id)?.opacity === 0, 'the flash to fade');
});

test('five rows at once with the pole score five times their blocks', async (t) => {
  const rows = [...Array<string>(H - 5).fill(EMPTY), ...Array<string>(5).fill('########.')];
  const app = await start(t, { definition: prepared(t, rows, POLE), clock: START, sample: false });
  const page = app.page;
  await press(page, 'Start');
  await press(page, 'Turn');
  for (let i = 0; i < W; i++) await press(page, 'Right');
  assert.deepEqual([...new Set(columns(page))], [W - 1]);
  await press(page, 'Drop');
  assert.equal(settled(page), 0);
  assert.match(summary(page), /^5 rows cleared for 225 points\. Score 225, stage 1, 5 rows\./);
  assert.equal(inWell(page).filter((s) => s.id?.startsWith('row') === true).length, 5);
});

test('a whole game: rows clear and score, the stage rises every eight rows, and the game ends with a new best', async (t) => {
  const app = await start(t, { example: 'stackfall', clock: START });
  const page = app.page;
  await key(page, 'Enter');
  let score = 0;
  let rows = 0;
  for (let pieces = 0; rows < 9; pieces++) {
    assert.ok(pieces < 200, 'nine rows within two hundred pieces');
    const stage = 1 + Math.floor(rows / 8);
    const before = settled(page);
    const size = SHAPES[falling(page)!.kind]!.length;
    await placeWell(page);
    const m = /^(?:(\d+) rows? cleared for (\d+) points[^.]*\. )?Score (\d+), stage (\d+), (\d+) rows?\./.exec(summary(page));
    assert.ok(m, summary(page));
    const n = Number(m[1] ?? 0);
    if (n > 0) {
      const swept = before + size - settled(page);
      assert.equal(Number(m[2]), swept * n * stage, 'the blocks cleared, times the rows at once, times the stage');
      score += Number(m[2]);
      rows += n;
    } else assert.equal(settled(page), before + size);
    assert.equal(Number(m[3]), score);
    assert.equal(Number(m[5]), rows);
    assert.equal(Number(m[4]), 1 + Math.floor(rows / 8));
  }
  assert.ok(text(page).includes('2'), 'stage 2 shows in the panel');
  assert.equal(scene(page).find((s) => s.kind === 'text' && s.fill === 'accent')!.text, '2');

  // Dropping where they come in fills the middle, and the game ends.
  await dropToTheEnd(page);
  assert.equal(summary(page), `Game over with ${score} points, a new best. Press Enter or Start to play again.`);
  assert.ok(text(page).includes('GAME OVER'));
  assert.ok(text(page).includes(`A new best: ${score}`));
  assert.equal(falling(page), null);
  assert.equal(page.find(button('Pause')), undefined);
  await key(page, 'Space');
  assert.match(summary(page), /^Game over/, 'nothing moves after the end');

  // A game that ends with fewer points is not a new best, and the best stays.
  await press(page, 'Start');
  assert.match(summary(page), /^Score 0, stage 1, 0 rows\./);
  await dropToTheEnd(page);
  assert.match(summary(page), /^Game over with \d+ points\. Press Enter or Start/);
  assert.ok(!text(page).some((s) => s.startsWith('A new best')));
  assert.ok(text(page).includes(String(score)), 'the panel shows the best');

  // The best is kept when the app opens again.
  const later = await app.restart();
  assert.match(summary(later.page), new RegExp(`^Game over with \\d+ points\\.`));
  await key(later.page, 'Enter');
  assert.ok(text(later.page).includes(String(score)), 'the best is still there');
});
