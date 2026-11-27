/**
 * The diagram's layout, without a browser: a measuring function of the
 * test's own stands in for the page's fonts. For every scene of the look
 * page and three widths: boxes never overlap, each lies inside its band and
 * every band inside the width, no line runs through a box other than its
 * ends, lines that run side by side never share a lane, and labels sit on
 * neither a box nor another label. A loop ends, the same input gives the
 * same layout, the bounds hold, and text is wrapped and cut by the measure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIAGRAM_BOUNDS, DIAGRAM_SIZES, ellipsize, intersects, layoutDiagram, segments, wrapText } from '../src/controls/diagram-layout.ts';
import type { DiagramInput, DiagramLayout, Font, Measure, Point, Rect } from '../src/controls/diagram-layout.ts';
import { DIAGRAM_SCENES, largest } from '../look/diagram-scenes.ts';
import { SceneState } from '../look/session.ts';

/** A plain measure: each character as wide as a typical letter of the font. */
const measure: Measure = (text: string, font: Font) => [...text].length * (font === 'label' ? 8.2 : font === 'band' ? 7.6 : 6.7);
const WIDTHS = [1280, 720, 390];

function inputOf(scene: string): DiagramInput {
  const root = DIAGRAM_SCENES[scene]!(new SceneState()).root;
  const node = root.children.find((c) => c.control?.endsWith(':diagram') && Array.isArray(c.props['boxes']) && (c.props['boxes'] as unknown[]).length > 0)!;
  const p = node.props as unknown as DiagramInput;
  return { boxes: p.boxes, connections: p.connections, groups: p.groups };
}

const SCENES = ['diagram', 'diagramFlow', 'diagramCycle', 'diagramKinds', 'diagramLong', 'diagramLargest'];

const inside = (inner: Rect, outer: Rect): boolean => inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01 && inner.x + inner.w <= outer.x + outer.w + 0.01 && inner.y + inner.h <= outer.y + outer.h + 0.01;
const shrink = (r: Rect, d: number): Rect => ({ x: r.x + d, y: r.y + d, w: r.w - 2 * d, h: r.h - 2 * d });

/** Whether a horizontal or vertical segment passes through the inside of a rectangle. */
function through(p: Point, q: Point, r: Rect): boolean {
  const s = { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x) || 0.001, h: Math.abs(q.y - p.y) || 0.001 };
  return intersects(s, shrink(r, 1));
}

function problems(l: DiagramLayout): string[] {
  const out: string[] = [];
  const area: Rect = { x: 0, y: 0, w: l.width, h: l.height };
  l.boxes.forEach((a, i) => {
    if (!inside(a, area)) out.push(`box ${a.id} lies outside the drawing`);
    for (const b of l.boxes.slice(i + 1)) if (intersects(a, b)) out.push(`boxes ${a.id} and ${b.id} overlap`);
    const band = l.bands.find((x) => x.id === a.group);
    if (l.bands.length > 0 && (band === undefined || !inside(a, band))) out.push(`box ${a.id} is not inside its band`);
  });
  for (const band of l.bands) {
    if (!inside(band, area)) out.push(`band ${band.id} lies outside the width`);
    if (band.name !== null && !inside(band.name, band)) out.push(`the name of band ${band.id} lies outside its band`);
    for (const b of l.boxes) if (band.name !== null && intersects(band.name, b)) out.push(`the name of band ${band.id} collides with box ${b.id}`);
  }
  for (const c of l.connections) {
    for (const [p, q] of segments(c.points)) {
      if (p.x !== q.x && p.y !== q.y) out.push(`connection ${c.index} has a slanted run`);
      for (const b of l.boxes) if (b.id !== c.from && b.id !== c.to && through(p, q, b)) out.push(`connection ${c.from}>${c.to} runs through box ${b.id}`);
    }
    const a = l.boxes.find((b) => b.id === c.from)!;
    const z = l.boxes.find((b) => b.id === c.to)!;
    const onEdge = (pt: Point, r: Rect): boolean => (Math.abs(pt.x - r.x) < 0.6 || Math.abs(pt.x - r.x - r.w) < 0.6 || Math.abs(pt.y - r.y) < 0.6 || Math.abs(pt.y - r.y - r.h) < 0.6) && inside({ x: pt.x, y: pt.y, w: 0, h: 0 }, r);
    if (!onEdge(c.points[0]!, a)) out.push(`connection ${c.index} does not start on the edge of ${a.id}`);
    if (!onEdge(c.points[c.points.length - 1]!, z)) out.push(`connection ${c.index} does not end on the edge of ${z.id}`);
    if (c.tag !== null) {
      if (!inside(c.tag, area)) out.push(`the label of connection ${c.index} lies outside the drawing`);
      for (const b of l.boxes) if (intersects(c.tag, b)) out.push(`the label of connection ${c.index} lies over box ${b.id}`);
      const own = segments(c.points).some(([p, q]) => intersects({ x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x) || 0.001, h: Math.abs(q.y - p.y) || 0.001 }, c.tag!));
      if (!own) out.push(`the label of connection ${c.index} is not on its line`);
    }
  }
  // Lanes: runs of two connections never lie along each other.
  const runs = l.connections.flatMap((c) => segments(c.points).map(([p, q]) => ({ c: c.index, p, q })));
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const r = runs[i]!;
      const s = runs[j]!;
      if (r.c === s.c) continue;
      const vertical = (u: { p: Point; q: Point }): boolean => u.p.x === u.q.x;
      if (vertical(r) !== vertical(s)) continue;
      const [a1, a2, b1, b2, k1, k2] = vertical(r) ? [r.p.y, r.q.y, s.p.y, s.q.y, r.p.x, s.p.x] : [r.p.x, r.q.x, s.p.x, s.q.x, r.p.y, s.p.y];
      if (Math.abs(k1 - k2) > 0.5) continue;
      const overlap = Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2));
      if (overlap > 1) out.push(`connections ${r.c} and ${s.c} share a lane for ${Math.round(overlap)} pixels`);
    }
  }
  const tags = l.connections.filter((c) => c.tag !== null);
  tags.forEach((a, i) => {
    for (const b of tags.slice(i + 1)) if (intersects(a.tag!, b.tag!)) out.push(`the labels of connections ${a.index} and ${b.index} overlap`);
  });
  return out;
}

