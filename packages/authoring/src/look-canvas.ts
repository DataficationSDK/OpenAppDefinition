/**
 * Texts of a canvas drawn before shapes that reach over them. A scene paints
 * in order, so what comes later lies on top: a text that a later shape
 * covers in part is cut on the person's screen. The look finds this from the
 * scene's own numbers, as the painter of the web host places them, without
 * a browser:
 *
 * - A shape covers only when its area and its paint are known exactly: a
 *   rectangle (its corners rounded or not), a circle or an ellipse, not
 *   turned, inside groups and placements of symbols that are moved and
 *   scaled but not turned, with a fill that resolves to an opaque color of
 *   the design in every one of its modes and an opacity of at least
 *   `MIN_COVER_OPACITY` with those of its groups. A stroke alone, a path, an
 *   arc, an image, a turned shape and a fill named `none` or `transparent`
 *   never cover.
 * - A text's box is an estimate (`TEXT_BOX`), measured against Chrome in the
 *   host's typefaces, and the words say so.
 * - The area of a box under a circle or an ellipse is summed from below in
 *   thin slices, each counted at its narrowest, so it never exceeds the true
 *   area; under a rounded rectangle only the two rectangles of its cross are
 *   counted, which lie inside it.
 *
 * The work is bounded by `MAX_COVER_PAIRS` (texts times the covers drawn
 * after them); past it a canvas is not checked.
 *
 * Texts that reach past the edge of the canvas are found from the same box:
 * the canvas is drawn on a bitmap of its own size, so what lies past its edge
 * is cut there. A text counts when at least `EDGE_SHARE` of its box and not
 * all of it lies outside; turned texts and texts in turned groups are not
 * checked, and this check, linear in the texts, is bounded by
 * `MAX_EDGE_TEXTS`.
 */
import type { CanvasShape } from '@openappdefinition/web';
import { designInMode } from '@openappdefinition/view';
import type { ResolvedDesign, ViewNode } from '@openappdefinition/view';
import { said } from './look-fit.ts';

/** The control a canvas is drawn by. */
const CANVAS = 'org.openappdefinition.core:canvas';

/**
 * A text's box, estimated as the painter draws it: in units of its font
 * size, the advance of each character by its class, summed, and the height
 * from the top of capitals and digits to the baseline, about the anchor as a
 * `middle` baseline puts them (`start` is the left end and `end` the right
 * end in every language). Measured in Chrome (`look-canvas-browser.test.ts`)
 * in Inter, the typeface the host serves, and in the system's interface
 * typeface and the generic sans-serif it falls back to, at weights 400 and
 * 600: the values lie near Inter's at weight 400, the one most texts are
 * drawn in.
 */
export const TEXT_BOX = Object.freeze({
  /** Advances of a character by class. */
  digit: 0.58,
  /** The digit 1, narrower than the others in Inter and as wide as them in a typeface of even digits. */
  one: 0.42,
  capital: 0.65,
  lower: 0.53,
  /** i l j t f r I and the narrow marks of punctuation: . , : ; ' " ! | ( ) [ ] { } - / */
  narrow: 0.25,
  /** m w M W. */
  wide: 0.85,
  space: 0.24,
  /** Characters of East Asian scripts, drawn on a square of the font size. */
  square: 1,
  /** Any other character, such as a letter of another alphabet: about a lowercase letter. */
  other: 0.55,
  /** How far the box reaches above and below the anchor: the top of capitals and digits, and the baseline. */
  above: 0.43,
  below: 0.32,
});

/**
 * The share of a text's box one later shape must cover for the text to count. It is low on purpose: the
 * common mistake is a text cut at its edge, such as a number in the corner of a square that a piece reaches over.
 */
export const COVER_SHARE = 0.05;
/** The opacity a shape needs, with its groups', to count as a cover. */
export const MIN_COVER_OPACITY = 0.9;
/** The most pairs of a text and a cover drawn after it checked on one canvas; a canvas with more is not checked. */
export const MAX_COVER_PAIRS = 500_000;
/**
 * The share of a text's box that must lie outside the canvas for the text to count as reaching past its edge. A text
 * wholly outside is taken as meant (something that comes in later) and is not counted.
 */
