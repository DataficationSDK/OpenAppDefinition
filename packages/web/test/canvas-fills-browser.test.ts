/**
 * Gradients and shadows on a canvas, drawn in headless Chrome by the real
 * painter, once filling pixels on the processor and once where it may use
 * the graphics card. Each gradient form is compared, byte for byte, with the
 * same figure drawn here directly with the 2D context's own gradients, across
 * the shape's own box as the contract says: a rectangle along an angle with a
 * placed stop and one fading, a circle from its middle, a turned ellipse, a
 * wedge across its whole circle and a text. A shadow is compared with the
 * context's own shadow at the design's level, in its ink, cast by the fill
 * alone; the design's levels are used, and in a dark mode the shadow is black
 * and stronger. A group casts one shadow for all it holds, no darker where
 * its shapes overlap, and its shapes are drawn exactly as without it. A
 * shadow never changes what the pointer finds. A heavy scene with shadows
 * keeps its picture and gives exactly the pixels of the scene drawn whole,
 * and a change of a stop lets the picture go. Runs only when OAD_CHROME holds
 * the path of a Chrome binary.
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
const root = createHostRoot(document.getElementById('stage'), { mode: new URLSearchParams(location.search).get('mode') ?? 'light' });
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
window.__direct = (key, code) => {
  const b = board(key);
  const c = document.createElement('canvas');
  c.width = b.width;
  c.height = b.height;
  b.parentElement.append(c);
  new Function('g', 'W', 'H', code)(c.getContext('2d'), c.width, c.height);
  const r = { width: b.width, height: b.height, ...compare(pixels(b), pixels(c)) };
  c.remove();
  return r;
};
window.__compare = (a, b) => { const ca = board(a), cb = board(b); return ca.width !== cb.width || ca.height !== cb.height ? { bytes: -1 } : compare(pixels(ca), pixels(cb)); };
// The red, green and blue of a pixel at fractions of a canvas.
window.__rgb = (key, x, y) => { const c = board(key); return [...c.getContext('2d').getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data].slice(0, 3); };
`;

const COLORS = { surface: '#ffffff', text: '#16181d', accent: '#0f6e6e', danger: '#9c2f14', rose: '#c2185b' };
const DARK = { surface: '#1b1e24', text: '#e9ebef', accent: '#4db6ae', danger: '#f08e74', rose: '#e0709b' };
const C = COLORS;
/** The design's levels of shadow: medium is softer here than in the default design, so a test can tell the design's value is used. */
const SHADOW = { low: { offset: 1, blur: 3, opacity: 0.2 }, medium: { offset: 4, blur: 10, opacity: 0.25 }, high: { offset: 8, blur: 18, opacity: 0.2 } };
const SHADOW_DARK = { low: { offset: 1, blur: 3, opacity: 0.5 }, medium: { offset: 4, blur: 10, opacity: 0.6 }, high: { offset: 8, blur: 18, opacity: 0.55 } };

let dir = '';
let served: Served | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-canvas-fills-'));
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
  press: (key: string, x: number, y: number) => Promise<string | null | undefined>;
}

async function page(gpu: boolean, mode: 'light' | 'dark' = 'light'): Promise<Page> {
  const browser = await Browser.start(CHROME!, 1280, 900, { gpu });
  await browser.send('Page.navigate', { url: `${served!.origin}/page/?mode=${mode}` });
  for (let i = 0; i < 200 && (await browser.value('typeof window.__show === "function"').catch(() => false)) !== true; i++) await new Promise((r) => setTimeout(r, 50));
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
  const value = async <T>(e: string): Promise<T> => (await browser.value(e)) as T;
  const show = async (nodes: ViewNode[]): Promise<void> => {
    const root = node('stack', {}, { key: '/root', children: nodes });
    const design = { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: COLORS, space: {}, type: {}, radius: {}, motion: {}, shadow: SHADOW }, modes: { dark: { color: DARK, space: {}, type: {}, radius: {}, motion: {}, shadow: SHADOW_DARK } } };
    const surface = { revision: Date.now(), ended: false, end: null, sections: null, navigation: null, views: [{ visit: 1, position: 0, view: 'home', title: 'Home', root, modal: null }], depth: 1, canGoBack: false, shown: 1, questions: [], design, diagnostics: [] };
    await value(`window.__show(${JSON.stringify(surface)})`);
  };
  const press = async (key: string, x: number, y: number): Promise<string | null | undefined> => {
    const box = await value<{ left: number; top: number; width: number; height: number }>(`window.__board(${JSON.stringify(key)})`);
    const at = { x: box.left + x * box.width, y: box.top + y * box.height };
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 });
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 60));
    const events = await value<{ phase: string; target: string | null }[]>('window.__events');
    return events.filter((e) => e.phase === 'down').at(-1)?.target;
  };
  return { browser, show, value, press };
}

