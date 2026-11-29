/**
 * The canvas control: draws the scene's shapes on an HTML canvas through
 * its 2D context, in list order. Positions are fractions of the canvas (x
 * of its width, y of its height), and lengths that follow no axis are
 * fractions of its width, as the `Shape` type says. Colours are token names
 * resolved against the view's design.
 *
 * Pointer and key events are reported with the contract's payloads: the
 * position as fractions of the canvas and the id of the topmost named shape
 * under the pointer, and keys only when they are listed in `keys` (never
 * Tab). Moves are reported only while pressed, one at a time: a move that
 * arrives while the previous one is unanswered replaces any move waiting.
 * The move still waiting when the pointer is released is sent just before
 * the release, so a gesture ends where the pointer was let go; after a
 * cancel, or once the canvas is gone, it is dropped. Every press and every
 * release of a key is sent, in order, however many are unanswered; a
 * repeat of a key held down is sent only while fewer than
 * `KEY_REPEAT_ROOM` of the canvas's key events are unanswered, so that a
 * key held down never piles up repeats the app works through after it was
 * let go.
 *
 * With actions the label and the actions are drawn as a bar on top of the
 * surface, and bar and surface are one card, as wide as the surface: the
 * pointer positions stay fractions of the surface alone. The `tools` slot
 * (a stack in it gives its children) is drawn in the same card, as a
 * drawing program draws its tools and their settings (`toolLayout`): its
 * palettes and icon-only buttons in a strip of a width of its own at the
 * start edge of the surface, one under another, in a group named for the
 * canvas; every other control of the slot, each in a compact form, in a
 * settings bar across the foot of the card, under strip and surface. Once
 * that bar has been drawn it keeps its place and its height while the canvas
 * is shown, empty when the slot has no setting at the moment, so a setting
 * that comes and goes with the chosen tool moves nothing. Where the canvas
 * has less than `NARROW_WIDTH` of width the strip is a bar between the title
 * bar and the surface, whose controls wrap onto more lines.
 *
 * A scene draws at most `CANVAS_LIMITS.shapes` shapes and
 * `CANVAS_LIMITS.points` path points in all, in scene order, as the
 * presenter's model of a canvas says; what is beyond them is not drawn.
 *
 * Every color token of a scene, and its ground, is drawn in the page's
 * mode, or in the mode the canvas's `mode` keeps; the card around it, its
 * title, strip and bar follow the page. A palette among the tools shows its
 * colors as the scene draws them.
 *
 * Image shapes load only an `http` or `https` address the presenter let
 * through, or an address the host gives for its own reference, and never a
 * source listed in `blocked`. Images are loaded with the element helper and
 * never placed in the document.
 */
import { clean, safeUrl, setAttr, setStyle } from '../dom.ts';
import type { Json, ViewNode } from '@openappdefinition/view';
import type { ControlRenderer } from '../paint/types.ts';
import { bool, fieldNum, fieldStr, isPlain, list, num, slot, str } from '../paint/tree.ts';
import { CANVAS_LIMITS, choiceForm, choiceOptions } from '@openappdefinition/view';
import { CORE, labelOf, setText } from './common.ts';
import { labelHeadline } from './header.ts';
import { hasIcon } from './icons.ts';

/** Tells the page a picture from the internet was held; what the page does with it never changes the drawing. */
function held(fn: () => void): void {
  try {
    fn();
  } catch {
    // The picture stays unloaded whatever the page does.
  }
}

/**
 * A point of a path as it is drawn. The segment that ends at it is straight,
 * or bends toward one control point (`cx`, `cy`: a quadratic curve) or two
 * (`c1x`, `c1y`, `c2x`, `c2y`: a cubic curve), placed as every position of a
 * scene. Only a curve's own fields are kept.
 */
export interface CanvasPoint {
  x: number;
  y: number;
  cx?: number;
  cy?: number;
  c1x?: number;
  c1y?: number;
  c2x?: number;
  c2y?: number;
}

export interface CanvasShape {
  kind: 'rect' | 'circle' | 'ellipse' | 'arc' | 'line' | 'path' | 'text' | 'image';
  id: string | undefined;
  x: number;
  y: number;
  width: number;
  height: number;
  r: number;
  /** A rectangle's corner radius, or an arc's radius, in units of the canvas width. */
  radius: number;
  radiusX: number;
  radiusY: number;
  /** Where an arc begins and ends, in degrees clockwise from pointing right. */
  from: number;
  to: number;
  x2: number;
  y2: number;
  /** A path's points that are drawn, each with two finite numbers; empty for every other kind. */
  points: CanvasPoint[];
  /** Whether a segment of the path that is drawn bends. */
  curved: boolean;
  closed: boolean;
  fill: string | undefined;
  stroke: string | undefined;
  strokeWidth: number | undefined;
  dash: 'solid' | 'dashed' | 'dotted';
  cap: 'round' | 'flat' | 'square';
  join: 'round' | 'sharp' | 'bevel';
  rotation: number;
  opacity: number;
  text: string;
  size: number;
  align: 'start' | 'center' | 'end';
  weight: 'body' | 'emphasis';
  source: string | undefined;
}

const KINDS: ReadonlySet<unknown> = new Set(['rect', 'circle', 'ellipse', 'arc', 'line', 'path', 'text', 'image']);

/** The end of a line where the shape leaves it out: a line, a path and an arc have round ends, the outline of a closed shape flat ones. */
const ROUND_ENDS: ReadonlySet<unknown> = new Set(['line', 'path', 'arc']);
/** The corners of a line where the shape leaves it out: a path and an arc have round corners, the others sharp ones. */
const ROUND_CORNERS: ReadonlySet<unknown> = new Set(['path', 'arc']);

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A path's points with two finite numbers each, in order, at most `max` of them; the others are passed over. */
function pointsOf(raw: unknown, max: number): CanvasPoint[] {
  const out: CanvasPoint[] = [];
  if (!Array.isArray(raw)) return out;
  for (const p of raw) {
    if (out.length >= max) break;
    if (!isPlain(p)) continue;
    const x = p['x'];
    const y = p['y'];
    if (!finite(x) || !finite(y)) continue;
    const { c1x, c1y, c2x, c2y, cx, cy } = p;
    if (finite(c1x) && finite(c1y) && finite(c2x) && finite(c2y)) out.push({ x, y, c1x, c1y, c2x, c2y });
    else if (finite(cx) && finite(cy)) out.push({ x, y, cx, cy });
    else out.push({ x, y });
  }
  return out;
}

/** Whether the segment that ends at a point bends. */
const bends = (p: CanvasPoint): boolean => p.cx !== undefined || p.c1x !== undefined;

/** Whether a drawn segment of a path bends: one that ends at a point after the first, or the closing one, which ends at the first. A path of one point is a dot. */
function curvedPath(points: readonly CanvasPoint[], closed: boolean): boolean {
  if (points.length < 2) return false;
  for (let i = 1; i < points.length; i++) if (bends(points[i]!)) return true;
  return closed && bends(points[0]!);
}

/** The part of a turn an arc covers, in degrees: from 0 when `to` is not past `from`, to 360 for a whole turn or more. */
function sweepOf(s: Pick<CanvasShape, 'from' | 'to'>): number {
  return Math.min(360, Math.max(0, s.to - s.from));
}

/**
 * One shape of a scene as an app wrote it, with every field filled, or undefined when it is not a shape the canvas draws.
 * `keepSource` is false for an image whose source was blocked; a path keeps at most `maxPoints` of its points.
 */