export const EDGE_SHARE = 0.1;
/** The most texts checked against the edges of one canvas; a canvas with more is not checked. The check is linear in the texts. */
export const MAX_EDGE_TEXTS = 20_000;
/** Texts named in a line, at most, and the longest a named text is quoted. */
const MAX_NAMED = 3;
const NAMED_TEXT = 16;
/** The longest a text is quoted in the line about texts past the edge: such texts are often titles and labels of a few words. */
const EDGE_NAMED_TEXT = 30;
/** The longest line, as the look keeps a problem line. */
const MAX_LINE = 500;
/** Slices the area under a circle or an ellipse is summed in. */
const SLICES = 64;

type Cover =
  | { kind: 'rect'; x0: number; y0: number; x1: number; y1: number; r: number }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; circle: boolean };

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A text and where it is: `x` and `y` in the scene's own units at the top (fractions of the canvas's width and height). */
interface Text {
  text: string;
  box: Box;
  x: number;
  y: number;
  /** The same text drawn again at the same place, size and weight has the same key. */
  key: string;
}

type Painted = { text: Text } | { cover: Cover } | { other: true };

/** The place of a shape's own space on the canvas: a point (x, y) of it is at (tx + k x, ty + k y), in units of the width. */
interface Space {
  tx: number;
  ty: number;
  k: number;
  /** Whether positions are in the shape's own units (inside a group or a placement), where both axes are in units of the width. */
  inner: boolean;
  /** Whether the space is turned (a group or a placement with a rotation, at any depth): nothing in it covers or is checked. */
  turned: boolean;
  alpha: number;
  /** The color of the placement around, or null outside one. */
  given: { color: string | undefined } | null;
}

/** Whether a color name resolves to an opaque color in every mode of the design, as the painter resolves it. */
function opaqueIn(design: ResolvedDesign | undefined): (name: string | undefined) => boolean {
  const tables: Record<string, unknown>[] = [];
  if (design !== undefined) {
    const modes = [null, ...Object.keys(design.modes ?? {})];
    for (const mode of modes) {
      try {
        const color = designInMode(design, mode).tokens.color;
        tables.push(color !== null && typeof color === 'object' ? (color as Record<string, unknown>) : {});
      } catch {
        return () => false;
      }
    }
  }
  if (tables.length === 0) return () => false;
  const HEX = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
  return (name) => {
    if (name === 'none' || name === 'transparent') return false;
    return tables.every((colors) => {
      const pick = (n: string | undefined): string | undefined => (n !== undefined && Object.hasOwn(colors, n) && typeof colors[n] === 'string' && HEX.test(colors[n]) ? colors[n] : undefined);
      const hex = pick(name) ?? pick('accent') ?? '#808080';
      return hex.length === 7 || /[fF]{2}$/.test(hex);
    });
  };
}

const NARROW = new Set([...'iljtfrI.,:;\'"!|()[]{}-/']);
const WIDE = new Set([...'mwMW']);

/** The estimated advance of a character, in units of the font size. */
function advance(c: string): number {
  if (c === '1') return TEXT_BOX.one;
  if (NARROW.has(c)) return TEXT_BOX.narrow;
  if (WIDE.has(c)) return TEXT_BOX.wide;
  if (/[0-9]/.test(c)) return TEXT_BOX.digit;
  if (/[A-Z]/.test(c)) return TEXT_BOX.capital;
  if (/[a-z]/.test(c)) return TEXT_BOX.lower;
  if (/\s/u.test(c)) return TEXT_BOX.space;
  if (/[\p{M}\p{Cf}]/u.test(c)) return 0;
  if (/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\uFF00-\uFFEF]/u.test(c)) return TEXT_BOX.square;
  return TEXT_BOX.other;
}