const ASPECT = 1.6;
const pad = (key: string, scene: Json[], extra: Partial<ViewNode> = {}): ViewNode => node('canvas', { label: 'Board', aspect: ASPECT, scene }, { key, ...extra });

/** The ground, then each figure between save and restore, as a plain canvas draws it. W and H are the canvas's size. */
const GROUND = `g.fillStyle = '${C.surface}'; g.fillRect(0, 0, W, H);`;
/**
 * How a gradient is made directly: `linear(x, y, w, h, angle, turn)` across
 * the box from corner to corner along the angle, turned by `turn` where the
 * context is not; `radial(x, y, w, h)` from the middle to the farthest edge.
 */
const MAKE = `
  const linear = (x, y, w, h, angle, turn = 0) => {
    const a = angle * Math.PI / 180, t = (angle + turn) * Math.PI / 180;
    const half = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2;
    const cx = x + w / 2, cy = y + h / 2;
    return g.createLinearGradient(cx - Math.cos(t) * half, cy - Math.sin(t) * half, cx + Math.cos(t) * half, cy + Math.sin(t) * half);
  };
  const radial = (x, y, w, h) => g.createRadialGradient(x + w / 2, y + h / 2, 0, x + w / 2, y + h / 2, Math.max(w, h) / 2);
  const stops = (gr, list) => { for (const [at, color] of list) gr.addColorStop(at, color); return gr; };
  const rounded = (x, y, w, h, r) => { const q = Math.PI / 2; g.beginPath(); g.moveTo(x + r, y); g.arc(x + w - r, y + r, r, -q, 0); g.arc(x + w - r, y + h - r, r, 0, q); g.arc(x + r, y + h - r, r, q, 2 * q); g.arc(x + r, y + r, r, 2 * q, 3 * q); g.closePath(); };
`;

interface Figure {
  what: string;
  scene: Json[];
  code: string;
}