function shapeOf(raw: unknown, keepSource: boolean, maxPoints: number): CanvasShape | undefined {
  if (!isPlain(raw)) return undefined;
  const kind = raw['kind'];
  if (!KINDS.has(kind)) return undefined;
  const n = (k: string, d = 0): number => fieldNum(raw, k) ?? d;
  const align = raw['align'];
  const { dash, cap, join, weight } = raw;
  const points = kind === 'path' ? pointsOf(raw['points'], maxPoints) : [];
  const closed = kind === 'path' && raw['closed'] === true;
  return {
    kind: kind as CanvasShape['kind'],
    id: fieldStr(raw, 'id'),
    x: n('x'),
    y: n('y'),
    width: Math.max(0, n('width')),
    height: Math.max(0, n('height')),
    r: Math.max(0, n('r')),
    radius: Math.max(0, n('radius')),
    radiusX: Math.max(0, n('radiusX')),
    radiusY: Math.max(0, n('radiusY')),
    from: n('from'),
    to: n('to'),
    x2: n('x2'),
    y2: n('y2'),
    points,
    curved: curvedPath(points, closed),
    closed,
    fill: fieldStr(raw, 'fill'),
    stroke: fieldStr(raw, 'stroke'),
    strokeWidth: fieldNum(raw, 'strokeWidth'),
    dash: dash === 'dashed' || dash === 'dotted' ? dash : 'solid',
    cap: cap === 'round' || cap === 'flat' || cap === 'square' ? cap : ROUND_ENDS.has(kind) ? 'round' : 'flat',
    join: join === 'round' || join === 'sharp' || join === 'bevel' ? join : ROUND_CORNERS.has(kind) ? 'round' : 'sharp',
    rotation: kind === 'path' || kind === 'arc' ? 0 : n('rotation'),
    opacity: Math.min(1, Math.max(0, n('opacity', 1))),
    text: clean(fieldStr(raw, 'text') ?? '', 500),
    size: Math.max(0, n('size', 0.05)),
    align: align === 'start' || align === 'end' ? align : 'center',
    weight: weight === 'emphasis' ? 'emphasis' : 'body',
    source: kind === 'image' && keepSource ? fieldStr(raw, 'source') : undefined,
  };
}

/** Values found to be frozen all the way down, holding only data: such a value can never change. */
const unchangingValues = new WeakSet<object>();

/** Whether a value can never change: a plain value, or an array or plain object frozen all the way down that holds only data properties. */
function unchanging(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (unchangingValues.has(value)) return true;
  try {
    if (depth > 64 || !Object.isFrozen(value)) return false;
    const proto = Object.getPrototypeOf(value);
    if (Array.isArray(value) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return false;
    for (const k of Reflect.ownKeys(value)) {
      const d = Object.getOwnPropertyDescriptor(value, k);
      if (d === undefined || !('value' in d) || !unchanging(d.value, depth + 1)) return false;
    }
  } catch {
    return false;
  }
  unchangingValues.add(value);
  return true;
}

/**
 * The shapes made from parts of scenes that can never change, by the part:
 * whether an image's source was kept, how many points of a path were kept,
 * and whether those were all of its points that are drawn.
 */
const madeShapes = new WeakMap<object, { keepSource: boolean; points: number; all: boolean; shape: CanvasShape | undefined }[]>();

/** `shapeOf`, made once for a part of a scene that can never change and given again; the shape given is frozen. */
function shapeOnce(raw: unknown, keepSource: boolean, maxPoints: number): CanvasShape | undefined {
  if (raw === null || typeof raw !== 'object' || !unchanging(raw)) return shapeOf(raw, keepSource, maxPoints);
  const made = madeShapes.get(raw) ?? [];
  for (const m of made) {
    if (m.keepSource === keepSource && (m.all ? maxPoints >= m.points : maxPoints === m.points)) return m.shape;
  }
  const shape = shapeOf(raw, keepSource, maxPoints);
  if (shape !== undefined) {
    Object.freeze(shape.points);
    Object.freeze(shape);
  }
  const points = shape?.points.length ?? 0;
  // All its points that are drawn are kept when fewer than allowed were taken, or when allowing one more takes none more.
  const all = points < maxPoints || points === pointsOf((raw as Record<string, unknown>)['kind'] === 'path' ? (raw as Record<string, unknown>)['points'] : undefined, maxPoints + 1).length;
  if (made.length < 4) made.push({ keepSource, points, all, shape });
  madeShapes.set(raw, made);
  return shape;
}

/** The shapes of a scene the canvas draws, within `CANVAS_LIMITS`: a path past the limit of points keeps the points before it, and a later path none. */
function drawable(scene: readonly unknown[], keepSource: (i: number) => boolean): CanvasShape[] {
  const out: CanvasShape[] = [];
  let points: number = CANVAS_LIMITS.points;
  const end = Math.min(scene.length, CANVAS_LIMITS.shapes);
  for (let i = 0; i < end; i++) {
    const shape = shapeOnce(scene[i], keepSource(i), points);
    if (shape === undefined) continue;
    points -= shape.points.length;
    out.push(shape);
  }
  return out;
}

export function shapesOf(node: ViewNode): CanvasShape[] {
  const blocked = new Set(node.blocked.filter((b) => b.prop === 'scene').map((b) => b.path));
  return drawable(list(node.props, 'scene'), (i) => !blocked.has(`/${i}/source`));
}

/**
 * The id of the topmost named shape at a point given in canvas fractions;
 * `aspect` is width divided by height. `shapes` are a scene's shapes as an
 * app writes them, with the fields it leaves out, or as `shapesOf` gives
 * them: each is read as the canvas draws it, and one the canvas does not
 * draw is passed over.
 */
export function hitTest(shapes: readonly unknown[], x: number, y: number, aspect: number, measure?: (s: CanvasShape) => number | undefined): string | null {
  return hitShapes(drawable(shapes, () => true), x, y, aspect, measure);
}

/** How far from a line, or from the line of a path, the pointer still hits it, in units of the canvas width. */
function reach(s: CanvasShape): number {
  return Math.max((s.strokeWidth ?? 0.004) / 2, 0.012);
}

/** The distance from (px, py) to the segment from (ax, ay) to (bx, by). */
function toSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2));
  return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
}

/**
 * The box around the points of a path and their control points, kept with a
 * shape that is frozen (made once, `shapeOnce`). A curve lies within the
 * points that make it, so the whole line lies in the box.
 */
const boxes = new WeakMap<CanvasShape, { minX: number; maxX: number; minY: number; maxY: number; most: number }>();

function boxOf(s: CanvasShape): { minX: number; maxX: number; minY: number; maxY: number; most: number } | undefined {
  if (!Object.isFrozen(s)) return undefined;
  let box = boxes.get(s);
  if (box === undefined) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const take = (x: number, y: number): void => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };
    for (const p of s.points) {
      take(p.x, p.y);
      if (p.cx !== undefined) take(p.cx, p.cy!);
      if (p.c1x !== undefined) {
        take(p.c1x, p.c1y!);
        take(p.c2x!, p.c2y!);
      }
    }
    box = { minX, maxX, minY, maxY, most: Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY)) };
    boxes.set(s, box);
  }
  return box;
}

/**
 * Whether (px, py) is far enough outside the box around a path's points that
 * the path cannot be hit there: further than its reach from the box, with a
 * margin far wider than any rounding of the distances `onPath` works out.
 * A point inside the fill is inside the box, and a point on the line within
 * the reach of it.
 */