/** The estimated width of a text, in units of its font size. */
export function textWidth(text: string): number {
  let w = 0;
  for (const c of text) w += advance(c);
  return w;
}

/** The estimated box of a text drawn at (ax, ay) with a font size of `size`, all in units of the width; undefined for a text that shows nothing. */
function textBox(s: CanvasShape, ax: number, ay: number, size: number): Box | undefined {
  if (size <= 0 || s.text.trim() === '') return undefined;
  const w = textWidth(s.text) * size;
  const y0 = ay - TEXT_BOX.above * size;
  const y1 = ay + TEXT_BOX.below * size;
  if (s.align === 'start') return { x0: ax, y0, x1: ax + w, y1 };
  if (s.align === 'end') return { x0: ax - w, y0, x1: ax, y1 };
  return { x0: ax - w / 2, y0, x1: ax + w / 2, y1 };
}

/** What a shape paints, in order, with the place of each text and of each shape that covers exactly; `aspect` is the canvas's width divided by its height. */
function painted(shapes: readonly CanvasShape[], aspect: number, opaque: (name: string | undefined) => boolean): Painted[] {
  const out: Painted[] = [];
  const walk = (list: readonly CanvasShape[], at: Space): void => {
    for (const s of list) {
      // At the top a position's y is a fraction of the height; inside a group or a placement both axes are in units of the width.
      const px = at.tx + at.k * s.x;
      const py = at.ty + at.k * (at.inner ? s.y : s.y / aspect);
      if (s.kind === 'group' || s.kind === 'use') {
        if (s.scale === 0) continue;
        const given = s.kind === 'use' ? { color: s.color === 'given' && at.given !== null ? at.given.color : s.color } : at.given;
        walk(s.shapes, { tx: px, ty: py, k: at.k * s.scale, inner: true, turned: at.turned || s.rotation !== 0, alpha: at.alpha * s.opacity, given });
        continue;
      }
      if (s.kind === 'text') {
        const box = at.turned || s.rotation !== 0 ? undefined : textBox(s, px, py, s.size * at.k);
        out.push(box === undefined ? { other: true } : { text: { text: s.text, box, x: px, y: py * aspect, key: JSON.stringify([s.text, px, py, s.size * at.k, s.align, s.weight]) } });
        continue;
      }
      out.push(coverOf(s, at, px, py, aspect, opaque) ?? { other: true });
    }
  };
  walk(shapes, { tx: 0, ty: 0, k: 1, inner: false, turned: false, alpha: 1, given: null });
  return out;
}

/** The shape as a cover, when its area and its paint are known exactly. */
function coverOf(s: CanvasShape, at: Space, px: number, py: number, aspect: number, opaque: (name: string | undefined) => boolean): { cover: Cover } | undefined {
  if (at.turned || s.fill === undefined) return undefined;
  const name = (n: string | undefined): string | undefined => (at.given !== null && n === 'given' ? at.given.color : n);
  const alpha = at.alpha * s.opacity * s.fillOpacity;
  if (s.gradient !== undefined) {
    if (!s.gradient.stops.every((stop) => opaque(name(stop.color)) && alpha * stop.opacity >= MIN_COVER_OPACITY)) return undefined;
  } else if (!opaque(name(s.fill)) || alpha < MIN_COVER_OPACITY) return undefined;
  const k = at.k;
  switch (s.kind) {
    case 'rect': {
      if (s.rotation !== 0) return undefined;
      const w = s.width * k;
      const h = (at.inner ? s.height : s.height / aspect) * k;
      if (!(w > 0 && h > 0)) return undefined;
      return { cover: { kind: 'rect', x0: px, y0: py, x1: px + w, y1: py + h, r: Math.max(0, Math.min(s.radius * k, w / 2, h / 2)) } };
    }
    case 'circle': {
      // The painter draws a circle without turning it.
      const r = s.r * k;
      return r > 0 ? { cover: { kind: 'ellipse', cx: px, cy: py, rx: r, ry: r, circle: true } } : undefined;
    }
    case 'ellipse': {
      if (s.rotation !== 0) return undefined;
      const rx = s.radiusX * k;
      const ry = s.radiusY * k;
      return rx > 0 && ry > 0 ? { cover: { kind: 'ellipse', cx: px, cy: py, rx, ry, circle: false } } : undefined;
    }
    default:
      return undefined;
  }
}

