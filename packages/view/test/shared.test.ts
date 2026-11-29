/**
 * Parts of the props the same at every resolve are copied, frozen, checked
 * and written out as text once (`toJsonShared`, `jsonText`, and the type
 * check's memo), and given again: the copy is the same value `toJson`
 * gives, the text the same `JSON.stringify` gives; a tree shares no object
 * with the runtime's state and can change nothing in it; a value a prop
 * holds is still checked against its type, and still has the fallbacks and
 * refusals of every resolve; and a pen move on a board near the canvas's
 * limit of points makes a few hundred new objects, not one for each point.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isKept, jsonText, toJson, toJsonShared } from '../src/json.ts';
import type { Json, ViewNode } from '../src/index.ts';
import { find, open, state, viewDef } from './helpers.ts';

type Rec = Record<string, unknown>;

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as object)) deepFreeze(x);
  }
  return v;
}

/** Values of every kind `toJson` and `JSON.stringify` meet, frozen and not. */
function samples(): unknown[] {
  const deep: Rec = {};
  let at = deep;
  for (let i = 0; i < 80; i++) at = (at['n'] = { i }) as Rec;
  const cyclic: Rec = { a: 1 };
  cyclic['self'] = cyclic;
  const proto = Object.create({ inherited: 1 }) as Rec;
  proto['own'] = 2;
  const getter = Object.freeze({ get x() { return 1; }, y: 2 });
  const out: unknown[] = [
    null, true, 'text', 0, -0, 1.5, NaN, Infinity, undefined,
    [1, undefined, () => 1, Symbol('s'), NaN, -0, 'a', null, [2]],
    { a: 1, b: undefined, c: () => 1, d: Symbol('s'), e: 2n, f: { g: [1, { h: 'i' }] }, '__proto__': { x: 1 } },
    deep, cyclic, proto, getter, new Date(0), new Map([[1, 2]]), Object.assign(Object.create(null) as Rec, { n: 1 }),
    { toJSON: 'not a function', v: 1 }, [, 1, , 2],
    { list: Array.from({ length: 50 }, (_, i) => ({ x: i / 50, y: 1 - i / 50 })), id: 's', '': 'empty key', 'a b': '\ud800' },
  ];
  return [...out, ...out.map((v) => (v === cyclic ? v : deepFreeze(structuredCloneOr(v))))];
}

function structuredCloneOr(v: unknown): unknown {
  try {
    return structuredClone(v);
  } catch {
    return v;
  }
}

test('toJsonShared gives the value toJson gives, once and again, from a previous result or not; the top is new and nothing is shared with the value but kept copies', () => {
  for (const v of samples()) {
    const want = toJson(v);
    const first = toJsonShared(v);
    const again = toJsonShared(v, first);
    assert.deepEqual(first, want);
    assert.deepEqual(again, want);
    assert.deepEqual(toJsonShared(v, toJsonShared(samples()[20])), want, 'a previous result of another value changes nothing');
    const seen = new Set<unknown>();
    const walk = (x: unknown): void => {
      if (x === null || typeof x !== 'object' || seen.has(x)) return;
      seen.add(x);
      for (const y of Object.values(x as object)) walk(y);
    };
    walk(v);
    const check = (x: unknown, top: boolean): void => {
      if (x === null || typeof x !== 'object') return;
      if (top) assert.ok(!Object.isFrozen(x), 'the top is a new object of its own');
      if (seen.has(x)) assert.fail('a copy shares an object with the value copied');
      if (isKept(x)) assert.ok(Object.isFrozen(x), 'a kept copy is frozen');
      for (const y of Object.values(x as object)) check(y, false);
    };
    check(first, true);
    check(again, true);
  }
});

test('a part that can never change is copied once, and a part of a new value that is the same as before is given again', () => {
  const stroke = deepFreeze({ id: 's1', points: Array.from({ length: 100 }, (_, i) => ({ x: i, y: i })) });
  const a = toJsonShared({ scene: [stroke] }) as Rec;
  const b = toJsonShared({ scene: [stroke] }) as Rec;
  assert.notEqual(a, b, 'a new top each time');
  assert.equal((a['scene'] as Json[])[0], (b['scene'] as Json[])[0], 'the frozen part: the very same copy');
  assert.ok(isKept((a['scene'] as Json[])[0]));
  // A value made anew each time (as a map in an expression makes it) with the same members as before: the copy kept before.
  const shape = (n: number): Rec => ({ kind: 'path', id: `p${n}`, points: stroke['points'], stroke: 'text' });
  const one = toJsonShared({ scene: [shape(1), shape(2)] }) as Rec;
  const two = toJsonShared({ scene: [shape(1), shape(3)] }, one as Json) as Rec;
  assert.equal((two['scene'] as Json[])[0], (one['scene'] as Json[])[0], 'the same members: the copy before');
  assert.notEqual((two['scene'] as Json[])[1], (one['scene'] as Json[])[1], 'other members: a copy of its own');
  assert.deepEqual(two, toJson({ scene: [shape(1), shape(3)] }));
  // Only an object frozen all the way down, of data only, is taken to never change.
  const outer = Object.freeze({ inner: { n: 1 } });
  const c = toJsonShared({ v: outer }) as Rec;
  (outer.inner as { n: number }).n = 2;
  assert.deepEqual(toJsonShared({ v: outer }), { v: { inner: { n: 2 } } }, 'a part that changed is copied as it is now');
  assert.deepEqual(c, { v: { inner: { n: 1 } } });
});

