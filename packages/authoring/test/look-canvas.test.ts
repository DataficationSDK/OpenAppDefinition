/**
 * A look says which texts of a canvas are drawn before shapes that reach over
 * them, from the scene's own numbers: a text's box is an estimate, and a shape
 * covers only when its area and its paint are known exactly. Scenes of numbers and pieces,
 * panels, symbols and groups, each looked at as a person would see it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import type { LookAct, LookResult } from '../src/look.ts';
import { COVER_SHARE, MAX_COVER_PAIRS, coveredLine, coveredTexts } from '../src/look-canvas.ts';
import { shapesOf } from '@openappdefinition/web';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CORE, NOW, repo, writeApp } from './look-fixtures.ts';
import { connected } from './server-helpers.ts';

type Shape = Record<string, unknown>;

/** An app of one canvas "Board" drawing `scene`, a literal list or an expression, with buttons that move state.x and leave it. */
function board(scene: Shape[] | string, options: { aspect?: number; symbols?: Record<string, Shape[]> } = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.board',
    version: '1.0.0',
    meta: { name: 'Board', description: 'A board of numbers and pieces.' },
    uses: { catalogs: { core: CORE } },
    state: { x: { type: 'number', initial: 0.1, description: 'Where the moving piece is.' } },
    actions: {
      next: { description: 'Move the piece on.', steps: [{ set: 'state.x', to: '=state.x + 0.2' }] },
      stay: { description: 'Leave the piece where it is.', steps: [{ set: 'state.x', to: '=state.x' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Board',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:canvas', props: { label: 'Board', aspect: options.aspect ?? 1, scene, ...(options.symbols === undefined ? {} : { symbols: options.symbols }) } },
                { control: 'core:button', props: { label: 'Next' }, on: { press: { run: 'next' } } },
                { control: 'core:button', props: { label: 'Stay' }, on: { press: { run: 'stay' } } },
              ],
            },
          },
        },
      },
    },
  };
}

const text = (t: string, x: number, y: number, extra: Shape = {}): Shape => ({ kind: 'text', text: t, x, y, size: 0.1, ...extra });
const piece = (x: number, y: number, extra: Shape = {}): Shape => ({ kind: 'circle', x, y, r: 0.05, fill: 'accent', ...extra });

/** Seven numbers in a row: five with a piece over their lower part, one under a large piece, one clear. */
const NUMBERS = ['1', '2', '3', '4', '5', '6', '7'].map((t, i) => text(t, 0.1 + 0.13 * i, 0.1));
const PIECES = [0, 1, 4, 5, 6].map((i) => piece(0.1 + 0.13 * i, 0.145)).concat([piece(0.1 + 0.13 * 2, 0.1, { r: 0.1 }), piece(0.1 + 0.13 * 3, 0.4)]);

async function lookAt(t: { after(fn: () => void): void }, definition: Record<string, unknown>, acts?: LookAct[]): Promise<LookResult> {
  const r = await look({ definition: writeApp(t, definition), sample: false }, { now: NOW, ...(acts === undefined ? {} : { acts }) });
  assert.equal(r.ok, true, r.failure ?? JSON.stringify(r.diagnostics));
  return r;
}

/** The lines about the canvas, screen by screen. */
const canvasLines = (r: LookResult): string[][] => r.screens.map((s) => s.problems.filter((p) => p.startsWith('the canvas')));

const LINE =
  'the canvas "Board": 5 of its 7 texts are drawn before shapes that reach over them, so they may be cut on the screen: "1" at 0.1,0.1 is about half under a circle, "2" at 0.23,0.1 the same, "5" at 0.62,0.1 the same, and 2 more; a scene paints in order: draw a text after what it stands on, or move it clear. 1 more lies wholly under a later shape, "3" at 0.36,0.1 under a circle 20% of the canvas wide: nothing is wrong if it is a panel meant to cover it. Text sizes are estimated.';

test('numbers under pieces drawn after them: one line with the counts, three named, and the one wholly under in a sentence of its own', async (t) => {
  const r = await lookAt(t, board([...NUMBERS, ...PIECES]));
  assert.deepEqual(canvasLines(r), [[LINE]]);
});