const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
const rectArea = (b: Box, x0: number, y0: number, x1: number, y1: number): number => overlap(b.x0, b.x1, x0, x1) * overlap(b.y0, b.y1, y0, y1);

/** Whether a point lies in a cover, its edge included. */
function inside(c: Cover, x: number, y: number): boolean {
  if (c.kind === 'ellipse') {
    const u = (x - c.cx) / c.rx;
    const v = (y - c.cy) / c.ry;
    return u * u + v * v <= 1;
  }
  if (x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1) return false;
  const cx = Math.min(Math.max(x, c.x0 + c.r), c.x1 - c.r);
  const cy = Math.min(Math.max(y, c.y0 + c.r), c.y1 - c.r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= c.r * c.r;
}

/** Whether the whole box lies in the cover: each cover is convex, so its four corners do. */
function holds(c: Cover, b: Box): boolean {
  return inside(c, b.x0, b.y0) && inside(c, b.x1, b.y0) && inside(c, b.x0, b.y1) && inside(c, b.x1, b.y1);
}

/** The area of the box that lies in the cover, never more than the true area. */
function areaUnder(c: Cover, b: Box): number {
  if (c.kind === 'rect') {
    if (c.r === 0) return rectArea(b, c.x0, c.y0, c.x1, c.y1);
    // The cross of a rounded rectangle: two rectangles that lie inside it, and what they share counted once.
    const wide = rectArea(b, c.x0, c.y0 + c.r, c.x1, c.y1 - c.r);
    const tall = rectArea(b, c.x0 + c.r, c.y0, c.x1 - c.r, c.y1);
    return wide + tall - rectArea(b, c.x0 + c.r, c.y0 + c.r, c.x1 - c.r, c.y1 - c.r);
  }
  const x0 = Math.max(b.x0, c.cx - c.rx);
  const x1 = Math.min(b.x1, c.cx + c.rx);
  if (!(x1 > x0) || overlap(b.y0, b.y1, c.cy - c.ry, c.cy + c.ry) === 0) return 0;
  // Each slice counts the ellipse's height at the end of the slice farther from its middle, where it is lowest.
  let area = 0;
  const step = (x1 - x0) / SLICES;
  for (let i = 0; i < SLICES; i++) {
    const a = x0 + i * step;
    const far = Math.max(Math.abs(a - c.cx), Math.abs(a + step - c.cx));
    const u = far / c.rx;
    if (u >= 1) continue;
    const half = c.ry * Math.sqrt(1 - u * u);
    area += step * overlap(b.y0, b.y1, c.cy - half, c.cy + half);
  }
  return area;
}

/** A text found under a later cover: how much of its box, and by what. */
interface Found {
  text: Text;
  cover: Cover;
  share: number;
  whole: boolean;
}

/** What one canvas shows of texts under later shapes, or undefined when nothing is to be said or the canvas is beyond the bound. */
export function coveredTexts(shapes: readonly CanvasShape[], aspect: number, design: ResolvedDesign | undefined): { texts: number; found: Found[] } | undefined {
  const list = painted(shapes, aspect, opaqueIn(design));
  const canvas: Box = { x0: 0, y0: 0, x1: 1, y1: 1 / aspect };
  let texts = 0;
  let covers = 0;
  let pairs = 0;
  // Counted from the end: the covers drawn after each text.
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i]!;
    if ('cover' in p) covers++;
    else if ('text' in p) pairs += covers;
  }
  if (pairs > MAX_COVER_PAIRS) return undefined;
  // Where each text is drawn last: a text drawn again over what covers it is seen whole.
  const last = new Map<string, number>();
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!;
    if ('text' in p) last.set(p.text.key, i);
  }
  const found: Found[] = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!;
    if (!('text' in p)) continue;
    texts++;
    // Only what lies on the canvas is drawn.
    const b: Box = { x0: Math.max(p.text.box.x0, canvas.x0), y0: Math.max(p.text.box.y0, canvas.y0), x1: Math.min(p.text.box.x1, canvas.x1), y1: Math.min(p.text.box.y1, canvas.y1) };
    const area = (b.x1 - b.x0) * (b.y1 - b.y0);
    if (!(b.x1 > b.x0 && b.y1 > b.y0 && area > 0)) continue;
    let best: Found | undefined;
    let under = i;
    for (let j = list.length - 1; j > i; j--) {
      const q = list[j]!;
      if (!('cover' in q)) continue;
      if (holds(q.cover, b)) {
        best = { text: p.text, cover: q.cover, share: 1, whole: true };
        under = j;
        break;
      }
      const share = areaUnder(q.cover, b) / area;
      if (share >= COVER_SHARE && (best === undefined || share > best.share)) {
        best = { text: p.text, cover: q.cover, share: Math.min(share, 0.99), whole: false };
        under = j;
      }
    }
    if (best !== undefined && last.get(p.text.key)! < under) found.push(best);
  }
  // A text that is not drawn on the canvas at all is counted among its texts all the same.
  return found.length === 0 ? undefined : { texts, found };
}

