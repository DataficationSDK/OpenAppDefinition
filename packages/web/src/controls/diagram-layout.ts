/**
 * The layout of the diagram control: where each box, band, connection and
 * connection label goes, for a given width. It is a pure function of the
 * data, the width and a function that measures text: no document, no
 * randomness and no clock, so the same input always gives the same layout,
 * and it runs in Node as well as in a browser.
 *
 * The drawing is a grid. Boxes sit in rows; every row shares one set of
 * columns, so boxes line up and a connection between boxes of one column is
 * a straight line. With groups, each group is a band of one or more rows,
 * in the order given. Without groups, the bands are worked out from the
 * connections: a box sits below every box that leads to it, and a
 * connection that closes a loop is drawn going back up. A band with more
 * boxes than fit across wraps into further rows.
 *
 * Connections run in the spaces between rows (channels) and between
 * columns (corridors), never through a box: out of the bottom of a box,
 * along a track of the channel below it, down a corridor past the rows in
 * between, and into the top of the box it leads to. Connections that run
 * side by side each have a lane of their own. Labels sit on their
 * connection on a plate, and a channel grows where a label needs room.
 */

export type BoxKind = 'box' | 'person' | 'store' | 'outside';
export type Font = 'label' | 'detail' | 'tag' | 'band';
/** The width of a text in pixels when set in one of the diagram's fonts. */
export type Measure = (text: string, font: Font) => number;

export interface InputBox {
  id: string;
  label: string;
  detail?: string | undefined;
  group?: string | undefined;
  kind?: BoxKind | undefined;
}

export interface InputConnection {
  from: string;
  to: string;
  label?: string | undefined;
  id?: string | undefined;
  style?: 'solid' | 'dashed' | undefined;
  arrows?: 'forward' | 'both' | 'none' | undefined;
}

export interface InputGroup {
  id: string;
  label: string;
}

export interface DiagramInput {
  boxes: readonly InputBox[];
  connections: readonly InputConnection[];
  groups?: readonly InputGroup[] | undefined;
}

/** What a diagram draws at most; the rest is left out and counted. */
export const DIAGRAM_BOUNDS = Object.freeze({ boxes: 60, connections: 120, groups: 12 });

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LaidBand extends Rect {
  /** The group's id, or null for the band of boxes without a group. */
  id: string | null;
  label: string;
  /** Position of the group among the groups drawn, from 0, which picks its colour; -1 for the band without a group. */
  color: number;
  /** The name as drawn: its lines and the rectangle they take, or null for a band without a name. */
  name: (Rect & { lines: string[] }) | null;
}

export interface LaidBox extends Rect {
  id: string;
  /** Position among the boxes drawn. */
  index: number;
  label: string;
  detail: string;
  kind: BoxKind;
  /** The group's colour position, -1 without a group, or -2 in a diagram without groups. */
  color: number;
  group: string | null;
  lines: string[];
  detailLines: string[];
  row: number;
  col: number;
}

export interface LaidConnection {
  /** Position among the connections drawn. */
  index: number;
  id: string | null;
  from: string;
  to: string;
  label: string;
  style: 'solid' | 'dashed';
  arrows: 'forward' | 'both' | 'none';
  /** The route as a polyline from the edge of `from` to the edge of `to`, corners included. */
  points: Point[];
  /** SVG path data of the line: the polyline with rounded corners, short of each arrowhead. */
  path: string;
  /** SVG path data of the arrowheads, filled. */
  heads: string;
  /** The label as drawn, or null when it has none or no room was found. */
  tag: (Rect & { text: string }) | null;
}

export interface DiagramLayout {
  width: number;
  height: number;
  /** Whether band names sit above their band rather than beside it. */
  narrow: boolean;
  columns: number;
  rows: number;
  bands: LaidBand[];
  boxes: LaidBox[];
  connections: LaidConnection[];
  /** What the bounds left out, and labels the drawing has no room for. */
  leftOut: { boxes: number; connections: number; groups: number };
  hiddenTags: number;
}

/** The diagram's data as drawn: duplicates and broken references removed, within the bounds. */
export interface DiagramParts {
  boxes: (InputBox & { kind: BoxKind })[];
  connections: (InputConnection & { style: 'solid' | 'dashed'; arrows: 'forward' | 'both' | 'none' })[];
  groups: InputGroup[];
  leftOut: { boxes: number; connections: number; groups: number };
}

/** Sizes in CSS pixels. */
export const DIAGRAM_SIZES = Object.freeze({
  labelSize: 14,
  labelLine: 18,
  detailSize: 12,
  detailLine: 16,
  tagSize: 12,
  tagHeight: 20,
  tagPad: 6,
  bandSize: 13,
  bandLine: 17,
  padX: 12,
  padTop: 12,
  padBottom: 10,
  storeRim: 8,
  glyph: 22,
  minBoxHeight: 52,
  lane: 8,
  trackMargin: 7,
  arrowLength: 8,
  arrowHalf: 4.5,
  corner: 6,
  bandPad: 14,
  bandGap: 8,
  header: 26,
});

const S = DIAGRAM_SIZES;
const KINDS: readonly BoxKind[] = ['box', 'person', 'store', 'outside'];

/** Removes what cannot be drawn and keeps the first of what repeats, within the bounds. */
export function diagramParts(input: DiagramInput): DiagramParts {
  const leftOut = { boxes: 0, connections: 0, groups: 0 };
  const groups: InputGroup[] = [];
  const known = new Set<string>();
  const beyond = new Set<string>();
  for (const g of input.groups ?? []) {
    if (typeof g?.id !== 'string' || typeof g.label !== 'string' || known.has(g.id) || beyond.has(g.id)) continue;
    if (groups.length >= DIAGRAM_BOUNDS.groups) {
      beyond.add(g.id);
      leftOut.groups++;
      continue;
    }
    known.add(g.id);
    groups.push({ id: g.id, label: g.label });
  }
  const boxes: DiagramParts['boxes'] = [];
  const ids = new Set<string>();
  const dropped = new Set<string>();
  for (const b of input.boxes) {
    if (typeof b?.id !== 'string' || typeof b.label !== 'string' || ids.has(b.id) || dropped.has(b.id)) continue;
    if (boxes.length >= DIAGRAM_BOUNDS.boxes) {
      dropped.add(b.id);
      leftOut.boxes++;
      continue;
    }
    ids.add(b.id);
    const group = typeof b.group === 'string' && known.has(b.group) ? b.group : undefined;
    boxes.push({ id: b.id, label: b.label, detail: typeof b.detail === 'string' ? b.detail : undefined, group, kind: KINDS.includes(b.kind as BoxKind) ? (b.kind as BoxKind) : 'box' });
  }
  const connections: DiagramParts['connections'] = [];
  const connectionIds = new Set<string>();
  for (const c of input.connections) {
    if (typeof c?.from !== 'string' || typeof c.to !== 'string') continue;
    if (!ids.has(c.from) || !ids.has(c.to)) {
      if ((ids.has(c.from) || dropped.has(c.from)) && (ids.has(c.to) || dropped.has(c.to))) leftOut.connections++;
      continue;
    }
    if (connections.length >= DIAGRAM_BOUNDS.connections) {
      leftOut.connections++;
      continue;
    }
    const id = typeof c.id === 'string' && !connectionIds.has(c.id) ? c.id : undefined;
    if (id !== undefined) connectionIds.add(id);
    connections.push({
      from: c.from,
      to: c.to,
      label: typeof c.label === 'string' ? c.label : undefined,
      id,
      style: c.style === 'dashed' ? 'dashed' : 'solid',
      arrows: c.arrows === 'both' || c.arrows === 'none' ? c.arrows : 'forward',
    });
  }
  return { boxes, connections, groups, leftOut };
}

