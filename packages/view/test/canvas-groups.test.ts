/**
 * Groups, symbols and motion on a canvas in the presenter: they pass through
 * as written; a shape of a symbol may name the color `given`, which is no
 * token, while anywhere else an unknown color falls back; the ids of groups,
 * placements and the shapes in them are pointer targets; the limits count
 * every shape and point as often as it is drawn, a placement cut short being
 * written out as a group in its colors; placements of unknown names, circles
 * of symbols, nesting past the depth and motions past the longest are told;
 * an image in a symbol is an address the egress rule applies to; and the
 * text outline names groups and placements with what they hold.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANVAS_DEPTH, CANVAS_LIMITS, MOTION_LONGEST, SceneCounter, motionMs, motionOf, renderText, symbolTable } from '../src/index.ts';
import type { ViewNode } from '../src/index.ts';
import { CORE, FakeProvider, code, find, open, state, viewDef } from './helpers.ts';

type Rec = Record<string, unknown>;

function canvas(props: Rec, extra: Rec = {}): Rec {
  return { control: 'core:canvas', id: 'cv', props: { label: 'Board', ...props }, ...extra };
}

const scene = (n: ViewNode): Rec[] => n.props['scene'] as Rec[];

/** A block of a game: its body in the color of the placement, a light edge and a shade. */
const block = [
  { kind: 'rect', x: 0, y: 0, width: 1, height: 1, radius: 0.12, fill: 'given' },
  { kind: 'rect', x: 0.1, y: 0.1, width: 0.8, height: 0.18, radius: 0.08, fill: 'surface', opacity: 0.35 },
  { kind: 'rect', x: 0.1, y: 0.72, width: 0.8, height: 0.18, radius: 0.08, fill: 'text', opacity: 0.2 },
];

test('a group, a placement and the symbols pass through as written, and their ids and the ids inside them are pointer targets', async () => {
  const symbols = { block, piece: [{ kind: 'use', symbol: 'block', x: 0, y: 0, color: 'given' }, { kind: 'use', id: 'tip', symbol: 'block', x: 1, y: 0 }] };
  const shapes = [
    { kind: 'group', id: 'board', x: 0.1, y: 0.1, scale: 0.05, rotation: 15, opacity: 0.9, shapes: [{ kind: 'use', symbol: 'block', x: 0, y: 0, color: 'danger' }] },
    { kind: 'group', x: 0.5, y: 0.5, shapes: [{ kind: 'circle', id: 'dot', x: 0, y: 0, r: 0.05, fill: 'accent' }] },
    { kind: 'use', id: 'falling', symbol: 'piece', x: 0.6, y: 0.2, scale: 0.05, color: 'success', motion: { over: 'PT0.3S', ease: 'linear' } },
  ];
  const d = viewDef(canvas({ scene: shapes, symbols, motion: 'standard' }), { state: { hit: { type: 'string?' } } });
  (d as unknown as { surfaces: { visual: { views: { home: { body: Rec } } } } }).surfaces.visual.views.home.body['on'] = { pointer: { set: 'state.hit', to: '=event.target' } };
  const { app, session } = await open(d);
  const cv = find(session.current(), 'cv');
  assert.deepEqual(scene(cv), shapes);
  assert.deepEqual(cv.props['symbols'], symbols, 'given is no token, and a shape of a symbol keeps it');
  assert.equal(cv.props['motion'], 'standard');
  assert.deepEqual(cv.degraded, []);
  for (const target of ['board', 'dot', 'falling', 'tip']) {
    assert.equal(code(await session.event(cv.key, 'pointer', { phase: 'down', x: 0.5, y: 0.5, target })), 'ok', target);
    assert.equal(state(app)['hit'], target);
  }
  assert.equal(code(await session.event(cv.key, 'pointer', { phase: 'down', x: 0.5, y: 0.5, target: 'nothing' })), 'action.invalidInput');
  const text = renderText(session.current());
  assert.ok(text.includes('3 shape(s), 2 group(s) holding 2 shape(s), 1 use(s) of "block" of 3 shape(s), 1 use(s) of "piece" of 2 shape(s), 16 shape(s) drawn in all'), text);
});

test('an unknown color falls back in a group, in a symbol and as a placement\'s color, and given outside a symbol is an unknown color', async () => {
  const { session } = await open(viewDef(canvas({
    scene: [
      { kind: 'group', shapes: [{ kind: 'rect', x: 0, y: 0, width: 0.1, height: 0.1, fill: 'nonsense' }] },
      { kind: 'use', symbol: 'tile', color: 'no such color' },
      { kind: 'rect', x: 0, y: 0, width: 0.1, height: 0.1, fill: 'given' },
    ],
    symbols: { tile: [{ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'given', stroke: 'missing' }] },
  })));
  const cv = find(session.current(), 'cv');
  const s = scene(cv);
  assert.equal(((s[0]!['shapes'] as Rec[])[0]!)['fill'], 'accent');
  assert.equal(s[1]!['color'], 'accent');
  assert.equal(s[2]!['fill'], 'accent', 'given names the color of a placement only inside a symbol');
  const tile = (cv.props['symbols'] as Record<string, Rec[]>)['tile']![0]!;
  assert.equal(tile['fill'], 'given');
  assert.equal(tile['stroke'], 'text');
});

