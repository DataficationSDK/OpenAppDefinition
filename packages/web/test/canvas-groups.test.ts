/**
 * Groups and placed symbols as the painter reads them: a group holds its
 * shapes and a placement the shapes of its symbol, read again for each
 * placement; one nested too deep, a placement of an unknown name and one
 * that closes a circle of symbols are not drawn; the limits count every
 * shape and point as often as it is drawn, as the presenter's model counts
 * them; and the hit test finds a shape inside a group or a placement where
 * it is drawn (moved, turned and scaled) and reports the id of the
 * outermost group or placement with one, or the shape's own.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hitTest, shapesOf } from '../src/index.ts';
import type { CanvasShape } from '../src/index.ts';
import { CANVAS_DEPTH, CANVAS_LIMITS, SceneCounter, symbolTable } from '@openappdefinition/view';
import type { Json } from '@openappdefinition/view';
import { node } from './paint-helpers.ts';

type Raw = Record<string, unknown>;

const canvas = (scene: Raw[], symbols: Record<string, Raw[]> = {}) => node('canvas', { scene: scene as Json, symbols: symbols as Json });

/** Every shape of a tree, those that hold others included. */
function count(shapes: readonly CanvasShape[]): { shapes: number; points: number } {
  let n = 0;
  let p = 0;
  const walk = (list: readonly CanvasShape[]): void => {
    for (const s of list) {
      n++;
      p += s.points.length;
      walk(s.shapes);
    }
  };
  walk(shapes);
  return { shapes: n, points: p };
}

const block: Raw[] = [
  { kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'given' },
  { kind: 'rect', x: 0.1, y: 0.1, width: 0.8, height: 0.2, fill: 'surface' },
];

test('a group holds its shapes and a placement those of its symbol, read again for each placement', () => {
  const [group, use] = shapesOf(canvas([
    { kind: 'group', id: 'g', x: 0.2, y: 0.3, scale: 2, rotation: 30, opacity: 0.5, shapes: [{ kind: 'circle', x: 0, y: 0, r: 0.1 }, { kind: 'use', symbol: 'block' }] },
    { kind: 'use', symbol: 'block', x: 0.5, color: 'danger', scale: -1 },
  ], { block }));
  assert.equal(group!.kind, 'group');
  assert.deepEqual([group!.x, group!.y, group!.scale, group!.rotation, group!.opacity], [0.2, 0.3, 2, 30, 0.5]);
  assert.deepEqual(group!.shapes.map((s) => s.kind), ['circle', 'use']);
  assert.deepEqual(group!.shapes[1]!.shapes.map((s) => s.fill), ['given', 'surface']);
  assert.equal(use!.kind, 'use');
  assert.equal(use!.symbol, 'block');
  assert.equal(use!.color, 'danger');
  assert.equal(use!.scale, 0, 'a scale below 0 draws nothing');
  assert.equal(use!.y, 0, 'a position left out is the origin');
  assert.equal(use!.shapes.length, 2);
});

test('a group or placement nested too deep, a placement of an unknown name and one that closes a circle are not drawn', () => {
  let deep: Raw = { kind: 'rect', x: 0, y: 0, width: 1, height: 1 };
  for (let i = 0; i < CANVAS_DEPTH; i++) deep = { kind: 'group', shapes: [deep] };
  const tooDeep: Raw = { kind: 'group', shapes: [deep] };
  const symbols = { a: [{ kind: 'use', symbol: 'b' }, { kind: 'circle', x: 0, y: 0, r: 1 }], b: [{ kind: 'use', symbol: 'a' }, { kind: 'use', symbol: 'b' }, { kind: 'rect', x: 0, y: 0, width: 1, height: 1 }] };
  const shapes = shapesOf(canvas([deep, tooDeep, { kind: 'use', symbol: 'nowhere' }, { kind: 'use', symbol: 'a' }, { kind: 'use', symbol: 'b' }], symbols));
  const depth = (s: CanvasShape | undefined): number => (s === undefined ? 0 : 1 + depth(s.shapes[0]));
  assert.equal(depth(shapes[0]), CANVAS_DEPTH + 1, `${CANVAS_DEPTH} groups hold one another and a rectangle`);
  assert.equal(depth(shapes[1]), CANVAS_DEPTH, 'the group one deeper is not drawn');
  assert.equal(shapes.length, 4, 'the placement of an unknown name is not drawn');
  assert.deepEqual(shapes[2]!.shapes.map((s) => s.kind), ['circle'], 'a places b, which places a again: a draws its circle alone');
  assert.deepEqual(shapes[3]!.shapes.map((s) => s.kind), ['rect'], 'b places a and itself: both close a circle');
});