for (const scene of SCENES) {
  test(`${scene}: at 1280, 720 and 390 pixels nothing overlaps, lines keep to their lanes and clear of other boxes`, () => {
    const input = inputOf(scene);
    for (const width of WIDTHS) {
      const l = layoutDiagram(input, width, measure);
      assert.equal(l.width, width);
      assert.equal(l.boxes.length, Math.min(input.boxes.length, DIAGRAM_BOUNDS.boxes));
      assert.deepEqual(problems(l), [], `${scene} at ${width}`);
    }
  });
}

test('the bands are the groups in order, beside their names at 1280 and under them at 390, and the drawing fits the width', () => {
  const input = inputOf('diagram');
  const wide = layoutDiagram(input, 1280, measure);
  assert.deepEqual(wide.bands.map((b) => b.id), (input.groups ?? []).map((g) => g.id));
  assert.equal(wide.narrow, false);
  for (const band of wide.bands) {
    const first = wide.boxes.filter((b) => b.group === band.id);
    assert.ok(band.name!.x + band.name!.w < Math.min(...first.map((b) => b.x)), `the name of ${band.id} sits beside its boxes`);
  }
  assert.ok(wide.bands.every((b, i) => i === 0 || b.y > wide.bands[i - 1]!.y), 'bands go down the page in the order given');
  const narrow = layoutDiagram(input, 390, measure);
  assert.equal(narrow.narrow, true);
  for (const band of narrow.bands) {
    const first = narrow.boxes.filter((b) => b.group === band.id);
    assert.ok(band.name!.y + band.name!.h <= Math.min(...first.map((b) => b.y)), `the name of ${band.id} sits above its boxes`);
  }
  // At 390 a band of ten wraps into rows; at 1280 the same band takes fewer rows.
  const rowsOf = (l: DiagramLayout): number => new Set(l.boxes.filter((b) => b.group === 'outside').map((b) => b.row)).size;
  assert.ok(rowsOf(narrow) > rowsOf(wide), `${rowsOf(narrow)} rows at 390, ${rowsOf(wide)} at 1280`);
  assert.ok(narrow.columns >= 2, 'a phone still shows two boxes side by side');
  for (const l of [wide, narrow]) for (const b of l.boxes) assert.ok(b.x + b.w <= l.width && b.h >= 44, 'every box fits the width and is a target of at least 44 pixels');
});