test('jsonText writes the text JSON.stringify writes, for every value, kept copies and their texts kept before among them', () => {
  for (const v of samples()) {
    let want: string | undefined;
    try {
      want = JSON.stringify(v);
    } catch (e) {
      assert.throws(() => jsonText(v), { name: (e as Error).name });
      continue;
    }
    assert.equal(jsonText(v), want);
    const copy = toJsonShared(v);
    assert.equal(jsonText(copy), JSON.stringify(copy));
    assert.equal(jsonText({ a: [copy, copy], b: copy }), JSON.stringify({ a: [copy, copy], b: copy }), 'again, from the texts kept');
  }
  const raw = (JSON as unknown as { rawJSON: (t: string) => unknown }).rawJSON('1e3');
  assert.equal(jsonText({ when: new Date(0), raw }), JSON.stringify({ when: new Date(0), raw }));
  const kept = toJsonShared({ v: deepFreeze({ list: [{ x: 1 }] }) });
  const P = Object.prototype as Rec;
  P['toJSON'] = function () {
    return 'changed';
  };
  try {
    assert.equal(jsonText(kept), JSON.stringify(kept), 'a toJSON put on every object is read as JSON.stringify reads it');
  } finally {
    delete P['toJSON'];
  }
});

/** A whiteboard: strokes in shared state, the stroke being drawn in view state, and a scene of one path for each, as an app writes it. */
function whiteboard(strokes: number, per: number): unknown {
  const ink = Array.from({ length: strokes }, (_, n) => ({ id: `s${n}`, color: n % 2 === 0 ? 'text' : 'accent', width: 3, points: Array.from({ length: per }, (_, i) => ({ x: ((i * 7 + n) % 100) / 100, y: ((i * 3 + n * 11) % 100) / 100 })) }));
  const body = {
    control: 'core:canvas',
    id: 'board',
    props: { label: 'Board', aspect: 1.6, scene: "=(state.ink + (view.drawing ? [{id: 'now', color: 'danger', width: 3, points: view.current}] : [])).map(s, {kind: 'path', id: s.id, points: s.points, stroke: s.color, strokeWidth: s.width * 0.002})" },
    on: {
      pointer: [
        { if: "event.phase == 'down'", then: [{ set: 'view.drawing', to: true }, { set: 'view.current', to: '=[{x: event.x, y: event.y}]' }] },
        { if: "event.phase == 'move' && view.drawing", then: [{ append: 'view.current', value: { x: '=event.x', y: '=event.y' } }] },
      ],
    },
  };
  return viewDef(body, {
    types: { Point: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'], additionalProperties: false }, Stroke: { type: 'object', properties: { id: { type: 'string' }, color: { type: 'string' }, width: { type: 'number' }, points: { type: 'array', items: { $ref: '#/types/Point' } } }, required: ['id', 'color', 'width', 'points'], additionalProperties: false } },
    state: { ink: { type: 'Stroke[]', scope: 'shared', initial: ink } },
  }, { home: { title: 'Home', body, state: { current: { type: 'Point[]', initial: [] }, drawing: { type: 'boolean', initial: false } } } });
}

/** The objects in `next` that are not in `before`: what a resolve made anew. */
function made(next: unknown, before: unknown): number {
  const old = new Set<unknown>();
  const collect = (x: unknown): void => {
    if (x === null || typeof x !== 'object' || old.has(x)) return;
    old.add(x);
    for (const y of Object.values(x as object)) collect(y);
  };
  collect(before);
  let n = 0;
  const seen = new Set<unknown>();
  const count = (x: unknown): void => {
    if (x === null || typeof x !== 'object' || seen.has(x) || old.has(x)) return;
    seen.add(x);
    n++;
    for (const y of Object.values(x as object)) count(y);
  };
  count(next);
  return n;
}

test('a pen move on a board of 50000 points makes a few hundred new objects in the tree, not one for each point, and gives the same scene as the strokes say', async () => {
  const { app, session } = await open(whiteboard(499, 100), { schedule: (run: () => void) => run() });
  const key = find(session.current(), 'board').key;
  assert.equal((await session.event(key, 'pointer', { phase: 'down', x: 0.5, y: 0.5, target: null })).ok, true);
  for (let k = 1; k <= 98; k++) assert.equal((await session.event(key, 'pointer', { phase: 'move', x: 0.5 + k / 1000, y: 0.5, target: null })).ok, true);
  const before = session.current();
  assert.equal((await session.event(key, 'pointer', { phase: 'move', x: 0.7, y: 0.6, target: null })).ok, true);
  const after = session.current();
  assert.notEqual(after.revision, before.revision);
  const scene = find(after, 'board').props['scene'] as Rec[];
  const points = scene.reduce((n, s) => n + (s['points'] as unknown[]).length, 0);
  assert.equal(points, 50000, 'the board holds 50000 points');
  assert.deepEqual(find(after, 'board').degraded, [], 'all of them drawn');
  const fresh = made(after, before);
  assert.ok(fresh < 1000, `${fresh} objects made anew`);
  // The scene is what the state says: the strokes as they are, and the stroke being drawn with its new point.
  const ink = state(app)['ink'] as Rec[];
  assert.deepEqual(scene.slice(0, -1), ink.map((s) => ({ kind: 'path', id: s['id'], points: s['points'], stroke: s['color'], strokeWidth: (s['width'] as number) * 0.002 })));
  assert.deepEqual((scene.at(-1)!['points'] as Rec[]).at(-1), { x: 0.7, y: 0.6 });
  // Nothing in the tree is an object of the runtime's state, and nothing in it can be changed.
  const stateObjects = new Set<unknown>();
  const collect = (x: unknown): void => {
    if (x === null || typeof x !== 'object' || stateObjects.has(x)) return;
    stateObjects.add(x);
    for (const y of Object.values(x as object)) collect(y);
  };
  collect(app.snapshot());
  const walk = (x: unknown): void => {
    if (x === null || typeof x !== 'object') return;
    assert.ok(!stateObjects.has(x), 'the tree shares no object with the state');
    assert.ok(Object.isFrozen(x), 'everything in the tree is frozen');
    for (const y of Object.values(x as object)) walk(y);
  };
  walk(find(after, 'board'));
  assert.throws(() => ((scene[0]!['points'] as Rec[])[0] as Rec)['x'] = 9, TypeError);
  assert.deepEqual((state(app)['ink'] as Rec[])[0], ink[0]);
});

test('a scene held in state, as it is, still has its unknown colors replaced and its refused addresses taken out at every resolve, and the state is untouched', async () => {
  const shapes = [
    { kind: 'path', id: 'a', points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }], stroke: 'nonsense' },
    { kind: 'image', id: 'i', x: 0, y: 0, width: 0.5, height: 0.5, source: 'https://elsewhere.example.com/p.png' },
    { kind: 'circle', id: 'c', x: 0.5, y: 0.5, r: 0.1, fill: 'accent' },
  ];
  const body = { control: 'core:canvas', id: 'board', props: { label: 'Board', scene: '=state.scene' } };
  const { app, session } = await open(viewDef(body, { state: { scene: { type: 'any', initial: shapes }, n: { type: 'integer', initial: 0 } }, actions: { bump: { description: 'Counts one more.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } } }), { schedule: (run: () => void) => run() });
  const check = (n: ViewNode): void => {
    const scene = n.props['scene'] as Rec[];
    assert.equal(scene[0]!['stroke'], 'text', 'an unknown color falls back');
    assert.equal(scene[1]!['source'], null, 'a refused address is taken out');
    assert.equal(scene[2]!['fill'], 'accent');
    assert.deepEqual(n.blocked.map((b) => b.path), ['/1/source']);
  };
  const first = find(session.current(), 'board');
  check(first);
  assert.equal((await app.invoke('bump', {}, { surface: null })).ok, true);
  const second = find(session.current(), 'board');
  check(second);
  assert.equal((second.props['scene'] as Json[])[2], (first.props['scene'] as Json[])[2], 'a shape no fallback touched is the copy kept before');
  assert.deepEqual(state(app)['scene'], shapes, 'the state is as the app wrote it');
});

test('a prop of the wrong type is still left out when the same value comes again', async () => {
  const body = { control: 'core:canvas', id: 'board', props: { label: 'Board', scene: '=state.scene' } };
  const wrong = [{ kind: 'path', points: [{ x: 0.1, y: 0.2 }], strokeWidth: 'thick' }];
  const { app, session } = await open(viewDef(body, { state: { scene: { type: 'any', initial: wrong }, n: { type: 'integer', initial: 0 } }, actions: { bump: { description: 'Counts one more.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } } }), { schedule: (run: () => void) => run() });
  for (let i = 0; i < 3; i++) {
    assert.equal(Object.hasOwn(find(session.current(), 'board').props, 'scene') ? JSON.stringify(find(session.current(), 'board').props['scene']) : 'left out', 'left out', `resolve ${i}: the scene of the wrong type is left out`);
    assert.equal((await app.invoke('bump', {}, { surface: null })).ok, true);
  }
});
