/**
 * The canvas control: draws the scene's shapes on an HTML canvas through
 * its 2D context, in list order. Positions are fractions of the canvas (x
 * of its width, y of its height), and lengths that follow no axis are
 * fractions of its width, as the `Shape` type says. Colours are token names
 * resolved against the view's design.
 *
 * A canvas is never mirrored: in an app read from right to left it draws
 * the same picture, and positions, the pointer and keys stay physical. Each
 * text is ordered by its own first strong character on every context it is
 * drawn on, and its `start` is its left end and `end` its right end.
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
 * let go. A key reported pressed is reported released when the surface
 * loses the focus while it is down, and its real release after that is not
 * reported again. After a pointer's press on a button of the canvas's own card (in
 * its actions or its tools), or a pick with the pointer in a palette of its
 * tools, a canvas that takes keys gives the keyboard focus back to its
 * surface, so the keys that follow reach the app instead of pressing that
 * button again or choosing another color.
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
 * A group draws its shapes moved to its origin, turned and scaled, both
 * axes then in units of the width; a placement (`use`) draws the shapes of
 * a symbol of the canvas the same way, a fill or stroke `given` in its
 * color. A pointer on a shape inside them is on the outermost one with an
 * id. A scene draws at most `CANVAS_LIMITS.shapes` shapes and
 * `CANVAS_LIMITS.points` path points in all, in drawing order and each as
 * often as it is drawn, as the presenter's model of a canvas says; what is
 * beyond them is not drawn.
 *
 * A shape that stays in the scene (the same id and kind at the same level)
 * moves from where it is drawn to its new values as its motion says, on
 * the page's clock, a frame at a time; the pointer finds it where the scene
 * puts it. Where the person asks for less motion, or the canvas is not
 * shown, every change is drawn at once. Once every move has ended the
 * canvas is drawn exactly as without motion.
 *
 * A fill may run between colors (a gradient) across the shape's own box,
 * and a shape, a group or a placement may cast a shadow by level, drawn
 * from the design's shadow tokens in the scene's mode; a shadow changes
 * nothing of where a shape is hit.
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
import { textDirection } from '../direction.ts';
import type { Json, ViewNode } from '@openappdefinition/view';
import type { ControlRenderer } from '../paint/types.ts';
import { bool, fieldNum, fieldStr, isPlain, list, num, slot, str } from '../paint/tree.ts';
import { CANVAS_DEPTH, CANVAS_LIMITS, choiceForm, choiceOptions, GIVEN_COLOR, gradientOf, MOTION_LONGEST, motionOf, plainFill, shadowOf, symbolTable, unplaced } from '@openappdefinition/view';
import type { CanvasMotion, FillGradient, ShadowLevel, SymbolTable } from '@openappdefinition/view';
import { CORE, labelOf, setText } from './common.ts';
import { labelHeadline } from './header.ts';
import { hasIcon } from './icons.ts';
import { snapToStep } from './inputs.ts';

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
  kind: 'rect' | 'circle' | 'ellipse' | 'arc' | 'line' | 'path' | 'text' | 'image' | 'group' | 'use';
  id: string | undefined;
  /** How many times its own size a group or a placement is drawn; 1 for every other shape. */
  scale: number;
  /** The shapes a group holds, or those of the symbol a placement draws, in their own space; empty for every other shape. */
  shapes: readonly CanvasShape[];
  /** The symbol a placement draws. */
  symbol: string | undefined;
  /** The color a placement gives the shapes of its symbol whose fill or stroke is `given`. */
  color: string | undefined;
  /** How the shape moves when the scene changes, as written on it; undefined when it follows the canvas. */
  motion: CanvasMotion | undefined;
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
  /** The color a shape is filled with: a plain fill's, or the first stop's of a gradient, which a host that draws no gradient draws. */
  fill: string | undefined;
  /** The gradient the fill runs through, when it is one. */
  gradient: FillGradient | undefined;
  /** How opaque a plain fill is: 1, but for the first stop of a fill that is an object but no gradient, at that stop's opacity. */
  fillOpacity: number;
  /** How far the shape seems lifted: its shadow, by level, or undefined for none. */
  shadow: ShadowLevel | undefined;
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

const KINDS: ReadonlySet<unknown> = new Set(['rect', 'circle', 'ellipse', 'arc', 'line', 'path', 'text', 'image', 'group', 'use']);

/** Whether a shape holds other shapes: a group, or a placement of a symbol. */
const holds = (s: CanvasShape): boolean => s.kind === 'group' || s.kind === 'use';

/** The shapes of a shape that holds none. */
const NO_SHAPES: readonly CanvasShape[] = Object.freeze([]);

