/**
 * The shapes and fields that draw curves, read as the canvas reads them:
 * rounded corners, an ellipse, an arc and its wedge, curved segments of a
 * path, the styles of a line and the weight of a text. Each field the app
 * leaves out takes the value the canvas has always drawn; the hit test finds
 * each shape where it is drawn, rounded corners and curves included; a
 * curved point counts as one point.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hitTest, shapesOf } from '../src/index.ts';
import type { Json } from '@openappdefinition/view';
import { CANVAS_LIMITS } from '@openappdefinition/view';
import { node } from './paint-helpers.ts';

type Raw = Record<string, unknown>;

const shapes = (scene: Raw[]) => shapesOf(node('canvas', { scene: scene as Json }));

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as object)) deepFreeze(x);
  }
  return v;
}

/** The hit test of a scene, as written and frozen as a presenter gives it: both must agree. */
function hit(scene: Raw[], x: number, y: number, aspect = 1): string | null {
  const open = hitTest(scene, x, y, aspect);
  assert.equal(hitTest(deepFreeze(structuredClone(scene)), x, y, aspect), open, `the same scene frozen, at (${x}, ${y})`);
  return open;
}

test('the styles of a line a shape leaves out are those the canvas has always drawn it with', () => {
  const drawn = shapes([
    { kind: 'rect', x: 0, y: 0, width: 1, height: 1 },
    { kind: 'circle', x: 0, y: 0, r: 1 },
    { kind: 'ellipse', x: 0, y: 0, radiusX: 1, radiusY: 1 },
    { kind: 'arc', x: 0, y: 0, radius: 1, from: 0, to: 90 },
    { kind: 'line', x: 0, y: 0, x2: 1, y2: 1 },
    { kind: 'path', points: [{ x: 0, y: 0 }] },
    { kind: 'text', x: 0, y: 0, text: 'A' },
  ]);
  assert.deepEqual(
    drawn.map((s) => [s.kind, s.dash, s.cap, s.join]),
    [
      ['rect', 'solid', 'flat', 'sharp'],
      ['circle', 'solid', 'flat', 'sharp'],
      ['ellipse', 'solid', 'flat', 'sharp'],
      ['arc', 'solid', 'round', 'round'],
      ['line', 'solid', 'round', 'sharp'],
      ['path', 'solid', 'round', 'round'],
      ['text', 'solid', 'flat', 'sharp'],
    ],
  );
  assert.equal(drawn[0]!.radius, 0, 'square corners');
  assert.equal(drawn[6]!.weight, 'body');
  const named = shapes([{ kind: 'line', x: 0, y: 0, x2: 1, y2: 1, dash: 'dotted', cap: 'square', join: 'bevel' }, { kind: 'text', x: 0, y: 0, text: 'A', weight: 'emphasis' }]);
  assert.deepEqual([named[0]!.dash, named[0]!.cap, named[0]!.join, named[1]!.weight], ['dotted', 'square', 'bevel', 'emphasis']);
  const unknown = shapes([{ kind: 'path', points: [{ x: 0, y: 0 }], dash: 'dash-dot', cap: 'butt', join: 'miter' }, { kind: 'text', x: 0, y: 0, text: 'A', weight: 'bold' }, { kind: 'rect', x: 0, y: 0, width: 1, height: 1, radius: -1 }]);
  assert.deepEqual([unknown[0]!.dash, unknown[0]!.cap, unknown[0]!.join, unknown[1]!.weight, unknown[2]!.radius], ['solid', 'round', 'round', 'body', 0], 'a value the canvas does not know is drawn as the default');
});

test('a point keeps the control points of a whole curve, a cubic one before a quadratic one, and nothing else', () => {
  const [path] = shapes([
    {
      kind: 'path',
      points: [
        { x: 0.1, y: 0.1, pressure: 1 },
        { x: 0.2, y: 0.2, cx: 0.3, cy: 0.4 },
        { x: 0.3, y: 0.3, c1x: 0.1, c1y: 0.2, c2x: 0.3, c2y: 0.4, cx: 0.5, cy: 0.5 },
        { x: 0.4, y: 0.4, cx: 0.5 },
        { x: 0.5, y: 0.5, cx: 'a', cy: 0.1 },
        { x: 0.6, y: 0.6, c1x: 0.1, c1y: 0.2, c2x: 0.3, cx: 0.7, cy: Infinity },
      ],
    },
  ]);
  assert.deepEqual(path!.points, [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2, cx: 0.3, cy: 0.4 }, { x: 0.3, y: 0.3, c1x: 0.1, c1y: 0.2, c2x: 0.3, c2y: 0.4 }, { x: 0.4, y: 0.4 }, { x: 0.5, y: 0.5 }, { x: 0.6, y: 0.6 }]);
  assert.equal(path!.curved, true);
  const bentFirst = [{ x: 0.1, y: 0.1, cx: 0.5, cy: 0.9 }, { x: 0.9, y: 0.1 }];
  assert.equal(shapes([{ kind: 'path', points: bentFirst }])[0]!.curved, false, 'the first point bends nothing in an open path');
  assert.equal(shapes([{ kind: 'path', points: bentFirst, closed: true }])[0]!.curved, true, 'it bends the closing segment of a closed one');
  assert.equal(shapes([{ kind: 'path', points: bentFirst.slice(0, 1), closed: true }])[0]!.curved, false, 'a path of one point is a dot');
});