const FIGURES: Figure[] = [
  {
    what: 'a rectangle along 30 degrees through a placed stop to one half faded, and a rounded one top to bottom with a line',
    scene: [
      { kind: 'rect', x: 0.05, y: 0.1, width: 0.3, height: 0.5, fill: { gradient: 'linear', angle: 30, stops: ['accent', { color: 'rose', at: 0.3 }, { color: 'danger', opacity: 0.5 }] } },
      { kind: 'rect', x: 0.4, y: 0.1, width: 0.2, height: 0.3, radius: 0.03, fill: { gradient: 'linear', stops: ['rose', 'accent'] }, stroke: 'text', strokeWidth: 0.004 },
    ],
    code: `${GROUND}${MAKE}
      g.save(); { const x = 0.05 * W, y = 0.1 * H, w = 0.3 * W, h = 0.5 * H; g.fillStyle = stops(linear(x, y, w, h, 30), [[0, '${C.accent}'], [0.3, '${C.rose}'], [1, 'rgba(156, 47, 20, 0.5)']]); g.fillRect(x, y, w, h); } g.restore();
      g.save(); { const x = 0.4 * W, y = 0.1 * H, w = 0.2 * W, h = 0.3 * H; rounded(x, y, w, h, 0.03 * W); g.fillStyle = stops(linear(x, y, w, h, 90), [[0, '${C.rose}'], [1, '${C.accent}']]); g.fill(); g.strokeStyle = '${C.text}'; g.lineWidth = 0.004 * W; g.lineCap = 'butt'; g.lineJoin = 'miter'; g.stroke(); } g.restore();`,
  },
  {
    what: 'a circle from its middle, an ellipse turned with its colors, a wedge across its whole circle and a text across the box it takes',
    scene: [
      { kind: 'circle', x: 0.75, y: 0.3, r: 0.1, fill: { gradient: 'radial', stops: ['surface', { color: 'accent', at: 0.7 }, 'text'] } },
      { kind: 'ellipse', x: 0.2, y: 0.75, radiusX: 0.12, radiusY: 0.05, rotation: 30, fill: { gradient: 'linear', angle: 0, stops: ['rose', 'accent'] } },
      { kind: 'arc', x: 0.5, y: 0.8, radius: 0.12, from: 200, to: 340, fill: { gradient: 'radial', stops: ['accent', 'danger'] } },
      { kind: 'text', x: 0.8, y: 0.75, text: 'Score', size: 0.06, fill: { gradient: 'linear', stops: ['accent', 'rose'] } },
    ],
    code: `${GROUND}${MAKE}
      g.save(); { const r = 0.1 * W, cx = 0.75 * W, cy = 0.3 * H; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fillStyle = stops(radial(cx - r, cy - r, 2 * r, 2 * r), [[0, '${C.surface}'], [0.7, '${C.accent}'], [1, '${C.text}']]); g.fill(); } g.restore();
      g.save(); { const rx = 0.12 * W, ry = 0.05 * W, cx = 0.2 * W, cy = 0.75 * H; g.beginPath(); g.ellipse(cx, cy, rx, ry, 30 * Math.PI / 180, 0, Math.PI * 2); g.fillStyle = stops(linear(cx - rx, cy - ry, 2 * rx, 2 * ry, 0, 30), [[0, '${C.rose}'], [1, '${C.accent}']]); g.fill(); } g.restore();
      g.save(); { const r = 0.12 * W, cx = 0.5 * W, cy = 0.8 * H; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, r, 200 * Math.PI / 180, 340 * Math.PI / 180); g.closePath(); g.fillStyle = stops(radial(cx - r, cy - r, 2 * r, 2 * r), [[0, '${C.accent}'], [1, '${C.danger}']]); g.fill(); } g.restore();
      g.save(); { g.font = Math.round(0.06 * W) + 'px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; const w = g.measureText('Score').width, h = 0.06 * W; g.fillStyle = stops(linear(0.8 * W - w / 2, 0.75 * H - h / 2, w, h, 90), [[0, '${C.accent}'], [1, '${C.rose}']]); g.fillText('Score', 0.8 * W, 0.75 * H); } g.restore();`,
  },
  {
    what: 'a shadow at the design\'s level in its ink, cast by the fill alone, under a rounded rectangle with a line, a line and a text',
    scene: [
      { kind: 'rect', x: 0.1, y: 0.2, width: 0.25, height: 0.3, radius: 0.02, fill: 'surface', stroke: 'accent', strokeWidth: 0.004, shadow: 'medium' },
      { kind: 'line', x: 0.45, y: 0.7, x2: 0.7, y2: 0.3, stroke: 'rose', strokeWidth: 0.01, shadow: 'high' },
      { kind: 'text', x: 0.85, y: 0.5, text: 'Aa', size: 0.08, fill: 'text', shadow: 'low' },
    ],
    code: `${GROUND}
      const q = Math.PI / 2;
      const shade = (o) => { g.shadowColor = 'rgba(22, 24, 29, ' + o.opacity + ')'; g.shadowBlur = o.blur; g.shadowOffsetX = 0; g.shadowOffsetY = o.offset; };
      g.save(); { const x = 0.1 * W, y = 0.2 * H, w = 0.25 * W, h = 0.3 * H; const r = 0.02 * W; g.beginPath(); g.moveTo(x + r, y); g.arc(x + w - r, y + r, r, -q, 0); g.arc(x + w - r, y + h - r, r, 0, q); g.arc(x + r, y + h - r, r, q, 2 * q); g.arc(x + r, y + r, r, 2 * q, 3 * q); g.closePath(); g.fillStyle = '${C.surface}'; shade(${JSON.stringify(SHADOW.medium)}); g.fill(); g.shadowColor = 'rgba(0, 0, 0, 0)'; g.strokeStyle = '${C.accent}'; g.lineWidth = 0.004 * W; g.lineCap = 'butt'; g.lineJoin = 'miter'; g.stroke(); } g.restore();
      g.save(); { g.beginPath(); g.moveTo(0.45 * W, 0.7 * H); g.lineTo(0.7 * W, 0.3 * H); g.strokeStyle = '${C.rose}'; g.lineWidth = 0.01 * W; g.lineCap = 'round'; g.lineJoin = 'miter'; shade(${JSON.stringify(SHADOW.high)}); g.stroke(); } g.restore();
      g.save(); { g.font = Math.round(0.08 * W) + 'px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '${C.text}'; shade(${JSON.stringify(SHADOW.low)}); g.fillText('Aa', 0.85 * W, 0.5 * H); } g.restore();`,
  },
];