function outsideBox(s: CanvasShape, px: number, py: number, aspect: number): boolean {
  if (!(aspect > 0 && Number.isFinite(aspect))) return false;
  const box = boxOf(s);
  if (box === undefined) return false;
  const minY = box.minY / aspect;
  const maxY = box.maxY / aspect;
  const margin = reach(s) + 1e-9 * (1 + Math.max(box.most, Math.abs(minY), Math.abs(maxY), Math.abs(px), Math.abs(py)));
  return px < box.minX - margin || px > box.maxX + margin || py < minY - margin || py > maxY + margin;
}

/**
 * The points along the curve from `a` to `b` that bends as `b` says, `b`
 * included and `a` not, appended to `out`: close enough together that the
 * straight lines between them stray from the curve by less than a
 * ten-thousandth of the canvas (Wang's bound on the second differences of
 * the control polygon), with at most 64 lines for one curve.
 */
function alongCurve(a: CanvasPoint, b: CanvasPoint, out: CanvasPoint[]): void {
  const TOLERANCE = 1e-4;
  if (b.c1x !== undefined) {
    const x1 = b.c1x;
    const y1 = b.c1y!;
    const x2 = b.c2x!;
    const y2 = b.c2y!;
    const m = Math.max(Math.hypot(a.x - 2 * x1 + x2, a.y - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + b.x, y1 - 2 * y2 + b.y));
    const n = Math.min(64, Math.max(1, Math.ceil(Math.sqrt((0.75 * m) / TOLERANCE))));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const u = 1 - t;
      out.push({ x: u * u * u * a.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * b.x, y: u * u * u * a.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * b.y });
    }
  } else if (b.cx !== undefined) {
    const x1 = b.cx;
    const y1 = b.cy!;
    const m = Math.hypot(a.x - 2 * x1 + b.x, a.y - 2 * y1 + b.y);
    const n = Math.min(64, Math.max(1, Math.ceil(Math.sqrt((0.25 * m) / TOLERANCE))));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const u = 1 - t;
      out.push({ x: u * u * a.x + 2 * u * t * x1 + t * t * b.x, y: u * u * a.y + 2 * u * t * y1 + t * t * b.y });
    }
  }
  out.push({ x: b.x, y: b.y });
}

/** A curved path as straight lines: `line` the open line its stroke follows, the closing segment included, and `ring` the outline its fill covers, closed by a straight line where the path does not bend its closing segment. */
const flattened = new WeakMap<CanvasShape, { line: CanvasPoint[]; ring: CanvasPoint[] }>();

function flatten(s: CanvasShape): { line: CanvasPoint[]; ring: CanvasPoint[] } {
  const kept = flattened.get(s);
  if (kept !== undefined) return kept;
  const pts = s.points;
  const first = pts[0]!;
  const line: CanvasPoint[] = [{ x: first.x, y: first.y }];
  for (let i = 1; i < pts.length; i++) alongCurve(pts[i - 1]!, pts[i]!, line);
  let ring = line;
  if (s.closed) {
    const open = line.length;
    alongCurve(pts[pts.length - 1]!, first, line);
    // The fill follows a bent closing segment; a straight one it closes by itself.
    ring = bends(first) ? line.slice(0, -1) : line.slice(0, open);
  }
  const made = { line, ring };
  if (Object.isFrozen(s)) flattened.set(s, made);
  return made;
}

/** Whether a path's fill is drawn when it has one: it has three points or more, or it bends, and so can hold an inside. */
const filled = (s: CanvasShape): boolean => s.points.length > 2 || s.curved;

/** Whether (px, py) is on a path's line, or inside it when it has a fill (by the nonzero rule its fill is drawn with, as if the last point joined the first); y is in units of the width. */
function onPath(s: CanvasShape, px: number, py: number, aspect: number): boolean {
  if (s.points.length === 0) return false;
  if (outsideBox(s, px, py, aspect)) return false;
  // A curved path is tried as the straight lines that follow its curves; its closing segment is then part of its line.
  const flat = s.curved ? flatten(s) : undefined;
  const pts = flat?.line ?? s.points;
  const closed = flat === undefined && s.closed;
  const stroked = s.stroke !== undefined || s.fill === undefined;
  const r = reach(s);
  if (stroked) {
    const first = pts[0] as { x: number; y: number };
    let ax = first.x;
    let ay = first.y / aspect;
    if (pts.length === 1 && Math.hypot(px - ax, py - ay) <= r) return true;
    const last = closed ? pts.length : pts.length - 1;
    for (let i = 1; i <= last; i++) {
      const p = pts[i % pts.length] as { x: number; y: number };
      const bx = p.x;
      const by = p.y / aspect;
      if (toSegment(px, py, ax, ay, bx, by) <= r) return true;
      ax = bx;
      ay = by;
    }
  }
  if (s.fill === undefined || !filled(s)) return false;
  const ring = flat?.ring ?? s.points;
  // How many times the outline winds around the point: any number but zero is inside.
  let winding = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j] as { x: number; y: number };
    const b = ring[i] as { x: number; y: number };
    const ay = a.y / aspect;
    const by = b.y / aspect;
    const side = (b.x - a.x) * (py - ay) - (px - a.x) * (by - ay);
    if (ay <= py) {
      if (by > py && side > 0) winding++;
    } else if (by <= py && side < 0) winding--;
  }
  return winding !== 0;
}

/** A rectangle's corner radius as it is drawn, in the units of its sides: never more than half the shorter side. */
function cornerOf(radius: number, w: number, h: number): number {
  return Math.max(0, Math.min(radius, w / 2, h / 2));
}

/**
 * Whether (px, py) is on an arc: on its line, with the reach of a line, ends
 * included, when it is stroked; inside its wedge when it has a fill, and on
 * the outline of the wedge when that is stroked too. y is in units of the width.
 */
function onArc(s: CanvasShape, px: number, py: number, aspect: number): boolean {
  const sweep = sweepOf(s);
  if (sweep === 0) return false;
  const cx = s.x;
  const cy = s.y / aspect;
  const dx = px - cx;
  const dy = py - cy;
  const d = Math.hypot(dx, dy);
  const turn = (((Math.atan2(dy, dx) * 180) / Math.PI - s.from) % 360 + 360) % 360;
  const within = sweep === 360 || turn <= sweep;
  if (s.fill !== undefined && within && d <= s.radius) return true;
  if (s.stroke === undefined && s.fill !== undefined) return false;
  const r = reach(s);
  if (within && Math.abs(d - s.radius) <= r) return true;
  if (sweep === 360) return false;
  const end = (deg: number): [number, number] => [cx + s.radius * Math.cos((deg * Math.PI) / 180), cy + s.radius * Math.sin((deg * Math.PI) / 180)];
  const [ax, ay] = end(s.from);
  const [bx, by] = end(s.from + sweep);
  // An arc alone is hit at its ends; a wedge along its two sides from the center.
  if (s.fill === undefined) return Math.hypot(px - ax, py - ay) <= r || Math.hypot(px - bx, py - by) <= r;
  return toSegment(px, py, cx, cy, ax, ay) <= r || toSegment(px, py, cx, cy, bx, by) <= r;
}

/**
 * Sets the line a shape is stroked with: its width, its ends, its corners,
 * and its dashes, whose lengths follow the width as the context took it. A
 * dash is three widths long and a dot one width, with a gap of two widths
 * after a dash and of one after a dot, whatever the ends: a round or square
 * end reaches half a width past each end of a dash, so the dash is drawn that
 * much shorter.
 */