/** The color of the placement a shape is drawn in, for its fill or stroke that is `given`; null outside a placement. */
type Given = { color: string | undefined } | null;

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
  const holder = kind === 'group' || kind === 'use';
  const rawFill = raw['fill'];
  const gradient = typeof rawFill === 'object' ? gradientOf(rawFill as Json) : undefined;
  // A fill that is an object but no gradient is drawn in its first stop's color, at its opacity.
  const plain = typeof rawFill === 'object' && gradient === undefined ? plainFill(rawFill as Json) : undefined;
  return {
    kind: kind as CanvasShape['kind'],
    id: fieldStr(raw, 'id'),
    scale: holder ? Math.max(0, n('scale', 1)) : 1,
    shapes: NO_SHAPES,
    symbol: kind === 'use' ? fieldStr(raw, 'symbol') : undefined,
    color: kind === 'use' ? fieldStr(raw, 'color') : undefined,
    motion: motionOf(raw['motion'] as Json | undefined),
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
    fill: gradient !== undefined ? gradient.stops[0]!.color : plain !== undefined ? plain.color : fieldStr(raw, 'fill'),
    gradient,
    fillOpacity: plain !== undefined ? plain.opacity : 1,
    shadow: shadowOf(raw['shadow'] as Json | undefined),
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

/** What is left to draw while a scene is read, the symbols it places, and which sources of images were refused. */
interface Reading {
  shapes: number;
  points: number;
  readonly table: SymbolTable;
  /** Whether the source of the image at this JSON Pointer of the scene or of the symbols is kept. */
  readonly keep: (prop: 'scene' | 'symbols', at: string) => boolean;
  /** Whether a shape read gives a motion of its own. */
  moves: boolean;
}

/**
 * The shapes of a list at `level` that the canvas draws, within
 * `CANVAS_LIMITS`, in drawing order, each counted as often as it is drawn: a
 * group holds its shapes, and a placement the shapes of its symbol, read
 * again for each placement. A path past the limit of points keeps the
 * points before it, and a later path none. A group or placement nested
 * `CANVAS_DEPTH` deep, a placement of a name that is not a symbol and one
 * that closes a circle of symbols (inside the symbol `within`) are not drawn.
 */
function readList(shapes: readonly unknown[], level: number, r: Reading, within: string | undefined, prop: 'scene' | 'symbols', base: string): CanvasShape[] {
  const out: CanvasShape[] = [];
  for (let i = 0; i < shapes.length && r.shapes > 0; i++) {
    r.shapes--;
    const raw = shapes[i];
    if (!isPlain(raw)) continue;
    const kind = raw['kind'];
    if (kind === 'group' || kind === 'use') {
      if (level >= CANVAS_DEPTH || (kind === 'use' && unplaced(r.table, raw as Record<string, Json>, within) !== undefined)) continue;
      const shape = shapeOf(raw, true, 0)!;
      if (shape.motion !== undefined) r.moves = true;
      const name = shape.symbol!;
      shape.shapes = kind === 'group' ? readList(Array.isArray(raw['shapes']) ? raw['shapes'] : [], level + 1, r, within, prop, `${base}/${i}/shapes`) : readList(r.table.shapes.get(name)!, level + 1, r, name, 'symbols', `/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`);
      out.push(shape);
      continue;
    }
    const shape = shapeOnce(raw, kind !== 'image' || r.keep(prop, `${base}/${i}/source`), r.points);
    if (shape === undefined) continue;
    if (shape.motion !== undefined) r.moves = true;
    r.points -= shape.points.length;
    out.push(shape);
  }
  return out;
}

/** The shapes a scene draws, placing the symbols given, and whether one of them gives a motion of its own. */
function drawable(scene: readonly unknown[], symbols: unknown, keep: Reading['keep']): { shapes: CanvasShape[]; moves: boolean } {
  const r: Reading = { shapes: CANVAS_LIMITS.shapes, points: CANVAS_LIMITS.points, table: symbolTable(symbols as Json | undefined), keep, moves: false };
  return { shapes: readList(scene, 0, r, undefined, 'scene', ''), moves: r.moves };
}

function sceneOf(node: ViewNode): { shapes: CanvasShape[]; moves: boolean } {
  const blocked = new Set(node.blocked.filter((b) => b.prop === 'scene' || b.prop === 'symbols').map((b) => `${b.prop}${b.path}`));
  return drawable(list(node.props, 'scene'), node.props['symbols'], (prop, at) => !blocked.has(`${prop}${at}`));
}

/** The shapes a canvas draws, as a tree: a group and a placement hold theirs. */
export function shapesOf(node: ViewNode): CanvasShape[] {
  return sceneOf(node).shapes;
}

/**
 * The id of the topmost named shape at a point given in canvas fractions;
 * `aspect` is width divided by height. `shapes` are a scene's shapes as an
 * app writes them, with the fields it leaves out, or as `shapesOf` gives
 * them: each is read as the canvas draws it, and one the canvas does not
 * draw is passed over. A placement of a symbol is read against `symbols`,
 * the canvas's prop of that name.
 */
export function hitTest(shapes: readonly unknown[], x: number, y: number, aspect: number, measure?: (s: CanvasShape) => number | undefined, symbols?: unknown): string | null {
  return hitShapes(drawable(shapes, symbols, () => true).shapes, x, y, aspect, measure);
}

/**
 * How far from a line, or from the line of a path, the pointer still hits
 * it, in the units of the shapes: at least 0.012 of the canvas width, which
 * is `unit` units of the shapes inside groups and placements.
 */
function reach(s: CanvasShape, unit = 1): number {
  return Math.max((s.strokeWidth ?? 0.004) / 2, 0.012 / unit);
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
function outsideBox(s: CanvasShape, px: number, py: number, aspect: number, unit: number): boolean {
  if (!(aspect > 0 && Number.isFinite(aspect))) return false;
  const box = boxOf(s);
  if (box === undefined) return false;
  const minY = box.minY / aspect;
  const maxY = box.maxY / aspect;
  const margin = reach(s, unit) + 1e-9 * (1 + Math.max(box.most, Math.abs(minY), Math.abs(maxY), Math.abs(px), Math.abs(py)));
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
function onPath(s: CanvasShape, px: number, py: number, aspect: number, unit: number): boolean {
  if (s.points.length === 0) return false;
  if (outsideBox(s, px, py, aspect, unit)) return false;
  // A curved path is tried as the straight lines that follow its curves; its closing segment is then part of its line.
  const flat = s.curved ? flatten(s) : undefined;
  const pts = flat?.line ?? s.points;
  const closed = flat === undefined && s.closed;
  const stroked = s.stroke !== undefined || s.fill === undefined;
  const r = reach(s, unit);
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
function onArc(s: CanvasShape, px: number, py: number, aspect: number, unit: number): boolean {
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
  const r = reach(s, unit);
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
  const found = hitIn(shapes, x, y, aspect, measure, 1, true);
  return typeof found === 'string' ? found : null;
}

/**
 * The topmost shape of a list at (x, y), in the units of the list's own
 * space, `unit` of them to a width of the canvas. With `named` a shape
 * without an id is passed over and the id found is given: a group or a
 * placement with an id is found when any shape it holds is under the
 * pointer, and one without an id gives what is found among its shapes.
 * Without `named` (inside a group or placement with an id) any shape
 * counts, and true says one is under the pointer.
 */
function hitIn(shapes: readonly CanvasShape[], x: number, y: number, aspect: number, measure: ((s: CanvasShape) => number | undefined) | undefined, unit: number, named: boolean): string | true | null {
  // Work in units of the canvas width on both axes, so circles stay round.
  const px = x;
  const py = y / aspect;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i] as CanvasShape;
    if ((named && s.id === undefined && !holds(s)) || s.opacity === 0) continue;
    if (holds(s)) {
      if (s.scale === 0) continue;
      // The point in the space of the shapes it holds: from its origin, turned back, and divided by its scale.
      const a = (-s.rotation * Math.PI) / 180;
      const dx = px - s.x;
      const dy = py - s.y / aspect;
      const u = (s.rotation === 0 ? dx : dx * Math.cos(a) - dy * Math.sin(a)) / s.scale;
      const v = (s.rotation === 0 ? dy : dx * Math.sin(a) + dy * Math.cos(a)) / s.scale;
      const own = named && s.id !== undefined;
      const found = hitIn(s.shapes, u, v, 1, measure, unit * s.scale, named && !own);
      if (found === null) continue;
      return own ? s.id! : found;
    }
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
        inside = onArc(s, px, py, aspect, unit);
        break;
      case 'line':
        inside = toSegment(px, py, s.x, s.y / aspect, s.x2, s.y2 / aspect) <= reach(s, unit);
        break;
      case 'path':
        inside = onPath(s, px, py, aspect, unit);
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
    if (inside) return named ? s.id! : true;
  }
  return null;
}

/** Whether two fills run through the same colors the same way. */
function sameGradient(a: FillGradient | undefined, b: FillGradient | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.gradient !== b.gradient || a.angle !== b.angle || a.stops.length !== b.stops.length) return false;
  return a.stops.every((p, i) => {
    const q = b.stops[i]!;
    return p.color === q.color && p.opacity === q.opacity && p.at === q.at;
  });
}

/** Whether two shapes are drawn alike: every field the same, and the same points in the same order. */
function sameShape(a: CanvasShape, b: CanvasShape): boolean {
  if (a === b) return true;
  for (const k of Object.keys(a) as (keyof CanvasShape)[]) {
    // How a shape moves changes nothing of how it is drawn.
    if (k === 'points' || k === 'shapes' || k === 'motion') continue;
    if (k === 'gradient' ? !sameGradient(a.gradient, b.gradient) : !Object.is(a[k], b[k])) return false;
  }
  if (Object.keys(a).length !== Object.keys(b).length) return false;
  if (a.shapes !== b.shapes && (a.shapes.length !== b.shapes.length || a.shapes.some((s, i) => !sameShape(s, b.shapes[i]!)))) return false;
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
  let n = 0;
  const count = (list: readonly CanvasShape[]): boolean => {
    n += list.length;
    for (const s of list) {
      n += s.points.length;
      if (n >= PICTURE_FROM || (s.shapes.length > 0 && count(s.shapes))) return true;
    }
    return n >= PICTURE_FROM;
  };
  return count(shapes);
}

/** Whether a shape casts a shadow, or holds one that does. */
const lifted = (s: CanvasShape): boolean => s.shadow !== undefined || s.shapes.some(lifted);

/** Whether a shape is drawn solid and without text, all the shapes it holds too: only such shapes are kept in a picture. */
const solid = (s: CanvasShape): boolean => s.opacity === 1 && s.kind !== 'text' && s.shapes.every(solid);

/** Each image source a list of shapes draws, the shapes they hold included. */
function sourcesOf(shapes: readonly CanvasShape[], out: Set<string>): Set<string> {
  for (const s of shapes) {
    if (s.source !== undefined) out.add(s.source);
    if (s.shapes.length > 0) sourcesOf(s.shapes, out);
  }
  return out;
}

/** How long a motion takes when the design names none of the default motion tokens. */
const MOTION_DEFAULTS: Readonly<Record<string, number>> = Object.freeze({ quick: 120, standard: 200, slow: 320 });

/** The fields of a shape that move: every number that places or sizes it, but its rotation and its line's width. */
const MOVING = ['x', 'y', 'x2', 'y2', 'width', 'height', 'r', 'radius', 'radiusX', 'radiusY', 'from', 'to', 'scale', 'opacity', 'size'] as const;

/** The turn from one rotation to another the shorter way round, in degrees, from -180 to 180. */
const turn = (a: number, b: number): number => ((((b - a) % 360) + 540) % 360) - 180;

/** Whether a path's points can move from one list to the other: as many, each with the same coordinates of control points or none. */
function samePlaces(a: readonly CanvasPoint[], b: readonly CanvasPoint[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i]!;
    const q = b[i]!;
    if (p.x !== q.x || p.y !== q.y || p.cx !== q.cx || p.cy !== q.cy || p.c1x !== q.c1x || p.c1y !== q.c1y || p.c2x !== q.c2x || p.c2y !== q.c2y) return false;
  }
  return true;
}