for (const gpu of [false, true]) {
  const where = gpu ? 'where Chrome may fill pixels on the graphics card' : 'with pixels filled on the processor';
  test(`each form of gradient and a shadow are drawn as the same figure drawn directly with the context's own gradients and shadows, ${where}`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu);
    try {
      for (const [i, f] of FIGURES.entries()) {
        await p.show([pad(`/figure-${i}`, f.scene)]);
        const r = await p.value<{ width: number; height: number; bytes: number; pixels: number; most: number; inked: number }>(`window.__direct(${JSON.stringify(`/figure-${i}`)}, ${JSON.stringify(f.code)})`);
        assert.ok(r.width > 600 && Math.abs(r.width / r.height - ASPECT) < 0.01, `${f.what}: drawn at ${r.width} by ${r.height}`);
        assert.ok(r.inked > 3000, `${f.what}: there is ink to compare (${r.inked} pixels)`);
        assert.equal(r.bytes, 0, `${f.what}: the same pixels (${r.pixels} pixels differ, by up to ${r.most})`);
      }
    } finally {
      await p.browser.stop();
    }
  });
}

test('in the dark mode a shadow is black, at the dark mode\'s strength, as the design gives it', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false, 'dark');
  try {
    const scene: Json[] = [{ kind: 'rect', x: 0.3, y: 0.2, width: 0.3, height: 0.3, fill: 'accent', shadow: 'medium' }];
    await p.show([pad('/dark', scene)]);
    const code = `g.fillStyle = '${DARK.surface}'; g.fillRect(0, 0, W, H); g.save(); g.shadowColor = 'rgba(0, 0, 0, ${SHADOW_DARK.medium.opacity})'; g.shadowBlur = ${SHADOW_DARK.medium.blur}; g.shadowOffsetY = ${SHADOW_DARK.medium.offset}; g.fillStyle = '${DARK.accent}'; g.fillRect(0.3 * W, 0.2 * H, 0.3 * W, 0.3 * H); g.restore();`;
    const r = await p.value<{ bytes: number; pixels: number; inked: number }>(`window.__direct('/dark', ${JSON.stringify(code)})`);
    assert.ok(r.inked > 3000);
    assert.equal(r.bytes, 0, `${r.pixels} pixels differ`);
  } finally {
    await p.browser.stop();
  }
});

