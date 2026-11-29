/**
 * The canvas in the presenter: a path shape passes through as the app wrote
 * it and can be the target of a pointer event; a scene beyond the shapes
 * and path points a canvas draws is cut to what is drawn, counted, and the
 * canvas reported as degraded in words that say how much was left out; the
 * text outline says how many paths and points a scene holds. The shapes and
 * fields that draw curves pass through as written, a curved point counts as
 * one, and control fields that make no curve are told. The outline says
 * the mode a scene keeps with `mode`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANVAS_LIMITS, renderText } from '../src/index.ts';
import type { ViewNode } from '../src/index.ts';
import { code, find, open, state, viewDef } from './helpers.ts';

type Rec = Record<string, unknown>;

function canvas(scene: unknown, extra: Rec = {}): Rec {
  return { control: 'core:canvas', id: 'cv', props: { label: 'Board', scene }, ...extra };
}

const scene = (n: ViewNode): Rec[] => n.props['scene'] as Rec[];
const points = (n: number, at = 0): { x: number; y: number }[] => Array.from({ length: n }, (_, i) => ({ x: ((i + at) % 100) / 100, y: 0.5 }));

test('a path passes through as written, named shapes of it are pointer targets, and the outline counts its points', async () => {
  const stroke = { kind: 'path', id: 'stroke', points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.3 }, { x: 0.4, y: 0.2 }], stroke: 'accent', strokeWidth: 0.006 };
  const shape = { kind: 'path', id: 'shape', points: [{ x: 0.5, y: 0.5 }, { x: 0.9, y: 0.5 }, { x: 0.7, y: 0.9 }], closed: true, fill: 'success' };
  const d = viewDef(canvas([stroke, shape, { kind: 'path', points: [{ x: 0.3, y: 0.3 }, 'not a point', { x: 0.4, y: null }] }]), { state: { hit: { type: 'string?' } } });
  (d as unknown as { surfaces: { visual: { views: { home: { body: Rec } } } } }).surfaces.visual.views.home.body['on'] = { pointer: { set: 'state.hit', to: '=event.target' } };
  const { app, session } = await open(d);
  const cv = find(session.current(), 'cv');
  assert.deepEqual(scene(cv).slice(0, 2), [stroke, shape]);
  assert.deepEqual(cv.degraded, ['2 of the points of a path are not objects with two numbers, x and y, and are not drawn'], 'points that are passed over are told');
  assert.equal(code(await session.event(cv.key, 'pointer', { phase: 'down', x: 0.2, y: 0.3, target: 'stroke' })), 'ok');
  assert.equal(state(app)['hit'], 'stroke');
  assert.equal(code(await session.event(cv.key, 'pointer', { phase: 'move', x: 0.7, y: 0.6, target: 'shape' })), 'ok');
  assert.equal(state(app)['hit'], 'shape');
  // Three paths; the third has one point that is drawn, and two that are passed over.
  assert.ok(renderText(session.current()).includes('3 shape(s), 3 path(s) through 7 point(s)'), renderText(session.current()));
});

test('a color a path names that the design lacks falls back as any shape\'s does', async () => {
  const { session } = await open(viewDef(canvas([{ kind: 'path', points: points(2), stroke: 'nonsense', fill: 'nonsense too' }])));
  const cv = find(session.current(), 'cv');
  assert.equal(scene(cv)[0]!['stroke'], 'text');
  assert.equal(scene(cv)[0]!['fill'], 'accent');
  assert.deepEqual(cv.degraded, ['a color token a prop names does not exist; accent is used instead', 'a color token a prop names does not exist; text is used instead']);
});

test(`beyond ${CANVAS_LIMITS.points} path points the rest is not drawn: a path past the limit keeps the points before it, a later path none, and the canvas says how many were left out`, async () => {
  const first = { kind: 'path', id: 'a', points: [...points(30000), { x: 'bad' }, null] };
  const second = { kind: 'path', id: 'b', points: points(30000, 7) };
  const third = { kind: 'path', id: 'c', points: points(10) };
  const dot = { kind: 'circle', x: 0.5, y: 0.5, r: 0.1 };
  const { session } = await open(viewDef(canvas([first, second, dot, third])));
  const surface = session.current();
  const cv = find(surface, 'cv');
  assert.equal(scene(cv).length, 4, 'every shape is kept');
  assert.deepEqual(scene(cv)[0], first, 'a path within the limit is passed on as written, points that are not drawn included');
  assert.deepEqual(scene(cv)[1], { ...second, points: points(20000, 7) });
  assert.deepEqual(scene(cv)[2], dot);
  assert.deepEqual(scene(cv)[3], { ...third, points: [] });
  const words = '10010 path points are not drawn: a canvas draws at most 5000 shapes and 50000 path points';
  const notPoints = '2 of the points of a path are not objects with two numbers, x and y, and are not drawn';
  assert.deepEqual(cv.degraded, [notPoints, words]);
  assert.ok(surface.diagnostics.some((x) => x.code === 'view.limit' && x.message === words));
  assert.ok(surface.diagnostics.some((x) => x.code === 'view.prop' && x.message === notPoints));
  assert.ok(renderText(surface).includes(`degraded: ${words}`));
});

test(`beyond ${CANVAS_LIMITS.shapes} shapes the rest is not drawn, and is counted with the points left out`, async () => {
  const many = Array.from({ length: CANVAS_LIMITS.shapes }, (_, i) => ({ kind: 'circle', id: `c${i}`, x: 0.5, y: 0.5, r: 0.01 }));
  const one = await open(viewDef(canvas([...many, { kind: 'rect', x: 0, y: 0, width: 1, height: 1 }])));
  const a = find(one.session.current(), 'cv');
  assert.equal(scene(a).length, CANVAS_LIMITS.shapes);
  assert.deepEqual(a.degraded, ['1 shape is not drawn: a canvas draws at most 5000 shapes and 50000 path points']);

  const paths = Array.from({ length: CANVAS_LIMITS.shapes + 2 }, (_, i) => ({ kind: 'path', id: `p${i}`, points: points(11) }));
  const both = await open(viewDef(canvas(paths)));
  const b = find(both.session.current(), 'cv');
  assert.equal(scene(b).length, CANVAS_LIMITS.shapes);
  // 4546 paths of 11 points fill 50006; the 4546th keeps 5 of its 11 points, and the 454 kept after it none: 6 + 454 * 11 left out.
  assert.equal((scene(b)[4545]!['points'] as unknown[]).length, 5);
  assert.equal((scene(b)[4546]!['points'] as unknown[]).length, 0);
  assert.deepEqual(b.degraded, [`2 shapes and ${6 + 454 * 11} path points are not drawn: a canvas draws at most 5000 shapes and 50000 path points`]);
});

test('a scene within the limits is passed on as written and the canvas is not degraded', async () => {
  const exactly = [{ kind: 'path', points: points(CANVAS_LIMITS.points) }];
  const { session } = await open(viewDef(canvas(exactly)));
  const cv = find(session.current(), 'cv');
  assert.deepEqual(scene(cv), exactly);
  assert.deepEqual(cv.degraded, []);
  assert.ok(!session.current().diagnostics.some((x) => x.code === 'view.limit'));
});

test('rounded corners, an ellipse, an arc, curves and stroke styles pass through as written, and their colors fall back as any shape\'s do', async () => {
  const tile = { kind: 'rect', id: 'tile', x: 0.1, y: 0.1, width: 0.3, height: 0.3, radius: 0.04, fill: 'surface', stroke: 'border', dash: 'dashed', cap: 'round', join: 'bevel' };
  const curve = { kind: 'path', id: 'curve', points: [{ x: 0.1, y: 0.8 }, { x: 0.5, y: 0.8, cx: 0.3, cy: 0.5 }, { x: 0.9, y: 0.8, c1x: 0.6, c1y: 1, c2x: 0.8, c2y: 0.5 }], stroke: 'accent' };
  const label = { kind: 'text', x: 0.5, y: 0.5, text: '68%', weight: 'emphasis' };
  const egg = { kind: 'ellipse', id: 'egg', x: 0.7, y: 0.3, radiusX: 0.1, radiusY: 0.06, rotation: 20, fill: 'no such color' };
  const gauge = { kind: 'arc', id: 'gauge', x: 0.5, y: 0.5, radius: 0.2, from: 135, to: 300, stroke: 'no such color either', strokeWidth: 0.02 };
  const { session } = await open(viewDef(canvas([tile, curve, label, egg, gauge])));
  const cv = find(session.current(), 'cv');
  assert.deepEqual(scene(cv).slice(0, 3), [tile, curve, label]);
  assert.deepEqual(scene(cv)[3], { ...egg, fill: 'accent' }, 'the fill of an ellipse falls back to accent');
  assert.deepEqual(scene(cv)[4], { ...gauge, stroke: 'text' }, 'the line of an arc falls back to text');
  assert.deepEqual(cv.degraded, ['a color token a prop names does not exist; accent is used instead', 'a color token a prop names does not exist; text is used instead']);
});

test(`a curved point counts as one point: ${CANVAS_LIMITS.points} curved points are drawn whole, and the outline counts each once`, async () => {
  const curved = (n: number): Rec[] => Array.from({ length: n }, (_, i) => ({ x: (i % 100) / 100, y: 0.5, c1x: 0.1, c1y: 0.2, c2x: 0.3, c2y: 0.4 }));
  const { session } = await open(viewDef(canvas([{ kind: 'path', points: curved(CANVAS_LIMITS.points - 2) }, { kind: 'path', points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2, cx: 0.3, cy: 0.1 }] }])));
  const surface = session.current();
  const cv = find(surface, 'cv');
  assert.deepEqual(cv.degraded, [], 'within the limit');
  assert.equal((scene(cv)[1]!['points'] as unknown[]).length, 2);
  assert.ok(renderText(surface).includes(`2 shape(s), 2 path(s) through ${CANVAS_LIMITS.points} point(s)`), renderText(surface));
  const { session: over } = await open(viewDef(canvas([{ kind: 'path', points: curved(CANVAS_LIMITS.points + 1) }])));
  assert.deepEqual(find(over.current(), 'cv').degraded, ['1 path point is not drawn: a canvas draws at most 5000 shapes and 50000 path points']);
});

test('a point whose control fields make no curve is drawn straight and told, and a whole curve is not', async () => {
  const points = [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2, cx: 0.3 }, { x: 0.3, y: 0.3, c1x: 0.1, c1y: 0.1, c2x: 0.2 }, { x: 0.4, y: 0.4, cx: 0.5, cy: 0.5, c1x: 0.1 }, { x: 0.5, y: 0.5, cx: 0.4, cy: 0.6 }, { x: 0.6, y: 0.6, cx: 0.4, cy: 0.6, c1x: 0.1, c1y: 0.1, c2x: 0.2, c2y: 0.2 }];
  const { session } = await open(viewDef(canvas([{ kind: 'path', points }])));
  const cv = find(session.current(), 'cv');
  assert.deepEqual(scene(cv)[0]!['points'], points, 'the points are passed on as written');
  assert.deepEqual(cv.degraded, ['2 of the points of a path have control fields that make no curve (cx and cy, or c1x, c1y, c2x and c2y, each a number), and the segments ending there are drawn straight']);
  const { session: whole } = await open(viewDef(canvas([{ kind: 'path', points: points.slice(3) }])));
  assert.deepEqual(find(whole.current(), 'cv').degraded, [], 'a quadratic curve given with part of a cubic one is a whole curve');
});

test('the outline says the mode a scene keeps, and nothing of a mode for a scene that follows the page', async () => {
  const shapes = [{ kind: 'rect', x: 0.1, y: 0.1, width: 0.2, height: 0.2, fill: 'text' }];
  for (const [props, said] of [[{ mode: 'light' }, 'drawn in light mode'], [{ mode: 'dark' }, 'drawn in dark mode'], [{}, null]] as const) {
    const d = viewDef({ control: 'core:canvas', id: 'cv', props: { label: 'Board', scene: shapes, ...props } });
    const { session } = await open(d);
    const text = renderText(session.current());
    assert.ok(text.includes('1 shape(s)'), text);
    if (said === null) assert.ok(!text.includes(' mode'), text);
    else assert.ok(text.includes(`1 shape(s) ${said}`), text);
  }
});