test(`a curved point counts as one point against the ${CANVAS_LIMITS.points} a canvas draws`, () => {
  const curved = Array.from({ length: CANVAS_LIMITS.points - 1 }, (_, i) => ({ x: (i % 100) / 100, y: 0.5, c1x: 0.1, c1y: 0.1, c2x: 0.2, c2y: 0.9 }));
  const drawn = shapes([{ kind: 'path', points: curved }, { kind: 'path', points: [{ x: 0.1, y: 0.1, cx: 0.2, cy: 0.2 }, { x: 0.3, y: 0.3, cx: 0.4, cy: 0.1 }] }]);
  assert.equal(drawn[0]!.points.length, CANVAS_LIMITS.points - 1);
  assert.deepEqual(drawn[1]!.points, [{ x: 0.1, y: 0.1, cx: 0.2, cy: 0.2 }], 'the next path keeps the one point that is left');
});

test('hitTest: a rectangle with rounded corners is hit inside them and not just outside, and its radius is at most half its shorter side', () => {
  const tile = [{ kind: 'rect', id: 'tile', x: 0.2, y: 0.2, width: 0.4, height: 0.4, radius: 0.1 }];
  assert.equal(hit(tile, 0.24, 0.24), 'tile', 'inside the rounded corner');
  assert.equal(hit(tile, 0.215, 0.215), null, 'just outside the rounded corner, inside the square one');
  assert.equal(hit(tile, 0.585, 0.585), null, 'the same at the opposite corner');
  assert.equal(hit(tile, 0.2005, 0.35), 'tile', 'on the straight part of the side');
  assert.equal(hit([{ ...tile[0]!, radius: 0 }], 0.215, 0.215), 'tile', 'square corners');
  const pill = [{ kind: 'rect', id: 'pill', x: 0.2, y: 0.2, width: 0.4, height: 0.2, radius: 1 }];
  assert.equal(hit(pill, 0.25, 0.3), 'pill', 'the end of a pill is a half circle of half its height');
  assert.equal(hit(pill, 0.21, 0.22), null);
  // On a canvas twice as wide as tall the height in units of the width is half: the radius keeps to half of it.
  assert.equal(hit(tile, 0.215, 0.23, 2), null);
  assert.equal(hit(tile, 0.24, 0.26, 2), 'tile');
  const turned = [{ ...tile[0]!, rotation: 45 }];
  assert.equal(hit(turned, 0.4, 0.4 - 0.2 * Math.SQRT2 + 0.03), null, 'a rotated tile is not hit beyond its rounded corner');
  assert.equal(hit(turned, 0.4, 0.4 - 0.2 * Math.SQRT2 + 0.08), 'tile');
});

test('hitTest: an ellipse is hit inside it, turned as its rotation says, its radii both in units of the width', () => {
  const egg = [{ kind: 'ellipse', id: 'egg', x: 0.5, y: 0.5, radiusX: 0.3, radiusY: 0.1 }];
  assert.equal(hit(egg, 0.79, 0.5), 'egg');
  assert.equal(hit(egg, 0.5, 0.58), 'egg');
  assert.equal(hit(egg, 0.5, 0.62), null);
  assert.equal(hit(egg, 0.75, 0.56), null, 'outside the curve, inside the box around it');
  assert.equal(hit([{ ...egg[0]!, rotation: 90 }], 0.5, 0.75), 'egg');
  assert.equal(hit([{ ...egg[0]!, rotation: 90 }], 0.75, 0.5), null);
  assert.equal(hit(egg, 0.5, 0.68, 2), 'egg', 'on a canvas twice as wide as tall, radiusY reaches as far as on the width');
  assert.equal(hit(egg, 0.5, 0.72, 2), null);
  assert.equal(hit([{ ...egg[0]!, radiusY: 0 }], 0.5, 0.5), null, 'an ellipse without height is not hit');
});