test('a group casts one shadow for all it holds, no darker where its shapes overlap, its shapes drawn as without it; a shadow changes nothing the pointer finds', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false);
  try {
    const group = (shadow: boolean): Json => ({
      kind: 'group', id: 'pair', x: 0.2, y: 0.2, ...(shadow ? { shadow: 'high' } : {}), shapes: [
        { kind: 'rect', x: 0, y: 0, width: 0.2, height: 0.1, fill: 'accent' },
        { kind: 'rect', x: 0.1, y: 0, width: 0.2, height: 0.1, fill: 'accent' },
      ],
    });
    await p.show([pad('/lifted', [group(true)], { events: ['pointer'], handled: ['pointer'] }), pad('/flat', [group(false)])]);
    // Just under the group's lower edge: under one rectangle, and under the part where both lie.
    const below = 0.2 + (0.1 * ASPECT) + 0.012;
    const one = await p.value<number[]>(`window.__rgb('/lifted', 0.23, ${below})`);
    const both = await p.value<number[]>(`window.__rgb('/lifted', 0.35, ${below})`);
    assert.ok(one[0]! < 250, `there is a shadow under the group (${one})`);
    assert.deepEqual(both, one, 'the shadow is cast by the group as one: no darker where its shapes overlap');
    for (const x of [0.22, 0.35, 0.48]) assert.deepEqual(await p.value(`window.__rgb('/lifted', ${x}, 0.3)`), await p.value(`window.__rgb('/flat', ${x}, 0.3)`), `inside the group at ${x}, the shapes as without a shadow`);
    assert.equal(await p.press('/lifted', 0.3, 0.3), 'pair', 'on the group');
    assert.equal(await p.press('/lifted', 0.3, below), null, 'on its shadow, nothing');
  } finally {
    await p.browser.stop();
  }
});

/** A heavy scene of tiles with shadows and gradients, and a stroke being drawn over it with `n` points. */
function heavyScene(n: number): Json[] {
  const shapes: Json[] = [];
  for (let i = 0; i < 1600; i++) {
    const x = (i % 40) / 40 + 0.004;
    const y = Math.floor(i / 40) / 40 + 0.005;
    shapes.push(i % 3 === 0
      ? { kind: 'rect', x, y, width: 0.018, height: 0.016, radius: 0.003, fill: 'surface', shadow: ['low', 'medium', 'high'][i % 9 / 3]! }
      : { kind: 'circle', x: x + 0.01, y: y + 0.012, r: 0.006, fill: { gradient: i % 2 === 0 ? 'radial' : 'linear', stops: ['accent', { color: 'rose', opacity: 0.6 }] } });
  }
  shapes.push({ kind: 'group', x: 0.5, y: 0.5, shadow: 'medium', shapes: [{ kind: 'rect', x: -0.05, y: -0.05, width: 0.1, height: 0.1, fill: 'danger' }, { kind: 'circle', x: 0.05, y: 0.05, r: 0.03, fill: 'accent' }] });
  shapes.push({ kind: 'path', id: 'now', points: Array.from({ length: n }, (_, j) => ({ x: 0.1 + j * 0.02, y: 0.5 })), stroke: 'text', strokeWidth: 0.008 });
  return shapes;
}

for (const gpu of [false, true]) {
  const where = gpu ? 'where Chrome may fill pixels on the graphics card' : 'with pixels filled on the processor';
  test(`a heavy scene with shadows and gradients keeps its picture while a line is drawn over it and gives the pixels of the scene drawn whole, and a change of a stop lets the picture go, ${where}`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu);
    try {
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
      const changed = '/changed';
      await p.show([pad(changed, heavyScene(5))]);
      await p.show([pad(changed, heavyScene(6))]);
      const count = (await p.value<string[]>(`window.__drawings(${JSON.stringify(changed)})`)).length;
      const after = heavyScene(6) as Record<string, Json>[];
      after[1]!['fill'] = { gradient: 'radial', stops: ['accent', { color: 'rose', opacity: 0.5 }] };
      await p.show([pad(changed, after)]);
      const since = (await p.value<string[]>(`window.__drawings(${JSON.stringify(changed)})`)).slice(count);
      assert.equal(since[0], 'whole', 'the opacity of a stop of a kept shape changed: drawn whole');
      await same(changed, after, 'after a stop changed');
    } finally {
      await p.browser.stop();
    }
  });
}