/** A text that reaches past an edge of the canvas: which edge, and how much of its box lies past it. */
interface Past {
  text: Text;
  edge: 'left' | 'right' | 'top' | 'bottom';
  share: number;
}

/**
 * The texts of one canvas that reach past its edge, from the same estimated
 * box as `coveredTexts`, or undefined when none does or the canvas has more
 * than `MAX_EDGE_TEXTS` texts. Turned texts and texts in turned groups are
 * not checked; a text drawn again at the same place is counted once.
 */
export function edgeTexts(shapes: readonly CanvasShape[], aspect: number): { texts: number; found: Past[] } | undefined {
  const list = painted(shapes, aspect, () => false);
  let texts = 0;
  for (const p of list) if ('text' in p) texts++;
  if (texts > MAX_EDGE_TEXTS) return undefined;
  const canvas: Box = { x0: 0, y0: 0, x1: 1, y1: 1 / aspect };
  const seen = new Set<string>();
  const found: Past[] = [];
  for (const p of list) {
    if (!('text' in p) || seen.has(p.text.key)) continue;
    seen.add(p.text.key);
    const b = p.text.box;
    const w = b.x1 - b.x0;
    const h = b.y1 - b.y0;
    if (!(w > 0 && h > 0)) continue;
    const inside = overlap(b.x0, b.x1, canvas.x0, canvas.x1) * overlap(b.y0, b.y1, canvas.y0, canvas.y1);
    // Wholly outside is taken as meant; wholly inside is fine.
    if (!(inside > 0)) continue;
    const outside = 1 - inside / (w * h);
    if (outside < EDGE_SHARE) continue;
    const past: [Past['edge'], number][] = [
      ['left', (canvas.x0 - b.x0) / w],
      ['right', (b.x1 - canvas.x1) / w],
      ['top', (canvas.y0 - b.y0) / h],
      ['bottom', (b.y1 - canvas.y1) / h],
    ];
    let most = past[0]!;
    for (const e of past) if (e[1] > most[1]) most = e;
    found.push({ text: p.text, edge: most[0], share: Math.min(Math.max(most[1], 0), 0.99) });
  }
  return found.length === 0 ? undefined : { texts, found };
}

const place = (n: number): string => String(Number(n.toFixed(3)));
const percent = (n: number): string => (n < 0.01 ? 'under 1%' : `${Math.round(n * 100)}%`);

