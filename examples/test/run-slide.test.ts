/**
 * Slide, driven end to end through the reference host: the sliding tile
 * puzzle opens on a mixed board without asking for anything, tiles slide by
 * presses on the canvas and by the arrow keys, one at a time or several
 * together, a press that cannot move a tile says why once, whole games of
 * both sizes are played to the solved board, the fewest moves are kept for
 * each size across a restart, and a game is given up for a new one.
 *
 * Deals are random, so the tests deal through the agent's newGame with a
 * seed, which deals the same game every time. The test works the deal out
 * again here, by the same walk of the gap from the solved board that the
 * definition describes, and plays its moves back to solve it: so every deal
 * a test plays is shown to be the solved board mixed by legal moves.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exampleDefinition, start } from './drive.ts';
import type { Agent, Page } from './drive.ts';

const DEFINITION = JSON.parse(readFileSync(exampleDefinition('slide'), 'utf8')) as {
  rules: Record<string, { when: Record<string, unknown> }>;
  surfaces: { visual: { views: { play: { body: { props: Record<string, unknown> } } } } };
};

interface Shape {
  kind: string;
  id?: string;
  x: number;
  y: number;
  scale?: number;
  opacity?: number;
  shadow?: string;
  motion?: string;
  text?: string;
  width?: number;
  fill?: unknown;
  shapes?: Shape[];
}

// Working out a deal here

const solved = (n: number): number[] => Array.from({ length: n * n }, (_, i) => (i === n * n - 1 ? 0 : i + 1));

function distance(c: number[], n: number): number {
  let d = 0;
  c.forEach((v, i) => {
    if (v !== 0) d += Math.abs((i % n) - ((v - 1) % n)) + Math.abs(Math.floor(i / n) - Math.floor((v - 1) / n));
  });
  return d;
}

/** The boards a deal passes through, from the solved one to the one dealt: the gap walks at random, one place at a time. */
function dealWalk(n: number, seed: number): number[][] {
  let c = solved(n);
  let luck = seed;
  const boards = [c];
  for (let step = 0; step < (n === 3 ? 400 : 1000); step++) {
    if (!(step < (n === 3 ? 120 : 400) || distance(c, n) < (n === 3 ? 12 : 30))) continue;
    const g = c.indexOf(0);
    const near = [...(g >= n ? [g - n] : []), ...(g < n * n - n ? [g + n] : []), ...(g % n > 0 ? [g - 1] : []), ...(g % n < n - 1 ? [g + 1] : [])];
    luck = (luck * 48271) % 2147483647;
    const p = near[Math.floor((luck * near.length) / 2147483647)]!;
    c = c.map((v, i) => (i === g ? c[p]! : i === p ? 0 : v));
    boards.push(c);
  }
  return boards;
}

/** The tiles to press, one at a time, to take a dealt board back to the solved one: the walk backwards, with its loops cut out. */
function solution(n: number, seed: number): number[] {
  const kept: number[][] = [];
  const at = new Map<string, number>();
  for (const b of dealWalk(n, seed)) {
    const seen = at.get(b.join());
    if (seen !== undefined) {
      for (const dropped of kept.splice(seen + 1)) at.delete(dropped.join());
      continue;
    }
    at.set(b.join(), kept.length);
    kept.push(b);
  }
  kept.reverse();
  return kept.slice(1).map((next, i) => kept[i]![next.indexOf(0)]!);
}

/** Whether a board can be solved: the classic parity rule for sliding puzzles. */
function solvable(c: number[], n: number): boolean {
  const tiles = c.filter((v) => v !== 0);
  let inversions = 0;
  for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) if (tiles[i]! > tiles[j]!) inversions++;
  if (n % 2 === 1) return inversions % 2 === 0;
  const rowFromBottom = n - Math.floor(c.indexOf(0) / n);
  return (inversions + rowFromBottom) % 2 === 1;
}

// Reading the board as the page draws it