/**
 * A numbered grid of 8 by 8 drawn in a group at an eighth of the width: each dark square carries its number at
 * (column + 0.1, row + 0.24), size 0.2, drawn faintly, and round counters (a circle of r 0.4 in the middle of a
 * square) are placed on the dark squares of the first three rows and of the last three after all the numbers.
 */
function numberedGrid(): { scene: Shape[]; symbols: Record<string, Shape[]> } {
  const squares: Shape[] = [];
  const numbers: Shape[] = [];
  const counters: Shape[] = [];
  let n = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const dark = (r + c) % 2 === 1;
      squares.push({ kind: 'rect', x: c, y: r, width: 1, height: 1, fill: dark ? 'accent' : 'surface' });
      if (!dark) continue;
      n++;
      numbers.push({ kind: 'text', text: String(n), x: c + 0.1, y: r + 0.24, size: 0.2, opacity: 0.45 });
      if (r <= 2 || r >= 5) counters.push({ kind: 'use', symbol: 'counter', x: c, y: r, color: r <= 2 ? 'text' : 'surface' });
    }
  }
  return { scene: [{ kind: 'group', x: 0, y: 0, scale: 0.125, shapes: [...squares, ...numbers, ...counters] }], symbols: { counter: [{ kind: 'circle', x: 0.5, y: 0.5, r: 0.4, fill: 'given' }] } };
}

test('a numbered grid with counters drawn after the numbers: the numbers of two digits a counter reaches over at their lower right are reported, those of one digit are not', async (t) => {
  const { scene, symbols } = numberedGrid();
  const r = await lookAt(t, board(scene, { symbols }));
  assert.deepEqual(canvasLines(r), [
    [
      'the canvas "Board": 14 of its 32 texts are drawn before shapes that reach over them, so they may be cut on the screen: "10" at 0.388,0.28 is about a tenth under a circle, "12" at 0.887,0.28 the same, "21" at 0.013,0.655 the same, and 11 more; a scene paints in order: draw a text after what it stands on, or move it clear. Text sizes are estimated.',
    ],
  ]);
  // Which: every number of two digits under a counter but 11, whose two narrow digits reach over its square by about 3 percent of the box.
  const design = JSON.parse(readFileSync(join(repo, 'catalogs/core/default.oaddesign.json'), 'utf8')) as { tokens: never; modes: never };
  const found = coveredTexts(shapesOf({ props: { scene, symbols }, blocked: [] } as never), 1, { id: 'd', version: '1', mode: null, tokens: design.tokens, modes: design.modes } as never)!;
  assert.deepEqual(found.found.map((f) => f.text.text), ['10', '12', ...Array.from({ length: 12 }, (_, i) => String(21 + i))]);
  assert.ok(found.found.every((f) => !f.whole && f.share >= COVER_SHARE && f.share < 0.15));
});

test('the same numbers drawn after the pieces: no line', async (t) => {
  const r = await lookAt(t, board([...PIECES, ...NUMBERS]));
  assert.deepEqual(canvasLines(r), [[]]);
});

test('a panel over the numbers at opacity 0.5, or in a group at opacity 0.5, is no cover; at 0.95 it is', async (t) => {
  const panel = { kind: 'rect', x: 0, y: 0, width: 1, height: 0.3, fill: 'surface' };
  assert.deepEqual(canvasLines(await lookAt(t, board([...NUMBERS, { ...panel, opacity: 0.5 }]))), [[]]);
  assert.deepEqual(canvasLines(await lookAt(t, board([...NUMBERS, { kind: 'group', x: 0, y: 0, opacity: 0.5, shapes: [panel] }]))), [[]]);
  assert.deepEqual(canvasLines(await lookAt(t, board([...NUMBERS, { ...panel, fill: { gradient: 'linear', angle: 0, stops: [{ color: 'surface', at: 0 }, { color: 'accent', at: 1, opacity: 0.5 }] } }]))), [[]]);
  const solid = canvasLines(await lookAt(t, board([...NUMBERS, { ...panel, opacity: 0.95 }])));
  assert.match(solid[0]![0]!, /^the canvas "Board": 7 of its 7 texts lie wholly under later shapes, such as "1" at 0\.1,0\.1 under a rectangle of 100% by 30% of the canvas:/);
});