function shapeWords(c: Cover): string {
  return c.kind === 'ellipse' ? (c.circle ? 'a circle' : 'an ellipse') : 'a rectangle';
}

/** The size of a cover in words, as shares of the canvas's width and height. */
function sizeWords(c: Cover, aspect: number): string {
  const [w, h] = c.kind === 'ellipse' ? [2 * c.rx, 2 * c.ry] : [c.x1 - c.x0, c.y1 - c.y0];
  if (c.kind === 'ellipse' && c.circle) return `a circle ${percent(w)} of the canvas wide`;
  return `${c.kind === 'ellipse' ? 'an ellipse' : 'a rectangle'} of ${percent(w)} by ${percent(h * aspect)} of the canvas`;
}

/** How much of a text's box lies under the cover, in four steps that claim no more precision than an estimate has. */
function shareWords(share: number): string {
  return share >= 0.65 ? 'mostly' : share >= 0.35 ? 'about half' : share >= 0.15 ? 'about a quarter' : 'about a tenth';
}

/**
 * The line a look gives for a canvas whose texts lie under shapes drawn after
 * them, at most `MAX_LINE` long: fewer texts are named when the line would be
 * longer. `label` is the canvas's accessible name, when it has one.
 */
export function coveredLine(label: string | null, aspect: number, report: { texts: number; found: Found[] }): string {
  const partly = report.found.filter((f) => !f.whole);
  const wholly = report.found.filter((f) => f.whole);
  const at = (t: Text): string => `${said(t.text, NAMED_TEXT)} at ${place(t.x)},${place(t.y)}`;
  const make = (named: number, labelMax: number, example = true): string => {
    const head = `the canvas${label === null || label === '' ? '' : ` ${said(label, labelMax)}`}: `;
    const parts: string[] = [];
    if (partly.length > 0) {
      const items: string[] = [];
      let before = '';
      for (const f of partly.slice(0, named)) {
        const how = `is ${shareWords(f.share)} under ${shapeWords(f.cover)}`;
        items.push(`${at(f.text)} ${how === before ? 'the same' : how}`);
        before = how;
      }
      const more = partly.length - items.length;
      const one = partly.length === 1;
      parts.push(
        `${partly.length} of its ${report.texts} texts ${one ? 'is drawn before a shape that reaches over it, so it may be' : 'are drawn before shapes that reach over them, so they may be'} cut on the screen: ${items.join(', ')}${more > 0 ? `, and ${more} more` : ''}; a scene paints in order: draw a text after what it stands on, or move it clear.`,
      );
    }
    if (wholly.length > 0) {
      const first = wholly[0]!;
      const one = wholly.length === 1;
      const count = partly.length > 0 ? `${wholly.length} more` : `${wholly.length} of its ${report.texts} texts`;
      parts.push(
        `${count} ${one ? 'lies wholly under a later shape' : 'lie wholly under later shapes'}${example ? `${one ? ',' : ', such as'} ${at(first.text)} under ${sizeWords(first.cover, aspect)}` : ''}: nothing is wrong if ${one ? 'it is a panel meant to cover it' : 'those are panels meant to cover them'}.`,
      );
    }
    return `${head}${parts.join(' ')} Text sizes are estimated.`;
  };
  for (const labelMax of [60, 20]) {
    for (let named = MAX_NAMED; named >= 1; named--) {
      const line = make(named, labelMax);
      if (line.length <= MAX_LINE) return line;
    }
  }
  // At the longest, the sentence about texts wholly under a shape names none of them.
  const line = make(1, 20, false);
  return line.length <= MAX_LINE ? line : line.slice(0, MAX_LINE);
}

/**
 * The line a look gives for a canvas whose texts reach past its edge, at
 * most `MAX_LINE` long: fewer texts are named when the line would be longer.
 * `label` is the canvas's accessible name, when it has one.
 */
