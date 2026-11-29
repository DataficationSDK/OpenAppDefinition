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
 * cancel, or once the canvas is gone, it is dropped.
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

export interface CanvasShape {
  kind: 'rect' | 'circle' | 'line' | 'path' | 'text' | 'image';
  id: string | undefined;
  x: number;
  y: number;
  width: number;
  height: number;
  r: number;
  x2: number;
  y2: number;
  /** A path's points that are drawn, each with two finite numbers; empty for every other kind. */
  points: { x: number; y: number }[];
  closed: boolean;
  fill: string | undefined;
  stroke: string | undefined;
  strokeWidth: number | undefined;
  rotation: number;
  opacity: number;
  text: string;
  size: number;
  align: 'start' | 'center' | 'end';
  source: string | undefined;
}

const KINDS: ReadonlySet<unknown> = new Set(['rect', 'circle', 'line', 'path', 'text', 'image']);

/** A path's points with two finite numbers each, in order, at most `max` of them; the others are passed over. */
function pointsOf(raw: unknown, max: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  if (!Array.isArray(raw)) return out;
  for (const p of raw) {
    if (out.length >= max) break;
    if (!isPlain(p)) continue;
    const x = p['x'];
    const y = p['y'];
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y });
  }
  return out;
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
  return {
    kind: kind as CanvasShape['kind'],
    id: fieldStr(raw, 'id'),
    x: n('x'),
    y: n('y'),
    width: Math.max(0, n('width')),
    height: Math.max(0, n('height')),
    r: Math.max(0, n('r')),
    x2: n('x2'),
    y2: n('y2'),
    points: kind === 'path' ? pointsOf(raw['points'], maxPoints) : [],
    closed: kind === 'path' && raw['closed'] === true,
    fill: fieldStr(raw, 'fill'),
    stroke: fieldStr(raw, 'stroke'),
    strokeWidth: fieldNum(raw, 'strokeWidth'),
    rotation: kind === 'path' ? 0 : n('rotation'),
    opacity: Math.min(1, Math.max(0, n('opacity', 1))),
    text: clean(fieldStr(raw, 'text') ?? '', 500),
    size: Math.max(0, n('size', 0.05)),
    align: align === 'start' || align === 'end' ? align : 'center',
    source: kind === 'image' && keepSource ? fieldStr(raw, 'source') : undefined,
  };
}

