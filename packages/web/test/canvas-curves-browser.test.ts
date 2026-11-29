/**
 * The shapes and fields that draw curves, drawn in headless Chrome by the
 * real painter, once filling pixels on the processor and once where it may
 * use the graphics card. Each figure is compared, byte for byte, with the
 * same figure drawn here directly on a plain canvas of the same size with
 * the 2D context's own calls: rounded corners (against the context's own
 * `roundRect`, the one comparison that allows a margin, for the
 * antialiasing of a corner built another way), an ellipse, an arc and its
 * wedge, curves in a path, dashes with each end, the corners of a line and
 * the weight of a text. A pointer on the drawing reports the shape under it.
 * A heavy scene of the new shapes keeps its picture between drawings and
 * gives exactly the pixels of the scene drawn whole, and a change to one of
 * the new fields of a shape it holds lets the picture go. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import type { Json, ViewNode } from '@openappdefinition/view';
import { pkg } from './helpers.ts';
import { Browser, CHROME, SKIP, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { node } from './paint-helpers.ts';

/**
 * The page: draws the tree it is given with the real painter, records the
 * pointer events the canvas sends and each drawing of a canvas, and draws a
 * figure directly on a canvas of its own to compare with a canvas of the tree.
 */
const ENTRY = `
import { createHostRoot, mount } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
let tree = null;
const listeners = new Set();
window.__events = [];
const session = {
  current: () => tree,
  subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  event: async (key, name, payload) => { window.__events.push(payload); return { ok: true }; }, input: async () => ({ ok: true }), back: async () => ({ ok: true }), setMode: async () => ({ ok: true }),
  chooseSection: async () => ({ ok: true }), answer: async () => ({ ok: true }), setShown: async () => ({ ok: true }), dispose: async () => {},
};
const root = createHostRoot(document.getElementById('stage'), { mode: 'light' });
let mounted;
const freeze = (v) => { if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) freeze(x); } return v; };
window.__show = (surface) => { tree = freeze(surface); if (mounted === undefined) mounted = mount(session, root, { onRenderError: (e) => console.error(e.message) }); else for (const l of [...listeners]) l(tree); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 30)))); };
const board = (key) => [...root.app.querySelectorAll('[data-oad-key]')].find((e) => e.getAttribute('data-oad-key') === key).querySelector('canvas');
window.__board = (key) => { const r = board(key).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
const drawLog = new WeakMap();
const P = CanvasRenderingContext2D.prototype;
const fillRect = P.fillRect, drawImage = P.drawImage;
const begin = (c, kind) => { const l = drawLog.get(c) ?? []; l.push(kind); drawLog.set(c, l); };
P.fillRect = function (...a) { if (this.canvas.isConnected && a[0] === 0 && a[1] === 0 && a[2] === this.canvas.width && a[3] === this.canvas.height) begin(this.canvas, 'whole'); return fillRect.apply(this, a); };
P.drawImage = function (...a) { if (this.canvas.isConnected && a.length === 3 && a[0] instanceof HTMLCanvasElement && this.globalCompositeOperation === 'copy') begin(this.canvas, 'kept'); return drawImage.apply(this, a); };
window.__drawings = (key) => drawLog.get(board(key)) ?? [];
const pixels = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
const compare = (a, b) => {
  let bytes = 0, pixelsOff = 0, most = 0, inked = 0;
  for (let i = 0; i < a.length; i += 4) {
    let off = false;
    for (let j = 0; j < 4; j++) { const d = Math.abs(a[i + j] - b[i + j]); if (d > 0) { bytes++; off = true; } if (d > most) most = d; }
    if (off) pixelsOff++;
    if (a[i] !== a[0] || a[i + 1] !== a[1] || a[i + 2] !== a[2]) inked++;
  }
  return { bytes, pixels: pixelsOff, most, inked };
};
// The canvas of the tree with this key, compared with a canvas of the same size on which the code given draws the figure directly.
window.__direct = (key, code) => {
  const b = board(key);
  const c = document.createElement('canvas');
  c.width = b.width;
  c.height = b.height;
  // Beside the board, so that it draws text with the same settings the page gives a canvas there.
  b.parentElement.append(c);
  new Function('g', 'W', 'H', code)(c.getContext('2d'), c.width, c.height);
  const r = { width: b.width, height: b.height, ...compare(pixels(b), pixels(c)) };
  c.remove();
  return r;
};
window.__compare = (a, b) => { const ca = board(a), cb = board(b); return ca.width !== cb.width || ca.height !== cb.height ? { bytes: -1 } : compare(pixels(ca), pixels(cb)); };
// How many pixels of a part of a canvas are not its ground.
window.__ink = (key, x, y, w, h) => { const d = board(key).getContext('2d').getImageData(x, y, w, h).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++; return n; };
`;

