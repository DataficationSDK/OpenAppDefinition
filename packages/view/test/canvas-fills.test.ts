/**
 * Gradients and shadows on a canvas in the presenter: they pass through as
 * written; each color a gradient runs through is a token, checked where it is
 * written, and `given` inside a symbol is none; a placement cut short writes
 * the given colors of its gradients out and keeps its shadow; stops are
 * placed as a host draws them; and the design's shadow levels reach the
 * surface in every mode, the default design's where a design names none.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANVAS_LIMITS, designInMode, gradientOf, plainFill, shadowOf } from '../src/index.ts';
import type { Json, ViewNode } from '../src/index.ts';
import { find, open, viewDef } from './helpers.ts';

type Rec = Record<string, unknown>;

function canvas(props: Rec): Rec {
  return { control: 'core:canvas', id: 'cv', props: { label: 'Board', ...props } };
}

const scene = (n: ViewNode): Rec[] => n.props['scene'] as Rec[];

/** A fill that runs from one teal to a deeper one, top to bottom; a new value each time, as a definition holds no shared values. */
const lit = (): Rec => ({ gradient: 'linear', stops: ['category1', 'accent'] });
const shine = (): Rec => ({ gradient: 'linear', angle: 90, stops: [{ color: 'surface', opacity: 0.3 }, { color: 'surface', opacity: 0, at: 0.6 }] });

test('gradients and shadows pass through as written, on every shape that takes them, a group and a placement', async () => {
  const shapes = [
    { kind: 'rect', x: 0, y: 0, width: 0.2, height: 0.2, radius: 0.02, fill: lit(), shadow: 'low' },
    { kind: 'rect', x: 0, y: 0, width: 0.2, height: 0.1, fill: shine() },
    { kind: 'circle', x: 0.5, y: 0.5, r: 0.1, fill: { gradient: 'radial', stops: ['category3', 'info', 'accent'] }, shadow: 'medium' },
    { kind: 'ellipse', x: 0.5, y: 0.5, radiusX: 0.1, radiusY: 0.05, fill: lit() },
    { kind: 'arc', x: 0.5, y: 0.5, radius: 0.1, from: 180, to: 360, fill: lit() },
    { kind: 'path', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], fill: lit(), shadow: 'high' },
    { kind: 'text', x: 0.5, y: 0.5, text: 'Score', fill: lit() },
    { kind: 'line', x: 0, y: 0, x2: 1, y2: 1, stroke: 'text', shadow: 'low' },
    { kind: 'group', x: 0.2, y: 0.2, shadow: 'high', shapes: [{ kind: 'rect', x: 0, y: 0, width: 0.1, height: 0.1, fill: 'surface' }] },
    { kind: 'use', symbol: 'piece', x: 0.5, y: 0.5, scale: 0.1, color: 'category2', shadow: 'medium' },
  ];
  const symbols = { piece: [{ kind: 'rect', x: -0.5, y: -0.5, width: 1, height: 1, fill: { gradient: 'linear', stops: ['given', { color: 'given', opacity: 0.7 }] } }] };
  const { session } = await open(viewDef(canvas({ scene: shapes, symbols })));
  const cv = find(session.current(), 'cv');
  assert.deepEqual(scene(cv), shapes);
  assert.deepEqual(cv.props['symbols'], symbols, 'given is no token, in a stop of a symbol as in a plain fill');
  assert.deepEqual(cv.degraded, []);
});

test('each color a gradient runs through is checked where it is written: an unknown one falls back, and given outside a symbol is unknown', async () => {
  const { session } = await open(viewDef(canvas({
    scene: [
      { kind: 'rect', x: 0, y: 0, width: 0.1, height: 0.1, fill: { gradient: 'linear', stops: ['nonsense', { color: 'missing', opacity: 0.5, at: 0.4 }, 'accent'] } },
      { kind: 'text', x: 0, y: 0, text: 'A', fill: { gradient: 'radial', stops: ['given', 'accent'] } },
    ],
    symbols: { tile: [{ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: { gradient: 'radial', stops: ['given', 'nowhere'] } }] },
  })));
  const cv = find(session.current(), 'cv');
  const s = scene(cv);
  assert.deepEqual(s[0]!['fill'], { gradient: 'linear', stops: ['accent', { color: 'accent', opacity: 0.5, at: 0.4 }, 'accent'] });
  assert.deepEqual(s[1]!['fill'], { gradient: 'radial', stops: ['text', 'accent'] }, 'the color of text falls back to the text color');
  assert.deepEqual((cv.props['symbols'] as Record<string, Rec[]>)['tile']![0]!['fill'], { gradient: 'radial', stops: ['given', 'accent'] });
  assert.ok(cv.degraded.some((d) => d.includes('color token')), cv.degraded.join('; '));
});