test('a turned rectangle, a closed path, a stroke without a fill, a turned group and an image cover nothing: no line', async (t) => {
  const panel = { kind: 'rect', x: 0, y: 0, width: 1, height: 0.3 };
  const covers: Shape[] = [
    { ...panel, fill: 'surface', rotation: 10 },
    { kind: 'path', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.3 }, { x: 0, y: 0.3 }], closed: true, fill: 'surface' },
    { ...panel, stroke: 'text', strokeWidth: 0.3 },
    { kind: 'group', x: 0, y: 0, rotation: 5, shapes: [{ ...panel, fill: 'surface' }] },
    { kind: 'image', x: 0, y: 0, width: 1, height: 0.3, source: 'https://example.org/p.png' },
  ];
  for (const cover of covers) assert.deepEqual(canvasLines(await lookAt(t, board([...NUMBERS, cover]))), [[]], JSON.stringify(cover));
});

test('three texts are named when the line has room for them', async (t) => {
  const r = await lookAt(t, board([...NUMBERS, ...PIECES.filter((p) => p['y'] === 0.145)]));
  assert.deepEqual(canvasLines(r), [
    [
      'the canvas "Board": 5 of its 7 texts are drawn before shapes that reach over them, so they may be cut on the screen: "1" at 0.1,0.1 is about half under a circle, "2" at 0.23,0.1 the same, "5" at 0.62,0.1 the same, and 2 more; a scene paints in order: draw a text after what it stands on, or move it clear. Text sizes are estimated.',
    ],
  ]);
});

test('a piece placed as a use of a symbol, moved and scaled, covers as the painter places it', async (t) => {
  const symbols = { piece: [{ kind: 'circle', x: 0, y: 0, r: 0.5, fill: 'given' }] };
  const r = await lookAt(t, board([text('1', 0.1, 0.1), text('2', 0.5, 0.5), { kind: 'use', symbol: 'piece', x: 0.1, y: 0.145, scale: 0.1, color: 'accent' }], { symbols }));
  assert.deepEqual(canvasLines(r), [
    [
      'the canvas "Board": 1 of its 2 texts is drawn before a shape that reaches over it, so it may be cut on the screen: "1" at 0.1,0.1 is about half under a circle; a scene paints in order: draw a text after what it stands on, or move it clear. Text sizes are estimated.',
    ],
  ]);
});

test('a piece in a group that is moved covers where the group puts it, on a canvas twice as wide as it is high', async (t) => {
  // At the top a y is a share of the height; in a group both axes are in units of the width.
  const r = await lookAt(t, board([text('1', 0.1, 0.2), text('2', 0.5, 0.8), { kind: 'group', x: 0.1, y: 0.29, shapes: [piece(0, 0)] }], { aspect: 2 }));
  assert.deepEqual(canvasLines(r), [
    [
      'the canvas "Board": 1 of its 2 texts is drawn before a shape that reaches over it, so it may be cut on the screen: "1" at 0.1,0.2 is about half under a circle; a scene paints in order: draw a text after what it stands on, or move it clear. Text sizes are estimated.',
    ],
  ]);
});

test('texts wholly under an opaque panel get the second sentence only', async (t) => {
  const r = await lookAt(t, board([text('Score', 0.3, 0.2), text('Level 3', 0.6, 0.2), text('Paused', 0.5, 0.8), { kind: 'rect', x: 0.1, y: 0.1, width: 0.8, height: 0.3, radius: 0.02, fill: 'surface' }]));
  assert.deepEqual(canvasLines(r), [
    [
      'the canvas "Board": 2 of its 3 texts lie wholly under later shapes, such as "Score" at 0.3,0.2 under a rectangle of 80% by 30% of the canvas: nothing is wrong if those are panels meant to cover them. Text sizes are estimated.',
    ],
  ]);
});