/**
 * A text broken into at most `max` lines no wider than `width`, at spaces
 * where it can be and inside a word only when one word alone is wider; the
 * last line ends with an ellipsis when text is left over.
 */
export function wrapText(text: string, width: number, max: number, font: Font, measure: Measure): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter((w) => w !== '');
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = '';
  let i = 0;
  const fits = (t: string): boolean => measure(t, font) <= width + 0.01;
  while (i < words.length && lines.length < max) {
    const word = words[i]!;
    const tryLine = line === '' ? word : `${line} ${word}`;
    if (fits(tryLine)) {
      line = tryLine;
      i++;
      continue;
    }
    if (line !== '') {
      lines.push(line);
      line = '';
      continue;
    }
    // One word wider than the line: as many characters as fit.
    const chars = [...word];
    let n = chars.length - 1;
    while (n > 1 && !fits(chars.slice(0, n).join(''))) n--;
    lines.push(chars.slice(0, Math.max(1, n)).join(''));
    words[i] = chars.slice(Math.max(1, n)).join('');
  }
  if (line !== '' && lines.length < max) {
    lines.push(line);
    line = '';
  }
  const rest = line !== '' || i < words.length;
  if (rest && lines.length > 0) lines[lines.length - 1] = ellipsize(`${lines[lines.length - 1]!} ${[line, ...words.slice(i)].filter((w) => w !== '').join(' ')}`, width, font, measure);
  return lines;
}