test('a placement cut short at the limit writes the given colors of its gradients out and keeps its shadow', async () => {
  const shapes = [
    { kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: { gradient: 'linear', stops: ['given', { color: 'given', opacity: 0.6 }] } },
    { kind: 'text', x: 0, y: 0, text: 'A', fill: { gradient: 'linear', stops: ['given', 'accent'] } },
    { kind: 'circle', x: 0, y: 0, r: 1, fill: 'given' },
  ];
  const filler = Array.from({ length: CANVAS_LIMITS.shapes - 3 }, () => ({ kind: 'circle', x: 0.5, y: 0.5, r: 0.01 }));
  const { session } = await open(viewDef(canvas({ scene: [...filler, { kind: 'use', symbol: 'mark', color: 'danger', shadow: 'high' }, { kind: 'use', symbol: 'mark' }], symbols: { mark: shapes } })));
  const s = scene(find(session.current(), 'cv'));
  const cut = s[CANVAS_LIMITS.shapes - 3]!;
  assert.equal(cut['kind'], 'group');
  assert.equal(cut['shadow'], 'high');
  assert.deepEqual(cut['shapes'], [
    { kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: { gradient: 'linear', stops: ['danger', { color: 'danger', opacity: 0.6 }] } },
    { kind: 'text', x: 0, y: 0, text: 'A', fill: { gradient: 'linear', stops: ['danger', 'accent'] } },
  ]);
});

test('stops are placed as a host draws them, and the plain fill of a gradient is its first stop', () => {
  assert.deepEqual(gradientOf(lit() as Json), { gradient: 'linear', angle: 90, stops: [{ color: 'category1', opacity: 1, at: 0 }, { color: 'accent', opacity: 1, at: 1 }] });
  const placed = gradientOf({ gradient: 'linear', angle: 0, stops: ['a', 'b', { color: 'c', at: 0.8 }, 'd', { color: 'e', at: 0.5 }, 'f'] })!;
  assert.deepEqual(placed.stops.map((s) => Number(s.at.toFixed(4))), [0, 0.4, 0.8, 0.8, 0.8, 1], 'spread evenly between placed stops, and never before the stop ahead');
  assert.equal(gradientOf({ gradient: 'radial', angle: 45, stops: ['a', 'b'] })!.angle, 90, 'a radial gradient has no angle');
  assert.equal(gradientOf({ gradient: 'linear', stops: ['a'] }), undefined);
  assert.equal(gradientOf({ gradient: 'linear', stops: Array.from({ length: 9 }, () => 'a') }), undefined);
  assert.equal(gradientOf({ gradient: 'linear', stops: ['a', { opacity: 1 }] }), undefined);
  assert.equal(gradientOf('accent'), undefined);
  assert.deepEqual(plainFill(shine() as Json), { color: 'surface', opacity: 0.3 });
  assert.deepEqual(plainFill({ gradient: 'conic', stops: ['accent'] }), { color: 'accent', opacity: 1 });
  assert.deepEqual(plainFill('accent'), { color: 'accent', opacity: 1 });
  assert.equal(plainFill({ gradient: 'linear', stops: [] }), undefined);
  assert.equal(shadowOf('medium'), 'medium');
  assert.equal(shadowOf('huge'), undefined);
});

test('the design\'s shadow levels reach the surface, stronger in the dark mode, and a surface carries them in every mode', async () => {
  const { session } = await open(viewDef(canvas({ scene: [] })), { mode: 'dark' });
  const d = session.current().design;
  const light = designInMode(d, null).tokens.shadow!;
  const dark = designInMode(d, 'dark').tokens.shadow!;
  assert.deepEqual(Object.keys(light), ['low', 'medium', 'high']);
  for (const level of ['low', 'medium', 'high']) {
    assert.equal(dark[level]!.offset, light[level]!.offset);
    assert.ok(dark[level]!.opacity > light[level]!.opacity, `${level} is stronger on the dark ground`);
  }
});