test('a text drawn again over the shape that covers it is seen whole: no line', async (t) => {
  const panel = { kind: 'rect', x: 0, y: 0, width: 1, height: 0.3, fill: 'surface' };
  assert.deepEqual(canvasLines(await lookAt(t, board([text('Score', 0.3, 0.1), panel, text('Score', 0.3, 0.1)]))), [[]]);
  // Drawn again elsewhere, it does not stand in for the one under the panel.
  assert.equal(canvasLines(await lookAt(t, board([text('Score', 0.3, 0.1), panel, text('Score', 0.3, 0.6)])))[0]!.length, 1);
});

test('a text under less than the share that counts, or beside a piece, gives no line', async (t) => {
  assert.equal(COVER_SHARE, 0.05);
  // A rectangle over the top 4 percent of the box of "1": at a size of 0.1 the box reaches 0.043 above its anchor and 0.032 below.
  const r = await lookAt(t, board([text('1', 0.5, 0.5), { kind: 'rect', x: 0, y: 0, width: 1, height: 0.457 + 0.075 * 0.04, fill: 'surface' }, piece(0.6, 0.5)]));
  assert.deepEqual(canvasLines(r), [[]]);
  // Over 6 percent of it, the text counts, as about a tenth.
  const six = await lookAt(t, board([text('1', 0.5, 0.5), { kind: 'rect', x: 0, y: 0, width: 1, height: 0.457 + 0.075 * 0.06, fill: 'surface' }]));
  assert.match(canvasLines(six)[0]![0]!, /: "1" at 0\.5,0\.5 is about a tenth under a rectangle;/);
});

test('a canvas gets one line in a look while a piece moves over its numbers on each of 20 acts', async (t) => {
  // Twelve numbers in a row; a piece that starts over the first and moves on by state.x at each act.
  const row = Array.from({ length: 12 }, (_, i) => text(String(i + 10), 0.05 + 0.08 * i, 0.1));
  const scene = `=${JSON.stringify([...row, { ...piece(0, 0.14), x: '$X' }]).replace('"$X"', '0.05 + (state.x - 0.1) * 0.4')}`;
  const r = await lookAt(t, board(scene), Array.from({ length: 20 }, () => ({ press: 'Next' })));
  const lines = canvasLines(r);
  assert.equal(lines.length, 21);
  assert.equal(lines.flat().length, 1, JSON.stringify(lines));
  assert.match(lines[0]![0]!, /^the canvas "Board": 1 of its 12 texts is drawn before a shape that reaches over it, so it may be cut on the screen: "10" at 0\.05,0\.1 is about half under a circle;/);
});

test('a canvas whose first line tells only of texts under a panel gets a second line on the first screen that has a text partly under a piece', async (t) => {
  // The piece comes over "2" once state.x is 0.5, at the second press.
  const scene = `=${JSON.stringify([text('1', 0.2, 0.1), text('2', 0.5, 0.7), { kind: 'rect', x: 0, y: 0, width: 1, height: 0.3, fill: 'surface' }, { ...piece(0, 0.745), x: '$X' }]).replace('"$X"', 'state.x')}`;
  const r = await lookAt(t, board(scene), [{ press: 'Next' }, { press: 'Next' }, { press: 'Next' }, { press: 'Stay' }]);
  const lines = canvasLines(r);
  assert.match(lines[0]![0]!, /^the canvas "Board": 1 of its 2 texts lies wholly under a later shape, "1" at 0\.2,0\.1 under a rectangle of 100% by 30% of the canvas:/);
  assert.deepEqual(lines[1], []);
  assert.equal(lines[2]!.length, 1);
  assert.match(lines[2]![0]!, /^the canvas "Board": 1 of its 2 texts is drawn before a shape that reaches over it, so it may be cut on the screen: "2" at 0\.5,0\.7 is about half under a circle; .* 1 more lies wholly under a later shape, "1" at 0\.2,0\.1/);
  assert.equal(lines.flat().length, 2, JSON.stringify(lines));
});