const COLORS = { surface: '#ffffff', text: '#16181d', accent: '#0f6e6e', danger: '#9c2f14', rose: '#c2185b' };

let dir = '';
let served: Served | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-canvas-curves-'));
  writeFileSync(join(dir, 'entry.js'), ENTRY);
  await build({ entryPoints: [join(dir, 'entry.js')], bundle: true, format: 'esm', platform: 'browser', outfile: join(dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
  served = await serve(dir, '/', { '/page/': { body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0}</style></head><body><div id="stage"></div><script type="module" src="/page.js"></script></body></html>' } });
});

after(async () => {
  await served?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Page {
  browser: Browser;
  show: (nodes: ViewNode[]) => Promise<void>;
  value: <T>(e: string) => Promise<T>;
}

async function page(gpu: boolean): Promise<Page> {
  const browser = await Browser.start(CHROME!, 1280, 900, { gpu });
  await browser.send('Page.navigate', { url: `${served!.origin}/page/` });
  for (let i = 0; i < 200 && (await browser.value('typeof window.__show === "function"').catch(() => false)) !== true; i++) await new Promise((r) => setTimeout(r, 50));
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
  const value = async <T>(e: string): Promise<T> => (await browser.value(e)) as T;
  const show = async (nodes: ViewNode[]): Promise<void> => {
    const root = node('stack', {}, { key: '/root', children: nodes });
    const surface = { revision: Date.now(), ended: false, end: null, sections: null, navigation: null, views: [{ visit: 1, position: 0, view: 'home', title: 'Home', root, modal: null }], depth: 1, canGoBack: false, shown: 1, questions: [], design: { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: COLORS, space: {}, type: {}, radius: {}, motion: {} } }, diagnostics: [] };
    await value(`window.__show(${JSON.stringify(surface)})`);
  };
  return { browser, show, value };
}

const ASPECT = 1.6;
const pad = (key: string, scene: Json[], extra: Partial<ViewNode> = {}): ViewNode => node('canvas', { label: 'Board', aspect: ASPECT, scene }, { key, ...extra });

/** What each figure draws directly: the ground, then each shape between save and restore, as a plain canvas draws it. W and H are the canvas's size. */
const GROUND = `g.fillStyle = '${COLORS.surface}'; g.fillRect(0, 0, W, H);`;
const C = COLORS;

/** A dash pattern as the catalog says: a dash three widths long and a gap of two, a dot one width and a gap of one, a round or square end reaching half a width past each end of a dash. */
const DASH = `const dash = (kind, cap, w) => { const ends = cap === 'butt' ? 0 : w; const [on, off] = kind === 'dashed' ? [3 * w, 2 * w] : [w, w]; return [Math.max(0, on - ends), off + ends]; };`;

interface Figure {
  what: string;
  scene: Json[];
  code: string;
  /** For a figure drawn another way here: at most this many pixels differ, and by at most `most` in any channel. */
  margin?: { pixels: number; most: number };
}

const FIGURES: Figure[] = [
  {
    what: 'rounded corners at three radii, one turned, filled and outlined',
    scene: [
      { kind: 'rect', x: 0.05, y: 0.1, width: 0.25, height: 0.5, radius: 0.012, fill: 'accent', stroke: 'text', strokeWidth: 0.006 },
      { kind: 'rect', x: 0.36, y: 0.1, width: 0.25, height: 0.5, radius: 0.05, fill: 'rose' },
      { kind: 'rect', x: 0.67, y: 0.1, width: 0.28, height: 0.3, radius: 1, stroke: 'danger', strokeWidth: 0.01 },
      { kind: 'rect', x: 0.4, y: 0.7, width: 0.3, height: 0.2, radius: 0.03, fill: 'accent', rotation: 15 },
    ],
    code: `${GROUND}
      const rr = (x, y, w, h, r, fill, stroke, lw, rot) => { g.save(); x *= W; y *= H; w *= W; h *= H; if (rot) { g.translate(x + w / 2, y + h / 2); g.rotate(rot * Math.PI / 180); g.translate(-x - w / 2, -y - h / 2); } g.beginPath(); g.roundRect(x, y, w, h, Math.min(r * W, w / 2, h / 2)); if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw * W; g.stroke(); } g.restore(); };
      rr(0.05, 0.1, 0.25, 0.5, 0.012, '${C.accent}', '${C.text}', 0.006);
      rr(0.36, 0.1, 0.25, 0.5, 0.05, '${C.rose}');
      rr(0.67, 0.1, 0.28, 0.3, 1, null, '${C.danger}', 0.01);
      rr(0.4, 0.7, 0.3, 0.2, 0.03, '${C.accent}', null, 0, 15);`,
    margin: { pixels: 400, most: 48 },
  },
  {
    what: 'ellipses, stretched both ways, turned, filled and outlined',
    scene: [
      { kind: 'ellipse', x: 0.22, y: 0.35, radiusX: 0.18, radiusY: 0.07, fill: 'accent' },
      { kind: 'ellipse', x: 0.55, y: 0.45, radiusX: 0.06, radiusY: 0.16, fill: 'rose', stroke: 'text', strokeWidth: 0.008 },
      { kind: 'ellipse', x: 0.8, y: 0.5, radiusX: 0.14, radiusY: 0.05, rotation: 35, stroke: 'danger', strokeWidth: 0.012 },
    ],
    code: `${GROUND}
      const el = (x, y, rx, ry, rot, fill, stroke, lw) => { g.save(); g.beginPath(); g.ellipse(x * W, y * H, rx * W, ry * W, rot * Math.PI / 180, 0, Math.PI * 2); if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw * W; g.stroke(); } g.restore(); };
      el(0.22, 0.35, 0.18, 0.07, 0, '${C.accent}');
      el(0.55, 0.45, 0.06, 0.16, 0, '${C.rose}', '${C.text}', 0.008);
      el(0.8, 0.5, 0.14, 0.05, 35, null, '${C.danger}', 0.012);`,
  },
  {
    what: 'arcs and wedges: a gauge, a ring of progress past a whole turn, a pie',
    scene: [
      { kind: 'arc', x: 0.2, y: 0.5, radius: 0.13, from: 135, to: 405, stroke: 'danger', strokeWidth: 0.03 },
      { kind: 'arc', x: 0.2, y: 0.5, radius: 0.13, from: 135, to: 320, stroke: 'accent', strokeWidth: 0.03 },
      { kind: 'arc', x: 0.5, y: 0.5, radius: 0.12, from: -90, to: 400, stroke: 'rose', strokeWidth: 0.02, cap: 'flat' },
      { kind: 'arc', x: 0.5, y: 0.5, radius: 0.08, from: 30, to: -60, stroke: 'text' },
      { kind: 'arc', x: 0.8, y: 0.5, radius: 0.14, from: -90, to: 30, fill: 'accent' },
      { kind: 'arc', x: 0.8, y: 0.5, radius: 0.14, from: 30, to: 270, fill: 'rose', stroke: 'surface', strokeWidth: 0.006 },
    ],
    code: `${GROUND}
      const ar = (x, y, r, a, b, stroke, lw, cap) => { g.save(); g.beginPath(); g.arc(x * W, y * H, r * W, a * Math.PI / 180, b * Math.PI / 180); g.strokeStyle = stroke; g.lineWidth = lw * W; g.lineCap = cap; g.stroke(); g.restore(); };
      const wedge = (x, y, r, a, b, fill, stroke, lw) => { g.save(); const path = () => { g.beginPath(); g.moveTo(x * W, y * H); g.arc(x * W, y * H, r * W, a * Math.PI / 180, b * Math.PI / 180); g.closePath(); }; path(); g.fillStyle = fill; g.fill(); if (stroke) { path(); g.strokeStyle = stroke; g.lineWidth = lw * W; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke(); } g.restore(); };
      ar(0.2, 0.5, 0.13, 135, 405, '${C.danger}', 0.03, 'round');
      ar(0.2, 0.5, 0.13, 135, 320, '${C.accent}', 0.03, 'round');
      ar(0.5, 0.5, 0.12, -90, 270, '${C.rose}', 0.02, 'butt');
      wedge(0.8, 0.5, 0.14, -90, 30, '${C.accent}');
      wedge(0.8, 0.5, 0.14, 30, 270, '${C.rose}', '${C.surface}', 0.006);`,
  },
  {
    what: 'paths with quadratic and cubic curves, open, closed and filled, the closing segment bent by the first point',
    scene: [
      { kind: 'path', points: [{ x: 0.05, y: 0.8 }, { x: 0.3, y: 0.8, cx: 0.175, cy: 0.1 }, { x: 0.4, y: 0.5 }], stroke: 'accent', strokeWidth: 0.01 },
      { kind: 'path', points: [{ x: 0.45, y: 0.5 }, { x: 0.7, y: 0.5, c1x: 0.5, c1y: 0.05, c2x: 0.65, c2y: 0.95 }], stroke: 'danger', strokeWidth: 0.008 },
      { kind: 'path', closed: true, points: [{ x: 0.75, y: 0.5, c1x: 0.75, c1y: 0.95, c2x: 0.95, c2y: 0.95 }, { x: 0.95, y: 0.5, cx: 0.85, cy: 0.1 }], fill: 'rose', stroke: 'text', strokeWidth: 0.006 },
      { kind: 'path', points: [{ x: 0.1, y: 0.15 }, { x: 0.25, y: 0.15, cx: 0.175, cy: 0.35 }], fill: 'accent' },
    ],
    code: `${GROUND}
      g.save(); g.beginPath(); g.moveTo(0.05 * W, 0.8 * H); g.quadraticCurveTo(0.175 * W, 0.1 * H, 0.3 * W, 0.8 * H); g.lineTo(0.4 * W, 0.5 * H); g.strokeStyle = '${C.accent}'; g.lineWidth = 0.01 * W; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke(); g.restore();
      g.save(); g.beginPath(); g.moveTo(0.45 * W, 0.5 * H); g.bezierCurveTo(0.5 * W, 0.05 * H, 0.65 * W, 0.95 * H, 0.7 * W, 0.5 * H); g.strokeStyle = '${C.danger}'; g.lineWidth = 0.008 * W; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke(); g.restore();
      g.save(); const drop = () => { g.beginPath(); g.moveTo(0.75 * W, 0.5 * H); g.quadraticCurveTo(0.85 * W, 0.1 * H, 0.95 * W, 0.5 * H); g.bezierCurveTo(0.75 * W, 0.95 * H, 0.95 * W, 0.95 * H, 0.75 * W, 0.5 * H); g.closePath(); };
      drop(); g.fillStyle = '${C.rose}'; g.fill(); drop(); g.strokeStyle = '${C.text}'; g.lineWidth = 0.006 * W; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke(); g.restore();
      g.save(); g.beginPath(); g.moveTo(0.1 * W, 0.15 * H); g.quadraticCurveTo(0.175 * W, 0.35 * H, 0.25 * W, 0.15 * H); g.closePath(); g.fillStyle = '${C.accent}'; g.fill(); g.restore();`,
  },
  {
    what: 'the three dashes with the three ends, on lines, a circle, an ellipse and a rectangle',
    scene: [
      ...(['solid', 'dashed', 'dotted'] as const).flatMap((dash, i) =>
        (['round', 'flat', 'square'] as const).map((cap, j) => ({ kind: 'line', x: 0.05 + j * 0.2, y: 0.12 + i * 0.16, x2: 0.2 + j * 0.2, y2: 0.12 + i * 0.16, stroke: 'text', strokeWidth: 0.012, dash, cap }) as Json),
      ),
      { kind: 'circle', x: 0.8, y: 0.2, r: 0.08, stroke: 'accent', strokeWidth: 0.008, dash: 'dashed' },
      { kind: 'ellipse', x: 0.8, y: 0.55, radiusX: 0.12, radiusY: 0.06, stroke: 'rose', strokeWidth: 0.008, dash: 'dotted', cap: 'round' },
      { kind: 'rect', x: 0.06, y: 0.62, width: 0.5, height: 0.3, radius: 0.02, stroke: 'danger', strokeWidth: 0.006, dash: 'dashed' },
      { kind: 'arc', x: 0.85, y: 0.85, radius: 0.08, from: 180, to: 360, stroke: 'accent', strokeWidth: 0.01, dash: 'dotted' },
    ],
    code: `${GROUND} ${DASH}
      const pen = (lw, cap, kind, join) => { g.lineWidth = lw * W; g.lineCap = cap; g.lineJoin = join; if (kind !== 'solid') g.setLineDash(dash(kind, cap, g.lineWidth)); };
      ['solid', 'dashed', 'dotted'].forEach((kind, i) => ['round', 'butt', 'square'].forEach((cap, j) => { g.save(); g.beginPath(); g.moveTo((0.05 + j * 0.2) * W, (0.12 + i * 0.16) * H); g.lineTo((0.2 + j * 0.2) * W, (0.12 + i * 0.16) * H); g.strokeStyle = '${C.text}'; pen(0.012, cap, kind, 'miter'); g.stroke(); g.restore(); }));
      g.save(); g.beginPath(); g.arc(0.8 * W, 0.2 * H, 0.08 * W, 0, Math.PI * 2); g.strokeStyle = '${C.accent}'; pen(0.008, 'butt', 'dashed', 'miter'); g.stroke(); g.restore();
      g.save(); g.beginPath(); g.ellipse(0.8 * W, 0.55 * H, 0.12 * W, 0.06 * W, 0, 0, Math.PI * 2); g.strokeStyle = '${C.rose}'; pen(0.008, 'round', 'dotted', 'miter'); g.stroke(); g.restore();
      g.save(); g.beginPath(); { const x = 0.06 * W, y = 0.62 * H, w = 0.5 * W, h = 0.3 * H, r = 0.02 * W, q = Math.PI / 2; g.moveTo(x + r, y); g.arc(x + w - r, y + r, r, -q, 0); g.arc(x + w - r, y + h - r, r, 0, q); g.arc(x + r, y + h - r, r, q, 2 * q); g.arc(x + r, y + r, r, 2 * q, 3 * q); g.closePath(); } g.strokeStyle = '${C.danger}'; pen(0.006, 'butt', 'dashed', 'miter'); g.stroke(); g.restore();
      g.save(); g.beginPath(); g.arc(0.85 * W, 0.85 * H, 0.08 * W, Math.PI, Math.PI * 2); g.strokeStyle = '${C.accent}'; pen(0.01, 'round', 'dotted', 'round'); g.stroke(); g.restore();`,
  },
  {
    what: 'the three corners of a line, on a path and a rectangle',
    scene: [
      ...(['round', 'sharp', 'bevel'] as const).map((join, i) => ({ kind: 'path', points: [{ x: 0.06 + i * 0.32, y: 0.7 }, { x: 0.14 + i * 0.32, y: 0.2 }, { x: 0.22 + i * 0.32, y: 0.7 }], stroke: 'accent', strokeWidth: 0.03, join, cap: 'flat' }) as Json),
      { kind: 'rect', x: 0.1, y: 0.82, width: 0.8, height: 0.1, stroke: 'text', strokeWidth: 0.02, join: 'round' },
    ],
    code: `${GROUND}
      ['round', 'miter', 'bevel'].forEach((join, i) => { g.save(); g.beginPath(); g.moveTo((0.06 + i * 0.32) * W, 0.7 * H); g.lineTo((0.14 + i * 0.32) * W, 0.2 * H); g.lineTo((0.22 + i * 0.32) * W, 0.7 * H); g.strokeStyle = '${C.accent}'; g.lineWidth = 0.03 * W; g.lineCap = 'butt'; g.lineJoin = join; g.stroke(); g.restore(); });
      g.save(); g.strokeStyle = '${C.text}'; g.lineWidth = 0.02 * W; g.lineJoin = 'round'; g.strokeRect(0.1 * W, 0.82 * H, 0.8 * W, 0.1 * H); g.restore();`,
  },
  {
    what: 'text in the weight of body text and of emphasis',
    scene: [
      { kind: 'text', x: 0.05, y: 0.3, text: 'Body weight 123', size: 0.06, align: 'start' },
      { kind: 'text', x: 0.05, y: 0.7, text: 'Body weight 123', size: 0.06, align: 'start', weight: 'emphasis' },
    ],
    code: `${GROUND}
      const t = (y, weight) => { g.save(); g.font = (weight ? weight + ' ' : '') + Math.round(0.06 * W) + 'px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = '${C.text}'; g.fillText('Body weight 123', 0.05 * W, y * H); g.restore(); };
      t(0.3); t(0.7, 600);`,
  },
];

for (const gpu of [false, true]) {
  const where = gpu ? 'where Chrome may fill pixels on the graphics card' : 'with pixels filled on the processor';

  test(`each new shape and field is drawn as the same figure drawn directly on a plain canvas, ${where}`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu);
    try {
      for (const [i, f] of FIGURES.entries()) {
        await p.show([pad(`/figure-${i}`, f.scene)]);
        const r = await p.value<{ width: number; height: number; bytes: number; pixels: number; most: number; inked: number }>(`window.__direct(${JSON.stringify(`/figure-${i}`)}, ${JSON.stringify(f.code)})`);
        assert.ok(r.width > 600 && Math.abs(r.width / r.height - ASPECT) < 0.01, `${f.what}: drawn at ${r.width} by ${r.height}`);
        assert.ok(r.inked > 3000, `${f.what}: there is ink to compare (${r.inked} pixels)`);
        if (f.margin === undefined) assert.equal(r.bytes, 0, `${f.what}: the same pixels (${r.pixels} pixels differ, by up to ${r.most})`);
        else assert.ok(r.pixels <= f.margin.pixels && r.most <= f.margin.most, `${f.what}: ${r.pixels} pixels differ, by up to ${r.most}, beyond the margin for antialiasing`);
      }
      // Emphasis is drawn heavier than body text: more of its letters are ink.
      const W = (await p.value<{ width: number }>(`window.__board('/figure-6')`)).width;
      const body = await p.value<number>(`window.__ink('/figure-6', 0, ${Math.round((0.3 * W) / ASPECT - 30)}, ${Math.round(W)}, 60)`);
      const strong = await p.value<number>(`window.__ink('/figure-6', 0, ${Math.round((0.7 * W) / ASPECT - 30)}, ${Math.round(W)}, 60)`);
      assert.ok(strong > body * 1.2, `emphasis has more ink than body text (${strong} and ${body} pixels)`);
    } finally {
      await p.browser.stop();
    }
  });
}

test('a pointer on the drawing reports the new shapes where they are drawn: a rounded corner and just outside it, an arc\'s line, a wedge, an ellipse and a curve', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false);
  try {
    const scene: Json[] = [
      { kind: 'rect', id: 'tile', x: 0.05, y: 0.1, width: 0.3, height: 0.5, radius: 0.06, fill: 'accent' },
      { kind: 'ellipse', id: 'egg', x: 0.55, y: 0.3, radiusX: 0.1, radiusY: 0.05, fill: 'rose' },
      { kind: 'arc', id: 'gauge', x: 0.8, y: 0.35, radius: 0.12, from: 180, to: 360, stroke: 'text', strokeWidth: 0.01 },
      { kind: 'arc', id: 'slice', x: 0.8, y: 0.35, radius: 0.08, from: 0, to: 90, fill: 'danger' },
      { kind: 'path', id: 'curve', points: [{ x: 0.4, y: 0.9 }, { x: 0.9, y: 0.9, cx: 0.65, cy: 0.5 }], stroke: 'accent', strokeWidth: 0.01 },
    ];
    await p.show([pad('/touch', scene, { events: ['pointer'], handled: ['pointer'] })]);
    const box = await p.value<{ left: number; top: number; width: number; height: number }>(`window.__board('/touch')`);
    const press = async (x: number, y: number): Promise<unknown> => {
      const at = { x: box.left + x * box.width, y: box.top + y * box.height };
      await p.browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 });
      await p.browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 60));
      const events = await p.value<{ phase: string; target: string | null }[]>('window.__events');
      return events.filter((e) => e.phase === 'down').at(-1)?.target;
    };
    // The tile's corner is rounded with a radius of 0.06 of the width: 0.06 * ASPECT of the height.
    assert.equal(await press(0.05 + 0.012, 0.1 + 0.012 * ASPECT), null, 'just outside the rounded corner');
    assert.equal(await press(0.05 + 0.025, 0.1 + 0.025 * ASPECT), 'tile', 'inside the rounded corner');
    assert.equal(await press(0.55, 0.3), 'egg');
    assert.equal(await press(0.64, 0.3), 'egg', 'near the end of its long axis');
    assert.equal(await press(0.55, 0.3 + 0.07 * ASPECT), null, 'beyond its short axis');
    assert.equal(await press(0.8, 0.35 - 0.12 * ASPECT), 'gauge', 'the top of the arc');
    assert.equal(await press(0.8, 0.35 + 0.12 * ASPECT), null, 'the bottom, beyond its angles');
    assert.equal(await press(0.83, 0.35 + 0.03 * ASPECT), 'slice', 'inside the wedge');
    assert.equal(await press(0.65, 0.7), 'curve', 'the top of the curve');
    assert.equal(await press(0.65, 0.9), null, 'the straight line between its points');
  } finally {
    await p.browser.stop();
  }
});