/** Whether a shape is placed or sized otherwise in `b` than in `a`, so that it has somewhere to move. */
function moved(a: CanvasShape, b: CanvasShape): boolean {
  for (const f of MOVING) if (a[f] !== b[f]) return true;
  if (turn(a.rotation, b.rotation) !== 0 || (a.strokeWidth ?? 0.004) !== (b.strokeWidth ?? 0.004)) return true;
  return a.points !== b.points && a.points.length === b.points.length && !samePlaces(a.points, b.points);
}

/** A point of a path a part `e` of the way from `p` to `q`: its control points move where both have the same kind, and are `q`'s otherwise. */
function pointBetween(p: CanvasPoint, q: CanvasPoint, e: number): CanvasPoint {
  const at = (u: number, v: number): number => u + (v - u) * e;
  const out: CanvasPoint = { x: at(p.x, q.x), y: at(p.y, q.y) };
  if (q.c1x !== undefined) {
    const cubic = p.c1x !== undefined;
    out.c1x = cubic ? at(p.c1x!, q.c1x) : q.c1x;
    out.c1y = cubic ? at(p.c1y!, q.c1y!) : q.c1y!;
    out.c2x = cubic ? at(p.c2x!, q.c2x!) : q.c2x!;
    out.c2y = cubic ? at(p.c2y!, q.c2y!) : q.c2y!;
  } else if (q.cx !== undefined) {
    const quad = p.cx !== undefined && p.c1x === undefined;
    out.cx = quad ? at(p.cx!, q.cx) : q.cx;
    out.cy = quad ? at(p.cy!, q.cy!) : q.cy!;
  }
  return out;
}

/**
 * A shape a part `e` (from 0 to 1) of the way from how it was drawn, `a`, to
 * what the scene says, `b`: every field that places or sizes it in between,
 * its rotation the shorter way round, and its points when it has as many as
 * before; everything else as `b` says.
 */