test('a canvas with more pairs of a text and a later cover than the bound is not checked', async (t) => {
  // 1000 texts, each under the panels drawn after it: exactly the bound is checked, one panel more is not.
  const texts = Array.from({ length: 1000 }, (_, i) => text(String(i % 10), 0.05 + 0.9 * ((i % 40) / 40), 0.05 + 0.9 * (Math.floor(i / 40) / 25), { size: 0.01 }));
  const panels = (n: number) => Array.from({ length: n }, () => ({ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'surface' }));
  assert.equal(MAX_COVER_PAIRS, 1000 * 500);
  const at = await lookAt(t, board([...texts, ...panels(500)]));
  assert.match(canvasLines(at)[0]![0]!, /^the canvas "Board": 1000 of its 1000 texts lie wholly under later shapes/);
  const beyond = await lookAt(t, board([...texts, ...panels(501)]));
  assert.deepEqual(canvasLines(beyond), [[]]);
});

test('create_app, change_app and look_at_app each carry the line', async (t) => {
  const c = await connected(t);
  const covered = 'the canvas "Board": 1 of its 2 texts is drawn before a shape that reaches over it, so it may be cut on the screen: "1" at 0.1,0.1 is about half under a circle;';
  const made = await c.call('create_app', { name: 'board', definition: board([text('1', 0.1, 0.1), text('2', 0.5, 0.5), piece(0.1, 0.145)]), intent: 'a board' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  assert.ok(made.text.includes(`\n- ${covered}`), made.text);
  const changed = await c.call('change_app', { name: 'board', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/0/props/scene/2/x', value: 0.5 }, { op: 'replace', path: '/surfaces/visual/views/home/body/children/0/props/scene/2/y', value: 0.545 }], intent: 'move the piece' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.ok(changed.text.includes('the canvas "Board": 1 of its 2 texts is drawn before a shape that reaches over it, so it may be cut on the screen: "2" at 0.5,0.5'), changed.text);
  const looked = await c.call('look_at_app', { name: 'board', acts: [{ press: 'Stay' }] });
  assert.equal(looked.isError, false, looked.text.slice(0, 400));
  assert.equal(looked.text.split('the canvas "Board": ').length - 1, 1, 'given once while it holds');
  assert.match(looked.text, /problem: the canvas "Board": 1 of its 2 texts is drawn before a shape that reaches over it, so it may be cut on the screen: "2" at 0\.5,0\.5/);
});

test('the line keeps within the length of a problem line, naming fewer texts, and at the longest none of those wholly under', () => {
  const box = { x0: 0, y0: 0, x1: 0.1, y1: 0.1 };
  const long = (i: number) => ({ text: `${'W'.repeat(400)}${i}`, box, x: 0.123456, y: 0.654321, key: String(i) });
  const rounded = { kind: 'rect' as const, x0: 0, y0: 0, x1: 1, y1: 1, r: 0.1 };
  const found = [
    ...Array.from({ length: 4000 }, (_, i) => ({ text: long(i), cover: rounded, share: 0.35, whole: false })),
    ...Array.from({ length: 999 }, (_, i) => ({ text: long(i), cover: rounded, share: 1, whole: true })),
  ];
  const line = coveredLine('L'.repeat(300), 0.1, { texts: 5000, found });
  assert.ok(line.length <= 500, String(line.length));
  assert.match(line, /^the canvas "L+\.\.\.": 4000 of its 5000 texts are drawn before shapes that reach over them, so they may be cut on the screen: "W+\.\.\." at 0\.123,0\.654 is about half under a rectangle, and 3999 more; .* 999 more lie wholly under later shapes: nothing is wrong if those are panels meant to cover them\. Text sizes are estimated\.$/);
  const named = (f: (typeof found)[number], i: number) => ({ ...f, text: { ...f.text, text: String(i + 1) } });
  const short = coveredLine('Board', 1, { texts: 9, found: [found[0]!, found[1]!, found[4000]!].map(named) });
  assert.match(short, /lies wholly under a later shape, "3" at 0\.123,0\.654 under a rectangle of 100% by 100% of the canvas:/);
  assert.match(short, /: "1" at 0\.123,0\.654 is about half under a rectangle, "2" at 0\.123,0\.654 the same;/);
});