test('hitTest: an arc is hit on its line within its angles and at its ends, and a wedge inside it and on its outline when stroked', () => {
  const at = (deg: number, r: number): [number, number] => [0.5 + r * Math.cos((deg * Math.PI) / 180), 0.5 + r * Math.sin((deg * Math.PI) / 180)];
  const arc = { kind: 'arc', id: 'arc', x: 0.5, y: 0.5, radius: 0.3, from: 0, to: 90, strokeWidth: 0.02 };
  assert.equal(hit([arc], ...at(45, 0.3)), 'arc', 'on the line, clockwise from pointing right');
  assert.equal(hit([arc], ...at(45, 0.31)), 'arc', 'within the reach of a line');
  assert.equal(hit([arc], ...at(45, 0.32)), null);
  assert.equal(hit([arc], ...at(135, 0.3)), null, 'beyond its angles');
  assert.equal(hit([arc], ...at(-90, 0.3)), null, 'beyond its angles the other way');
  assert.equal(hit([arc], 0.8, 0.49), 'arc', 'at its end, within the reach of a line');
  assert.equal(hit([arc], 0.6, 0.6), null, 'an arc without a fill is not hit inside');
  const up = { ...arc, from: -90, to: 0 };
  assert.equal(hit([up], ...at(-45, 0.3)), 'arc');
  assert.equal(hit([up], ...at(45, 0.3)), null);
  assert.equal(hit([{ ...arc, from: 270, to: 360 }], ...at(-45, 0.3)), 'arc', 'an angle past a whole turn is the same direction');
  assert.equal(hit([{ ...arc, from: 90, to: 0 }], ...at(45, 0.3)), null, 'to not past from: nothing is drawn');
  assert.equal(hit([{ ...arc, from: 90, to: 90 }], ...at(90, 0.3)), null);
  assert.equal(hit([{ ...arc, from: 0, to: 400 }], ...at(180, 0.3)), 'arc', 'a whole turn or more: the whole circle');
  const wedge = { ...arc, id: 'wedge', fill: 'accent' };
  assert.equal(hit([wedge], 0.6, 0.6), 'wedge', 'inside the wedge');
  assert.equal(hit([wedge], 0.4, 0.4), null, 'inside the circle, beyond its angles');
  assert.equal(hit([wedge], ...at(45, 0.305)), null, 'a wedge without a stroke has no line outside it');
  assert.equal(hit([wedge], 0.65, 0.495), null, 'nor along its sides');
  assert.equal(hit([{ ...wedge, stroke: 'text' }], 0.65, 0.495), 'wedge', 'stroked, it is hit along its sides');
  assert.equal(hit([{ ...wedge, stroke: 'text' }], ...at(45, 0.305)), 'wedge', 'and on its arc');
  assert.equal(hit([{ ...wedge, from: 0, to: 360 }], 0.4, 0.4), 'wedge', 'a whole turn is a disk');
});

test('hitTest: a curved path is hit on its curve, not on the straight line between its points, and inside its curved fill', () => {
  const arch = [{ kind: 'path', id: 'arch', points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5, cx: 0.5, cy: 0.1 }], strokeWidth: 0.01 }];
  assert.equal(hit(arch, 0.5, 0.3), 'arch', 'the top of a quadratic curve is halfway to its control point');
  assert.equal(hit(arch, 0.5, 0.5), null, 'the straight line between its points is not');
  assert.equal(hit(arch, 0.5, 0.1), null, 'nor its control point');
  const wave = [{ kind: 'path', id: 'wave', points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5, c1x: 0.1, c1y: 0.1, c2x: 0.9, c2y: 0.9 }], strokeWidth: 0.01 }];
  assert.equal(hit(wave, 0.225, 0.3875), 'wave', 'a quarter along a cubic curve');
  assert.equal(hit(wave, 0.775, 0.6125), 'wave', 'three quarters along it');
  assert.equal(hit(wave, 0.225, 0.5), null);
  // The top of the curve lies outside the box of its points, but within that of its control points.
  const high = [{ kind: 'path', id: 'high', points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5, cx: 0.5, cy: -0.5 }] }];
  assert.equal(hit(high, 0.5, 0), 'high');
  const dome = { kind: 'path', id: 'dome', points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5, cx: 0.5, cy: 0.1 }], fill: 'accent' };
  assert.equal(hit([dome], 0.5, 0.4), 'dome', 'a path of two points holds an inside when it bends');
  assert.equal(hit([dome], 0.5, 0.55), null);
  const lens = { ...dome, points: [{ x: 0.2, y: 0.5, cx: 0.5, cy: 0.9 }, dome.points[1]!] };
  assert.equal(hit([lens], 0.5, 0.6), null, 'open, the first point bends nothing: the fill closes straight');
  assert.equal(hit([{ ...lens, closed: true }], 0.5, 0.6), 'dome', 'closed, the first point bends the closing segment');
  assert.equal(hit([{ ...lens, closed: true, fill: undefined, strokeWidth: 0.01 }], 0.5, 0.7), 'dome', 'and the line along it');
});

test('hitTest: the topmost named shape of the new kinds is the one reported', () => {
  const scene = [
    { kind: 'rect', id: 'tile', x: 0, y: 0, width: 1, height: 1, radius: 0.1 },
    { kind: 'ellipse', id: 'egg', x: 0.5, y: 0.5, radiusX: 0.3, radiusY: 0.2 },
    { kind: 'arc', id: 'slice', x: 0.5, y: 0.5, radius: 0.2, from: -90, to: 0, fill: 'accent' },
    { kind: 'arc', x: 0.5, y: 0.5, radius: 0.25, from: 0, to: 360, strokeWidth: 0.05 },
  ];
  assert.equal(hit(scene, 0.55, 0.45), 'slice');
  assert.equal(hit(scene, 0.45, 0.55), 'egg', 'beyond the angles of the slice');
  assert.equal(hit(scene, 0.75, 0.5), 'egg', 'a shape without a name is passed over');
  assert.equal(hit(scene, 0.05, 0.5), 'tile');
  assert.equal(hit(scene, 0.01, 0.01), null, 'outside the tile\'s rounded corner');
});
