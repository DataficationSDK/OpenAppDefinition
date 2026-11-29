/**
 * One app and one way of reading it, shared by the tests of each reference
 * host that a canvas draws its colors in the page's mode: a small scene that
 * follows the page, the same scene kept light with `mode`, and a board heavy
 * enough that the canvas keeps a picture of it between drawings, with a
 * palette of pen colors and a button that adds a stroke.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The repository, found from this file alone, so that the tests of other packages can use it too.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const design = JSON.parse(readFileSync(join(repo, 'catalogs/core/default.oaddesign.json'), 'utf8')) as { tokens: { color: Record<string, string> }; modes: { dark: { color: Record<string, string> } } };

/** The color tokens the scenes name, and the default design's value of each in the light and the dark mode. */
export const NAMES = ['surface', 'text', 'accent', 'category1', 'danger'] as const;
export type Name = (typeof NAMES)[number];
export const LIGHT = Object.fromEntries(NAMES.map((n) => [n, design.tokens.color[n]!])) as Record<Name, string>;
export const DARK = Object.fromEntries(NAMES.map((n) => [n, design.modes.dark.color[n] ?? design.tokens.color[n]!])) as Record<Name, string>;
export const COLORS = { light: LIGHT, dark: DARK };

/** Three blocks on the scene's ground, each in the color it names, and where to read each: the middle of a block, and a point of the ground. */
const BLOCKS: Json[] = [
  { kind: 'rect', x: 0.05, y: 0.2, width: 0.2, height: 0.6, fill: 'text' },
  { kind: 'rect', x: 0.3, y: 0.2, width: 0.2, height: 0.6, fill: 'accent' },
  { kind: 'rect', x: 0.55, y: 0.2, width: 0.2, height: 0.6, fill: 'category1' },
];
export const SPOTS: Record<string, { x: number; y: number; name: Name }> = {
  ground: { x: 0.9, y: 0.5, name: 'surface' },
  text: { x: 0.15, y: 0.5, name: 'text' },
  accent: { x: 0.4, y: 0.5, name: 'accent' },
  category1: { x: 0.65, y: 0.5, name: 'category1' },
};

/** The board's strokes: straight lines across it, enough points together that the canvas keeps a picture of the scene. */
const STROKES = 40;
const strokeY = (n: number): number => Number((0.06 + n * 0.018).toFixed(3));
export const INK = Array.from({ length: STROKES }, (_, n) => ({
  id: `s${n}`,
  color: ['text', 'accent', 'danger'][n % 3]!,
  points: Array.from({ length: 40 }, (_, i) => ({ x: Number((0.05 + i * 0.0225).toFixed(4)), y: strokeY(n) })),
}));
/** Where the board is read: its ground, the first stroke (`text`) and the stroke the button adds (in the pen's color, `text` at first). */
export const BOARD_SPOTS: Record<string, { x: number; y: number; name: Name }> = {
  ground: { x: 0.5, y: 0.03, name: 'surface' },
  first: { x: 0.5, y: strokeY(0), name: 'text' },
  accent: { x: 0.5, y: strokeY(1), name: 'accent' },
  added: { x: 0.5, y: 0.94, name: 'text' },
};

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** The palette of pen colors among a canvas's tools. */
const palette: Json = {
  control: 'core:choice',
  bind: { value: 'state.color' },
  props: { label: 'Pen color', options: [ { value: 'text', label: 'Black', swatch: 'text' }, { value: 'accent', label: 'Teal', swatch: 'accent' }, { value: 'danger', label: 'Red', swatch: 'danger' } ] },
};
/** The colors of the palette's dots, in order. */
export const DOTS: Name[] = ['text', 'accent', 'danger'];