test('the limit of shapes counts every placement and the shapes of its symbol each time: the placement that crosses it is written out as a group in its colors', async () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ kind: 'rect', x: i, y: 0, width: 1, height: 1, fill: i % 2 === 0 ? 'given' : 'surface', ...(i === 3 ? { stroke: 'given' } : {}) }));
  const uses = Array.from({ length: 600 }, (_, i) => ({ kind: 'use', id: `u${i}`, symbol: 'ten', x: (i % 30) / 30, y: Math.floor(i / 30) / 20, scale: 0.003, rotation: 90, color: 'danger' }));
  const { session } = await open(viewDef(canvas({ scene: uses, symbols: { ten } })));
  const cv = find(session.current(), 'cv');
  const s = scene(cv);
  // Each placement is 11 shapes: 454 fit whole (4994), and the 455th draws itself and 5 of its rectangles.
  assert.equal(s.length, 455);
  assert.deepEqual(s.slice(0, 454), uses.slice(0, 454), 'the placements that fit are passed on as written');
  const cut = s[454]!;
  assert.deepEqual(Object.keys(cut).sort(), ['id', 'kind', 'rotation', 'scale', 'shapes', 'x', 'y']);
  assert.equal(cut['kind'], 'group');
  assert.equal(cut['id'], 'u454');
  assert.equal(cut['rotation'], 90);
  assert.deepEqual(cut['shapes'], ten.slice(0, 5).map((r) => ({ ...r, fill: r.fill === 'given' ? 'danger' : r.fill, ...(r.stroke === 'given' ? { stroke: 'danger' } : {}) })));
  const words = `1600 shapes are not drawn: a canvas draws at most ${CANVAS_LIMITS.shapes} shapes and ${CANVAS_LIMITS.points} path points`;
  assert.deepEqual(cv.degraded, [words]);
});

test('a placement without a color cut short gives its shapes the colors their fields have by default', async () => {
  const shapes = [
    { kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'given', stroke: 'given' },
    { kind: 'text', x: 0, y: 0, text: 'A', fill: 'given' },
    { kind: 'use', symbol: 'inner', color: 'given' },
  ];
  const filler = Array.from({ length: CANVAS_LIMITS.shapes - 3 }, () => ({ kind: 'circle', x: 0.5, y: 0.5, r: 0.01 }));
  const { session } = await open(viewDef(canvas({ scene: [...filler, { kind: 'use', symbol: 'mark' }], symbols: { mark: shapes, inner: [{ kind: 'circle', x: 0, y: 0, r: 1, fill: 'given' }] } })));
  const cut = scene(find(session.current(), 'cv')).at(-1)!;
  assert.deepEqual(cut['shapes'], [{ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'accent', stroke: 'text' }, { kind: 'text', x: 0, y: 0, text: 'A', fill: 'text' }]);
});

test('the limit of points counts the points of a symbol\'s path each time it is placed', async () => {
  const line = { kind: 'path', points: Array.from({ length: 1000 }, (_, i) => ({ x: i / 1000, y: 0.5 })), stroke: 'given' };
  const uses = Array.from({ length: 60 }, () => ({ kind: 'use', symbol: 'line', color: 'accent' }));
  const { session } = await open(viewDef(canvas({ scene: uses, symbols: { line: [line] } })));
  const cv = find(session.current(), 'cv');
  const s = scene(cv);
  assert.equal(s.length, 60, 'every placement is drawn, as 120 shapes are within the limit of shapes');
  assert.deepEqual(s.slice(0, 50), uses.slice(0, 50));
  for (const later of s.slice(50)) assert.deepEqual(later, { kind: 'group', shapes: [{ ...line, stroke: 'accent', points: [] }] }, 'a later path draws none of its points');
  assert.deepEqual(cv.degraded, [`10000 path points are not drawn: a canvas draws at most ${CANVAS_LIMITS.shapes} shapes and ${CANVAS_LIMITS.points} path points`]);
});