function scene(page: Page): Shape[] {
  const top = page.get('board').props['scene'] as unknown as Shape[];
  assert.equal(top.length, 1, 'the scene is one group, so that both axes count in widths');
  return top[0]!.shapes!;
}

const summary = (page: Page): string => String(page.get('board').props['summary']);

function tiles(page: Page): Shape[] {
  return scene(page).filter((s) => s.kind === 'group' && s.id?.startsWith('tile') === true);
}

/** The picture of the whole board that shows once the puzzle is solved. */
function whole(page: Page): Shape {
  const found = scene(page).filter((s) => s.id === 'whole');
  assert.equal(found.length, 1);
  return found[0]!;
}

/** The board as drawn: the number of the tile at each place, 0 for the gap. */
function board(page: Page): number[] {
  const n = Math.round(Math.sqrt(tiles(page).length + 1));
  const cell = 0.89 / n;
  const out = new Array<number>(n * n).fill(0);
  for (const s of tiles(page)) {
    assert.ok(Math.abs(s.scale! - cell) < 1e-9, `${s.id} is one cell wide`);
    const col = Math.round((s.x - 0.055) / cell);
    const row = Math.round((s.y - 0.125) / cell);
    out[row * n + col] = Number(s.id!.slice(4));
  }
  return out;
}

const texts = (page: Page): string[] => scene(page).filter((s) => s.kind === 'text').map((s) => s.text!);

async function pressTile(page: Page, tile: number): Promise<void> {
  assert.deepEqual(await page.event('board', 'pointer', { phase: 'down', x: 0.5, y: 0.5, target: `tile${tile}` }), { ok: true });
  assert.deepEqual(await page.event('board', 'pointer', { phase: 'up', x: 0.5, y: 0.5, target: `tile${tile}` }), { ok: true });
}

async function arrow(page: Page, key: string, repeat = false): Promise<void> {
  assert.deepEqual(await page.event('board', 'key', { key, phase: 'down', repeat }), { ok: true });
  assert.deepEqual(await page.event('board', 'key', { key, phase: 'up', repeat: false }), { ok: true });
}

async function deal(agent: Agent, page: Page, size: number, seed: number): Promise<void> {
  const r = await agent.call('newGame', { size, seed });
  assert.equal(r.ok, true, JSON.stringify(r));
  const expected = dealWalk(size, seed).at(-1)!;
  await page.waitFor((p) => board(p).join() === expected.join(), `the deal of seed ${seed}`);
}

function button(label: string): { control: string; where: (n: { props: Record<string, unknown> }) => boolean } {
  return { control: 'button', where: (n) => n.props['label'] === label };
}