function shapeBetween(a: CanvasShape, b: CanvasShape, e: number): CanvasShape {
  const out: CanvasShape = { ...b };
  for (const f of MOVING) out[f] = a[f] + (b[f] - a[f]) * e;
  out.rotation = a.rotation + turn(a.rotation, b.rotation) * e;
  if (a.strokeWidth !== undefined || b.strokeWidth !== undefined) {
    const from = a.strokeWidth ?? 0.004;
    out.strokeWidth = from + ((b.strokeWidth ?? 0.004) - from) * e;
  }
  if (b.points.length > 0 && a.points.length === b.points.length) out.points = b.points.map((q, i) => pointBetween(a.points[i]!, q, e));
  return out;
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

/** How many keys held down at once a canvas remembers, to report their release when its surface loses the focus. */
export const KEYS_HELD_MAX = 32;

// The surface of each canvas drawn, with whether it takes keys at this moment.
const keyTakers = new WeakMap<Element, () => boolean>();

/**
 * Whether an element is the surface of a canvas that takes keys now: the
 * canvas lists `keys`, the app may hear its `key` event and handles it, and
 * the surface can take the focus. The painter hands the keyboard from one
 * such surface to the next when the one that had it leaves the drawing.
 */
export function takesKeys(element: Element | null | undefined): boolean {
  if (element === null || element === undefined) return false;
  const takes = keyTakers.get(element);
  return takes !== undefined && takes();
}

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
  // The settings the bar holds, by key, as the last update gave them.
  let barNodes = new Map<string, ViewNode>();
  // The widest value each slider of the bar can show, by key, with what it was measured from.
  const widest = new Map<string, { sig: string; width: number }>();
  const card = h('div', { class: 'oad-c-canvas-card' }, body);
  const element = h('div', { class: 'oad-c-canvas' }, card, summary);
  const headline = labelHeadline(ctx);
  let shapes: CanvasShape[] = [];
  let aspect = 1;
  let background: string | undefined;
  const images = new Map<string, { img: HTMLImageElement | undefined; state: 'loading' | 'ready' | 'failed' }>();
  let disposed = false;
  keyTakers.set(board, () => !disposed && list(ctx.node().props, 'keys').length > 0 && ctx.can('key') && ctx.handles('key') && board.getAttribute('tabindex') === '0');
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

  /** The part path of the node drawn: an asset reference names an asset of that part's own definition. */
  const partOf = (): string[] => [...(ctx.node().part ?? [])];
  /** Images are kept by the part that draws them and the source, so the same `asset:<name>` in two parts never shares a picture. */
  const imageKey = (part: readonly string[], source: string): string => JSON.stringify([part, source]);

  const imageFor = (source: string): HTMLImageElement | undefined => {
    const part = partOf();
    const key = imageKey(part, source);
    const found = images.get(key);
    if (found !== undefined) return found.state === 'ready' ? found.img : undefined;
    const entry: { img: HTMLImageElement | undefined; state: 'loading' | 'ready' | 'failed' } = { img: undefined, state: 'loading' };
    images.set(key, entry);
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
        p = Promise.resolve(ctx.files.url(source, { part }));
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

  /** A shape on its way from how it was drawn when the scene changed, `from`, to what the scene says, `to`. */
  interface Move {
    from: CanvasShape;
    to: CanvasShape;
    start: number;
    ms: number;
    ease: 'smooth' | 'linear';
  }
  /** The shapes on their way, by their place in the tree of shapes: their positions in the lists that hold them, joined by a slash. */
  let moves = new Map<string, Move>();
  /** The places of the groups that hold a shape on its way. */
  let around = new Set<string>();
  /** The move a shape drawn on its way belongs to. */
  const moveOf = new WeakMap<CanvasShape, Move>();
  /** The canvas's own motion, which a shape follows unless it gives one. */
  let canvasMotion: CanvasMotion | undefined;
  /** Whether the canvas is in view, as far as the page can tell. */
  let inView = true;

  const clock = (): number => {
    const p = ctx.document.defaultView?.performance;
    return p !== undefined && typeof p.now === 'function' ? p.now() : Date.now();
  };
  /**
   * Whether shapes may move smoothly now: the page draws in frames, is shown,
   * and the canvas is in it, in view and of a size, and the person has not
   * asked their system for less motion.
   */
  const motionWelcome = (): boolean => {
    const win = ctx.document.defaultView;
    if (win === null || typeof win.requestAnimationFrame !== 'function' || ctx.document.visibilityState === 'hidden' || !inView || !board.isConnected || frame.clientWidth === 0) return false;
    try {
      return win.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== true;
    } catch {
      return true;
    }
  };
  /** Every shape arrives at once, as when nothing moves. */
  const finish = (): void => {
    if (moves.size === 0) return;
    moves.clear();
    around.clear();
    requestDraw();
  };
  /** How long a motion takes and how it runs, or undefined for none. */
  const timing = (m: CanvasMotion | undefined): { ms: number; ease: 'smooth' | 'linear' } | undefined => {
    if (m === undefined || m.kind === 'none') return undefined;
    if (m.kind === 'over') return m.ms > 0 ? { ms: m.ms, ease: m.ease } : undefined;
    let ms: number | undefined;
    try {
      ms = ctx.motionValue?.(m.name);
    } catch {
      ms = undefined;
    }
    ms ??= Object.hasOwn(MOTION_DEFAULTS, m.name) ? MOTION_DEFAULTS[m.name]! : MOTION_DEFAULTS['standard']!;
    ms = Math.min(MOTION_LONGEST, ms);
    return ms > 0 ? { ms, ease: 'smooth' } : undefined;
  };
  /** How far along a move is at `now`, eased: from 0 to 1. Smooth starts fast and settles. */
  const part = (m: Move, now: number): number => {
    const t = Math.min(1, Math.max(0, (now - m.start) / m.ms));
    return m.ease === 'linear' ? t : 1 - (1 - t) ** 3;
  };
  /** A list of shapes as they are drawn at `now`: the list itself where nothing in it moves. */
  const shownList = (list: readonly CanvasShape[], base: string, now: number): readonly CanvasShape[] => {
    let out: CanvasShape[] | undefined;
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      const at = base === '' ? String(i) : `${base}/${i}`;
      const m = moves.get(at);
      let d = m !== undefined && now - m.start < m.ms ? shapeBetween(m.from, s, part(m, now)) : s;
      if (s.shapes.length > 0 && around.has(at)) {
        const kids = shownList(s.shapes, at, now);
        if (kids !== s.shapes) d = { ...d, shapes: kids };
      }
      if (d === s) continue;
      if (m !== undefined) moveOf.set(d, m);
      out ??= list.slice();
      out[i] = d;
    }
    return out ?? list;
  };
  const shownAt = (now: number): readonly CanvasShape[] => shownList(shapes, '', now);
  /** The position in the scene of the first shape that moves, or holds one that does. */
  const firstMoving = (): number => {
    let first = Infinity;
    for (const at of moves.keys()) first = Math.min(first, Number(at.split('/')[0]));
    return first;
  };
  /** The shapes with an id at one level, each with its place: in a list and in its groups without an id, the first of each id. */
  const level = (list: readonly CanvasShape[], base: string, out: Map<string, { s: CanvasShape; at: string }>): Map<string, { s: CanvasShape; at: string }> => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      const at = base === '' ? String(i) : `${base}/${i}`;
      if (s.id !== undefined) {
        if (!out.has(s.id)) out.set(s.id, { s, at });
      } else if (s.kind === 'group') level(s.shapes, at, out);
    }
    return out;
  };
  /**
   * The moves from the shapes as they were drawn, `was`, to the scene's new
   * shapes at one level: a shape of the same kind with the same id moves when
   * its motion is not none and it is placed or sized otherwise. One already
   * on its way to the same place keeps its pace. The shapes of a group with
   * an id are matched among the shapes of that group.
   */
  const match = (was: readonly CanvasShape[], next: readonly CanvasShape[], base: string, now: number, out: Map<string, Move>): void => {
    const before = level(was, '', new Map());
    for (const [id, { s: n, at }] of level(next, base, new Map())) {
      const o = before.get(id)?.s;
      if (o === undefined || o.kind !== n.kind) continue;
      const t = timing(n.motion ?? canvasMotion);
      if (t !== undefined) {
        const going = moveOf.get(o);
        if (going !== undefined && !moved(going.to, n)) out.set(at, { ...going, to: n });
        else if (moved(o, n)) out.set(at, { from: o, to: n, start: now, ms: t.ms, ease: t.ease });
      }
      if (n.kind === 'group') match(o.shapes, n.shapes, at, now, out);
    }
  };

  /** The font a text shape is drawn in on a surface W pixels wide: the design's weight of the type it names, its size, the family given. */
  const fontOf = (s: CanvasShape, W: number, family: string): string => {
    const size = Math.round(Math.max(1, s.size * W));
    const weight = ctx.fontWeight(s.weight);
    return weight === 400 ? `${size}px ${family}` : `${weight} ${size}px ${family}`;
  };

  /** Device pixels to a unit of the design in the drawing under way: a shadow's offset and blur are in units of the design. */
  let ratioNow = 1;

  /** A color of the design at an opacity, for drawing: the token's own value where it is fully opaque. */
  const withOpacity = (hex: string, opacity: number): string => {
    if (opacity >= 1) return hex;
    const n = (i: number): number => parseInt(hex.slice(i, i + 2), 16);
    const a = (hex.length === 9 ? n(7) / 255 : 1) * Math.max(0, opacity);
    return `rgba(${n(1)}, ${n(3)}, ${n(5)}, ${Number(a.toFixed(4))})`;
  };

  /** A level of shadow as it is drawn now, in device pixels, or undefined where it draws nothing (the host's or the design's choice). */
  const shadowStyle = (level: ShadowLevel): { color: string; blur: number; offset: number } | undefined => {
    let v: ReturnType<NonNullable<typeof ctx.shadowValue>>;
    try {
      v = ctx.shadowValue?.(level);
    } catch {
      v = undefined;
    }
    if (v === undefined || !(v.opacity > 0) || (v.blur <= 0 && v.offset <= 0)) return undefined;
    return { color: withOpacity(v.color, v.opacity), blur: v.blur * ratioNow, offset: v.offset * ratioNow };
  };
  /** How far past what casts it a shadow of a level can reach, in device pixels. */
  const shadowReach = (level: ShadowLevel): number => {
    const lift = shadowStyle(level);
    return lift === undefined ? 0 : lift.offset + 1.5 * lift.blur + 2;
  };

  /** A box in device pixels: the smallest and the largest x and y. */
  interface Extent {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }
  /**
   * Where a shape can put pixels, in device pixels, drawn with the context's
   * transform `m` inside a group or a placement (both axes in units of the
   * width W): the box around its outline and its line, turned, and its own
   * shadow. Generous rather than exact, as it only bounds what a lifted group
   * draws on a canvas of its own.
   */
  const extentOf = (g: CanvasRenderingContext2D, s: CanvasShape, m: DOMMatrix, W: number, family: string, out: Extent): void => {
    if (s.opacity === 0) return;
    const own: Extent = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const take = (x: number, y: number): void => {
      const X = m.a * x + m.c * y + m.e;
      const Y = m.b * x + m.d * y + m.f;
      if (X < own.minX) own.minX = X;
      if (X > own.maxX) own.maxX = X;
      if (Y < own.minY) own.minY = Y;
      if (Y > own.maxY) own.maxY = Y;
    };
    /** The corners of a box widened by `pad` on each side, turned by the shape's rotation around (ax, ay). */
    const corners = (x: number, y: number, w: number, h: number, pad: number, ax: number, ay: number): void => {
      const a = (s.rotation * Math.PI) / 180;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      for (const [px, py] of [[x - pad, y - pad], [x + w + pad, y - pad], [x - pad, y + h + pad], [x + w + pad, y + h + pad]] as const) {
        const dx = px - ax;
        const dy = py - ay;
        take(ax + dx * cos - dy * sin, ay + dx * sin + dy * cos);
      }
    };
    const lw = (s.strokeWidth ?? 0.004) * W;
    const line = s.stroke !== undefined || s.kind === 'line' || s.kind === 'path' || s.kind === 'arc' ? lw : 0;
    const x = s.x * W;
    const y = s.y * W;
    switch (s.kind) {
      case 'rect':
      case 'image':
        corners(x, y, s.width * W, s.height * W, line, x + (s.width * W) / 2, y + (s.height * W) / 2);
        break;
      case 'circle':
        corners(x - s.r * W, y - s.r * W, 2 * s.r * W, 2 * s.r * W, line, x, y);
        break;
      case 'ellipse': {
        const r = Math.max(s.radiusX, s.radiusY) * W;
        corners(x - r, y - r, 2 * r, 2 * r, line, x, y);
        break;
      }
      case 'arc':
        corners(x - s.radius * W, y - s.radius * W, 2 * s.radius * W, 2 * s.radius * W, line, x, y);
        break;
      case 'line':
        take(x - line, y - line);
        take(x + line, y + line);
        take(s.x2 * W - line, s.y2 * W - line);
        take(s.x2 * W + line, s.y2 * W + line);
        break;
      case 'path':
        for (const p of s.points) {
          for (const [px, py] of [[p.x, p.y], [p.cx, p.cy], [p.c1x, p.c1y], [p.c2x, p.c2y]] as const) {
            if (px === undefined || py === undefined) continue;
            take(px * W - line, py * W - line);
            take(px * W + line, py * W + line);
          }
        }
        break;
      case 'text': {
        g.save();
        g.font = fontOf(s, W, family);
        g.direction = textDirection(s.text);
        const w = g.measureText(s.text).width;
        g.restore();
        const h = s.size * W;
        const left = s.align === 'start' ? x : s.align === 'end' ? x - w : x - w / 2;
        corners(left, y - h / 2, w, h, h / 4, s.align === 'center' ? x : left + w / 2, y);
        break;
      }
      case 'group':
      case 'use': {
        if (s.scale === 0) break;
        const inner = m.translate(x, y).rotate(s.rotation).scale(s.scale, s.scale);
        for (const c of s.shapes) extentOf(g, c, inner, W, family, own);
        break;
      }
    }
    if (!(own.minX <= own.maxX)) return;
    const spread = s.shadow === undefined ? 0 : shadowReach(s.shadow);
    out.minX = Math.min(out.minX, own.minX - spread);
    out.minY = Math.min(out.minY, own.minY - spread);
    out.maxX = Math.max(out.maxX, own.maxX + spread);
    out.maxY = Math.max(out.maxY, own.maxY + spread);
  };

  /** The canvases a group or a placement with a shadow is drawn on first, one for each level of nesting. */
  const layers: HTMLCanvasElement[] = [];
  let layerDepth = 0;
  /** The most pixels across a lifted group is drawn on a canvas of its own; past this it is cut, as the surface it lies on never is larger. */
  const LAYER_MOST = 8192;
  /**
   * Draws the shapes a group or a placement holds as one, with its shadow:
   * first on a canvas of their own, as large as the part of the surface they
   * cover, then that onto the surface, which casts the shadow of the whole.
   * False when no such canvas can be had, and the shapes are drawn without it.
   */
  const drawLifted = (g: CanvasRenderingContext2D, s: CanvasShape, W: number, family: string, alpha: number, inner: Given, lift: { color: string; blur: number; offset: number }): boolean => {
    if (typeof g.getTransform !== 'function' || layerDepth >= CANVAS_DEPTH) return false;
    const m = g.getTransform();
    const box: Extent = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const c of s.shapes) extentOf(g, c, m, W, family, box);
    if (!(box.minX < box.maxX && box.minY < box.maxY)) return true;
    // Only what can cast a shadow onto the surface is drawn: what lies on it, and as far past its edges as a shadow reaches.
    const reach = shadowReach(s.shadow!);
    const x0 = Math.floor(Math.max(box.minX, -reach)) - 1;
    const y0 = Math.floor(Math.max(box.minY, -reach)) - 1;
    const x1 = Math.ceil(Math.min(box.maxX, g.canvas.width + reach)) + 1;
    const y1 = Math.ceil(Math.min(box.maxY, g.canvas.height + reach)) + 1;
    const w = Math.min(LAYER_MOST, x1 - x0);
    const h = Math.min(LAYER_MOST, y1 - y0);
    if (w <= 0 || h <= 0) return true;
    let lg: CanvasRenderingContext2D | null = null;
    try {
      const layer = (layers[layerDepth] ??= ctx.e.h('canvas', {}));
      if (layer.width < w) layer.width = w;
      if (layer.height < h) layer.height = h;
      lg = layer.getContext('2d');
    } catch {
      lg = null;
    }
    if (lg === null) return false;
    lg.setTransform(1, 0, 0, 1, 0, 0);
    lg.globalAlpha = 1;
    lg.globalCompositeOperation = 'source-over';
    lg.shadowColor = 'rgba(0, 0, 0, 0)';
    lg.clearRect(0, 0, w, h);
    lg.setTransform(m.a, m.b, m.c, m.d, m.e - x0, m.f - y0);
    layerDepth++;
    try {
      for (const c of s.shapes) drawShape(lg, c, W, W, family, alpha * s.opacity, inner);
    } finally {
      layerDepth--;
    }
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.shadowColor = lift.color;
    g.shadowBlur = lift.blur;
    g.shadowOffsetX = 0;
    g.shadowOffsetY = lift.offset;
    g.drawImage(lg.canvas, 0, 0, w, h, x0, y0, w, h);
    g.restore();
    return true;
  };

  /**
   * Draws one shape as the scene says, on a surface W by H pixels, each shape
   * from the same state of the context. Inside a group or a placement H is W,
   * as both axes there are in units of the width; `alpha` is the opacity of
   * what holds the shape, and `given` the color of the placement around it,
   * or null outside one. A fill that runs between colors runs across the
   * shape's own box; a shape with a shadow casts it from its fill, or from
   * its line when it has no fill, and a group or a placement from all it
   * holds as one.
   */
  const drawShape = (g: CanvasRenderingContext2D, s: CanvasShape, W: number, H: number, family: string, alpha = 1, given: Given = null): void => {
    g.save();
    g.globalAlpha = alpha * s.opacity;
    const color = (name: string | undefined, fallback: string): string => ctx.colorValue(given !== null && name === GIVEN_COLOR ? given.color : name, fallback);
    const rotate = (cx: number, cy: number): void => {
      if (s.rotation === 0) return;
      g.translate(cx, cy);
      g.rotate((s.rotation * Math.PI) / 180);
      g.translate(-cx, -cy);
    };
    const lw = (s.strokeWidth ?? 0.004) * W;
    const lift = s.shadow === undefined ? undefined : shadowStyle(s.shadow);
    /** Whether what is drawn next casts the shape's shadow. */
    const cast = (on: boolean): void => {
      if (lift === undefined) return;
      g.shadowColor = on ? lift.color : 'rgba(0, 0, 0, 0)';
      g.shadowBlur = lift.blur;
      g.shadowOffsetX = 0;
      g.shadowOffsetY = lift.offset;
    };
    /**
     * Sets the fill for the box (x, y, w, h) it runs across, in the space the
     * shape is drawn in; `turn` is how far, in degrees, the shape's own box is
     * turned there when the context is not.
     */
    const fillFor = (x: number, y: number, w: number, h: number, fallback: string, turn = 0): void => {
      const gr = s.gradient;
      const plain = (): void => {
        const c = color(s.fill, fallback);
        g.fillStyle = s.fillOpacity === 1 ? c : withOpacity(c, s.fillOpacity);
      };
      if (gr === undefined) return plain();
      try {
        const cx = x + w / 2;
        const cy = y + h / 2;
        let made: CanvasGradient;
        if (gr.gradient === 'linear') {
          const a = (gr.angle * Math.PI) / 180;
          // Across the box from corner to corner along the angle, so that the first and the last stop each touch it.
          const half = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2;
          const t = ((gr.angle + turn) * Math.PI) / 180;
          made = g.createLinearGradient(cx - Math.cos(t) * half, cy - Math.sin(t) * half, cx + Math.cos(t) * half, cy + Math.sin(t) * half);
        } else made = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) / 2);
        for (const stop of gr.stops) made.addColorStop(stop.at, withOpacity(color(stop.color, fallback), stop.opacity));
        g.fillStyle = made;
      } catch {
        plain();
      }
    };
    /** Fills the path begun across the box given, then strokes it, as the shape has a fill and a stroke. */
    const paint = (x: number, y: number, w: number, h: number, turn = 0): void => {
      if (s.fill !== undefined) {
        fillFor(x, y, w, h, 'accent', turn);
        cast(true);
        g.fill();
        cast(false);
      }
      if (s.stroke !== undefined) {
        g.strokeStyle = color(s.stroke, 'text');
        pen(g, s, lw);
        if (s.fill === undefined) cast(true);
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
          paint(x, y, w, hh);
          break;
        }
        if (s.fill !== undefined) {
          fillFor(x, y, w, hh, 'accent');
          cast(true);
          g.fillRect(x, y, w, hh);
          cast(false);
        }
        if (s.stroke !== undefined) {
          g.strokeStyle = color(s.stroke, 'text');
          pen(g, s, lw);
          if (s.fill === undefined) cast(true);
          g.strokeRect(x, y, w, hh);
        }
        break;
      }
      case 'circle': {
        const r = s.r * W;
        g.beginPath();
        g.arc(s.x * W, s.y * H, r, 0, Math.PI * 2);
        paint(s.x * W - r, s.y * H - r, 2 * r, 2 * r);
        break;
      }
      case 'ellipse': {
        const rx = s.radiusX * W;
        const ry = s.radiusY * W;
        g.beginPath();
        g.ellipse(s.x * W, s.y * H, rx, ry, (s.rotation * Math.PI) / 180, 0, Math.PI * 2);
        paint(s.x * W - rx, s.y * H - ry, 2 * rx, 2 * ry, s.rotation);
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
          // Across the box of the whole circle, so a fill from the middle outward runs from the center to the arc.
          fillFor(cx - r, cy - r, 2 * r, 2 * r, 'accent');
          cast(true);
          g.fill();
          cast(false);
          if (s.stroke === undefined) break;
        }
        trace(s.fill !== undefined);
        g.strokeStyle = color(s.stroke, 'text');
        pen(g, s, lw);
        if (s.fill === undefined) cast(true);
        g.stroke();
        break;
      }
      case 'line': {
        g.beginPath();
        g.moveTo(s.x * W, s.y * H);
        g.lineTo(s.x2 * W, s.y2 * H);
        g.strokeStyle = color(s.stroke, 'text');
        pen(g, s, lw);
        cast(true);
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
        const fills = s.fill !== undefined && filled(s);
        if (fills) {
          trace(true);
          if (s.gradient === undefined) fillFor(0, 0, 0, 0, 'accent');
          else {
            // Across the box around the line the path draws.
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const p of s.curved ? flatten(s).line : pts) {
              minX = Math.min(minX, p.x);
              maxX = Math.max(maxX, p.x);
              minY = Math.min(minY, p.y);
              maxY = Math.max(maxY, p.y);
            }
            fillFor(minX * W, minY * H, (maxX - minX) * W, (maxY - minY) * H, 'accent');
          }
          cast(true);
          g.fill();
          cast(false);
        }
        if (s.stroke === undefined && s.fill !== undefined) break;
        g.strokeStyle = color(s.stroke, 'text');
        g.fillStyle = g.strokeStyle;
        if (!fills) cast(true);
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
        // A text reads in the order of its own first strong character, whatever the direction of the page around the
        // canvas, and on every context it is drawn on; start is its left end and end its right end in every language.
        g.direction = textDirection(s.text);
        g.textAlign = s.align === 'start' ? 'left' : s.align === 'end' ? 'right' : 'center';
        g.textBaseline = 'middle';
        // The box the text takes: as wide as it is drawn, as tall as its size. It turns around the middle of that box.
        const w = s.rotation !== 0 || s.gradient !== undefined ? g.measureText(s.text).width : 0;
        const h = s.size * W;
        const left = s.align === 'start' ? s.x * W : s.align === 'end' ? s.x * W - w : s.x * W - w / 2;
        rotate(s.align === 'center' ? s.x * W : left + w / 2, s.y * H);
        if (s.gradient === undefined) fillFor(0, 0, 0, 0, 'text');
        else fillFor(left, s.y * H - h / 2, w, h, 'text');
        cast(true);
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
        cast(true);
        try {
          g.drawImage(img, x, y, w, hh);
        } catch {
          // An image that cannot be drawn is left out.
        }
        break;
      }
      case 'group':
      case 'use': {
        if (s.scale === 0) break;
        // The space of the shapes it holds: from its origin, turned and scaled, both axes in units of the width.
        g.translate(s.x * W, s.y * H);
        if (s.rotation !== 0) g.rotate((s.rotation * Math.PI) / 180);
        g.scale(s.scale, s.scale);
        const inner: Given = s.kind === 'use' ? { color: s.color === GIVEN_COLOR && given !== null ? given.color : s.color } : given;
        // A group of one shape casts the shadow that shape would: no canvas of its own is needed to draw it as one.
        const only = s.shapes.length === 1 ? s.shapes[0]! : undefined;
        if (lift !== undefined && only !== undefined && !holds(only) && only.shadow === undefined) {
          drawShape(g, { ...only, shadow: s.shadow }, W, W, family, alpha * s.opacity, inner);
          break;
        }
        if (lift !== undefined && drawLifted(g, s, W, family, alpha, inner, lift)) break;
        for (const c of s.shapes) drawShape(g, c, W, W, family, alpha * s.opacity, inner);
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
  /** What `copiesExactly` found, for one size, with and without a shadow; tried again after a context was lost or the page was hidden. */
  let tried: { W: number; H: number; lifted: boolean; exact: boolean } | undefined;
  const forget = (): void => {
    picture = undefined;
    tried = undefined;
  };
  board.addEventListener('contextlost', forget);
  board.addEventListener('contextrestored', forget);
  ctx.document.addEventListener('visibilitychange', forget);
  // A page that goes to the background, or comes back, shows every shape where it is going.
  ctx.document.addEventListener('visibilitychange', finish);
  /**
   * Whether, on a canvas W by H pixels of this document, shapes drawn on a
   * picture copied back give exactly the pixels of the same shapes drawn in
   * order. It is tried on canvases of its own, never the surface: lines with
   * round joins crossing a line and a filled circle, drawn in order on one,
   * and on another drawn up to the last line, copied out and back, and the
   * last line drawn; their pixels are compared. For a scene with a shadow
   * (`lifted`) the last line casts a soft one.
   */
  const copiesExactly = (W: number, H: number, lifted = false): boolean => {
    if (tried !== undefined && tried.W === W && tried.H === H && tried.lifted === lifted) return tried.exact;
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
        const last = (g: CanvasRenderingContext2D): void => {
          if (lifted) {
            g.shadowColor = 'rgba(22, 24, 29, 0.3)';
            g.shadowBlur = 8;
            g.shadowOffsetY = 3;
          }
          line(g, '#c2185b', 7, [[0.15, 0.3], [0.52, 0.5], [0.85, 0.3], [0.3, 0.8]]);
        };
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
    tried = { W, H, lifted, exact };
    return exact;
  };
  /** The colors a shape is drawn in, as its drawing asks for them: every color its fill runs through, and its shadow as it is drawn. */
  const colorsOf = (s: CanvasShape, given: Given = null): string => {
    const lift = s.shadow === undefined ? '' : ` ${JSON.stringify(shadowStyle(s.shadow) ?? null)}`;
    if (holds(s)) {
      const inner: Given = s.kind === 'use' ? { color: s.color === GIVEN_COLOR && given !== null ? given.color : s.color } : given;
      return `(${s.shapes.map((c) => colorsOf(c, inner)).join(',')})${lift}`;
    }
    const color = (name: string | undefined, fallback: string): string => ctx.colorValue(given !== null && name === GIVEN_COLOR ? given.color : name, fallback);
    const fill = s.gradient === undefined ? `${color(s.fill, 'accent')}${s.fillOpacity === 1 ? '' : `@${s.fillOpacity}`}` : s.gradient.stops.map((p) => `${color(p.color, 'accent')}@${p.opacity}@${p.at}`).join('>');
    return `${fill} ${color(s.stroke, 'text')}${lift}`;
  };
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
    ratioNow = ratio;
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
    // While shapes move, each drawing shows them where they are at this moment; once they have arrived, the scene as it is.
    const now = clock();
    if (moves.size > 0 && !motionWelcome()) moves.clear();
    const list = moves.size > 0 ? shownAt(now) : shapes;
    for (const [path, m] of moves) if (now - m.start >= m.ms) moves.delete(path);
    if (moves.size > 0) requestDraw();
    const layered = list.length >= 2 && heavy(list) && opaque(fill) && list.every(solid) && copiesExactly(W, H, list.some(lifted));
    if (!layered) {
      picture = undefined;
      start(g);
      g.fillRect(0, 0, W, H);
      for (const s of list) drawShape(g, s, W, H, family);
      return;
    }
    // The kept picture holds every shape but the last, or all of them; while shapes move, the shapes before the first that moves.
    let k = keptFor(list, W, H, fill);
    const from = k?.shapes.length ?? 0;
    start(g);
    if (k === undefined) g.fillRect(0, 0, W, H);
    else {
      g.globalCompositeOperation = 'copy';
      g.drawImage(k.canvas, 0, 0);
      g.globalCompositeOperation = 'source-over';
    }
    const last = Math.min(list.length - 1, firstMoving());
    for (let i = from; i < last; i++) drawShape(g, list[i]!, W, H, family);
    if (k === undefined || from < last) {
      k ??= keepPicture(W, H, fill);
      if (k !== undefined) {
        k.g.setTransform(1, 0, 0, 1, 0, 0);
        k.g.globalAlpha = 1;
        k.g.globalCompositeOperation = 'copy';
        k.g.drawImage(board, 0, 0);
        k.g.globalCompositeOperation = 'source-over';
        k.shapes = list.slice(0, last);
        k.colors = k.shapes.map((s) => colorsOf(s));
      }
    }
    for (let i = Math.max(from, last); i < list.length; i++) drawShape(g, list[i]!, W, H, family);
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
    g.direction = textDirection(s.text);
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
  // The keys the canvas listed when it last drew. While the painter keeps its picture (its node is then the host's
  // placeholder, which takes no keys) such a key still does nothing of the page's own, such as scrolling it, and
  // reaches nobody.
  let listedKeys: string[] = [];
  const swallows = (name: string): boolean => name !== 'Tab' && ctx.node().control === null && listedKeys.includes(name);
  // The key events sent from this canvas that have no answer yet.
  let keysUnanswered = 0;
  const sendKey = (payload: { key: string; phase: 'down' | 'up'; repeat: boolean }, options?: { report: false }): void => {
    keysUnanswered++;
    void Promise.resolve(ctx.event('key', payload, options)).finally(() => {
      keysUnanswered--;
    });
  };
  // The keys this canvas reported pressed and not yet released, and the keys it reported released when its surface
  // lost the focus whose real release has not arrived. Both hold only keys the canvas lists, at most KEYS_HELD_MAX.
  const keysDown = new Set<string>();
  const letGo = new Set<string>();
  board.addEventListener('keydown', (event) => {
    const name = keyName(event);
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!takes(name)) {
      if (swallows(name)) event.preventDefault();
      return;
    }
    event.preventDefault();
    const repeat = event.repeat === true;
    if (repeat && keysUnanswered >= KEY_REPEAT_ROOM) return;
    letGo.delete(name);
    if (keysDown.size < KEYS_HELD_MAX) keysDown.add(name);
    sendKey({ key: name, phase: 'down', repeat });
  });
  board.addEventListener('keyup', (event) => {
    const name = keyName(event);
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!takes(name)) {
      if (swallows(name)) event.preventDefault();
      return;
    }
    event.preventDefault();
    // A key already reported released when the surface lost the focus is not reported again.
    if (!keysDown.delete(name) && letGo.delete(name)) return;
    sendKey({ key: name, phase: 'up', repeat: false });
  });
  // A surface that loses the focus (another control, the page around, another window) never hears the release of a
  // key held down on it: each key it reported pressed is reported released then, as a release from the keyboard is.
  board.addEventListener('blur', () => {
    if (keysDown.size === 0) return;
    const keys = [...keysDown];
    keysDown.clear();
    if (disposed || !board.isConnected || !ctx.can('key') || !ctx.handles('key')) return;
    // The view may already take no events from the canvas (a dialog of the app opened over it): the presenter then
    // releases the keys itself, and its refusal of these is no failure the person needs to hear of.
    for (const name of keys) {
      if (letGo.size < KEYS_HELD_MAX) letGo.add(name);
      sendKey({ key: name, phase: 'up', repeat: false }, { report: false });
    }
  });
  // A canvas that takes keys keeps them after a pointer's press on a button of its own card (a game's Start, a tool):
  // the keyboard goes back to the surface, so the next key plays instead of pressing that button again. A button
  // pressed from the keyboard (a click with no pointer, `detail` 0) keeps the focus, as everywhere else, and so does
  // a button that opens something of its own (a menu).
  // A pick in a palette among its tools made with the pointer gives the keyboard back to the surface too, once the
  // palette has taken the pick: the next arrow key then reaches the app instead of choosing another color. The
  // palette's radio button is clicked by the label the pointer pressed, after the label has focused it; a palette
  // moved through with the keyboard keeps the focus.
  let pointerPick: Element | null = null;
  card.addEventListener('pointerdown', (event) => {
    const palette = (event.target as Element | null)?.closest?.('.oad-c-palette') ?? null;
    pointerPick = palette !== null && tools.contains(palette) ? palette : null;
  }, true);
  card.addEventListener('keydown', () => {
    pointerPick = null;
  }, true);
  card.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const palette = pointerPick;
    if (palette !== null && target?.tagName === 'INPUT' && palette.contains(target)) {
      pointerPick = null;
      if (!disposed && tools.contains(palette) && board.isConnected && list(ctx.node().props, 'keys').length > 0 && ctx.can('key') && ctx.handles('key')) board.focus({ preventScroll: true });
      return;
    }
    if (disposed || event.detail === 0 || list(ctx.node().props, 'keys').length === 0 || !ctx.can('key') || !ctx.handles('key')) return;
    const button = target?.closest?.('button');
    if (button === null || button === undefined || !card.contains(button) || !board.isConnected) return;
    if (button.hasAttribute('aria-haspopup') || button.hasAttribute('aria-expanded')) return;
    board.focus({ preventScroll: true });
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
  // The words a slider in the bar can show at the ends of its range and one step in from them: with tabular figures,
  // no value between them is wider than the widest of these.
  const valueWords = (n: ViewNode): string[] => {
    const min = num(n.props, 'min') ?? 0;
    const max = num(n.props, 'max') ?? 100;
    const step = num(n.props, 'step');
    const values = [min, max];
    if (step !== undefined && step > 0) values.push(...[max, min + step, max - step].map((v) => snapToStep(v, step, min, min, max)));
    else values.push(min + (max - min) * 0.0123457, max - (max - min) * 0.0123457);
    return values.filter(Number.isFinite).map((v) => ctx.format.number(v, n.props['format'], n.props['currency']));
  };
  // Where the settings take more than one line, the captioned ones line up: each caption before its control is as wide as
  // the widest of them, and each slider's value as wide as the widest value a slider of the bar can show, so tracks that
  // stand one under the other start and end at the same place. Whether the bar wraps is read from the layout with natural
  // widths, which widening only makes wrap more, so the answer cannot flip; a bar that fits one line is left as it is.
  const align = (): void => {
    // Only marks that are there are cleared, so a bar that was not lined up gets no write and no layout of its own here.
    if (settings.hasAttribute('data-aligned')) settings.removeAttribute('data-aligned');
    for (const p of ['--oad-settings-caption', '--oad-settings-value']) if (settings.style.getPropertyValue(p) !== '') settings.style.removeProperty(p);
    const shown = (Array.from(settings.children) as HTMLElement[]).filter((c) => c.getClientRects().length > 0);
    const boxes = shown.map((c) => c.getBoundingClientRect());
    if (!boxes.some((b, i) => i > 0 && b.top >= boxes[i - 1]!.bottom - 0.5)) return;
    const range = ctx.document.createRange();
    const view = ctx.document.defaultView;
    let caption = 0;
    let value = 0;
    const missing: { output: HTMLElement; key: string; sig: string; words: string[] }[] = [];
    const live = new Set<string>();
    for (const c of shown) {
      const field = c.matches('.oad-field, .oad-c-choice-set') ? c : c.querySelector(':scope > :is(.oad-field, .oad-c-choice-set)');
      const label = field?.querySelector(':scope > :is(.oad-label, legend):not(.oad-visually-hidden)');
      if (label !== null && label !== undefined && label.getClientRects().length > 0) {
        range.selectNodeContents(label);
        caption = Math.max(caption, range.getBoundingClientRect().width);
      }
      const output = c.querySelector<HTMLElement>(':scope > .oad-c-range-row > .oad-c-range-value');
      if (output === null || output.parentElement === null) continue;
      value = Math.max(value, output.getBoundingClientRect().width);
      const key = c.getAttribute('data-oad-key') ?? '';
      const n = barNodes.get(key);
      if (n === undefined) continue;
      live.add(key);
      // The widest value is kept for as long as the range, its format, the locale it is written in and the value's font
      // stay as they are: after a change of language the values are measured again in the new one.
      const style = view?.getComputedStyle(output);
      const sig = JSON.stringify([n.props['min'], n.props['max'], n.props['step'], n.props['format'], n.props['currency'], ctx.format.locale, style?.font, style?.fontVariantNumeric, style?.letterSpacing]);
      const known = widest.get(key);
      if (known !== undefined && known.sig === sig) value = Math.max(value, known.width);
      else missing.push({ output, key, sig, words: valueWords(n) });
    }
    for (const key of [...widest.keys()]) if (!live.has(key)) widest.delete(key);
    if (missing.length > 0) {
      // Copies of the values, out of the flow and unseen, hold every word at once and are read in one layout; they are gone before the bar is painted.
      const probes = missing.map((m) => m.words.map((words) => {
        const probe = m.output.cloneNode(false) as HTMLElement;
        for (const [k, v] of [['position', 'absolute'], ['visibility', 'hidden'], ['min-width', '0']]) probe.style.setProperty(k!, v!);
        probe.textContent = words;
        m.output.parentElement!.append(probe);
        return probe;
      }));
      for (const [i, m] of missing.entries()) {
        const width = Math.max(0, ...probes[i]!.map((p) => p.getBoundingClientRect().width));
        widest.set(m.key, { sig: m.sig, width });
        value = Math.max(value, width);
      }
      for (const p of probes.flat()) p.remove();
    }
    if (caption <= 0 && value <= 0) return;
    setAttr(settings, 'data-aligned', true);
    if (caption > 0) setStyle(settings, '--oad-settings-caption', `${Math.ceil(caption)}px`);
    if (value > 0) setStyle(settings, '--oad-settings-value', `${Math.ceil(value)}px`);
  };
  // The settings bar keeps the largest height it has had at the card's width, so a setting that comes and goes moves
  // nothing below it; at another width it takes the height its settings need there. A label cut short shows its whole text as its tip.
  const foot = (): void => {
    if (settings.parentNode === null || !element.isConnected) return;
    align();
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
  // Captions and values are measured again in the design's fonts once they have loaded.
  const fonts = (ctx.document as Document & { fonts?: FontFaceSet }).fonts;
  const fontsLoaded = (): void => {
    widest.clear();
    foot();
  };
  fonts?.addEventListener?.('loadingdone', fontsLoaded);
  // A change of the page's mode changes the color of every token the scene names: the kept picture is let go and the scene drawn again.
  const stopHearing = ctx.onModeChange(() => {
    picture = undefined;
    requestDraw();
  });
  // A canvas scrolled out of view shows every shape where it is going, and changes at once until it is back.
  const Seen = (ctx.document.defaultView as unknown as { IntersectionObserver?: typeof IntersectionObserver } | null)?.IntersectionObserver;
  const seen = Seen === undefined ? undefined : new Seen((entries) => {
    const last = entries[entries.length - 1];
    if (last === undefined) return;
    inView = last.isIntersecting;
    if (!inView) finish();
  });
  seen?.observe(frame);

  return {
    element,
    update(node) {
      const read = sceneOf(node);
      listedKeys = list(node.props, 'keys').filter((k): k is string => typeof k === 'string');
      canvasMotion = motionOf(node.props['motion'] as Json | undefined);
      // Shapes that stay move from where they are drawn now, when anything in the scene can move.
      const next = new Map<string, Move>();
      if ((read.moves || (canvasMotion !== undefined && canvasMotion.kind !== 'none') || moves.size > 0) && shapes.length > 0 && motionWelcome()) {
        const now = clock();
        match(moves.size > 0 ? shownAt(now) : shapes, read.shapes, '', now, next);
      }
      moves = next;
      around = new Set();
      for (const at of moves.keys()) for (let i = at.indexOf('/'); i >= 0; i = at.indexOf('/', i + 1)) around.add(at.slice(0, i));
      shapes = read.shapes;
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
      barNodes = new Map(inBar.map((n) => [n.key, n]));
      if (settings.parentNode === card) {
        ctx.children(settings, inBar);
        setAttr(settings, 'aria-label', title === '' ? 'Tool settings' : `Tool settings for ${title}`);
        setAttr(settings, 'data-empty', !inBar.some((n) => !n.hidden));
        // With a strip, the strip's own pass measures the bar first; the bar is measured once either way.
        if (strip.length === 0) ctx.afterPaint(() => foot());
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
      const part = partOf();
      const live = new Set([...sourcesOf(shapes, new Set())].map((source) => imageKey(part, source)));
      for (const k of [...images.keys()]) if (!live.has(k)) images.delete(k);
      requestDraw();
    },
    dispose() {
      disposed = true;
      picture = undefined;
      for (const layer of layers.splice(0)) {
        layer.width = 0;
        layer.height = 0;
      }
      ctx.document.removeEventListener('visibilitychange', forget);
      ctx.document.removeEventListener('visibilitychange', finish);
      seen?.disconnect();
      moves.clear();
      pressed = undefined;
      moveWaiting = undefined;
      observer?.disconnect();
      fonts?.removeEventListener?.('loadingdone', fontsLoaded);
      stopHearing();
      images.clear();
      headline.dispose();
    },
  };
};