test('a placement of an unknown name, a circle of symbols, nesting past the depth and a motion past the longest are told', async () => {
  let deep: Rec = { kind: 'rect', x: 0, y: 0, width: 1, height: 1 };
  for (let i = 0; i <= CANVAS_DEPTH; i++) deep = { kind: 'group', shapes: [deep] };
  const { session } = await open(viewDef(canvas({
    scene: [
      { kind: 'use', symbol: 'nowhere' },
      { kind: 'use', symbol: 'a' },
      deep,
      { kind: 'rect', x: 0, y: 0, width: 1, height: 1, motion: { over: 'PT9S' } },
      { kind: 'rect', x: 0, y: 0, width: 1, height: 1, motion: 'quick' },
      { kind: 'rect', x: 0, y: 0, width: 1, height: 1, motion: 'none' },
    ],
    symbols: { a: [{ kind: 'use', symbol: 'b' }], b: [{ kind: 'use', symbol: 'a' }, { kind: 'use', symbol: 'b' }] },
    motion: { over: 'PT1M', ease: 'linear' },
  })));
  const cv = find(session.current(), 'cv');
  assert.deepEqual(cv.degraded, [
    '1 placement names a symbol the canvas\'s symbols do not hold, and is not drawn',
    '1 placement of a symbol places that symbol inside itself, directly or through other symbols, and is not drawn',
    `1 group or placement is nested more than ${CANVAS_DEPTH} deep, and is not drawn`,
    `2 motions are longer than ${MOTION_LONGEST / 1000} seconds, and are drawn over ${MOTION_LONGEST / 1000} seconds`,
  ]);
  assert.equal(scene(cv).length, 6, 'what is not drawn is still passed on as written, within the limits');
});

test('a motion token the design lacks moves as standard does, and the canvas is told', async () => {
  const { session } = await open(viewDef(canvas({ scene: [{ kind: 'rect', id: 'r', x: 0, y: 0, width: 1, height: 1, motion: 'bouncy' }], motion: 'slow' })));
  const cv = find(session.current(), 'cv');
  assert.equal(scene(cv)[0]!['motion'], 'standard');
  assert.equal(cv.props['motion'], 'slow');
  assert.deepEqual(cv.degraded, ['a motion token a prop names does not exist; standard is used instead']);
});

test('motions as a scene writes them, and durations of hours, minutes and seconds', () => {
  assert.deepEqual(motionOf('none'), { kind: 'none' });
  assert.deepEqual(motionOf('quick'), { kind: 'token', name: 'quick' });
  assert.deepEqual(motionOf({ over: 'PT0.3S', ease: 'linear' }), { kind: 'over', ms: 300, ease: 'linear', longer: false });
  assert.deepEqual(motionOf({ over: 'PT1M' }), { kind: 'over', ms: MOTION_LONGEST, ease: 'smooth', longer: true });
  for (const bad of [{ over: 'P1D' }, { over: 'PT' }, { over: 'PT1S', ease: 'bouncy' }, 'two words', 3, null]) assert.equal(motionOf(bad as never), undefined, JSON.stringify(bad));
  assert.equal(motionMs('PT1H2M3.5S'), 3723500);
  assert.equal(motionMs('PT0S'), 0);
});

test('counting what a scene draws follows the size of the scene and its symbols, however many times they place one another', () => {
  // Each symbol places the one before it ten times: drawn whole, the last would be ten to the power of the depth.
  const symbols: Record<string, Rec[]> = { s0: [{ kind: 'rect', x: 0, y: 0, width: 1, height: 1 }] };
  for (let i = 1; i < 40; i++) symbols[`s${i}`] = Array.from({ length: 10 }, () => ({ kind: 'use', symbol: `s${i - 1}` }));
  const counter = new SceneCounter(symbolTable(symbols as never));
  const started = performance.now();
  const c = counter.list([{ kind: 'use', symbol: 's39' }] as never, 0);
  assert.ok(performance.now() - started < 200, 'counted at once');
  // Four levels are drawn: the placement of s39, ten of s38, a hundred of s37 and a thousand of s36; the placements inside s36 are too deep.
  assert.deepEqual(c, { shapes: 1 + 10 + 100 + 1000 + 10000, points: 0, unknown: 0, circles: 0, deep: 10000 });
});

test('an image in a symbol or a group is an address the egress rule applies to', async () => {
  const http = new FakeProvider('com.example.http', 'org.openappdefinition.core:http', { get: () => ({ status: 200, headers: {} }) });
  const definition = viewDef(canvas({
    scene: [{ kind: 'group', shapes: [{ kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'https://elsewhere.example.com/a.png' }] }, { kind: 'use', symbol: 'pic/one' }],
    symbols: { 'pic/one': [{ kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'https://img.example.com/b.png' }, { kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'https://elsewhere.example.com/c.png' }] },
  }), {
    uses: { catalogs: { core: CORE } },
    capabilities: { cdn: { contract: 'core:http', description: 'Pictures.', config: { origin: 'https://img.example.com' } } },
    grants: { pictures: { capability: 'cdn', scopes: ['http.read'], reason: 'Show pictures.' } },
  });
  const { session } = await open(definition, {}, { providers: [http] });
  const cv = find(session.current(), 'cv');
  const pic = (cv.props['symbols'] as Record<string, Rec[]>)['pic/one']!;
  assert.equal(pic[0]!['source'], 'https://img.example.com/b.png');
  assert.equal(pic[1]!['source'], null);
  assert.equal(((scene(cv)[0]!['shapes'] as Rec[])[0]!)['source'], null);
  assert.deepEqual(cv.blocked.map((b) => `${b.prop} ${b.path}`).sort(), ['scene /0/shapes/0/source', 'symbols /pic~1one/1/source']);
});
