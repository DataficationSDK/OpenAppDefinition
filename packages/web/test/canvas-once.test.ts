/**
 * A scene's shapes that can never change (frozen all the way down, as a
 * presenter's tree is) are made once and given again, and a path among them
 * keeps the box around its points for the hit test. Both give exactly what
 * a scene of the same values that can change gives: the same shapes, and
 * the same answer of the hit test at every point tried.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hitTest, shapesOf } from '../src/index.ts';
import type { Json } from '@openappdefinition/view';
import { node } from './paint-helpers.ts';

type Raw = Record<string, unknown>;

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as object)) deepFreeze(x);
  }
  return v;
}

/** A random number generator with a seed, so every run tries the same scenes. */
function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

/** Scenes of every kind of shape, paths open, closed, filled, curved and of one point, some far outside the canvas. */
function scenes(): Raw[][] {
  const rnd = random(11);
  const out: Raw[][] = [];
  for (let n = 0; n < 12; n++) {
    const scene: Raw[] = [];
    const spread = n % 4 === 3 ? 1e6 : n % 4 === 2 ? 4 : 1;
    for (let i = 0; i < 14; i++) {
      const k = Math.floor(rnd() * 9);
      const at = (): number => (rnd() - 0.2) * spread;
      // Some points bend the segment that ends at them, toward one control point or two.
      const points = Array.from({ length: 1 + Math.floor(rnd() * (i % 3 === 0 ? 1 : 30)) }, () => {
        const bend = n % 2 === 1 ? rnd() : 1;
        return bend < 0.3 ? { x: at(), y: at(), cx: at(), cy: at() } : bend < 0.6 ? { x: at(), y: at(), c1x: at(), c1y: at(), c2x: at(), c2y: at() } : { x: at(), y: at() };
      });
      if (k <= 2) scene.push({ kind: 'path', id: `p${i}`, points, strokeWidth: rnd() * 0.05, ...(k === 1 ? { closed: true } : {}), ...(k === 2 ? { fill: 'accent', ...(rnd() < 0.5 ? { stroke: 'text' } : {}) } : {}) });
      else if (k === 3) scene.push({ kind: 'line', id: `l${i}`, x: rnd(), y: rnd(), x2: rnd(), y2: rnd(), strokeWidth: 0.01 });
      else if (k === 4) scene.push({ kind: 'circle', id: `c${i}`, x: rnd(), y: rnd(), r: rnd() * 0.1 });
      else if (k === 5) scene.push({ kind: 'rect', id: `r${i}`, x: rnd(), y: rnd(), width: rnd() * 0.3, height: rnd() * 0.3, rotation: rnd() * 90 });
      else if (k === 6) scene.push({ kind: 'rect', id: `q${i}`, x: rnd(), y: rnd(), width: rnd() * 0.3, height: rnd() * 0.3, radius: rnd() * 0.2, rotation: rnd() * 90 });
      else if (k === 7) scene.push({ kind: 'ellipse', id: `e${i}`, x: rnd(), y: rnd(), radiusX: rnd() * 0.2, radiusY: rnd() * 0.2, rotation: rnd() * 180 });
      else scene.push({ kind: 'arc', id: `a${i}`, x: rnd(), y: rnd(), radius: rnd() * 0.3, from: rnd() * 720 - 360, to: rnd() * 720 - 360, strokeWidth: rnd() * 0.05, ...(rnd() < 0.5 ? { fill: 'accent', ...(rnd() < 0.5 ? { stroke: 'text' } : {}) } : {}) });
    }
    out.push(scene);
  }
  return out;
}

/** Points to try: a grid over and around the canvas, every point of every path, and points just off them. */
function probes(scene: Raw[], rnd: () => number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let i = -4; i <= 24; i++) for (let j = -4; j <= 24; j++) out.push({ x: i / 20, y: j / 20 });
  for (const s of scene) {
    if (s['kind'] !== 'path') continue;
    for (const p of s['points'] as { x: number; y: number }[]) {
      const d = ((s['strokeWidth'] as number) / 2) * (0.9 + rnd() * 0.25);
      out.push(p, { x: p.x + d, y: p.y }, { x: p.x - 0.0121, y: p.y }, { x: p.x, y: p.y + 0.02 * rnd() }, { x: p.x * 3, y: p.y * 3 });
    }
  }
  return out;
}