/** The shapes of a scene the canvas draws, within `CANVAS_LIMITS`: a path past the limit of points keeps the points before it, and a later path none. */
function drawable(scene: readonly unknown[], keepSource: (i: number) => boolean): CanvasShape[] {
  const out: CanvasShape[] = [];
  let points: number = CANVAS_LIMITS.points;
  const end = Math.min(scene.length, CANVAS_LIMITS.shapes);
  for (let i = 0; i < end; i++) {
    const shape = shapeOf(scene[i], keepSource(i), points);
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

/** Whether (px, py) is on a path's line, or inside it when it has a fill (by the nonzero rule its fill is drawn with, as if the last point joined the first); y is in units of the width. */
function onPath(s: CanvasShape, px: number, py: number, aspect: number): boolean {
  const pts = s.points;
  if (pts.length === 0) return false;
  const stroked = s.stroke !== undefined || s.fill === undefined;
  const r = reach(s);
  if (stroked) {
    const first = pts[0] as { x: number; y: number };
    let ax = first.x;
    let ay = first.y / aspect;
    if (pts.length === 1 && Math.hypot(px - ax, py - ay) <= r) return true;
    const last = s.closed ? pts.length : pts.length - 1;
    for (let i = 1; i <= last; i++) {
      const p = pts[i % pts.length] as { x: number; y: number };
      const bx = p.x;
      const by = p.y / aspect;
      if (toSegment(px, py, ax, ay, bx, by) <= r) return true;
      ax = bx;
      ay = by;
    }
  }
  if (s.fill === undefined || pts.length < 3) return false;
  // How many times the outline winds around the point: any number but zero is inside.
  let winding = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[j] as { x: number; y: number };
    const b = pts[i] as { x: number; y: number };
    const ay = a.y / aspect;
    const by = b.y / aspect;
    const side = (b.x - a.x) * (py - ay) - (px - a.x) * (by - ay);
    if (ay <= py) {
      if (by > py && side > 0) winding++;
    } else if (by <= py && side < 0) winding--;
  }
  return winding !== 0;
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
        break;
      }
      case 'circle': {
        const dx = px - s.x;
        const dy = py - s.y / aspect;
        inside = dx * dx + dy * dy <= s.r * s.r;
        break;
      }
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

const KEY_NAMES: Record<string, string> = { ' ': 'Space', Spacebar: 'Space' };

/** Below this width of its card a canvas draws its tools as a bar above the surface, as a diagram lays itself out for a narrow width. */
export const NARROW_WIDTH = 600;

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
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.fillStyle = ctx.colorValue(background, 'surface');
    g.fillRect(0, 0, W, H);
    const family = ctx.fontFamily('body');
    for (const s of shapes) {
      g.save();
      g.globalAlpha = s.opacity;
      const rotate = (cx: number, cy: number): void => {
        if (s.rotation === 0) return;
        g.translate(cx, cy);
        g.rotate((s.rotation * Math.PI) / 180);
        g.translate(-cx, -cy);
      };
      const lw = (s.strokeWidth ?? 0.004) * W;
      switch (s.kind) {
        case 'rect': {
          const x = s.x * W;
          const y = s.y * H;
          const w = s.width * W;
          const hh = s.height * H;
          rotate(x + w / 2, y + hh / 2);
          if (s.fill !== undefined) {
            g.fillStyle = ctx.colorValue(s.fill, 'accent');
            g.fillRect(x, y, w, hh);
          }
          if (s.stroke !== undefined) {
            g.strokeStyle = ctx.colorValue(s.stroke, 'text');
            g.lineWidth = lw;
            g.strokeRect(x, y, w, hh);
          }
          break;
        }
        case 'circle': {
          g.beginPath();
          g.arc(s.x * W, s.y * H, s.r * W, 0, Math.PI * 2);
          if (s.fill !== undefined) {
            g.fillStyle = ctx.colorValue(s.fill, 'accent');
            g.fill();
          }
          if (s.stroke !== undefined) {
            g.strokeStyle = ctx.colorValue(s.stroke, 'text');
            g.lineWidth = lw;
            g.stroke();
          }
          break;
        }
        case 'line': {
          g.beginPath();
          g.moveTo(s.x * W, s.y * H);
          g.lineTo(s.x2 * W, s.y2 * H);
          g.strokeStyle = ctx.colorValue(s.stroke, 'text');
          g.lineWidth = lw;
          g.lineCap = 'round';
          g.stroke();
          break;
        }
        case 'path': {
          const pts = s.points;
          if (pts.length === 0) break;
          const first = pts[0] as { x: number; y: number };
          if (s.fill !== undefined && pts.length > 2) {
            g.beginPath();
            g.moveTo(first.x * W, first.y * H);
            for (let i = 1; i < pts.length; i++) g.lineTo((pts[i] as { x: number }).x * W, (pts[i] as { y: number }).y * H);
            g.closePath();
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
          g.beginPath();
          g.moveTo(first.x * W, first.y * H);
          for (let i = 1; i < pts.length; i++) g.lineTo((pts[i] as { x: number }).x * W, (pts[i] as { y: number }).y * H);
          if (s.closed) g.closePath();
          g.lineWidth = lw;
          g.lineCap = 'round';
          g.lineJoin = 'round';
          g.stroke();
          break;
        }
        case 'text': {
          const size = Math.max(1, s.size * W);
          g.font = `${Math.round(size)}px ${family}`;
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
    }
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
    g.font = `${Math.round(Math.max(1, s.size * W))}px ${ctx.fontFamily('body')}`;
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
  board.addEventListener('keydown', (event) => {
    const name = keyName(event);
    if (event.ctrlKey || event.metaKey || event.altKey || !takes(name)) return;
    event.preventDefault();
    void ctx.event('key', { key: name, phase: 'down', repeat: event.repeat === true });
  });
  board.addEventListener('keyup', (event) => {
    const name = keyName(event);
    if (event.ctrlKey || event.metaKey || event.altKey || !takes(name)) return;
    event.preventDefault();
    void ctx.event('key', { key: name, phase: 'up', repeat: false });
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

  return {
    element,
    update(node) {
      shapes = shapesOf(node);
      const a = num(node.props, 'aspect');
      aspect = a !== undefined && a >= 0.1 && a <= 10 ? a : 1;
      setStyle(frame, 'aspect-ratio', String(Number(aspect.toFixed(4))));
      background = str(node.props, 'background');
      const label = labelOf(node, 'Drawing');
      const interactive = (ctx.can('pointer') && ctx.handles('pointer')) || (ctx.can('key') && ctx.handles('key'));
      setAttr(board, 'role', interactive ? 'application' : 'img');
      setAttr(board, 'aria-label', label);
      setAttr(board, 'tabindex', interactive ? 0 : -1);
      setText(board, label);
      headline.update(node, labelOf(node), card);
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
      pressed = undefined;
      moveWaiting = undefined;
      observer?.disconnect();
      images.clear();
      headline.dispose();
    },
  };
};