export function edgeLine(label: string | null, report: { texts: number; found: Past[] }): string {
  const one = report.found.length === 1;
  const make = (named: number, labelMax: number): string => {
    const head = `the canvas${label === null || label === '' ? '' : ` ${said(label, labelMax)}`}: `;
    const items = report.found.slice(0, named).map((f, i) => `${said(f.text.text, EDGE_NAMED_TEXT)} at ${place(f.text.x)},${place(f.text.y)} ${i === 0 ? 'is ' : ''}${shareWords(f.share)} past the ${f.edge} edge`);
    const more = report.found.length - items.length;
    const them = one ? ['it', 'its'] : ['them', 'their'];
    return `${head}${report.found.length} of its ${report.texts} texts ${one ? 'reaches' : 'reach'} past its edge, so ${one ? 'it' : 'they'} may be cut: ${items.join(', ')}${more > 0 ? `, and ${more} more` : ''}; move ${them[0]} in, shorten ${them[0]}, or draw ${them[0]} from ${them[1]} start or to ${them[1]} end (align). Text sizes are estimated.`;
  };
  for (const labelMax of [60, 20]) {
    for (let named = MAX_NAMED; named >= 1; named--) {
      const line = make(named, labelMax);
      if (line.length <= MAX_LINE) return line;
    }
  }
  const line = make(1, 20);
  return line.length <= MAX_LINE ? line : line.slice(0, MAX_LINE);
}

/**
 * The lines of a screen's canvases, at most two for a canvas in one look, so
 * that a scene that changes on every act does not fill the look: the first
 * line found for a canvas is given, and after it one more only on the first
 * later screen whose line says that texts are drawn before shapes that reach
 * over them when no line given for that canvas said so. Nothing else is
 * given for it, whatever changes, and a canvas that can get no more line is
 * not checked again. Beside it, one line about texts that reach past the
 * canvas's edge is given once for a canvas in a look.
 */
export class CoveredTexts {
  /** For each canvas by its node key: how many lines were given, and whether one of them told of texts partly under a shape. */
  private readonly given = new Map<string, { lines: number; partly: boolean }>();
  /** The canvases, by their node keys, given the line about texts that reach past the edge: once for a canvas in a look. */
  private readonly edged = new Set<string>();

  lines(canvases: readonly ViewNode[], design: ResolvedDesign | undefined, shapesOf: (node: ViewNode) => CanvasShape[]): string[] {
    const out: string[] = [];
    for (const node of canvases) {
      if (node.control !== CANVAS) continue;
      const before = this.given.get(node.key);
      const covers = !(before !== undefined && (before.lines >= 2 || before.partly));
      const edges = !this.edged.has(node.key);
      if (!covers && !edges) continue;
      const given = node.props['aspect'];
      const aspect = typeof given === 'number' && given >= 0.1 && given <= 10 ? given : 1;
      let shapes: CanvasShape[];
      try {
        shapes = shapesOf(node);
      } catch {
        // A scene this check cannot read gets no line: nothing is said that is not known.
        continue;
      }
      if (covers) out.push(...this.covered(node, shapes, aspect, design, before));
      if (edges) {
        try {
          const report = edgeTexts(shapes, aspect);
          if (report !== undefined) {
            out.push(edgeLine(node.accessibility.label, report));
            this.edged.add(node.key);
          }
        } catch {
          // As above.
        }
      }
    }
    return out;
  }

  /** The line about texts under later shapes of one canvas, when one is to be given now. */
  private covered(node: ViewNode, shapes: CanvasShape[], aspect: number, design: ResolvedDesign | undefined, before: { lines: number; partly: boolean } | undefined): string[] {
    try {
      const report = coveredTexts(shapes, aspect, design);
      if (report === undefined) return [];
      const partly = report.found.some((f) => !f.whole);
      if (before !== undefined && !partly) return [];
      this.given.set(node.key, { lines: (before?.lines ?? 0) + 1, partly });
      return [coveredLine(node.accessibility.label, aspect, report)];
    } catch {
      // A scene this check cannot read gets no line: nothing is said that is not known.
      return [];
    }
  }
}