/** The app: one view with the three canvases. */
export function modeDefinition(): Record<string, Json> {
  return {
    oad: '0.2',
    id: 'com.example.canvas-modes',
    version: '1.0.0',
    meta: { name: 'Canvas modes', description: 'Scenes drawn in the page’s mode, and one kept light.', icon: 'edit' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    types: {
      Point: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'], additionalProperties: false },
      Stroke: { type: 'object', properties: { id: { type: 'string' }, color: { type: 'string' }, points: { type: 'array', items: { $ref: '#/types/Point' } } }, required: ['id', 'color', 'points'], additionalProperties: false },
    },
    state: {
      color: { type: 'string', initial: 'text', description: 'The pen color.' },
      ink: { type: 'Stroke[]', initial: INK as unknown as Json, description: 'The strokes on the board.' },
    },
    actions: {
      addStroke: {
        description: 'Draw one more stroke across the foot of the board in the pen color.',
        steps: [{ append: 'state.ink', value: { id: '=uuid()', color: '=state.color', points: [ { x: 0.1, y: 0.94 }, { x: 0.9, y: 0.94 } ] } }],
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Canvas modes',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:canvas', props: { label: 'Follows the page', aspect: 4, scene: BLOCKS } },
                { control: 'core:canvas', props: { label: 'Always light', aspect: 4, mode: 'light', scene: BLOCKS }, slots: { tools: palette } },
                {
                  control: 'core:canvas',
                  props: { label: 'Board', aspect: 2, scene: "=state.ink.map(s, {kind: 'path', id: s.id, points: s.points, stroke: s.color, strokeWidth: 0.006})" },
                  slots: { tools: palette, actions: { control: 'core:button', on: { press: { run: 'addStroke' } }, props: { label: 'Add a stroke' } } },
                },
              ],
            },
          },
        },
      },
    },
  };
}

/**
 * An expression that reads, in the document `doc` and every shadow root and
 * same-origin frame inside it, each canvas by its label: its colors at the
 * spots given, how many of its pixels are exactly the light ground, and the
 * colors its palette's dots show.
 */
export function readCanvases(doc = 'document'): string {
  return `(() => {
  const all = [];
  const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); if (c.tagName === 'IFRAME') { try { if (c.contentDocument) walk(c.contentDocument); } catch {} } } };
  walk(${doc});
  const out = {};
  for (const cv of all.filter((e) => e.tagName === 'CANVAS' && e.classList.contains('oad-c-canvas-board'))) {
    const g = cv.getContext('2d');
    const hex = (x, y) => { const d = g.getImageData(Math.min(cv.width - 1, Math.round(x * cv.width)), Math.min(cv.height - 1, Math.round(y * cv.height)), 1, 1).data; return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join(''); };
    const spots = cv.getAttribute('aria-label') === 'Board' ? ${JSON.stringify(BOARD_SPOTS)} : ${JSON.stringify(SPOTS)};
    const at = Object.fromEntries(Object.entries(spots).map(([k, s]) => [k, hex(s.x, s.y)]));
    const data = g.getImageData(0, 0, cv.width, cv.height).data;
    let lightGround = 0;
    const lg = ${JSON.stringify(LIGHT.surface)};
    const r = parseInt(lg.slice(1, 3), 16), gg = parseInt(lg.slice(3, 5), 16), b = parseInt(lg.slice(5, 7), 16);
    for (let i = 0; i < data.length; i += 4) if (data[i] === r && data[i + 1] === gg && data[i + 2] === b) lightGround++;
    const box = cv.closest('.oad-c-canvas');
    const dots = box ? [...box.querySelectorAll('.oad-c-dot')].map((d) => d.style.getPropertyValue('--oad-c-dot-color')) : [];
    out[cv.getAttribute('aria-label')] = { width: cv.width, height: cv.height, at, lightGround, pixels: data.length / 4, dots };
  }
  return out;
})()`;
}

export interface Read {
  width: number;
  height: number;
  at: Record<string, string>;
  lightGround: number;
  pixels: number;
  dots: string[];
}

/** What each canvas should show in a page of the mode given: the spots, and the dots. */
export function expected(page: 'light' | 'dark'): Record<string, { at: Record<string, string>; dots: string[] }> {
  const spots = (s: Record<string, { name: Name }>, mode: 'light' | 'dark') => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, COLORS[mode][v.name]]));
  return {
    'Follows the page': { at: spots(SPOTS, page), dots: [] },
    'Always light': { at: spots(SPOTS, 'light'), dots: DOTS.map((n) => LIGHT[n]) },
    Board: { at: spots(BOARD_SPOTS, page), dots: DOTS.map((n) => COLORS[page][n]) },
  };
}

/** The parts of a reading the tests compare with `expected`. */
export function compared(read: Record<string, Read>, withAdded = false): Record<string, { at: Record<string, string>; dots: string[] }> {
  return Object.fromEntries(
    ['Follows the page', 'Always light', 'Board'].map((k) => {
      const r = read[k];
      const at = { ...(r?.at ?? {}) };
      if (k === 'Board' && !withAdded) delete at['added'];
      return [k, { at, dots: r?.dots ?? [] }];
    }),
  );
}

/** `expected`, without the stroke the button adds when it has not been added. */
export function expectedNow(page: 'light' | 'dark', withAdded = false): Record<string, { at: Record<string, string>; dots: string[] }> {
  const e = expected(page);
  if (!withAdded) delete e['Board']!.at['added'];
  return e;
}