function pen(g: CanvasRenderingContext2D, s: CanvasShape, lw: number): void {
  g.lineWidth = lw;
  g.lineCap = s.cap === 'flat' ? 'butt' : s.cap;
  g.lineJoin = s.join === 'sharp' ? 'miter' : s.join;
  if (s.dash === 'solid') return;
  const w = g.lineWidth;
  const ends = s.cap === 'flat' ? 0 : w;
  const [on, off] = s.dash === 'dashed' ? [3 * w, 2 * w] : [w, w];
  g.setLineDash([Math.max(0, on - ends), off + ends]);
}

/** Begins the path of a rectangle whose corners are rounded with radius r, from its top left corner, clockwise. */
function roundedRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const q = Math.PI / 2;
  g.beginPath();
  g.moveTo(x + r, y);
  g.arc(x + w - r, y + r, r, -q, 0);
  g.arc(x + w - r, y + h - r, r, 0, q);
  g.arc(x + r, y + h - r, r, q, 2 * q);
  g.arc(x + r, y + r, r, 2 * q, 3 * q);
  g.closePath();
}

/** `hitTest` over shapes `shapesOf` already prepared, as the canvas itself asks on every pointer event. */
function hitShapes(shapes: readonly CanvasShape[], x: number, y: number, aspect: number, measure?: (s: CanvasShape) => number | undefined): string | null {
  // Work in units of the canvas width on both axes, so circles stay round.
  const px = x;
  const py = y / aspect;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i] as CanvasShape;
    if (s.id === undefined || s.opacity === 0) continue;
    let inside = false;
    const rot = (cx: number, cy: number): { u: number; v: number } => {
      if (s.rotation === 0) return { u: px - cx, v: py - cy };
      const a = (-s.rotation * Math.PI) / 180;
      const dx = px - cx;
      const dy = py - cy;
      return { u: dx * Math.cos(a) - dy * Math.sin(a), v: dx * Math.sin(a) + dy * Math.cos(a) };
    };
    switch (s.kind) {
      case 'rect':
      case 'image': {
        const w = s.width;
        const h = s.height / aspect;
        const c = rot(s.x + w / 2, s.y / aspect + h / 2);
        inside = Math.abs(c.u) <= w / 2 && Math.abs(c.v) <= h / 2;
        // A rounded corner leaves out what lies beyond the quarter circle that rounds it.
        const r = s.kind === 'rect' ? cornerOf(s.radius, w, h) : 0;
        if (inside && r > 0) {
          const qx = Math.abs(c.u) - (w / 2 - r);
          const qy = Math.abs(c.v) - (h / 2 - r);
          inside = qx <= 0 || qy <= 0 || qx * qx + qy * qy <= r * r;
        }
        break;
      }
      case 'circle': {
        const dx = px - s.x;
        const dy = py - s.y / aspect;
        inside = dx * dx + dy * dy <= s.r * s.r;
        break;
      }
      case 'ellipse': {
        if (s.radiusX === 0 || s.radiusY === 0) break;
        const c = rot(s.x, s.y / aspect);
        inside = (c.u / s.radiusX) ** 2 + (c.v / s.radiusY) ** 2 <= 1;
        break;
      }
      case 'arc':
        inside = onArc(s, px, py, aspect);
        break;
      case 'line':
        inside = toSegment(px, py, s.x, s.y / aspect, s.x2, s.y2 / aspect) <= reach(s);
        break;
      case 'path':
        inside = onPath(s, px, py, aspect);
        break;
      case 'text': {
        const w = measure?.(s) ?? s.size * 0.6 * [...s.text].length;
        const h = s.size;
        const left = s.align === 'start' ? s.x : s.align === 'end' ? s.x - w : s.x - w / 2;
        const c = rot(left + w / 2, s.y / aspect);
        inside = Math.abs(c.u) <= w / 2 && Math.abs(c.v) <= h / 2;
        break;
      }
    }
    if (inside) return s.id;
  }
  return null;
}

/** Whether two shapes are drawn alike: every field the same, and the same points in the same order. */
function sameShape(a: CanvasShape, b: CanvasShape): boolean {
  if (a === b) return true;
  for (const k of Object.keys(a) as (keyof CanvasShape)[]) {
    if (k === 'points') continue;
    if (!Object.is(a[k], b[k])) return false;
  }
  if (Object.keys(a).length !== Object.keys(b).length) return false;
  const p = a.points;
  const q = b.points;
  if (p === q) return true;
  if (p.length !== q.length) return false;
  for (let i = 0; i < p.length; i++) {
    const a1 = p[i]!;
    const b1 = q[i]!;
    if (!Object.is(a1.x, b1.x) || !Object.is(a1.y, b1.y)) return false;
    if ((bends(a1) || bends(b1)) && !(Object.is(a1.cx, b1.cx) && Object.is(a1.cy, b1.cy) && Object.is(a1.c1x, b1.c1x) && Object.is(a1.c1y, b1.c1y) && Object.is(a1.c2x, b1.c2x) && Object.is(a1.c2y, b1.c2y))) return false;
  }
  return true;
}

/**
 * A scene with fewer shapes and path points together than this is drawn
 * whole each time: drawing them again costs about what taking a kept picture
 * back would, so no picture is kept of it.
 */
const PICTURE_FROM = 1500;

/** Whether a scene is heavy enough to keep a picture of: its shapes and the points of its paths, counted together. */
function heavy(shapes: readonly CanvasShape[]): boolean {
  let n = shapes.length;
  for (const s of shapes) {
    n += s.points.length;
    if (n >= PICTURE_FROM) return true;
  }
  return false;
}

const KEY_NAMES: Record<string, string> = { ' ': 'Space', Spacebar: 'Space' };

/** Below this width of its card a canvas draws its tools as a bar above the surface, as a diagram lays itself out for a narrow width. */
export const NARROW_WIDTH = 600;

/**
 * How many of a canvas's key events may be unanswered for a repeat of a key
 * held down to be sent; a repeat beyond them is passed over. A press and a
 * release are always sent. Two keep a held key moving at the pace the app
 * answers, and leave at most two repeats to work through once it is let go.
 */
export const KEY_REPEAT_ROOM = 2;

/** The nodes of a canvas's `tools` slot, as the presenter filled it. */
export function toolSlot(node: ViewNode): ViewNode[] {
  return slot(node, 'tools').flatMap((i) => (Array.isArray(i.nodes) ? i.nodes : []));
}

/** The controls of a canvas's `tools` slot, in order: a stack in the slot gives its children. */
export function toolNodes(node: ViewNode): ViewNode[] {
  return toolSlot(node).flatMap((n) => (n.control === `${CORE}stack` && !n.hidden ? n.children : [n]));
}

/**
 * Whether a control of the `tools` slot is a tool, drawn in the strip: a
 * choice drawn as a palette (of colors or of symbols), or a button that
 * shows its icon alone. Anything else (a slider, an input, a toggle, a
 * choice drawn as radio buttons or a drop-down, a button that shows its
 * label, a text) is a setting of the tools.
 */
export function isTool(n: ViewNode): boolean {
  if (n.control === `${CORE}choice`) {
    const form = choiceForm(choiceOptions(list(n.props, 'options'), hasIcon));
    return form === 'icon' || form === 'swatch';
  }
  return n.control === `${CORE}button` && bool(n.props, 'iconOnly') && hasIcon(n.props['icon']);
}