test('the limits count every shape and point as often as it is drawn, as the presenter counts them', () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ kind: 'rect', x: i, y: 0, width: 1, height: 1 }));
  const line = { kind: 'path', points: Array.from({ length: 1000 }, (_, i) => ({ x: i / 1000, y: 0.5 })) };
  const cases: [string, Raw[], Record<string, Raw[]>][] = [
    ['600 placements of ten rectangles', Array.from({ length: 600 }, () => ({ kind: 'use', symbol: 'ten' })), { ten }],
    ['60 placements of a path of 1000 points', Array.from({ length: 60 }, () => ({ kind: 'use', symbol: 'line' })), { line: [line] }],
    ['groups of placements of placements', Array.from({ length: 30 }, () => ({ kind: 'group', shapes: [{ kind: 'use', symbol: 'rows' }, line] })), { ten, rows: Array.from({ length: 20 }, () => ({ kind: 'use', symbol: 'ten' })) }],
    ['a small scene', [{ kind: 'use', symbol: 'ten' }, { kind: 'group', shapes: ten }], { ten }],
  ];
  for (const [what, scene, symbols] of cases) {
    const drawn = count(shapesOf(canvas(scene, symbols)));
    const whole = new SceneCounter(symbolTable(symbols as Json)).list(scene as Json[], 0);
    assert.ok(drawn.shapes <= CANVAS_LIMITS.shapes && drawn.points <= CANVAS_LIMITS.points, `${what}: within the limits (${drawn.shapes} shapes, ${drawn.points} points)`);
    assert.equal(drawn.shapes, Math.min(whole.shapes, CANVAS_LIMITS.shapes), `${what}: shapes drawn`);
    if (whole.shapes <= CANVAS_LIMITS.shapes) assert.equal(drawn.points, Math.min(whole.points, CANVAS_LIMITS.points), `${what}: points drawn`);
  }
});

test('a pointer on a shape inside a group or placement is on the outermost group or placement with an id, or on the shape when none has one', () => {
  const symbols = { block, marked: [{ kind: 'use', id: 'inner', symbol: 'block' }] };
  const scene: Raw[] = [
    { kind: 'group', id: 'board', x: 0.1, y: 0.1, shapes: [{ kind: 'rect', id: 'cell', x: 0, y: 0, width: 0.1, height: 0.1 }, { kind: 'use', id: 'piece', symbol: 'block', x: 0.2, y: 0, scale: 0.1 }] },
    { kind: 'group', x: 0.5, y: 0.1, shapes: [{ kind: 'rect', id: 'named', x: 0, y: 0, width: 0.1, height: 0.1 }, { kind: 'rect', x: 0.2, y: 0, width: 0.1, height: 0.1 }, { kind: 'use', symbol: 'marked', x: 0.3, y: 0, scale: 0.1 }] },
    { kind: 'group', id: 'faded', opacity: 0, x: 0.1, y: 0.6, shapes: [{ kind: 'rect', x: 0, y: 0, width: 0.1, height: 0.1 }] },
  ];
  const at = (x: number, y: number): string | null => hitTest(scene, x, y, 1, undefined, symbols);
  assert.equal(at(0.15, 0.15), 'board', 'a shape with an id of its own inside a group with one');
  assert.equal(at(0.35, 0.15), 'board', 'a placement with an id inside a group with one');
  assert.equal(at(0.55, 0.15), 'named', 'a group without an id gives the shape its id');
  assert.equal(at(0.75, 0.15), null, 'and a shape without one is passed over');
  assert.equal(at(0.85, 0.15), 'inner', 'a placement with an id inside a symbol placed without one');
  assert.equal(at(0.15, 0.65), null, 'a group drawn fully transparent is not under the pointer');
  assert.equal(at(0.95, 0.15), null);
  assert.equal(hitTest(scene, 0.35, 0.15, 1), null, 'without the symbols a placement is not drawn');
});

test('a placement is hit where it is drawn: moved, turned around its origin and scaled, the y of its origin a fraction of the height', () => {
  // A bar twice as long as it is high, turned a quarter turn around its origin: it then reaches down from it.
  const symbols = { bar: [{ kind: 'rect', x: 0, y: 0, width: 2, height: 1 }] };
  const scene: Raw[] = [{ kind: 'use', id: 'bar', symbol: 'bar', x: 0.5, y: 0.25, scale: 0.1, rotation: 90 }];
  const aspect = 2;
  // On a canvas twice as wide as high, the origin is at 0.5 of the width and 0.25 of the height, which is 0.125 widths down.
  const at = (x: number, yWidths: number): string | null => hitTest(scene, x, yWidths * aspect, aspect, undefined, symbols);
  assert.equal(at(0.45, 0.125 + 0.15), 'bar', 'below the origin, inside the turned bar');
  assert.equal(at(0.45, 0.125 + 0.25), null, 'past its turned length');
  assert.equal(at(0.6, 0.125 + 0.05), null, 'where it lay before the turn');
});

test('a thin line inside a small group keeps the reach of a line on the canvas', () => {
  const scene: Raw[] = [{ kind: 'group', x: 0.5, y: 0.5, scale: 0.1, shapes: [{ kind: 'line', id: 'l', x: -1, y: 0, x2: 1, y2: 0, strokeWidth: 0.001 }] }];
  assert.equal(hitTest(scene, 0.5, 0.5 + 0.011, 1), 'l', 'within 0.012 of the width');
  assert.equal(hitTest(scene, 0.5, 0.5 + 0.02, 1), null);
});