test('the hit test gives the same answer for a scene that can never change as for the same scene that can, at every point tried and every aspect', () => {
  const rnd = random(5);
  let tried = 0;
  for (const scene of scenes()) {
    const fixed = deepFreeze(structuredClone(scene));
    const open = structuredClone(scene);
    for (const aspect of [1, 1.6, 0.3, 4]) {
      for (const p of probes(scene, rnd)) {
        assert.equal(hitTest(fixed, p.x, p.y, aspect), hitTest(open, p.x, p.y, aspect), `${JSON.stringify(p)} at aspect ${aspect}`);
        tried++;
      }
    }
  }
  assert.ok(tried > 20000, `${tried} points tried`);
});

test('the shapes of a scene that can never change are the same as those of the same scene that can, are made once and given again, and are frozen', () => {
  for (const scene of scenes()) {
    const fixed = deepFreeze(structuredClone(scene));
    const a = shapesOf(node('canvas', { scene: fixed as Json }));
    const b = shapesOf(node('canvas', { scene: fixed as Json }));
    const c = shapesOf(node('canvas', { scene: structuredClone(scene) as Json }));
    assert.deepEqual(a, c);
    assert.ok(a.every((s, i) => s === b[i] && Object.isFrozen(s) && Object.isFrozen(s.points)), 'made once, frozen');
    assert.ok(c.every((s) => !Object.isFrozen(s)), 'a scene that can change is read again each time');
  }
});

test('a shape made once is made again where the limit of points leaves it fewer points, or where a source is blocked', () => {
  const line = (n: number, at = 0): Raw => ({ kind: 'path', id: `p${at}`, points: Array.from({ length: n }, (_, i) => ({ x: (i % 100) / 100, y: at / 10 })) });
  const second = deepFreeze(line(30000, 1));
  const whole = shapesOf(node('canvas', { scene: deepFreeze([line(10000)] as Json[]).concat([second as Json]) }));
  const cut = shapesOf(node('canvas', { scene: deepFreeze([line(30000)] as Json[]).concat([second as Json]) }));
  assert.equal(whole[1]!.points.length, 30000);
  assert.equal(cut[1]!.points.length, 20000, 'the same path, after more points, keeps fewer');
  assert.equal(shapesOf(node('canvas', { scene: deepFreeze([line(10000)] as Json[]).concat([second as Json]) }))[1], whole[1], 'and with room again, the one made before');
  const image = deepFreeze({ kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'https://img.example.com/a.png' });
  assert.equal(shapesOf(node('canvas', { scene: [image as Json] }))[0]!.source, 'https://img.example.com/a.png');
  assert.equal(shapesOf(node('canvas', { scene: [image as Json] }, { blocked: [{ prop: 'scene', path: '/0/source', code: 'egress.denied' }] }))[0]!.source, undefined);
});

test('a part of a scene that is frozen only on the outside, or holds a getter, is read again each time', () => {
  const inner = { kind: 'path', id: 'p', points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] };
  const outer = Object.freeze({ ...inner });
  const first = shapesOf(node('canvas', { scene: [outer as Json] }))[0]!;
  (inner.points[1] as { x: number }).x = 0.9;
  const second = shapesOf(node('canvas', { scene: [outer as Json] }))[0]!;
  assert.equal(second.points[1]!.x, 0.9, 'a point that changed is read as it is now');
  assert.notEqual(first, second);
  let x = 0.1;
  const getter = Object.freeze({ kind: 'circle', id: 'g', get x() { return x; }, y: 0.5, r: 0.1 });
  assert.equal(shapesOf(node('canvas', { scene: [getter as unknown as Json] }))[0]!.x, 0.1);
  x = 0.7;
  assert.equal(shapesOf(node('canvas', { scene: [getter as unknown as Json] }))[0]!.x, 0.7);
});