/** A heavy scene of the new shapes, and a stroke being drawn over it with `n` curved points. */
function heavyScene(n: number): Json[] {
  const shapes: Json[] = [];
  for (let i = 0; i < 400; i++) {
    const x = (i % 20) / 20 + 0.025;
    const y = Math.floor(i / 20) / 20 + 0.025;
    const k = i % 4;
    if (k === 0) shapes.push({ kind: 'rect', x: x - 0.02, y: y - 0.02, width: 0.04, height: 0.04, radius: 0.01, fill: 'accent', stroke: 'text', strokeWidth: 0.002, dash: 'dotted' });
    else if (k === 1) shapes.push({ kind: 'ellipse', x, y, radiusX: 0.02, radiusY: 0.01, rotation: i, fill: 'rose' });
    else if (k === 2) shapes.push({ kind: 'arc', x, y, radius: 0.015, from: i, to: i + 200, stroke: 'danger', strokeWidth: 0.004, dash: 'dashed', cap: 'flat' });
    else shapes.push({ kind: 'arc', x, y, radius: 0.015, from: 0, to: 120, fill: 'accent' });
  }
  // A wave across the canvas of 300 cubic curves, each a point.
  const curve = (seed: number): Json => ({ kind: 'path', points: Array.from({ length: 300 }, (_, j) => ({ x: j / 300, y: 0.2 * seed, c1x: (j - 0.7) / 300, c1y: 0.2 * seed - 0.04, c2x: (j - 0.3) / 300, c2y: 0.2 * seed + 0.04 })), stroke: 'text', strokeWidth: 0.003, join: 'bevel' });
  shapes.push(curve(1), curve(2), curve(3), curve(4));
  shapes.push({ kind: 'path', id: 'now', points: Array.from({ length: n }, (_, j) => ({ x: 0.1 + j * 0.02, y: 0.5, cx: 0.11 + j * 0.02, cy: 0.4 })), stroke: 'danger', strokeWidth: 0.008 });
  return shapes;
}