/** A text cut to `width` with an ellipsis, or the text when it fits. */
export function ellipsize(text: string, width: number, font: Font, measure: Measure): string {
  if (measure(text, font) <= width + 0.01) return text;
  const chars = [...text];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(`${chars.slice(0, mid).join('').trimEnd()}…`, font) <= width + 0.01) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join('').trimEnd()}…`;
}

type Route = 'side' | 'over' | 'down' | 'up';

interface Edge {
  index: number;
  a: number;
  b: number;
  label: string;
}

interface Grid {
  K: number;
  /** Rows, top to bottom: their band and the box in each column, or -1. */
  rows: { band: number; slots: number[] }[];
  row: number[];
  col: number[];
}

interface Band {
  id: string | null;
  label: string;
  color: number;
  boxes: number[];
}

/** Positions of the boxes in layers when the diagram has no groups: a box below every box that leads to it, loops broken. */
function layers(boxCount: number, edges: readonly Edge[]): number[] {
  const out: number[][] = Array.from({ length: boxCount }, () => []);
  for (const e of edges) if (e.a !== e.b) out[e.a]!.push(e.b);
  // Depth-first in the order given; a connection to a box still on the path closes a loop and is not followed.
  const state = new Array<number>(boxCount).fill(0);
  const back = new Set<string>();
  for (let s = 0; s < boxCount; s++) {
    if (state[s] !== 0) continue;
    const stack: { v: number; i: number }[] = [{ v: s, i: 0 }];
    state[s] = 1;
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const next = out[top.v]![top.i++];
      if (next === undefined) {
        state[top.v] = 2;
        stack.pop();
        continue;
      }
      if (state[next] === 1) back.add(`${top.v}>${next}`);
      else if (state[next] === 0) {
        state[next] = 1;
        stack.push({ v: next, i: 0 });
      }
    }
  }
  const forward: [number, number][] = [];
  for (const e of edges) if (e.a !== e.b && !back.has(`${e.a}>${e.b}`)) forward.push([e.a, e.b]);
  // Longest path from the boxes nothing leads to; the graph without back connections has no loop, so this ends.
  const layer = new Array<number>(boxCount).fill(0);
  const indegree = new Array<number>(boxCount).fill(0);
  const succ: number[][] = Array.from({ length: boxCount }, () => []);
  for (const [a, b] of forward) {
    succ[a]!.push(b);
    indegree[b]!++;
  }
  const queue: number[] = [];
  for (let v = 0; v < boxCount; v++) if (indegree[v] === 0) queue.push(v);
  for (let qi = 0; qi < queue.length; qi++) {
    const v = queue[qi]!;
    for (const w of succ[v]!) {
      layer[w] = Math.max(layer[w]!, layer[v]! + 1);
      if (--indegree[w]! === 0) queue.push(w);
    }
  }
  // A box that only leads to others sits just above the nearest of them, not at the very top.
  for (let pass = 0; pass < 2; pass++) {
    for (let v = boxCount - 1; v >= 0; v--) {
      const ins = forward.some(([, b]) => b === v);
      const outs = succ[v]!;
      if (ins || outs.length === 0) continue;
      const nearest = Math.min(...outs.map((w) => layer[w]!)) - 1;
      if (nearest > layer[v]!) layer[v] = nearest;
    }
  }
  return layer;
}

/** The cost of a placement: how far connections travel across, and how often they cross. */
class Placement {
  private readonly grid: Grid;
  private readonly edges: readonly Edge[];

  constructor(grid: Grid, edges: readonly Edge[]) {
    this.grid = grid;
    this.edges = edges;
  }

  edgeCost(e: Edge): number {
    const { row, col, rows } = this.grid;
    const ra = row[e.a]!;
    const rb = row[e.b]!;
    const ca = col[e.a]!;
    const cb = col[e.b]!;
    if (e.a === e.b) return 1;
    if (ra === rb) {
      const lo = Math.min(ca, cb);
      const hi = Math.max(ca, cb);
      let blocked = false;
      for (let c = lo + 1; c < hi; c++) if (rows[ra]!.slots[c] !== -1) blocked = true;
      // A line between neighbours reads best from left to right, the way the connection was given.
      return (blocked ? 3 + (hi - lo) : (hi - lo - 1) * 0.6) + (cb < ca ? 0.4 : 0);
    }
    const span = Math.abs(ra - rb);
    return Math.abs(ca - cb) * 1.2 + (span > 1 ? 0.5 : 0) + (e.label !== '' && ca !== cb ? 0.2 : 0);
  }

  /** Whether two connections between rows cross, seen in rows and columns. */
  crosses(e: Edge, f: Edge): boolean {
    const { row, col } = this.grid;
    let a1 = row[e.a]!;
    let a2 = row[e.b]!;
    let x1 = col[e.a]!;
    let x2 = col[e.b]!;
    let b1 = row[f.a]!;
    let b2 = row[f.b]!;
    let y1 = col[f.a]!;
    let y2 = col[f.b]!;
    if (a1 === a2 || b1 === b2) return false;
    if (a1 > a2) [a1, a2, x1, x2] = [a2, a1, x2, x1];
    if (b1 > b2) [b1, b2, y1, y2] = [b2, b1, y2, y1];
    const top = Math.max(a1, b1);
    const bottom = Math.min(a2, b2);
    if (top >= bottom) return false;
    const at = (r: number, r1: number, r2: number, c1: number, c2: number): number => c1 + ((c2 - c1) * (r - r1)) / (r2 - r1);
    const d1 = at(top, a1, a2, x1, x2) - at(top, b1, b2, y1, y2);
    const d2 = at(bottom, a1, a2, x1, x2) - at(bottom, b1, b2, y1, y2);
    return d1 * d2 < 0;
  }

  /** The cost of the connections in `touched`, and of their crossings with every connection. */
  part(touched: readonly Edge[]): number {
    let sum = 0;
    const inSet = new Set(touched.map((e) => e.index));
    for (const e of touched) {
      sum += this.edgeCost(e);
      for (const f of this.edges) {
        if (f.index === e.index || (inSet.has(f.index) && f.index < e.index)) continue;
        if (this.crosses(e, f)) sum += 2.5;
      }
    }
    return sum;
  }
}

/** The boxes of each band in rows of at most `K`, centred, then moved where that shortens or uncrosses connections. */
function place(bands: readonly Band[], boxCount: number, edges: readonly Edge[], K: number): Grid {
  const rows: Grid['rows'] = [];
  const row = new Array<number>(boxCount).fill(0);
  const col = new Array<number>(boxCount).fill(0);
  bands.forEach((band, bi) => {
    const n = band.boxes.length;
    const count = Math.max(1, Math.ceil(n / K));
    let at = 0;
    for (let r = 0; r < count; r++) {
      const m = Math.floor(n / count) + (r < n % count ? 1 : 0);
      const slots = new Array<number>(K).fill(-1);
      const start = Math.floor((K - m) / 2);
      for (let i = 0; i < m; i++) {
        const b = band.boxes[at++]!;
        slots[start + i] = b;
        row[b] = rows.length;
        col[b] = start + i;
      }
      rows.push({ band: bi, slots });
    }
  });
  const grid: Grid = { K, rows, row, col };
  const touching: Edge[][] = Array.from({ length: boxCount }, () => []);
  for (const e of edges) {
    touching[e.a]!.push(e);
    if (e.b !== e.a) touching[e.b]!.push(e);
  }
  const cost = new Placement(grid, edges);
  const set = (b: number, r: number, c: number): void => {
    rows[r]!.slots[c] = b;
    if (b >= 0) {
      row[b] = r;
      col[b] = c;
    }
  };
  const touchedBy = (boxes: number[]): Edge[] => {
    const seen = new Map<number, Edge>();
    for (const b of boxes) if (b >= 0) for (const e of touching[b]!) seen.set(e.index, e);
    return [...seen.values()].sort((x, y) => x.index - y.index);
  };
  // Moves inside a band: two boxes change places, or a box takes an empty place. Only a strict gain is kept.
  for (let pass = 0; pass < 10; pass++) {
    let improved = false;
    for (let bi = 0; bi < bands.length; bi++) {
      const bandRows: number[] = [];
      rows.forEach((r, i) => r.band === bi && bandRows.push(i));
      const places: [number, number][] = [];
      for (const r of bandRows) for (let c = 0; c < K; c++) places.push([r, c]);
      for (let i = 0; i < places.length; i++) {
        for (let j = i + 1; j < places.length; j++) {
          const [r1, c1] = places[i]!;
          const [r2, c2] = places[j]!;
          const p = rows[r1]!.slots[c1]!;
          const q = rows[r2]!.slots[c2]!;
          if (p === -1 && q === -1) continue;
          // A row keeps at least one box: a move that would empty one is not tried.
          if (r1 !== r2 && (p === -1 || q === -1)) {
            const from = p === -1 ? r2 : r1;
            if (rows[from]!.slots.filter((x) => x !== -1).length <= 1) continue;
          }
          const touched = touchedBy([p, q]);
          if (touched.length === 0) continue;
          // Rows in which the moved boxes sit change what blocks a straight line in them: those connections count too.
          const extra = new Map<number, Edge>();
          for (const e of edges) if (row[e.a] === row[e.b] && (row[e.a] === r1 || row[e.a] === r2)) extra.set(e.index, e);
          for (const e of touched) extra.delete(e.index);
          const all = [...touched, ...extra.values()];
          const before = cost.part(all);
          set(q, r1, c1);
          set(p, r2, c2);
          const after = cost.part(all);
          if (after < before - 1e-9) improved = true;
          else {
            set(p, r1, c1);
            set(q, r2, c2);
          }
        }
      }
    }
    if (!improved) break;
  }
  return grid;
}

interface Attach {
  edge: number;
  end: 'a' | 'b';
  /** Where the connection heads from here, across the drawing, in column units. */
  toward: number;
  straight: boolean;
}

interface Plan {
  route: Route;
  /** The channel of each run along a track, in order from `a`: the index of the channel above row h. */
  channels: number[];
  /** The corridor down or up past rows in between: a gap (`g`) or an empty column (`c`). */
  corridor: { kind: 'gap' | 'col'; at: number; from: number; to: number; lane: number } | null;
  sideA: 'top' | 'bottom' | 'left' | 'right';
  sideB: 'top' | 'bottom' | 'left' | 'right';
}

interface Metrics {
  narrow: boolean;
  minW: number;
  maxW: number;
  /** The narrowest a box may become before the drawing takes fewer columns. */
  tightW: number;
  /** Space between lines that pass between columns, and around them. */
  lane: number;
  laneMargin: number;
  /** The widest a box grows to fill its space, when its words do not need more. */
  roomy: number;
  gap: number;
  maxGap: number;
  margin: number;
  rowGap: number;
  side: number;
  tagMax: number;
}

function metricsFor(width: number, bandLabels: readonly string[], measure: Measure): Metrics {
  const narrow = width < 600;
  const widest = bandLabels.reduce((m, l) => Math.max(m, measure(l, 'band')), 0);
  // The column of band names is as wide as the names need, within a share of the width, and never narrower than their longest word.
  const word = bandLabels.reduce((m, l) => Math.max(m, ...l.split(/\s+/).map((w) => measure(w, 'band'))), 0);
  const side = narrow || bandLabels.length === 0 ? 0 : Math.round(Math.min(148, Math.max(word + 28, Math.min(width * 0.16, Math.max(80, widest + 32)))));
  return narrow
    ? { narrow, lane: 6, laneMargin: 8, minW: 112, tightW: 92, maxW: 188, roomy: 160, gap: 28, maxGap: 44, margin: 10, rowGap: 28, side, tagMax: Math.max(72, Math.min(160, width * 0.42)) }
    : { narrow, lane: 8, laneMargin: 12, minW: 128, tightW: 112, maxW: 212, roomy: 184, gap: 36, maxGap: 80, margin: 14, rowGap: 32, side, tagMax: 168 };
}

interface Try {
  grid: Grid;
  plans: Plan[];
  boxW: number;
  colX: number[];
  gapW: number[];
  gridLeft: number;
}

/**
 * Lays out a diagram for `width` CSS pixels. The result fits the width; its
 * height follows from the content.
 */
export function layoutDiagram(input: DiagramInput, width: number, measure: Measure): DiagramLayout {
  const parts = diagramParts(input);
  const W = Math.max(200, Math.floor(width));
  const empty: DiagramLayout = { width: W, height: 0, narrow: W < 600, columns: 0, rows: 0, bands: [], boxes: [], connections: [], leftOut: parts.leftOut, hiddenTags: 0 };
  if (parts.boxes.length === 0) return empty;

  const indexOf = new Map(parts.boxes.map((b, i) => [b.id, i]));
  const edges: Edge[] = parts.connections.map((c, index) => ({ index, a: indexOf.get(c.from)!, b: indexOf.get(c.to)!, label: (c.label ?? '').replace(/\s+/g, ' ').trim() }));
  const grouped = parts.groups.length > 0;

  // Bands: the groups in order and a last band of the boxes without a group; or, without groups, the layers.
  const bands: Band[] = [];
  if (grouped) {
    parts.groups.forEach((g, gi) => {
      const members = parts.boxes.map((b, i) => (b.group === g.id ? i : -1)).filter((i) => i >= 0);
      if (members.length > 0) bands.push({ id: g.id, label: g.label.replace(/\s+/g, ' ').trim(), color: gi, boxes: members });
    });
    const loose = parts.boxes.map((b, i) => (b.group === undefined ? i : -1)).filter((i) => i >= 0);
    if (loose.length > 0) bands.push({ id: null, label: '', color: -1, boxes: loose });
  } else {
    const layer = layers(parts.boxes.length, edges);
    const count = Math.max(...layer) + 1;
    for (let l = 0; l < count; l++) {
      const members = parts.boxes.map((_, i) => (layer[i] === l ? i : -1)).filter((i) => i >= 0);
      if (members.length > 0) bands.push({ id: null, label: '', color: -2, boxes: members });
    }
  }
  const named = bands.filter((b) => b.label !== '').map((b) => b.label);
  const M = metricsFor(W, named, measure);

  // The width of a box: what its words need on one line, within the bounds of the width.
  const natural = parts.boxes.reduce((m, b) => Math.max(m, measure(b.label, 'label'), b.detail === undefined ? 0 : measure(b.detail, 'detail')), 0) + 2 * S.padX + 4;
  const available = W - M.side;
  const largest = Math.max(...bands.map((b) => b.boxes.length));
  const fitCount = Math.max(1, Math.floor((available - 2 * M.margin + M.gap) / (M.minW + M.gap)));
  let chosen: Try | undefined;
  // Columns as many as fit with boxes of a comfortable width; then, before a single column, narrower boxes.
  const attempts: [number, Metrics][] = [];
  for (let K = Math.min(largest, fitCount); K >= 2; K--) attempts.push([K, M]);
  const tight = { ...M, minW: M.tightW };
  for (let K = Math.min(largest, Math.floor((available - 2 * M.margin + M.gap) / (M.tightW + M.gap))); K >= 2; K--) attempts.push([K, tight]);
  attempts.push([1, M]);
  for (const [K, Mk] of attempts) {
    if (chosen !== undefined) break;
    const grid = place(bands, parts.boxes.length, edges, K);
    for (const labelledSides of [true, false]) {
      const plans = plan(grid, edges);
      const sideTags = new Map<number, number>();
      if (labelledSides) {
        for (const e of edges) if (plans[e.index]!.route === 'side' && e.label !== '') {
          const lo = Math.min(grid.col[e.a]!, grid.col[e.b]!) + 1;
          sideTags.set(lo, Math.max(sideTags.get(lo) ?? 0, Math.min(M.tagMax, measure(e.label, 'tag') + 2 * S.tagPad) + 2 * (S.arrowLength + 10)));
        }
      } else {
        // Without room beside each other, a labelled connection between neighbours runs along a channel, where its label fits.
        for (const e of edges) {
          const p = plans[e.index]!;
          if (p.route === 'side' && e.label !== '') overRoute(grid, p, e, plans);
        }
      }
      const fit = fitColumns(grid, plans, Mk, available, natural, sideTags);
      if (fit !== undefined) {
        chosen = { grid, plans, ...fit, gridLeft: M.side };
        break;
      }
    }
  }
  if (chosen === undefined) {
    // One column always fits: boxes take the whole width.
    const grid = place(bands, parts.boxes.length, edges, 1);
    const plans = plan(grid, edges);
    const fit = fitColumns(grid, plans, M, available, natural, new Map(), true)!;
    chosen = { grid, plans, ...fit, gridLeft: M.side };
  }
  return finish(parts, bands, edges, chosen, M, W, measure, grouped);
}

/** Moves a connection between neighbours in a row onto the channel above or below the row. */
function overRoute(grid: Grid, p: Plan, e: Edge, plans: Plan[]): void {
  const r = grid.row[e.a]!;
  const band = grid.rows[r]!.band;
  const first = r === 0 || grid.rows[r - 1]!.band !== band;
  const last = r === grid.rows.length - 1 || grid.rows[r + 1]!.band !== band;
  let h: number;
  if (first && !last) h = r + 1;
  else if (last && !first) h = r;
  else if (first && last) h = r + 1;
  else {
    const load = (ch: number): number => plans.filter((q) => q.channels.includes(ch)).length;
    h = load(r) <= load(r + 1) ? r : r + 1;
  }
  p.route = 'over';
  p.channels = [h];
  p.sideA = h === r ? 'top' : 'bottom';
  p.sideB = p.sideA;
}

/** How each connection runs, in rows, columns and channels. */
function plan(grid: Grid, edges: readonly Edge[]): Plan[] {
  const { row, col, rows, K } = grid;
  const plans: Plan[] = [];
  const corridorLoad = new Map<string, [number, number][]>();
  for (const e of edges) {
    const ra = row[e.a]!;
    const rb = row[e.b]!;
    const ca = col[e.a]!;
    const cb = col[e.b]!;
    if (ra === rb && e.a !== e.b) {
      const lo = Math.min(ca, cb);
      const hi = Math.max(ca, cb);
      let clear = true;
      for (let c = lo + 1; c < hi; c++) if (rows[ra]!.slots[c] !== -1) clear = false;
      if (clear) {
        plans.push({ route: 'side', channels: [], corridor: null, sideA: cb > ca ? 'right' : 'left', sideB: cb > ca ? 'left' : 'right' });
        continue;
      }
      const p: Plan = { route: 'over', channels: [], corridor: null, sideA: 'top', sideB: 'top' };
      overRoute(grid, p, e, plans);
      plans.push(p);
      continue;
    }
    if (e.a === e.b) {
      const p: Plan = { route: 'over', channels: [], corridor: null, sideA: 'top', sideB: 'top' };
      overRoute(grid, p, e, plans);
      plans.push(p);
      continue;
    }
    const down = rb > ra;
    const r1 = down ? ra + 1 : rb + 1;
    const r2 = down ? rb - 1 : ra - 1;
    let corridor: Plan['corridor'] = null;
    if (r2 >= r1) {
      // The corridor that keeps the line closest to both ends: an empty column all the way, or a gap between columns.
      const xa = ca + 0.5;
      const xb = cb + 0.5;
      let best: { kind: 'gap' | 'col'; at: number; cost: number } | undefined;
      const load = (key: string): number => (corridorLoad.get(key) ?? []).filter(([f, t]) => f <= r2 + 1 && r1 <= t + 1).length;
      for (let c = 0; c < K; c++) {
        let free = true;
        for (let r = r1; r <= r2; r++) if (rows[r]!.slots[c] !== -1) free = false;
        if (!free) continue;
        const cost = Math.abs(c + 0.5 - xa) + Math.abs(c + 0.5 - xb) + load(`c${c}`) * 0.9 - 0.05;
        if (best === undefined || cost < best.cost - 1e-9) best = { kind: 'col', at: c, cost };
      }
      for (let g = 0; g <= K; g++) {
        const cost = Math.abs(g - xa) + Math.abs(g - xb) + load(`g${g}`) * 0.9 + (g === 0 || g === K ? 0.3 : 0);
        if (best === undefined || cost < best.cost - 1e-9) best = { kind: 'gap', at: g, cost };
      }
      corridor = { kind: best!.kind, at: best!.at, from: r1, to: r2, lane: 0 };
      const key = `${best!.kind === 'gap' ? 'g' : 'c'}${best!.at}`;
      corridorLoad.set(key, [...(corridorLoad.get(key) ?? []), [r1, r2]]);
    }
    plans.push({
      route: down ? 'down' : 'up',
      channels: down ? (corridor === null ? [ra + 1] : [ra + 1, rb]) : corridor === null ? [ra] : [ra, rb + 1],
      corridor,
      sideA: down ? 'bottom' : 'top',
      sideB: down ? 'top' : 'bottom',
    });
  }
  // Lanes in each corridor: runs whose rows overlap or touch get lanes of their own, ordered by where they head.
  const byCorridor = new Map<string, number[]>();
  plans.forEach((p, i) => {
    if (p.corridor === null) return;
    const key = `${p.corridor.kind}${p.corridor.at}`;
    byCorridor.set(key, [...(byCorridor.get(key) ?? []), i]);
  });
  for (const list of byCorridor.values()) {
    const mid = (i: number): number => (col[edges[i]!.a]! + col[edges[i]!.b]!) / 2;
    const sorted = [...list].sort((x, y) => mid(x) - mid(y) || x - y);
    const lanes: [number, number][][] = [];
    for (const i of sorted) {
      const c = plans[i]!.corridor!;
      let lane = lanes.findIndex((runs) => runs.every(([f, t]) => c.from > t + 1 || f > c.to + 1));
      if (lane < 0) {
        lane = lanes.length;
        lanes.push([]);
      }
      lanes[lane]!.push([c.from, c.to]);
      c.lane = lane;
    }
  }
  return plans;
}

/** Lanes each corridor needs. */
function laneCounts(plans: readonly Plan[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of plans) {
    if (p.corridor === null) continue;
    const key = `${p.corridor.kind}${p.corridor.at}`;
    out.set(key, Math.max(out.get(key) ?? 0, p.corridor.lane + 1));
  }
  return out;
}

/** Widths of boxes and gaps that fit `available`, or undefined when the columns do not fit. */
function fitColumns(grid: Grid, plans: readonly Plan[], M: Metrics, available: number, natural: number, sideTags: ReadonlyMap<number, number>, force = false): { boxW: number; colX: number[]; gapW: number[]; gridLeft: number } | undefined {
  const K = grid.K;
  const lanes = laneCounts(plans);
  const need: number[] = [];
  for (let g = 0; g <= K; g++) {
    const n = lanes.get(`gap${g}`) ?? 0;
    const base = g === 0 || g === K ? M.margin : M.gap;
    const forLanes = n === 0 ? 0 : (n - 1) * M.lane + 2 * M.laneMargin;
    need.push(Math.max(base, forLanes, sideTags.get(g) ?? 0));
  }
  // A column corridor holds its lanes inside the column's width.
  let colNeed = 0;
  for (let c = 0; c < K; c++) colNeed = Math.max(colNeed, ((lanes.get(`col${c}`) ?? 0) - 1) * M.lane + 24);
  const gaps = need.reduce((a, b) => a + b, 0);
  const room = available - gaps;
  // Boxes take most of their column's share of the width, so the drawing fills its space evenly; their words decide the least.
  let boxW = Math.min(M.maxW, Math.max(M.minW, natural, colNeed, Math.min(M.roomy, Math.floor((room / K) * 0.8))));
  if (boxW * K > room) boxW = Math.floor(room / K);
  if (!force && (boxW < M.minW || boxW < colNeed)) return undefined;
  boxW = Math.max(force ? Math.min(M.minW, room) : M.minW, boxW);
  // What is left widens the gaps between columns, up to a limit, and the rest is shared on both sides.
  const gapW = [...need];
  let left = available - (gaps + boxW * K);
  if (K > 1) {
    const each = Math.min(left / (K - 1), M.maxGap);
    for (let g = 1; g < K; g++) {
      const grow = Math.max(0, Math.min(each + M.gap - gapW[g]!, M.maxGap - gapW[g]!));
      gapW[g] = gapW[g]! + Math.max(0, Math.min(grow, left));
    }
    left = available - (gapW.reduce((a, b) => a + b, 0) + boxW * K);
  }
  const gridLeft = Math.max(0, Math.floor(left / 2));
  const colX: number[] = [];
  let x = gridLeft + gapW[0]!;
  for (let c = 0; c < K; c++) {
    colX.push(x);
    x += boxW + gapW[c + 1]!;
  }
  return { boxW, colX, gapW, gridLeft };
}

/** A segment of a connection along a channel's track: its connection, its ends, and which way each end leaves the track. */
interface Run {
  edge: number;
  x1: number;
  x2: number;
  /** Ends of the run and whether the line there goes up (-1) or down (+1) from the track. */
  legs: [number, number][];
  track: number;
}

/**
 * Tracks of one channel. Two runs that overlap across must lie on different
 * tracks; of the two ways to stack them, the one with fewer crossings is
 * kept, and runs that do not overlap may share a track.
 */
function assignTracks(runs: Run[]): number {
  if (runs.length === 0) return 0;
  const lo = (r: Run): number => Math.min(r.x1, r.x2);
  const hi = (r: Run): number => Math.max(r.x1, r.x2);
  const overlap = (p: Run, q: Run): boolean => lo(p) <= hi(q) + 10 && lo(q) <= hi(p) + 10;
  // The crossings when p lies above q: legs of q that go up through p's run, and legs of p that go down through q's.
  const inside = (x: number, r: Run): boolean => x > lo(r) + 0.5 && x < hi(r) - 0.5;
  // A leg of p going down and a leg of q going up at the same place would run along each other: never.
  const along = (p: Run, q: Run): number => p.legs.filter(([x, d]) => d > 0 && q.legs.some(([y, e]) => e < 0 && Math.abs(x - y) < 1)).length;
  const crossingsAbove = (p: Run, q: Run): number => q.legs.filter(([x, d]) => d < 0 && inside(x, p)).length + p.legs.filter(([x, d]) => d > 0 && inside(x, q)).length + 100 * along(p, q);
  const n = runs.length;
  const above: number[][] = Array.from({ length: n }, () => []);
  const indegree = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (!overlap(runs[i]!, runs[j]!)) continue;
      const ij = crossingsAbove(runs[i]!, runs[j]!);
      const ji = crossingsAbove(runs[j]!, runs[i]!);
      if (ij < ji) {
        above[i]!.push(j);
        indegree[j]!++;
      } else if (ji < ij) {
        above[j]!.push(i);
        indegree[i]!++;
      }
    }
  }
  // Runs in an order that keeps each below the runs it should lie under; a loop of such wishes is broken where it is weakest.
  const order: number[] = [];
  const done = new Array<boolean>(n).fill(false);
  const key = (i: number): number => lo(runs[i]!) * 1000 + runs[i]!.edge;
  while (order.length < n) {
    let pick = -1;
    for (let i = 0; i < n; i++) if (!done[i] && (pick < 0 || indegree[i]! < indegree[pick]! || (indegree[i] === indegree[pick] && key(i) < key(pick)))) pick = i;
    done[pick] = true;
    order.push(pick);
    for (const j of above[pick]!) indegree[j]!--;
  }
  const tracks: number[][] = [];
  const track = new Array<number>(n).fill(-1);
  for (const i of order) {
    let t = 0;
    for (let k = 0; k < n; k++) if (track[k]! >= 0 && above[k]!.includes(i)) t = Math.max(t, track[k]! + 1);
    while (tracks[t] !== undefined && tracks[t]!.some((k) => overlap(runs[k]!, runs[i]!))) t++;
    while (tracks.length <= t) tracks.push([]);
    tracks[t]!.push(i);
    track[i] = t;
  }
  runs.forEach((r, i) => (r.track = track[i]!));
  return tracks.length;
}

/** Geometry from the plan: boxes, ports, tracks, corridors, bands, paths and labels. */
function finish(parts: DiagramParts, bands: readonly Band[], edges: readonly Edge[], t: Try, M: Metrics, W: number, measure: Measure, grouped: boolean): DiagramLayout {
  const { grid, plans, boxW, colX, gapW } = t;
  const K = grid.K;
  const R = grid.rows.length;
  const x0 = t.gridLeft;
  const X = colX.map((x) => x + x0);
  const gapCenter = (g: number): number => {
    if (g === 0) return X[0]! - gapW[0]! / 2;
    if (g === K) return X[K - 1]! + boxW + gapW[K]! / 2;
    return (X[g - 1]! + boxW + X[g]!) / 2;
  };

  // Words in each box, and each row's height.
  const boxText = parts.boxes.map((b) => {
    // A person's box shows a small figure before its words.
    const textW = boxW - 2 * S.padX - 4 - (b.kind === 'person' ? S.glyph : 0);
    const lines = wrapText(b.label, textW, 2, 'label', measure);
    const detailLines = b.detail === undefined ? [] : wrapText(b.detail, textW, 2, 'detail', measure);
    const h = S.padTop + lines.length * S.labelLine + (detailLines.length > 0 ? 2 + detailLines.length * S.detailLine : 0) + S.padBottom + (b.kind === 'store' ? S.storeRim : 0);
    return { lines, detailLines, h: Math.max(S.minBoxHeight + (b.kind === 'store' ? S.storeRim : 0), h) };
  });
  const rowH = grid.rows.map((r) => Math.max(...r.slots.filter((b) => b >= 0).map((b) => boxText[b]!.h)));

  // Lanes of corridors.
  const laneX = (p: Plan, i: number): number => {
    const c = p.corridor!;
    const n = laneCounts(plans).get(`${c.kind}${c.at}`) ?? 1;
    // Lanes in an empty column keep half a pixel off the places ports take, but for a straight line down the column.
    const straight = c.kind === 'col' && grid.col[edges[i]!.a] === c.at && grid.col[edges[i]!.b] === c.at;
    const center = c.kind === 'gap' ? gapCenter(c.at) : X[c.at]! + boxW / 2 + (straight ? 0 : 1.5);
    // A lone lane down the column of one of its own boxes continues that box's port, so the line does not step aside.
    if (c.kind === 'col' && n === 1 && !straight) {
      const e = edges[i]!;
      if (grid.col[e.a] === c.at) return portX(e, 'a');
      if (grid.col[e.b] === c.at) return portX(e, 'b');
    }
    return center + (c.lane - (n - 1) / 2) * M.lane;
  };

  // Ports: where each connection meets a box, spread along the side it uses, in the order of where they head.
  const attach = new Map<string, Attach[]>();
  const add = (box: number, side: string, a: Attach): void => {
    const key = `${box}:${side}`;
    attach.set(key, [...(attach.get(key) ?? []), a]);
  };
  const cx = (b: number): number => grid.col[b]! + 0.5;
  edges.forEach((e, i) => {
    const p = plans[i]!;
    const corridorAt = p.corridor === null ? undefined : p.corridor.kind === 'gap' ? p.corridor.at : p.corridor.at + 0.5;
    const towardA = corridorAt ?? cx(e.b);
    const towardB = corridorAt ?? cx(e.a);
    const straight = (p.route === 'down' || p.route === 'up') && grid.col[e.a] === grid.col[e.b] && (p.corridor === null || (p.corridor.kind === 'col' && p.corridor.at === grid.col[e.a]));
    if (p.route === 'side') {
      add(e.a, p.sideA, { edge: i, end: 'a', toward: i, straight: false });
      add(e.b, p.sideB, { edge: i, end: 'b', toward: i, straight: false });
      return;
    }
    if (e.a === e.b) {
      add(e.a, p.sideA, { edge: i, end: 'a', toward: cx(e.a) - 0.3, straight: false });
      add(e.b, p.sideB, { edge: i, end: 'b', toward: cx(e.a) + 0.3, straight: false });
      return;
    }
    add(e.a, p.sideA, { edge: i, end: 'a', toward: towardA, straight });
    add(e.b, p.sideB, { edge: i, end: 'b', toward: towardB, straight });
  });
  const portOffsets = new Map<string, number>();
  for (const [key, list] of attach) {
    const [boxText_, side] = key.split(':');
    const b = Number(boxText_);
    const vertical = side === 'left' || side === 'right';
    list.sort((p, q) => p.toward - q.toward || p.edge - q.edge || (p.end < q.end ? -1 : 1));
    const n = list.length;
    let centre = list.findIndex((a) => a.straight);
    const edgeLen = vertical ? rowH[grid.row[b]!]! : boxW;
    const reach = vertical ? edgeLen / 2 - 10 : edgeLen / 2 - 14;
    let space = vertical ? 10 : 16;
    if (centre < 0) {
      if (n > 1) space = Math.min(space, (2 * reach) / (n - 1));
      list.forEach((a, k) => portOffsets.set(`${a.edge}${a.end}`, (k - (n - 1) / 2) * space));
    } else {
      const far = Math.max(centre, n - 1 - centre);
      if (far > 0) space = Math.min(space, reach / far);
      if (space < 6 && n > 1) {
        space = Math.min(vertical ? 10 : 16, (2 * reach) / (n - 1));
        centre = -1;
        list.forEach((a, k) => portOffsets.set(`${a.edge}${a.end}`, (k - (n - 1) / 2) * space));
      } else list.forEach((a, k) => portOffsets.set(`${a.edge}${a.end}`, (k - centre) * space));
    }
  }

  // A line leaving the bottom of a box and a line entering the top of the box below never meet at the same place, so that
  // two lines in one channel cannot each need to lie above the other: ports under a box sit a little to the right, ports on
  // top a little to the left, but for a straight line, which keeps the middle at both ends.
  for (const [key, list] of attach) {
    const side = key.split(':')[1];
    if (side !== 'top' && side !== 'bottom') continue;
    for (const a of list) if (!a.straight) portOffsets.set(`${a.edge}${a.end}`, (portOffsets.get(`${a.edge}${a.end}`) ?? 0) + (side === 'bottom' ? 3 : -3));
  }

  // Runs along channel tracks, now that their ends are known across.
  const portX = (e: Edge, end: 'a' | 'b'): number => {
    const b = end === 'a' ? e.a : e.b;
    return X[grid.col[b]!]! + boxW / 2 + (portOffsets.get(`${e.index}${end}`) ?? 0);
  };
  const channelRuns: Run[][] = Array.from({ length: R + 1 }, () => []);
  const runOf = new Map<string, Run>();
  edges.forEach((e, i) => {
    const p = plans[i]!;
    if (p.route === 'side') return;
    const xa = portX(e, 'a');
    const xb = portX(e, 'b');
    const push = (h: number, x1: number, x2: number, legs: [number, number][], which: number): void => {
      if (Math.abs(x1 - x2) < 0.5) return;
      const run: Run = { edge: i, x1, x2, legs, track: 0 };
      channelRuns[h]!.push(run);
      runOf.set(`${i}:${which}`, run);
    };
    if (p.route === 'over') {
      const dir = p.sideA === 'top' ? 1 : -1;
      push(p.channels[0]!, xa, xb, [[xa, dir], [xb, dir]], 0);
      return;
    }
    const down = p.route === 'down';
    const d = down ? 1 : -1;
    if (p.corridor === null) {
      push(p.channels[0]!, xa, xb, [[xa, -d], [xb, d]], 0);
      return;
    }
    const lx = laneX(p, i);
    push(p.channels[0]!, xa, lx, [[xa, -d], [lx, d]], 0);
    push(p.channels[1]!, lx, xb, [[lx, -d], [xb, d]], 1);
  });
  const trackCount = channelRuns.map((runs) => assignTracks(runs));

  // Channels, top to bottom. Labels that find no room make their channels taller, at most twice.
  const extra = new Array<number>(R + 1).fill(0);
  const bandOfRow = grid.rows.map((r) => r.band);
  const headerFor = (bi: number): number => (M.narrow && bands[bi]!.label !== '' ? S.header : 0);
  let result: DiagramLayout | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const chTop: number[] = [];
    const zoneTop: number[] = [];
    const zoneH: number[] = [];
    const rowY: number[] = [];
    const bandTop: number[] = new Array(bands.length).fill(0);
    const bandBottom: number[] = new Array(bands.length).fill(0);
    let y = 0;
    for (let h = 0; h <= R; h++) {
      const n = trackCount[h]!;
      const zone = (n === 0 ? 0 : (n - 1) * S.lane + 2 * S.trackMargin) + extra[h]!;
      const above = h > 0 ? bandOfRow[h - 1]! : -1;
      const below = h < R ? bandOfRow[h]! : -1;
      chTop.push(y);
      if (grouped) {
        if (h === 0) {
          bandTop[below] = y;
          y += S.bandPad / 2;
          zoneTop.push(y);
          y += zone;
          y += headerFor(below) + S.bandPad / 2 + (zone > 0 ? 0 : S.bandPad / 2);
        } else if (h === R) {
          y += S.bandPad / 2 + (zone > 0 ? 0 : S.bandPad / 2);
          zoneTop.push(y);
          y += zone + S.bandPad / 2;
          bandBottom[above] = y;
        } else if (above !== below) {
          y += S.bandPad - (zone > 0 ? S.bandPad / 2 : 0);
          zoneTop.push(y);
          y += zone + (zone > 0 ? S.bandPad / 2 : 0);
          bandBottom[above] = y;
          y += S.bandGap;
          bandTop[below] = y;
          y += headerFor(below) + S.bandPad;
        } else {
          const gapH = Math.max(M.rowGap, zone + 16);
          zoneTop.push(y + (gapH - zone) / 2);
          y += gapH;
        }
      } else {
        const gapH = h === 0 || h === R ? zone + (zone > 0 ? 4 : 2) : Math.max(M.rowGap, zone + 16);
        zoneTop.push(y + (gapH - zone) / 2);
        y += gapH;
      }
      zoneH.push(zone);
      if (h < R) {
        rowY.push(y);
        y += rowH[h]!;
      }
    }
    const height = Math.ceil(y);
    const trackY = (h: number, track: number): number => {
      const n = trackCount[h]!;
      const zone = zoneH[h]! - extra[h]!;
      const mid = zoneTop[h]! + extra[h]! / 2 + zone / 2;
      return mid + (track - (n - 1) / 2) * S.lane;
    };

    // Boxes.
    const laid: LaidBox[] = parts.boxes.map((b, i) => {
      const r = grid.row[i]!;
      const band = bands[bandOfRow[r]!]!;
      return {
        id: b.id,
        index: i,
        label: b.label,
        detail: b.detail ?? '',
        kind: b.kind,
        color: band.color,
        group: band.id,
        lines: boxText[i]!.lines,
        detailLines: boxText[i]!.detailLines,
        row: r,
        col: grid.col[i]!,
        x: X[grid.col[i]!]!,
        y: rowY[r]!,
        w: boxW,
        h: rowH[r]!,
      };
    });

    // Polylines.
    const lines: Point[][] = edges.map((e, i) => {
      const p = plans[i]!;
      const A = laid[e.a]!;
      const B = laid[e.b]!;
      if (p.route === 'side') {
        const ya = A.y + A.h / 2 + (portOffsets.get(`${i}a`) ?? 0);
        const yb = B.y + B.h / 2 + (portOffsets.get(`${i}b`) ?? 0);
        const xa = p.sideA === 'right' ? A.x + A.w : A.x;
        const xb = p.sideB === 'left' ? B.x : B.x + B.w;
        const y1 = (ya + yb) / 2;
        return [{ x: xa, y: y1 }, { x: xb, y: y1 }];
      }
      const xa = portX(e, 'a');
      const xb = portX(e, 'b');
      const edgeY = (box: LaidBox, side: Plan['sideA']): number => (side === 'top' ? box.y : box.y + box.h);
      const ya = edgeY(A, p.sideA);
      const yb = edgeY(B, p.sideB);
      const t0 = runOf.get(`${i}:0`);
      const t1 = runOf.get(`${i}:1`);
      const pts: Point[] = [{ x: xa, y: ya }];
      if (p.route === 'over') {
        const ty = t0 === undefined ? (p.sideA === 'top' ? A.y - 12 : A.y + A.h + 12) : trackY(p.channels[0]!, t0.track);
        pts.push({ x: xa, y: ty }, { x: xb, y: ty });
      } else if (p.corridor === null) {
        if (t0 !== undefined) {
          const ty = trackY(p.channels[0]!, t0.track);
          pts.push({ x: xa, y: ty }, { x: xb, y: ty });
        }
      } else {
        const lx = laneX(p, i);
        const ty1 = t0 === undefined ? undefined : trackY(p.channels[0]!, t0.track);
        const ty2 = t1 === undefined ? undefined : trackY(p.channels[1]!, t1.track);
        if (ty1 !== undefined) pts.push({ x: xa, y: ty1 }, { x: lx, y: ty1 });
        if (ty2 !== undefined) pts.push({ x: lx, y: ty2 }, { x: xb, y: ty2 });
      }
      pts.push({ x: xb, y: yb });
      return simplify(pts);
    });

    // Bands and their names.
    const laidBands: LaidBand[] = [];
    if (grouped) {
      bands.forEach((band, bi) => {
        const rect: Rect = { x: 0, y: bandTop[bi]!, w: W, h: bandBottom[bi]! - bandTop[bi]! };
        let name: LaidBand['name'] = null;
        if (band.label !== '') {
          if (M.narrow) {
            const text = ellipsize(band.label, W - 2 * S.padX, 'band', measure);
            const w = measure(text, 'band');
            const y1 = rect.y + 6;
            // Above the band's first row, where no line passes if there is such a place.
            let x = S.padX;
            const free = (xx: number): boolean => !lines.some((pts) => segments(pts).some(([p, q]) => p.x === q.x && p.x >= xx - 4 && p.x <= xx + w + 4 && Math.min(p.y, q.y) < y1 + S.bandLine && Math.max(p.y, q.y) > y1));
            for (let xx = S.padX; xx + w <= W - S.padX; xx += 4) {
              if (free(xx)) {
                x = xx;
                break;
              }
            }
            name = { x, y: y1, w, h: S.bandLine, lines: [text] };
          } else {
            const text = wrapText(band.label, M.side - 26, 3, 'band', measure);
            const firstRow = grid.rows.findIndex((r) => r.band === bi);
            const top = Math.max(rect.y + 10, rowY[firstRow]! + Math.max(0, (Math.min(rowH[firstRow]!, rect.h) - text.length * S.bandLine) / 2));
            name = { x: 14, y: top, w: Math.max(...text.map((l) => measure(l, 'band'))), h: text.length * S.bandLine, lines: text };
          }
        }
        laidBands.push({ ...rect, id: band.id, label: band.label, color: band.color, name });
      });
    }

    // Labels on their connections.
    const placed: Rect[] = [];
    const blocked: Rect[] = [...laid.map((b) => grow(b, 3)), ...laidBands.filter((b) => b.name !== null).map((b) => grow(b.name!, 3))];
    const failed = new Set<number>();
    const allRuns: [Point, Point, number][] = lines.flatMap((pts, j) => segments(pts).map(([u, v]): [Point, Point, number] => [u, v, j]));
    const tags: LaidConnection['tag'][] = edges.map((e, i) => {
      if (e.label === '') return null;
      const text = ellipsize(e.label, M.tagMax - 2 * S.tagPad, 'tag', measure);
      const w = Math.ceil(measure(text, 'tag')) + 2 * S.tagPad;
      const h = S.tagHeight;
      const own = segments(lines[i]!);
      let best: { rect: Rect; score: number } | undefined;
      own.forEach(([p, q], si) => {
        const horizontal = p.y === q.y;
        const len = horizontal ? Math.abs(q.x - p.x) : Math.abs(q.y - p.y);
        const along = horizontal ? w / 2 : h / 2;
        const startPad = si === 0 ? 4 : S.corner;
        const endPad = si === own.length - 1 ? S.arrowLength + 3 : S.corner;
        const lo = startPad + along;
        const hi = len - endPad - along;
        if (hi < lo) return;
        const mid = (lo + hi) / 2;
        for (let k = 0; k <= Math.ceil((hi - lo) / 2 / 4); k++) {
          for (const sgn of k === 0 ? [1] : [-1, 1]) {
            const d = mid + sgn * k * 4;
            if (d < lo - 0.01 || d > hi + 0.01) continue;
            const c = horizontal ? { x: p.x + Math.sign(q.x - p.x) * d, y: p.y } : { x: p.x, y: p.y + Math.sign(q.y - p.y) * d };
            // On a vertical run the plate may also hang to one side of its line, so it keeps clear of a line beside it.
            for (const shift of horizontal ? [0] : [0, -(w / 2 - 9), w / 2 - 9]) {
              const rect = { x: Math.round(c.x - w / 2 + shift), y: Math.round(c.y - h / 2), w, h };
              if (rect.x < 0 || rect.x + w > W || rect.y < 0 || rect.y + h > height) continue;
              if (blocked.some((r) => intersects(r, rect)) || placed.some((r) => intersects(grow(r, 3), rect))) continue;
              let covered = 0;
              for (const [u, v, j] of allRuns) if (j !== i) covered += coverage(rect, u, v);
              // A plate that would hide part of another line first asks for more room; only after that is it allowed.
              if (attempt < 2 && covered > 1) continue;
              const score = covered * 2 + k * 0.6 + (horizontal ? 0 : 4) + si * 0.5 + (shift === 0 ? 0 : 3);
              if (best === undefined || score < best.score - 1e-9) best = { rect, score };
            }
          }
        }
      });
      if (best === undefined) {
        failed.add(i);
        return null;
      }
      placed.push(best.rect);
      return { ...best.rect, text };
    });

    if (failed.size > 0 && attempt < 2) {
      for (const i of failed) {
        const p = plans[i]!;
        const e = edges[i]!;
        const hs = p.route === 'side' ? [] : p.channels.length > 0 ? p.channels : [];
        if (p.route === 'down' && p.corridor === null && hs.length === 0) hs.push(grid.row[e.a]! + 1);
        for (const h of hs) extra[h] = Math.min(extra[h]! + S.tagHeight + 8, 2 * (S.tagHeight + 8));
      }
      continue;
    }

    const connections: LaidConnection[] = edges.map((e, i) => {
      const c = parts.connections[i]!;
      const { path, heads } = drawLine(lines[i]!, c.arrows);
      return { index: i, id: c.id ?? null, from: c.from, to: c.to, label: e.label, style: c.style, arrows: c.arrows, points: lines[i]!, path, heads, tag: tags[i]! };
    });
    result = { width: W, height, narrow: M.narrow, columns: K, rows: R, bands: laidBands, boxes: laid, connections, leftOut: parts.leftOut, hiddenTags: failed.size };
    break;
  }
  return result!;
}

function simplify(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const q = { x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2 };
    const last = out[out.length - 1];
    if (last !== undefined && Math.abs(last.x - q.x) < 0.5 && Math.abs(last.y - q.y) < 0.5) continue;
    out.push(q);
  }
  // Points on a straight run between two others are dropped.
  for (let i = out.length - 2; i >= 1; i--) {
    const a = out[i - 1]!;
    const b = out[i]!;
    const c = out[i + 1]!;
    if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) out.splice(i, 1);
  }
  return out;
}

export function segments(pts: readonly Point[]): [Point, Point][] {
  const out: [Point, Point][] = [];
  for (let i = 1; i < pts.length; i++) out.push([pts[i - 1]!, pts[i]!]);
  return out;
}

function grow(r: Rect, d: number): Rect {
  return { x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** How much of a horizontal or vertical segment lies inside a rectangle. */
function coverage(r: Rect, p: Point, q: Point): number {
  if (p.y === q.y) {
    if (p.y <= r.y || p.y >= r.y + r.h) return 0;
    return Math.max(0, Math.min(r.x + r.w, Math.max(p.x, q.x)) - Math.max(r.x, Math.min(p.x, q.x)));
  }
  if (p.x <= r.x || p.x >= r.x + r.w) return 0;
  return Math.max(0, Math.min(r.y + r.h, Math.max(p.y, q.y)) - Math.max(r.y, Math.min(p.y, q.y)));
}

const f1 = (n: number): string => String(Math.round(n * 10) / 10);

/** The path of a line with rounded corners, shortened for its arrowheads, and the arrowheads. */
function drawLine(pts: readonly Point[], arrows: 'forward' | 'both' | 'none'): { path: string; heads: string } {
  const p = pts.map((q) => ({ ...q }));
  let heads = '';
  const head = (tip: Point, from: Point): Point => {
    const dx = Math.sign(tip.x - from.x);
    const dy = Math.sign(tip.y - from.y);
    const base = { x: tip.x - dx * S.arrowLength, y: tip.y - dy * S.arrowLength };
    const nx = -dy * S.arrowHalf;
    const ny = dx * S.arrowHalf;
    heads += `M${f1(tip.x)},${f1(tip.y)}L${f1(base.x + nx)},${f1(base.y + ny)}L${f1(base.x - nx)},${f1(base.y - ny)}Z`;
    // The line stops inside the arrowhead, so its end never shows past the point.
    return { x: tip.x - dx * (S.arrowLength - 2), y: tip.y - dy * (S.arrowLength - 2) };
  };
  if (arrows !== 'none' && p.length >= 2) p[p.length - 1] = head(p[p.length - 1]!, p[p.length - 2]!);
  if (arrows === 'both' && p.length >= 2) p[0] = head(p[0]!, p[1]!);
  let d = `M${f1(p[0]!.x)},${f1(p[0]!.y)}`;
  for (let i = 1; i < p.length - 1; i++) {
    const a = p[i - 1]!;
    const b = p[i]!;
    const c = p[i + 1]!;
    const l1 = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    const l2 = Math.abs(c.x - b.x) + Math.abs(c.y - b.y);
    const r = Math.max(0, Math.min(S.corner, l1 / 2, l2 / 2));
    const u = { x: b.x - Math.sign(b.x - a.x) * r, y: b.y - Math.sign(b.y - a.y) * r };
    const v = { x: b.x + Math.sign(c.x - b.x) * r, y: b.y + Math.sign(c.y - b.y) * r };
    d += `L${f1(u.x)},${f1(u.y)}Q${f1(b.x)},${f1(b.y)} ${f1(v.x)},${f1(v.y)}`;
  }
  const last = p[p.length - 1]!;
  d += `L${f1(last.x)},${f1(last.y)}`;
  return { path: d, heads };
}