test('it opens on a mixed three by three board that can be solved, asks for nothing, and says what to do', async (t) => {
  const app = await start(t, { example: 'slide' });
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  assert.deepEqual(page.titles(), ['Slide']);
  const c = board(page);
  assert.equal(c.length, 9);
  assert.deepEqual([...c].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.notDeepEqual(c, solved(3), 'the first game is dealt as the app is set up');
  assert.ok(solvable(c, 3), 'the board can be solved');
  assert.ok(distance(c, 3) >= 12, 'and is well mixed');
  assert.deepEqual(texts(page), ['0 moves', 'Put the tiles in order, 1 to 8.'], 'no best before a game is solved');
  assert.match(summary(page), /^A new 3 by 3 game\. Put the tiles in order from 1 to 8, with the gap at the end\. The gap is in row \d, column \d\. Row 1: .*\. Row 2: .*\. Row 3: .*\.$/);
  assert.deepEqual(page.get({ control: 'choice' }).props['value'], 3);
  assert.ok(page.find(button('New game')) !== undefined);
  assert.equal(tiles(page).length, 8);
  assert.equal(whole(page).opacity, 0, 'the picture of the solved board waits unseen over the tiles');
  assert.equal(page.get(button('New game')).props['emphasis'], 'medium');
});

test('the board glides: the canvas moves each tile by its id, and a rule keeps no clock', async (t) => {
  const props = DEFINITION.surfaces.visual.views.play.body.props;
  assert.equal(props['motion'], 'standard');
  assert.deepEqual(props['keys'], ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
  assert.deepEqual(Object.values(DEFINITION.rules).map((r) => Object.keys(r.when)), [['lifecycle']], 'the only rule deals the first game; nothing fires on a timer');
  const app = await start(t, { example: 'slide', agent: true });
  const page = app.page;
  const agent = await app.agent();
  await deal(agent, page, 4, 7);
  const shapes = scene(page);
  assert.equal(tiles(page).length, 15);
  assert.ok(tiles(page).every((s) => s.motion === 'slow' && s.shadow === 'low'), 'a deal glides at the slower pace');
  const count = (list: Shape[]): number => list.reduce((sum, s) => sum + 1 + (s.shapes === undefined ? 0 : count(s.shapes)), 0);
  assert.ok(count(shapes) <= 70, `a small scene: ${count(shapes)} shapes`);
  const g = board(page).indexOf(0);
  const near = g % 4 > 0 ? g - 1 : g + 1;
  await pressTile(page, board(page)[near]!);
  assert.ok(tiles(page).every((s) => s.motion === 'standard'), 'a move glides at the standard pace');
  const one = tiles(page)[0]!;
  assert.deepEqual(one.shapes!.map((s) => s.id), ['face', 'sweep', 'number'], 'the parts of a tile keep their ids, so they move with it');
});

test('the same seed and size deal the same game, every deal is the solved board mixed by legal moves, and a seed out of range is refused', async (t) => {
  const app = await start(t, { example: 'slide', agent: true });
  const page = app.page;
  const agent = await app.agent();
  for (const [size, seed] of [[3, 1], [3, 2026], [4, 99], [4, 2147483646]] as const) {
    await deal(agent, page, size, seed);
    const first = board(page);
    assert.ok(solvable(first, size));
    assert.ok(distance(first, size) >= (size === 3 ? 12 : 30), `seed ${seed} is well mixed`);
    await agent.call('newGame', { size: size === 3 ? 4 : 3, seed: 5 });
    await page.waitFor((p) => board(p).length !== first.length, 'the other size');
    await deal(agent, page, size, seed);
    assert.deepEqual(board(page), first, 'the same game again');
  }
  const refused = await agent.call('newGame', { size: 3, seed: 0 });
  assert.deepEqual(refused.ok === false && [refused.error.code, refused.error.message], ['action.refused', 'A seed is a number from 1 to 2147483646.']);
  const wrongSize = await agent.call('newGame', { size: 5 });
  assert.equal(wrongSize.ok === false && wrongSize.error.code, 'action.invalidInput');
});

test('a whole three by three game by pointer: a tile out of line says why once, the solved board shows its sweep of color whole, and the best is kept', async (t) => {
  const app = await start(t, { example: 'slide', agent: true });
  const page = app.page;
  const agent = await app.agent();
  await deal(agent, page, 3, 2026);
  const moves = solution(3, 2026);
  assert.ok(moves.length > 0);

  // A tile that is in neither the gap's row nor its column stays where it is.
  const c = board(page);
  const g = c.indexOf(0);
  const stuck = c.findIndex((v, i) => v !== 0 && i % 3 !== g % 3 && Math.floor(i / 3) !== Math.floor(g / 3));
  await pressTile(page, c[stuck]!);
  assert.deepEqual(board(page), c);
  assert.deepEqual(texts(page), ['0 moves', `Tile ${c[stuck]} is not in line with the gap.`]);
  const said = summary(page);
  assert.match(said, new RegExp(`^Tile ${c[stuck]} cannot slide: it is not in the gap's row or column\\. The gap is in row`));
  await pressTile(page, c[stuck]!);
  assert.equal(summary(page), said, 'pressing it again says nothing new');

  // A press of the empty place, or on the frame, does nothing.
  assert.deepEqual(await page.event('board', 'pointer', { phase: 'down', x: 0.5, y: 0.02, target: null }), { ok: true });
  assert.deepEqual(board(page), c);

  for (const [i, tile] of moves.entries()) {
    await pressTile(page, tile);
    if (i === 0) {
      assert.deepEqual(texts(page), ['1 move'], 'the quiet line goes once a tile moves');
      assert.match(summary(page), new RegExp(`^Tile ${tile} moved (left|right|up|down)\\. 1 move\\. The gap is in row \\d, column \\d\\.`));
    }
  }
  const total = moves.length;
  assert.deepEqual(board(page), solved(3), 'every tile in its place');
  assert.deepEqual(texts(page), [`${total} moves`, `Best ${total}`, `Solved in ${total} moves.`]);
  assert.match(summary(page), new RegExp(`moved (left|right|up|down)\\. ${total} moves\\. Solved! Every tile is in order\\. That is your best for 3 by 3\\.$`));
  assert.ok(tiles(page).every((s) => s.shadow === undefined), 'no tile casts a shadow out from under the picture');

  // The sweep: the overlay of each tile runs on from where the one before it on the diagonal stops.
  const stops = tiles(page).map((s) => (s.shapes![1]!.fill as { stops: { opacity: number }[] }).stops.map((x) => x.opacity));
  assert.deepEqual(stops[0], [0, 2 / 6]);
  assert.deepEqual(stops[4], [2 / 6, 4 / 6]);
  assert.deepEqual(stops[7], [3 / 6, 5 / 6]);

  // Solved, one picture fades in over the tiles: the same sweep as one shape, with no seams, its corners
  // rounded to follow the frame's at an even margin, drawn last so that it covers every tile.
  const w = whole(page);
  assert.equal(scene(page).filter((s) => s.id !== undefined).at(-1), w);
  assert.equal(w.opacity, 1);
  assert.equal(w.motion, 'slow', 'it fades in, and out again for the next game');
  const margin = 0.015;
  assert.ok(Math.abs(w.x - (0.04 + margin)) < 1e-9 && Math.abs(w.y - (0.11 + margin)) < 1e-9 && Math.abs(w.x + w.scale! - (0.96 - margin)) < 1e-9 && Math.abs(w.y + w.scale! - (1.03 - margin)) < 1e-9, 'an even margin inside the frame');
  const [face, sweep, check] = w.shapes! as (Shape & { radius: number; height: number; stroke?: string })[];
  for (const r of [face!, sweep!]) {
    assert.deepEqual([r.kind, r.x, r.y, r.width, r.height], ['rect', 0, 0, 1, 1]);
    assert.ok(Math.abs(r.radius * w.scale! - (0.04 - margin)) < 1e-9, 'its corners share the frame\'s center');
  }
  assert.equal(face!.fill, 'accent');
  assert.deepEqual(sweep!.fill, { gradient: 'linear', angle: 45, stops: [{ color: 'category7', opacity: 0 }, { color: 'category7', opacity: 1 }] });
  assert.equal(check!.kind, 'path', 'a quiet check mark says it is done');
  assert.equal(check!.stroke, 'onAccent');
  assert.equal(check!.opacity, 0.9);
  assert.deepEqual(check!.motion, { over: 'PT0.6S', ease: 'smooth' } as unknown, 'the mark settles after the picture has filled in');
  assert.equal(page.get(button('New game')).props['emphasis'], 'high', 'New game stands out as what to do next');

  // A solved board takes no more moves: a press on it says so.
  assert.deepEqual(await page.event('board', 'pointer', { phase: 'down', x: 0.5, y: 0.5, target: 'whole' }), { ok: true });
  assert.deepEqual(texts(page).at(-1), `Solved in ${total} moves. New game deals another.`);
  const late = await agent.call('slide', { tile: 5 });
  assert.deepEqual(late.ok === false && [late.error.code, late.error.message], ['action.refused', 'The puzzle is solved. Deal a new game to play again.']);
  assert.deepEqual(await agent.read('best3'), total);

  // A new game keeps the best.
  assert.deepEqual(await page.press(button('New game')), { ok: true });
  await page.waitFor((p) => texts(p)[0] === '0 moves');
  assert.deepEqual(texts(page), ['0 moves', `Best ${total}`, 'Put the tiles in order, 1 to 8.']);
  assert.notDeepEqual(board(page), solved(3));
  assert.equal(whole(page).opacity, 0, 'the picture fades back into tiles');
  assert.equal(whole(page).shapes![2]!.opacity, 0);
  assert.equal(page.get(button('New game')).props['emphasis'], 'medium');
});

test('a whole four by four game, partly by the arrow keys, ends in a best for that size alone', async (t) => {
  const app = await start(t, { example: 'slide', agent: true });
  const page = app.page;
  const agent = await app.agent();
  await deal(agent, page, 4, 4242);
  const moves = solution(4, 4242);
  for (const [i, tile] of moves.entries()) {
    if (i % 3 === 0) {
      // The arrow points the way the tile goes: the left arrow slides the tile right of the gap to the left.
      const c = board(page);
      const g = c.indexOf(0);
      const p = c.indexOf(tile);
      const key = p === g + 1 ? 'ArrowLeft' : p === g - 1 ? 'ArrowRight' : p === g + 4 ? 'ArrowUp' : 'ArrowDown';
      await arrow(page, key);
    } else await pressTile(page, tile);
  }
  assert.deepEqual(board(page), solved(4));
  assert.equal(whole(page).opacity, 1);
  assert.deepEqual(texts(page), [`${moves.length} moves`, `Best ${moves.length}`, `Solved in ${moves.length} moves.`]);
  assert.deepEqual([await agent.read('best3'), await agent.read('best4')], [null, moves.length]);
  assert.equal(await agent.read('won'), true);
});

test('the arrow keys: an arrow slides the tile beside the gap the way it points; at an edge it says no tile can move; held keys and releases do nothing', async (t) => {
  const app = await start(t, { example: 'slide', agent: true });
  const page = app.page;
  const agent = await app.agent();
  await deal(agent, page, 3, 31);
  // Walk the gap to the top left corner by keys: the down arrow brings the tile above the gap down.
  while (board(page).indexOf(0) >= 3) await arrow(page, 'ArrowDown');
  while (board(page).indexOf(0) % 3 > 0) await arrow(page, 'ArrowRight');
  assert.equal(board(page).indexOf(0), 0);
  const moved = Number(/^(\d+) moves?$/.exec(texts(page)[0]!)![1]);
  const c = board(page);
  await arrow(page, 'ArrowDown');
  assert.deepEqual(board(page), c, 'nothing is above the gap');
  assert.equal(texts(page).at(-1), 'No tile can move down.');
  assert.match(summary(page), /^No tile can move down: the gap is at the edge\. The gap is in row 1, column 1\./);
  await arrow(page, 'ArrowRight');
  assert.equal(texts(page).at(-1), 'No tile can move right.');

  await arrow(page, 'ArrowLeft');
  assert.equal(board(page)[0], c[1], 'the tile right of the gap moved left');
  assert.match(summary(page), new RegExp(`^Tile ${c[1]} moved left\\. ${moved + 1} moves\\.`));
  await arrow(page, 'ArrowUp');
  const after = board(page);
  assert.equal(after[1], c[4], 'the tile below the gap moved up');
  await arrow(page, 'ArrowUp', true);
  assert.deepEqual(board(page), after, 'a key held down moves one tile, not one for every repeat');
  assert.deepEqual(await page.event('board', 'key', { key: 'ArrowDown', phase: 'up', repeat: false }), { ok: true });
  assert.deepEqual(board(page), after, 'a key coming up does nothing');
  assert.equal(texts(page)[0], `${moved + 2} moves`);
});

test('a press further along the gap\'s row or column slides every tile between, and each counts as a move', async (t) => {
  const app = await start(t, { example: 'slide', agent: true });
  const page = app.page;
  const agent = await app.agent();
  await deal(agent, page, 4, 77);
  // Bring the gap to the left end of its row first, by the agent's own tool.
  let c = board(page);
  while (c.indexOf(0) % 4 > 0) {
    await agent.call('slide', { tile: c[c.indexOf(0) - 1]! });
    await page.waitFor((p) => board(p).join() !== c.join());
    c = board(page);
  }
  const before = Number(/^(\d+) moves?$/.exec(texts(page)[0]!)![1]);
  const g = c.indexOf(0);
  const row = [c[g + 1]!, c[g + 2]!, c[g + 3]!];
  await pressTile(page, row[2]!);
  const after = board(page);
  assert.deepEqual([after[g], after[g + 1], after[g + 2], after[g + 3]], [...row, 0]);
  assert.equal(summary(page).split('.')[0], `Tiles ${row[0]}, ${row[1]} and ${row[2]} moved left`);
  assert.equal(texts(page)[0], `${before + 3} moves`);

  // Then the column: the tile at the far end of the gap's column brings the ones between with it.
  const gap = after.indexOf(0);
  const far = Math.floor(gap / 4) < 2 ? 12 + (gap % 4) : gap % 4;
  const between = Math.abs(Math.floor(far / 4) - Math.floor(gap / 4));
  await pressTile(page, after[far]!);
  assert.equal(board(page)[far], 0);
  assert.match(summary(page), new RegExp(`^Tiles? .* moved ${far > gap ? 'up' : 'down'}\\. ${before + 3 + between} moves\\.`));
  const r = await agent.call('slide', { tile: 16 });
  assert.deepEqual(r.ok === false && r.error.message, 'There is no tile 16: the tiles are 1 to 15.');
});

test('giving up: New game and a change of size each start over, and the best and the game in play are kept across a restart', async (t) => {
  const app = await start(t, { example: 'slide', agent: true });
  const page = app.page;
  const agent = await app.agent();
  await deal(agent, page, 3, 2026);
  for (const tile of solution(3, 2026)) await pressTile(page, tile);
  const best = solution(3, 2026).length;
  assert.equal(await agent.read('best3'), best);

  await deal(agent, page, 3, 5);
  const g = board(page).indexOf(0);
  await pressTile(page, board(page)[g % 3 > 0 ? g - 1 : g + 1]!);
  assert.equal(texts(page)[0], '1 move');
  const kept = board(page);
  assert.deepEqual(await page.event({ control: 'choice' }, 'change', { value: null }), { ok: true });
  assert.deepEqual(board(page), kept, 'a change to no size deals nothing');
  assert.deepEqual(await page.event({ control: 'choice' }, 'change', { value: 4 }), { ok: true });
  await page.waitFor((p) => board(p).length === 16, 'the four by four board');
  assert.deepEqual(texts(page), ['0 moves', 'Put the tiles in order, 1 to 15.'], 'no best for four by four yet');
  assert.match(summary(page), /^A new 4 by 4 game\./);
  assert.ok(solvable(board(page), 4));
  assert.deepEqual(await page.event({ control: 'choice' }, 'change', { value: 3 }), { ok: true });
  await page.waitFor((p) => board(p).length === 9, 'the three by three board');
  assert.deepEqual(texts(page), ['0 moves', `Best ${best}`, 'Put the tiles in order, 1 to 8.']);
  const g2 = board(page).indexOf(0);
  await pressTile(page, board(page)[g2 % 3 > 0 ? g2 - 1 : g2 + 1]!);
  const inPlay = board(page);

  const later = await app.restart();
  assert.deepEqual(later.reviewed, []);
  assert.deepEqual(board(later.page), inPlay, 'the game in play is where it was left');
  assert.deepEqual(texts(later.page), ['1 move', `Best ${best}`]);
});