for (const gpu of [false, true]) {
  const where = gpu ? 'where Chrome may fill pixels on the graphics card' : 'with pixels filled on the processor';
  test(`a heavy scene of the new shapes keeps its picture while a curve is drawn over it and gives the pixels of the scene drawn whole, and a change to a new field lets the picture go, ${where}`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu);
    try {
      // Each canvas is compared once, on a canvas of its own drawn whole: a canvas whose pixels are read again and again may be moved off the graphics card.
      let n = 0;
      const same = async (key: string, scene: Json[], what: string): Promise<void> => {
        const fresh = `/fresh-${n++}`;
        await p.show([pad(key, scene), pad(fresh, scene)]);
        const r = await p.value<{ bytes: number; inked: number }>(`window.__compare(${JSON.stringify(key)}, ${JSON.stringify(fresh)})`);
        assert.ok(r.inked > 20000, `${what}: there is ink (${r.inked} pixels)`);
        assert.equal(r.bytes, 0, `${what}: the same pixels as the scene drawn whole`);
      };
      const key = '/heavy';
      for (let m = 1; m <= 6; m++) await p.show([pad(key, heavyScene(m))]);
      const drawn = await p.value<string[]>(`window.__drawings(${JSON.stringify(key)})`);
      if (!gpu) assert.deepEqual(drawn.slice(-4), ['kept', 'kept', 'kept', 'kept'], 'the picture is copied back at each move');
      await same(key, heavyScene(6), 'after the moves');
      // A control point, a dash, an end, a corner radius and an angle of shapes the picture holds are changed in turn: each is drawn whole and right.
      const changes: [string, (s: Record<string, Json>[]) => void][] = [
        ['a control point of a kept curve', (s) => ((s[401]!['points'] as Record<string, Json>[])[10]!['c1y'] = 0.9)],
        ['the dash of a kept rectangle', (s) => (s[0]!['dash'] = 'dashed')],
        ['the end of a kept arc', (s) => (s[2]!['cap'] = 'round')],
        ['the corner radius of a kept rectangle', (s) => (s[4]!['radius'] = 0.02)],
        ['the angle of a kept wedge', (s) => (s[3]!['to'] = 300)],
      ];
      for (const [what, change] of changes) {
        const changed = `/changed-${n}`;
        await p.show([pad(changed, heavyScene(5))]);
        await p.show([pad(changed, heavyScene(6))]);
        if (!gpu) assert.equal((await p.value<string[]>(`window.__drawings(${JSON.stringify(changed)})`)).at(-1), 'kept', `${what}: the picture was in use before`);
        const count = (await p.value<string[]>(`window.__drawings(${JSON.stringify(changed)})`)).length;
        const after = heavyScene(6) as Record<string, Json>[];
        change(after);
        await p.show([pad(changed, after)]);
        const since = (await p.value<string[]>(`window.__drawings(${JSON.stringify(changed)})`)).slice(count);
        assert.equal(since[0], 'whole', `${what}: drawn whole`);
        await same(changed, after, what);
      }
    } finally {
      await p.browser.stop();
    }
  });
}