/**
 * Where the controls of a canvas's `tools` slot are drawn, in the slot's
 * order: the tools in the strip, the settings in the bar at the foot of the
 * card. A stack in the slot whose controls are all tools is drawn in the
 * strip as it is; otherwise its controls are placed one by one.
 */
export function toolLayout(node: ViewNode): { strip: ViewNode[]; settings: ViewNode[] } {
  const strip: ViewNode[] = [];
  const settings: ViewNode[] = [];
  for (const top of toolSlot(node)) {
    if (top.control === `${CORE}stack` && !top.hidden) {
      if (top.children.length > 0 && top.children.every(isTool)) strip.push(top);
      else for (const c of top.children) (isTool(c) ? strip : settings).push(c);
    } else (isTool(top) ? strip : settings).push(top);
  }
  return { strip, settings };
}

export const canvas: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const summaryId = ctx.id('canvas-summary');
  const board = h('canvas', { class: 'oad-c-canvas-board', attrs: { tabindex: 0, 'aria-describedby': summaryId } });
  const summary = h('p', { class: 'oad-visually-hidden', attrs: { id: summaryId, 'aria-live': 'polite' } });
  const frame = h('div', { class: 'oad-c-canvas-frame' }, board);
  // The card holds the title bar, when there is one, and the surface; without a bar it adds nothing to the drawing.
  const body = h('div', { class: 'oad-c-canvas-body' }, frame);
  const tools = h('div', { class: 'oad-c-canvas-tools', attrs: { role: 'group' } });
  const settings = h('div', { class: 'oad-c-canvas-settings', attrs: { role: 'group' } });
  // The height the settings bar keeps, at the width it was measured at, once it has been drawn.
  let kept: { width: number; height: number } | undefined;
  const card = h('div', { class: 'oad-c-canvas-card' }, body);
  const element = h('div', { class: 'oad-c-canvas' }, card, summary);
  const headline = labelHeadline(ctx);
  let shapes: CanvasShape[] = [];
  let aspect = 1;
  let background: string | undefined;
  const images = new Map<string, { img: HTMLImageElement | undefined; state: 'loading' | 'ready' | 'failed' }>();
  let disposed = false;
  let pressed: number | undefined;
  let movesOnTheWay = 0;
  let moveWaiting: Record<string, Json> | undefined;
  let frameRequested = false;

  const context = (): CanvasRenderingContext2D | null => {
    try {
      return board.getContext('2d');
    } catch {
      return null;
    }
  };

  const imageFor = (source: string): HTMLImageElement | undefined => {
    const found = images.get(source);
    if (found !== undefined) return found.state === 'ready' ? found.img : undefined;
    const entry: { img: HTMLImageElement | undefined; state: 'loading' | 'ready' | 'failed' } = { img: undefined, state: 'loading' };
    images.set(source, entry);
    const load = (address: string | undefined, schemes: readonly ('https' | 'http' | 'blob' | 'data')[]): void => {
      const href = address === undefined ? undefined : safeUrl(address, schemes);
      if (href === undefined || disposed) {
        entry.state = 'failed';
        return;
      }
      const img = h('img', { src: href, attrs: { alt: '', decoding: 'async' } });
      img.addEventListener('load', () => {
        entry.img = img;
        entry.state = 'ready';
        picture = undefined;
        requestDraw();
      });
      img.addEventListener('error', () => {
        entry.state = 'failed';
      });
    };
    if (/^https?:/i.test(source)) {
      if (ctx.holdPictures !== undefined) {
        entry.state = 'failed';
        held(ctx.holdPictures);
      } else load(source, ['https', 'http']);
    }
    else if (ctx.files !== undefined) {
      let p: Promise<string | undefined>;
      try {
        p = Promise.resolve(ctx.files.url(source));
      } catch {
        p = Promise.resolve(undefined);
      }
      void p.then(
        (u) => load(typeof u === 'string' ? u : undefined, ['https', 'http', 'blob', 'data']),
        () => {
          entry.state = 'failed';
        },
      );
    } else entry.state = 'failed';
    return undefined;
  };

  const requestDraw = (): void => {
    if (frameRequested || disposed) return;
    frameRequested = true;
    const win = ctx.document.defaultView as (Window & typeof globalThis) | null;
    const run = (): void => {
      frameRequested = false;
      draw();
    };
    if (win !== null && typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(run);
    else queueMicrotask(run);
  };

  /** The font a text shape is drawn in on a surface W pixels wide: the design's weight of the type it names, its size, the family given. */
  const fontOf = (s: CanvasShape, W: number, family: string): string => {
    const size = Math.round(Math.max(1, s.size * W));
    const weight = ctx.fontWeight(s.weight);
    return weight === 400 ? `${size}px ${family}` : `${weight} ${size}px ${family}`;
  };

  /** Draws one shape as the scene says, on a surface W by H pixels, each shape from the same state of the context. */
  const drawShape = (g: CanvasRenderingContext2D, s: CanvasShape, W: number, H: number, family: string): void => {
    g.save();
    g.globalAlpha = s.opacity;
    const rotate = (cx: number, cy: number): void => {
      if (s.rotation === 0) return;
      g.translate(cx, cy);
      g.rotate((s.rotation * Math.PI) / 180);
      g.translate(-cx, -cy);
    };
    const lw = (s.strokeWidth ?? 0.004) * W;
    /** Fills the path begun, then strokes it, as the shape has a fill and a stroke. */
    const paint = (): void => {
      if (s.fill !== undefined) {
        g.fillStyle = ctx.colorValue(s.fill, 'accent');
        g.fill();
      }
      if (s.stroke !== undefined) {
        g.strokeStyle = ctx.colorValue(s.stroke, 'text');
        pen(g, s, lw);
        g.stroke();
      }
    };
    switch (s.kind) {
      case 'rect': {
        const x = s.x * W;
        const y = s.y * H;
        const w = s.width * W;
        const hh = s.height * H;
        rotate(x + w / 2, y + hh / 2);
        const r = cornerOf(s.radius * W, w, hh);
        if (r > 0) {
          roundedRect(g, x, y, w, hh, r);
          paint();
          break;
        }
        if (s.fill !== undefined) {
          g.fillStyle = ctx.colorValue(s.fill, 'accent');
          g.fillRect(x, y, w, hh);
        }
        if (s.stroke !== undefined) {
          g.strokeStyle = ctx.colorValue(s.stroke, 'text');
          pen(g, s, lw);
          g.strokeRect(x, y, w, hh);
        }
        break;
      }
      case 'circle': {
        g.beginPath();
        g.arc(s.x * W, s.y * H, s.r * W, 0, Math.PI * 2);
        paint();
        break;
      }
      case 'ellipse': {
        g.beginPath();
        g.ellipse(s.x * W, s.y * H, s.radiusX * W, s.radiusY * W, (s.rotation * Math.PI) / 180, 0, Math.PI * 2);
        paint();
        break;
      }
      case 'arc': {
        const sweep = sweepOf(s);
        if (sweep === 0) break;
        const cx = s.x * W;
        const cy = s.y * H;
        const r = s.radius * W;
        const a0 = (s.from * Math.PI) / 180;
        const a1 = sweep === 360 ? a0 + Math.PI * 2 : ((s.from + sweep) * Math.PI) / 180;
        /** The arc alone, or with a fill the wedge it makes with the center; a whole turn is a disk. */
        const trace = (wedge: boolean): void => {
          g.beginPath();
          if (wedge && sweep < 360) g.moveTo(cx, cy);
          g.arc(cx, cy, r, a0, a1);
          if (wedge) g.closePath();
        };
        if (s.fill !== undefined) {
          trace(true);
          g.fillStyle = ctx.colorValue(s.fill, 'accent');
          g.fill();
          if (s.stroke === undefined) break;
        }
        trace(s.fill !== undefined);
        g.strokeStyle = ctx.colorValue(s.stroke, 'text');
        pen(g, s, lw);
        g.stroke();
        break;
      }
      case 'line': {
        g.beginPath();
        g.moveTo(s.x * W, s.y * H);
        g.lineTo(s.x2 * W, s.y2 * H);
        g.strokeStyle = ctx.colorValue(s.stroke, 'text');
        pen(g, s, lw);
        g.stroke();
        break;
      }
      case 'path': {
        const pts = s.points;
        if (pts.length === 0) break;
        const first = pts[0] as CanvasPoint;
        /** The segment from the point before to `p`, straight or bent as `p` says. */
        const segment = (p: CanvasPoint): void => {
          if (p.c1x !== undefined) g.bezierCurveTo(p.c1x * W, p.c1y! * H, p.c2x! * W, p.c2y! * H, p.x * W, p.y * H);
          else if (p.cx !== undefined) g.quadraticCurveTo(p.cx * W, p.cy! * H, p.x * W, p.y * H);
          else g.lineTo(p.x * W, p.y * H);
        };
        /** The line through the points; closed, its closing segment bent as the first point says. */
        const trace = (close: boolean): void => {
          g.beginPath();
          g.moveTo(first.x * W, first.y * H);
          for (let i = 1; i < pts.length; i++) segment(pts[i] as CanvasPoint);
          if (close) {
            if (s.closed && bends(first)) segment(first);
            g.closePath();
          }
        };
        if (s.fill !== undefined && filled(s)) {
          trace(true);
          g.fillStyle = ctx.colorValue(s.fill, 'accent');
          g.fill();
        }
        if (s.stroke === undefined && s.fill !== undefined) break;
        g.strokeStyle = ctx.colorValue(s.stroke, 'text');
        g.fillStyle = g.strokeStyle;
        if (pts.length === 1) {
          // One point is a round dot as wide as the line.
          g.beginPath();
          g.arc(first.x * W, first.y * H, lw / 2, 0, Math.PI * 2);
          g.fill();
          break;
        }
        trace(s.closed);
        pen(g, s, lw);
        g.stroke();
        break;
      }
      case 'text': {
        g.font = fontOf(s, W, family);
        g.textAlign = s.align === 'start' ? 'left' : s.align === 'end' ? 'right' : 'center';
        g.textBaseline = 'middle';
        rotate(s.x * W, s.y * H);
        g.fillStyle = ctx.colorValue(s.fill, 'text');
        g.fillText(s.text, s.x * W, s.y * H);
        break;
      }
      case 'image': {
        if (s.source === undefined) break;
        const img = imageFor(s.source);
        if (img === undefined) break;
        const x = s.x * W;
        const y = s.y * H;
        const w = s.width * W;
        const hh = s.height * H;
        rotate(x + w / 2, y + hh / 2);
        try {
          g.drawImage(img, x, y, w, hh);
        } catch {
          // An image that cannot be drawn is left out.
        }
        break;
      }
    }
    g.restore();
  };

  /**
   * The picture of the shapes before the last one, kept between drawings: a
   * copy of the surface's own pixels once it held them, so every shape is
   * drawn by the surface itself, in order, as without it. While a pen draws,
   * only the stroke at the end of the scene changes; the surface then takes
   * the kept picture back whole and draws only what follows it. The picture
   * is one canvas the size of the surface, kept only of a scene heavy enough
   * that this saves work (`PICTURE_FROM`). It is used only while it is the
   * picture of the very same shapes in the very same colors, on a background
   * of the same color that covers it, at the same size; it is let go when an
   * image loads, when the page's mode changes, when the surface or the
   * picture loses its context, and
   * whenever the scene holds text (whose type may still be loading) or a
   * shape that is not fully opaque. And it is used only where a canvas of
   * the surface's size, here, gives exactly the pixels of drawing in order
   * when it takes a picture back and draws on it (`copiesExactly`): a canvas
   * the browser fills on the graphics card can keep more than its pixels
   * between drawings, and there the whole scene is drawn every time.
   * Otherwise the whole scene is drawn.
   */
  let picture: { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D; W: number; H: number; background: string; shapes: CanvasShape[]; colors: string[] } | undefined;
  /** What `copiesExactly` found, for one size; tried again after a context was lost or the page was hidden. */
  let tried: { W: number; H: number; exact: boolean } | undefined;
  const forget = (): void => {
    picture = undefined;
    tried = undefined;
  };
  board.addEventListener('contextlost', forget);
  board.addEventListener('contextrestored', forget);
  ctx.document.addEventListener('visibilitychange', forget);
  /**
   * Whether, on a canvas W by H pixels of this document, shapes drawn on a
   * picture copied back give exactly the pixels of the same shapes drawn in
   * order. It is tried on canvases of its own, never the surface: lines with
   * round joins crossing a line and a filled circle, drawn in order on one,
   * and on another drawn up to the last line, copied out and back, and the
   * last line drawn; their pixels are compared.
   */
  const copiesExactly = (W: number, H: number): boolean => {
    if (tried !== undefined && tried.W === W && tried.H === H) return tried.exact;
    let exact = false;
    const made: HTMLCanvasElement[] = [];
    try {
      const make = (): CanvasRenderingContext2D | null => {
        const c = ctx.e.h('canvas', {});
        made.push(c);
        c.width = W;
        c.height = H;
        return c.getContext('2d');
      };
      const inOrder = make();
      const copied = make();
      const between = make();
      if (inOrder !== null && copied !== null && between !== null) {
        const n = Math.min(48, W, H);
        const line = (g: CanvasRenderingContext2D, color: string, width: number, points: number[][]): void => {
          g.beginPath();
          g.moveTo(points[0]![0]! * n, points[0]![1]! * n);
          for (const p of points.slice(1)) g.lineTo(p[0]! * n, p[1]! * n);
          g.strokeStyle = color;
          g.lineWidth = width;
          g.lineCap = 'round';
          g.lineJoin = 'round';
          g.stroke();
        };
        const first = (g: CanvasRenderingContext2D): void => {
          g.fillStyle = '#ffffff';
          g.fillRect(0, 0, W, H);
          line(g, '#16181d', 5, [[0.1, 0.2], [0.5, 0.45], [0.9, 0.25], [0.6, 0.9]]);
          g.beginPath();
          g.arc(0.35 * n, 0.7 * n, 0.15 * n, 0, Math.PI * 2);
          g.fillStyle = '#0f6e6e';
          g.fill();
        };
        const last = (g: CanvasRenderingContext2D): void => line(g, '#c2185b', 7, [[0.15, 0.3], [0.52, 0.5], [0.85, 0.3], [0.3, 0.8]]);
        first(inOrder);
        last(inOrder);
        first(copied);
        between.globalCompositeOperation = 'copy';
        between.drawImage(copied.canvas, 0, 0);
        copied.globalCompositeOperation = 'copy';
        copied.drawImage(between.canvas, 0, 0);
        copied.globalCompositeOperation = 'source-over';
        last(copied);
        const a = inOrder.getImageData(0, 0, n, n).data;
        const b = copied.getImageData(0, 0, n, n).data;
        // The first pixel is the ground, fully there, and something was drawn on it: a canvas that could not draw shows nothing either way.
        const drawn = a.length >= 4 && a[3] === 255 && a.some((v) => v !== 255);
        exact = drawn && a.length === b.length && a.every((v, i) => v === b[i]);
      }
    } catch {
      exact = false;
    }
    // The canvases tried on are let go at once, without waiting for them to be collected.
    for (const c of made) {
      try {
        c.width = 0;
        c.height = 0;
      } catch {
        // A canvas that cannot be sized is left to be collected.
      }
    }
    tried = { W, H, exact };
    return exact;
  };
  /** The colors a shape is drawn in, as its drawing asks for them. */
  const colorsOf = (s: CanvasShape): string => `${ctx.colorValue(s.fill, 'accent')} ${ctx.colorValue(s.stroke, 'text')}`;
  /** Whether a background color covers what was drawn before: written with no alpha, or a full one. */
  const opaque = (color: string): boolean => color.length === 7 || /^#[0-9a-fA-F]{6}[fF]{2}$/.test(color);
  /** The kept picture, when it can be used for this drawing: it holds a beginning of `list`, drawn the same way. */
  const keptFor = (list: readonly CanvasShape[], W: number, H: number, background: string): NonNullable<typeof picture> | undefined => {
    const k = picture;
    if (k === undefined || k.W !== W || k.H !== H || k.background !== background || k.shapes.length > list.length) return undefined;
    for (let i = 0; i < k.shapes.length; i++) {
      if (!sameShape(k.shapes[i]!, list[i]!) || k.colors[i] !== colorsOf(list[i]!)) return undefined;
    }
    return k;
  };

  const draw = (): void => {
    if (disposed) return;
    const g = context();
    if (g === null) return;
    const win = ctx.document.defaultView;
    const ratio = Math.min(3, Math.max(1, win?.devicePixelRatio ?? 1));
    const cssW = Math.max(1, frame.clientWidth || 320);
    const cssH = Math.max(1, cssW / aspect);
    const W = Math.round(cssW * ratio);
    const H = Math.round(cssH * ratio);
    if (board.width !== W) board.width = W;
    if (board.height !== H) board.height = H;
    const family = ctx.fontFamily('body');
    const fill = ctx.colorValue(background, 'surface');
    const start = (on: CanvasRenderingContext2D): void => {
      on.setTransform(1, 0, 0, 1, 0, 0);
      on.globalAlpha = 1;
      on.globalCompositeOperation = 'source-over';
      on.fillStyle = fill;
    };
    const layered = shapes.length >= 2 && heavy(shapes) && opaque(fill) && shapes.every((s) => s.opacity === 1 && s.kind !== 'text') && copiesExactly(W, H);
    if (!layered) {
      picture = undefined;
      start(g);
      g.fillRect(0, 0, W, H);
      for (const s of shapes) drawShape(g, s, W, H, family);
      return;
    }
    // The kept picture holds every shape but the last, or all of them.
    let k = keptFor(shapes, W, H, fill);
    const from = k?.shapes.length ?? 0;
    start(g);
    if (k === undefined) g.fillRect(0, 0, W, H);
    else {
      g.globalCompositeOperation = 'copy';
      g.drawImage(k.canvas, 0, 0);
      g.globalCompositeOperation = 'source-over';
    }
    const last = shapes.length - 1;
    for (let i = from; i < last; i++) drawShape(g, shapes[i]!, W, H, family);
    if (k === undefined || from < last) {
      k ??= keepPicture(W, H, fill);
      if (k !== undefined) {
        k.g.setTransform(1, 0, 0, 1, 0, 0);
        k.g.globalAlpha = 1;
        k.g.globalCompositeOperation = 'copy';
        k.g.drawImage(board, 0, 0);
        k.g.globalCompositeOperation = 'source-over';
        k.shapes = shapes.slice(0, last);
        k.colors = k.shapes.map(colorsOf);
      }
    }
    if (from <= last) drawShape(g, shapes[last]!, W, H, family);
  };

  /** A canvas for the kept picture, W by H pixels, or undefined when none can be made. */
  const keepPicture = (W: number, H: number, background: string): NonNullable<typeof picture> | undefined => {
    let canvasEl = picture?.canvas;
    if (canvasEl === undefined) {
      canvasEl = ctx.e.h('canvas', {});
      canvasEl.addEventListener('contextlost', forget);
      canvasEl.addEventListener('contextrestored', forget);
    }
    let g2: CanvasRenderingContext2D | null;
    try {
      canvasEl.width = W;
      canvasEl.height = H;
      g2 = canvasEl.getContext('2d');
    } catch {
      g2 = null;
    }
    if (g2 === null) return (picture = undefined);
    picture = { canvas: canvasEl, g: g2, W, H, background, shapes: [], colors: [] };
    return picture;
  };

  const position = (event: PointerEvent): { x: number; y: number } => {
    const rect = board.getBoundingClientRect();
    const w = rect.width || 1;
    const hh = rect.height || 1;
    return { x: (event.clientX - rect.left) / w, y: (event.clientY - rect.top) / hh };
  };
  const measure = (s: CanvasShape): number | undefined => {
    const g = context();
    if (g === null) return undefined;
    const W = board.width || 1;
    g.font = fontOf(s, W, ctx.fontFamily('body'));
    return g.measureText(s.text).width / W;
  };
  // Pointer and key events are sent only when the author handles them; otherwise the canvas is a picture.
  const wantsPointer = (): boolean => ctx.can('pointer') && ctx.handles('pointer');
  // A move is sent once no move is on its way; while one is, the newest move waits in its place.
  const sendMove = (p: Record<string, Json>): void => {
    movesOnTheWay++;
    void Promise.resolve(ctx.event('pointer', p)).finally(() => {
      movesOnTheWay--;
      if (movesOnTheWay > 0) return;
      const w = moveWaiting;
      moveWaiting = undefined;
      if (w !== undefined && pressed !== undefined && !disposed) sendMove(w);
    });
  };
  const sendPointer = (phase: 'down' | 'move' | 'up' | 'cancel', event: PointerEvent): void => {
    if (!wantsPointer()) return;
    const { x, y } = position(event);
    const payload: Record<string, Json> = { phase, x: Number(x.toFixed(4)), y: Number(y.toFixed(4)), target: hitShapes(shapes, x, y, aspect, measure) };
    if (phase !== 'move') {
      void ctx.event('pointer', payload);
      return;
    }
    if (movesOnTheWay > 0) {
      moveWaiting = payload;
      return;
    }
    sendMove(payload);
  };

  board.addEventListener('pointerdown', (event) => {
    if (!wantsPointer()) return;
    pressed = event.pointerId;
    try {
      board.setPointerCapture(event.pointerId);
    } catch {
      // Capture is best effort.
    }
    board.focus({ preventScroll: true });
    sendPointer('down', event);
  });
  board.addEventListener('pointermove', (event) => {
    if (pressed === event.pointerId) sendPointer('move', event);
  });
  board.addEventListener('pointerup', (event) => {
    if (pressed !== event.pointerId) return;
    pressed = undefined;
    // The last move of the gesture is not lost: the one still waiting is sent first, so the release comes after it.
    const last = moveWaiting;
    moveWaiting = undefined;
    if (last !== undefined && wantsPointer()) sendMove(last);
    sendPointer('up', event);
  });
  board.addEventListener('pointercancel', (event) => {
    if (pressed !== event.pointerId) return;
    pressed = undefined;
    moveWaiting = undefined;
    sendPointer('cancel', event);
  });

  const keyName = (event: KeyboardEvent): string => KEY_NAMES[event.key] ?? event.key;
  const takes = (name: string): boolean => name !== 'Tab' && list(ctx.node().props, 'keys').includes(name) && ctx.can('key') && ctx.handles('key');
  // The key events sent from this canvas that have no answer yet.
  let keysUnanswered = 0;
  const sendKey = (payload: { key: string; phase: 'down' | 'up'; repeat: boolean }): void => {
    keysUnanswered++;
    void Promise.resolve(ctx.event('key', payload)).finally(() => {
      keysUnanswered--;
    });
  };
  board.addEventListener('keydown', (event) => {
    const name = keyName(event);
    if (event.ctrlKey || event.metaKey || event.altKey || !takes(name)) return;
    event.preventDefault();
    const repeat = event.repeat === true;
    if (repeat && keysUnanswered >= KEY_REPEAT_ROOM) return;
    sendKey({ key: name, phase: 'down', repeat });
  });
  board.addEventListener('keyup', (event) => {
    const name = keyName(event);
    if (event.ctrlKey || event.metaKey || event.altKey || !takes(name)) return;
    event.preventDefault();
    sendKey({ key: name, phase: 'up', repeat: false });
  });

  // A strip that scrolls marks the side that has more tools out of view, which shows a soft shadow there.
  const edges = (): void => {
    const down = tools.hasAttribute('data-scrolls') ? tools.scrollHeight - tools.clientHeight : 0;
    setAttr(tools, 'data-more-above', down > 2 && tools.scrollTop > 2);
    setAttr(tools, 'data-more-below', down > 2 && tools.scrollTop < down - 2);
  };
  tools.addEventListener('scroll', edges, { passive: true });

  // The strip is a column beside a wide surface and a bar above a narrow one; in the bar, a control that begins a line has no rule before it.
  const lines = (): void => {
    foot();
    if (tools.parentNode === null || !element.isConnected) return;
    const narrow = element.getBoundingClientRect().width < NARROW_WIDTH;
    setAttr(card, 'data-narrow', narrow);
    // Beside the surface the strip is no taller than the surface, which keeps its aspect; more tools than fit scroll in the strip.
    const height = Math.round(frame.getBoundingClientRect().height);
    if (narrow || height <= 0) tools.style.removeProperty('max-height');
    else setStyle(tools, 'max-height', `${height}px`);
    setAttr(tools, 'data-scrolls', !narrow && height > 0 && tools.scrollHeight > height + 1);
    edges();
    let top: number | undefined;
    // The controls in the strip: the slot's nodes, and the children of a stack among them.
    const items = (Array.from(tools.children) as HTMLElement[]).flatMap((c) => (c.classList.contains('oad-c-stack') ? (Array.from(c.children) as HTMLElement[]) : [c]));
    for (const c of items) {
      const t = Math.round(c.getBoundingClientRect().top);
      setAttr(c, 'data-line-start', top !== undefined && t > top + 1);
      top = t;
    }
  };
  // The settings bar keeps the largest height it has had at the card's width, so a setting that comes and goes moves
  // nothing below it; at another width it takes the height its settings need there. A label cut short shows its whole text as its tip.
  const foot = (): void => {
    if (settings.parentNode === null || !element.isConnected) return;
    const width = Math.round(card.getBoundingClientRect().width);
    const has = Array.from(settings.children).some((c) => c.getClientRects().length > 0);
    settings.style.removeProperty('min-height');
    const height = Math.ceil(settings.getBoundingClientRect().height);
    if (kept === undefined || (has && kept.width !== width)) kept = { width, height };
    else if (has) kept = { width, height: Math.max(kept.height, height) };
    if (kept.height > height) setStyle(settings, 'min-height', `${kept.height}px`);
    for (const label of Array.from(settings.querySelectorAll<HTMLElement>(':is(.oad-label, .oad-c-switch-label, .oad-c-text)'))) {
      const cut = label.scrollWidth > label.clientWidth + 1;
      setAttr(label, 'title', cut ? clean(label.textContent ?? '', 300) : null);
    }
  };
  const Observer = (ctx.document.defaultView as unknown as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver;
  const observer = Observer === undefined ? undefined : new Observer(() => {
    lines();
    requestDraw();
  });
  observer?.observe(frame);
  observer?.observe(element);
  observer?.observe(settings);
  // A change of the page's mode changes the color of every token the scene names: the kept picture is let go and the scene drawn again.
  const stopHearing = ctx.onModeChange(() => {
    picture = undefined;
    requestDraw();
  });

  return {
    element,
    update(node) {
      shapes = shapesOf(node);
      const a = num(node.props, 'aspect');
      aspect = a !== undefined && a >= 0.1 && a <= 10 ? a : 1;
      setStyle(frame, 'aspect-ratio', String(Number(aspect.toFixed(4))));
      background = str(node.props, 'background');
      const mode = str(node.props, 'mode');
      ctx.keepMode(mode === 'light' || mode === 'dark' ? mode : undefined);
      const label = labelOf(node, 'Drawing');
      const interactive = (ctx.can('pointer') && ctx.handles('pointer')) || (ctx.can('key') && ctx.handles('key'));
      setAttr(board, 'role', interactive ? 'application' : 'img');
      setAttr(board, 'aria-label', label);
      setAttr(board, 'tabindex', interactive ? 0 : -1);
      setText(board, label);
      // As the app's card, the head shows the view's title; the canvas's label stays its accessible name.
      const cardTitle = ctx.card?.() ?? null;
      headline.update(node, cardTitle ?? labelOf(node), card, cardTitle !== null);
      setAttr(card, 'data-app-card', cardTitle !== null);
      const { strip, settings: inBar } = toolLayout(node);
      const title = clean(labelOf(node), 200);
      // The settings bar is drawn from the first time the slot has a setting, and stays while the canvas is shown.
      if (inBar.length > 0 && settings.parentNode !== card) card.append(settings);
      if (settings.parentNode === card) {
        ctx.children(settings, inBar);
        setAttr(settings, 'aria-label', title === '' ? 'Tool settings' : `Tool settings for ${title}`);
        setAttr(settings, 'data-empty', !inBar.some((n) => !n.hidden));
        ctx.afterPaint(() => foot());
      }
      if (strip.length > 0) {
        if (tools.parentNode !== body) body.insertBefore(tools, frame);
        ctx.children(tools, strip);
        setAttr(tools, 'aria-label', title === '' ? 'Tools' : `Tools for ${title}`);
        ctx.afterPaint(() => lines());
      } else if (tools.parentNode !== null) {
        ctx.children(tools, []);
        tools.remove();
      }
      setAttr(card, 'data-tools', strip.length > 0);
      setAttr(card, 'data-card', card.firstElementChild !== body || strip.length > 0 || settings.parentNode === card);
      const sum = clean(str(node.props, 'summary') ?? '', 1000);
      setText(summary, sum);
      setAttr(board, 'aria-describedby', sum === '' ? null : summaryId);
      setAttr(element, 'data-disabled', node.disabled);
      // Forget images no longer in the scene, so a scene that changes its pictures does not keep them all.
      const live = new Set(shapes.map((s) => s.source).filter((x): x is string => x !== undefined));
      for (const k of [...images.keys()]) if (!live.has(k)) images.delete(k);
      requestDraw();
    },
    dispose() {
      disposed = true;
      picture = undefined;
      ctx.document.removeEventListener('visibilitychange', forget);
      pressed = undefined;
      moveWaiting = undefined;
      observer?.disconnect();
      stopHearing();
      images.clear();
      headline.dispose();
    },
  };
};