test('without groups a box sits below what leads to it, and a loop is drawn going back up and ends', () => {
  const l = layoutDiagram(inputOf('diagramCycle'), 1280, measure);
  const row = (id: string): number => l.boxes.find((b) => b.id === id)!.row;
  assert.ok(row('new') < row('triage') && row('triage') < row('work') && row('work') < row('wait') && row('work') < row('solved') && row('solved') < row('closed'));
  const back = l.connections.find((c) => c.from === 'solved' && c.to === 'triage')!;
  assert.ok(back.points[0]!.y > back.points[back.points.length - 1]!.y, 'the connection that closes the loop goes up');
  // Every box leads to every other: the layout still ends.
  const ids = Array.from({ length: 9 }, (_, i) => `n${i}`);
  const dense = layoutDiagram({ boxes: ids.map((id) => ({ id, label: id })), connections: ids.flatMap((a) => ids.map((b) => ({ from: a, to: b }))) }, 900, measure);
  assert.equal(dense.boxes.length, 9);
  assert.equal(dense.connections.length, 81);
  assert.deepEqual(problems(dense).filter((p) => !p.includes('share a lane')), []);
});

test('the same input gives the same layout', () => {
  for (const scene of SCENES) {
    const input = inputOf(scene);
    const a = JSON.stringify(layoutDiagram(input, 720, measure));
    const b = JSON.stringify(layoutDiagram(structuredClone(input), 720, measure));
    assert.equal(a, b, scene);
  }
});

test('only 60 boxes, 120 connections and 12 groups are drawn, and what is left out is counted', () => {
  const big = largest();
  const groups = [...(big.groups as unknown as DiagramInput['groups'])!, { id: 'g12', label: 'More' }, { id: 'g13', label: 'Even more' }];
  const boxes = [...(big.boxes as unknown as DiagramInput['boxes']), { id: 'x1', label: 'Extra', group: 'g12' }, { id: 'x2', label: 'Extra' }];
  const connections = [...(big.connections as unknown as DiagramInput['connections']), { from: 'b0-0', to: 'b0-2' }, { from: 'x1', to: 'b0-0' }];
  const l = layoutDiagram({ boxes, connections, groups }, 1280, measure);
  assert.equal(l.boxes.length, DIAGRAM_BOUNDS.boxes);
  assert.equal(l.connections.length, DIAGRAM_BOUNDS.connections);
  assert.equal(l.bands.length, DIAGRAM_BOUNDS.groups);
  assert.deepEqual(l.leftOut, { boxes: 2, connections: 2, groups: 2 });
});

test('the largest diagram is laid out quickly', () => {
  const input = largest() as unknown as DiagramInput;
  const times: number[] = [];
  for (const width of WIDTHS) {
    const t0 = performance.now();
    layoutDiagram(input, width, measure);
    times.push(performance.now() - t0);
  }
  // The time on this machine is reported; the bound only catches a layout that has stopped ending in reasonable time.
  console.log(`largest diagram: ${times.map((t) => `${Math.round(t)} ms`).join(', ')} at ${WIDTHS.join(', ')} pixels`);
  assert.ok(Math.max(...times) < 2000);
});

test('words are wrapped at spaces to two lines and cut with an ellipsis after that, by the measuring function', () => {
  assert.deepEqual(wrapText('Agent endpoint', 70, 2, 'label', measure), ['Agent', 'endpoint']);
  assert.deepEqual(wrapText('Short', 100, 2, 'label', measure), ['Short']);
  const cut = wrapText('Self-service customer account management portal', 100, 2, 'label', measure);
  assert.equal(cut.length, 2);
  assert.ok(cut[1]!.endsWith('…'));
  for (const line of cut) assert.ok(measure(line, 'label') <= 100);
  // One word wider than the line is broken inside the word.
  const word = wrapText('Supercalifragilisticexpialidocious', 100, 2, 'label', measure);
  assert.equal(word.length, 2);
  assert.ok(word.every((line) => measure(line, 'label') <= 100));
  assert.equal(ellipsize('fits', 100, 'tag', measure), 'fits');
  assert.ok(ellipsize('a label far too long for its plate', 80, 'tag', measure).endsWith('…'));
  // In a box: at most two lines of label and two of detail, each within the box.
  const l = layoutDiagram(inputOf('diagramLong'), 720, measure);
  for (const b of l.boxes) {
    assert.ok(b.lines.length >= 1 && b.lines.length <= 2 && b.detailLines.length <= 2);
    const room = b.w - 2 * DIAGRAM_SIZES.padX - 4 - (b.kind === 'person' ? DIAGRAM_SIZES.glyph : 0);
    for (const line of b.lines) assert.ok(measure(line, 'label') <= room + 0.01, `${line} fits ${room}`);
    for (const line of b.detailLines) assert.ok(measure(line, 'detail') <= room + 0.01);
  }
  const portal = l.boxes.find((b) => b.id === 'portal')!;
  assert.ok(portal.lines[1]!.endsWith('…') && portal.detailLines[1]!.endsWith('…'));
  for (const c of l.connections) if (c.tag !== null && c.tag.text !== c.label) assert.ok(c.tag.text.endsWith('…'));
});
