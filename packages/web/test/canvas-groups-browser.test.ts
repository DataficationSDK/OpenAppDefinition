/**
 * Groups, placed symbols and motion, drawn in headless Chrome by the real
 * painter. A group and a placement are compared, byte for byte, with the
 * same figure drawn here directly on a plain canvas with the 2D context's
 * own calls (moved, turned and scaled by the context), once filling pixels
 * on the processor and once where it may use the graphics card, with the
 * colors given to placements and the default colors of a placement that
 * gives none. The limit of shapes counts the shapes of every placement. A
 * pointer on a placed symbol reports the outermost id. Motion runs on a
 * clock the page is given: halfway through, a shape is drawn exactly at the
 * values halfway between, eased as its motion says; at the end the canvas
 * holds exactly the pixels of the scene drawn without motion; a change
 * while a shape moves starts from where it is drawn; the pointer finds a
 * shape where it is going; and with reduced motion nothing is drawn in
 * between. The frames drawn each second while 5 of 300 shapes move on the
 * processor are measured and printed. Runs only when OAD_CHROME holds the
 * path of a Chrome binary.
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
 * The page: draws the tree it is given with the real painter, on a clock
 * the test may hold still (`__clock`), records the pointer events the
 * canvas sends, each drawing of a canvas and how many rectangles it fills,
 * and draws a figure directly on a canvas of its own to compare.
 */
const ENTRY = `
import { createHostRoot, mount } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
const realNow = performance.now.bind(performance);
window.__clock = null;
performance.now = () => (window.__clock ?? realNow());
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
window.__frames = (n) => new Promise((r) => { const step = () => (n-- <= 0 ? r(true) : requestAnimationFrame(step)); step(); });
window.__show = (surface) => { tree = freeze(surface); if (mounted === undefined) mounted = mount(session, root, { onRenderError: (e) => console.error(e.message) }); else for (const l of [...listeners]) l(tree); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 30)))); };
const board = (key) => [...root.app.querySelectorAll('[data-oad-key]')].find((e) => e.getAttribute('data-oad-key') === key).querySelector('canvas');
window.__board = (key) => { const r = board(key).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
const drawLog = new WeakMap();
const fills = new WeakMap();
const P = CanvasRenderingContext2D.prototype;
const fillRect = P.fillRect;
P.fillRect = function (...a) {
  if (this.canvas.isConnected) {
    if (a[0] === 0 && a[1] === 0 && a[2] === this.canvas.width && a[3] === this.canvas.height) { const l = drawLog.get(this.canvas) ?? []; l.push(realNow()); drawLog.set(this.canvas, l); fills.set(this.canvas, 0); }
    else fills.set(this.canvas, (fills.get(this.canvas) ?? 0) + 1);
  }
  return fillRect.apply(this, a);
};
window.__drawings = (key) => (drawLog.get(board(key)) ?? []).length;
window.__drawnSince = (key, t) => (drawLog.get(board(key)) ?? []).filter((x) => x >= t).length;
window.__now = () => realNow();
window.__fills = (key) => fills.get(board(key)) ?? 0;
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
window.__rgb = (key, x, y) => { const c = board(key); const d = c.getContext('2d').getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data; return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join(''); };
`;

const COLORS = { surface: '#ffffff', text: '#16181d', accent: '#0f6e6e', danger: '#9c2f14', rose: '#c2185b', success: '#1c7c3a' };
const C = COLORS;
/** The design's motion tokens: slow is longer here than in the default design, so a test can tell the design's value is used. */
const MOTION = { quick: 120, standard: 200, slow: 400 };

let dir = '';
let served: Served | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-canvas-groups-'));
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

async function page(gpu: boolean): Promise<Page> {
  const browser = await Browser.start(CHROME!, 1280, 900, { gpu });
  await browser.send('Page.navigate', { url: `${served!.origin}/page/` });
  for (let i = 0; i < 200 && (await browser.value('typeof window.__show === "function"').catch(() => false)) !== true; i++) await new Promise((r) => setTimeout(r, 50));
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
  const value = async <T>(e: string): Promise<T> => (await browser.value(e)) as T;
  const show = async (nodes: ViewNode[]): Promise<void> => {
    const root = node('stack', {}, { key: '/root', children: nodes });
    const surface = { revision: Date.now(), ended: false, end: null, sections: null, navigation: null, views: [{ visit: 1, position: 0, view: 'home', title: 'Home', root, modal: null }], depth: 1, canGoBack: false, shown: 1, questions: [], design: { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: COLORS, space: {}, type: {}, radius: {}, motion: MOTION } }, diagnostics: [] };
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
const pad = (key: string, scene: Json[], extra: Record<string, Json> = {}, more: Partial<ViewNode> = {}): ViewNode => node('canvas', { label: 'Board', aspect: ASPECT, scene, ...extra }, { key, ...more });

const GROUND = `g.fillStyle = '${C.surface}'; g.fillRect(0, 0, W, H);`;
/**
 * How the figures are drawn directly: a group is the context moved to its
 * origin, turned and scaled, both axes then in units of the width; each
 * shape between save and restore, at the opacity of what holds it times its own.
 */
const HELPERS = `
  const group = (x, y, s, rot, f) => { g.save(); g.translate(x * W, y * H); if (rot) g.rotate(rot * Math.PI / 180); g.scale(s, s); f(); g.restore(); };
  const rect = (a, x, y, w, h, fill, stroke, lw) => { g.save(); g.globalAlpha = a; if (fill) { g.fillStyle = fill; g.fillRect(x * W, y * W, w * W, h * W); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw * W; g.strokeRect(x * W, y * W, w * W, h * W); } g.restore(); };
  const circle = (a, x, y, r, fill) => { g.save(); g.globalAlpha = a; g.beginPath(); g.arc(x * W, y * W, r * W, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); g.restore(); };
`;

interface Figure {
  what: string;
  scene: Json[];
  symbols?: Json;
  code: string;
}

const block: Json[] = [
  { kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'given', stroke: 'given', strokeWidth: 0.08 },
  { kind: 'rect', x: 0.15, y: 0.15, width: 0.7, height: 0.2, fill: 'surface', opacity: 0.4 },
  { kind: 'circle', x: 0.5, y: 0.65, r: 0.15, fill: 'text', opacity: 0.25 },
];
/** One block drawn directly, in the color given for its body and for its outline. */
const BLOCK = `const block = (a, fill, stroke) => { rect(a, 0, 0, 1, 1, fill, stroke, 0.08); rect(a * 0.4, 0.15, 0.15, 0.7, 0.2, '${C.surface}'); circle(a * 0.25, 0.5, 0.65, 0.15, '${C.text}'); };`;

const FIGURES: Figure[] = [
  {
    what: 'a group moved, turned and scaled at an opacity, holding a rectangle, a circle, an ellipse, a dashed line and a curve, and a group inside a group',
    scene: [
      {
        kind: 'group', x: 0.3, y: 0.5, scale: 0.8, rotation: 20, opacity: 0.8, shapes: [
          { kind: 'rect', x: -0.1, y: -0.1, width: 0.2, height: 0.12, fill: 'accent', stroke: 'text', strokeWidth: 0.006 },
          { kind: 'circle', x: 0.15, y: 0, r: 0.05, fill: 'rose', opacity: 0.5 },
          { kind: 'ellipse', x: 0, y: 0.12, radiusX: 0.08, radiusY: 0.03, rotation: 30, fill: 'danger' },
          { kind: 'line', x: -0.15, y: 0.2, x2: 0.15, y2: 0.2, stroke: 'text', strokeWidth: 0.01, dash: 'dashed' },
          { kind: 'path', points: [{ x: -0.15, y: -0.2 }, { x: 0.15, y: -0.2, cx: 0, cy: -0.35 }], stroke: 'accent', strokeWidth: 0.008 },
        ],
      },
      { kind: 'group', x: 0.75, y: 0.5, rotation: -15, shapes: [{ kind: 'group', x: 0.05, y: 0, scale: 0.5, opacity: 0.5, shapes: [{ kind: 'rect', x: -0.1, y: -0.1, width: 0.2, height: 0.2, fill: 'accent' }] }, { kind: 'rect', x: -0.15, y: 0.12, width: 0.3, height: 0.04, fill: 'danger' }] },
    ],
    code: `${GROUND}${HELPERS}
      group(0.3, 0.5, 0.8, 20, () => {
        rect(0.8, -0.1, -0.1, 0.2, 0.12, '${C.accent}', '${C.text}', 0.006);
        circle(0.4, 0.15, 0, 0.05, '${C.rose}');
        g.save(); g.globalAlpha = 0.8; g.beginPath(); g.ellipse(0, 0.12 * W, 0.08 * W, 0.03 * W, 30 * Math.PI / 180, 0, Math.PI * 2); g.fillStyle = '${C.danger}'; g.fill(); g.restore();
        g.save(); g.globalAlpha = 0.8; g.beginPath(); g.moveTo(-0.15 * W, 0.2 * W); g.lineTo(0.15 * W, 0.2 * W); g.strokeStyle = '${C.text}'; g.lineWidth = 0.01 * W; g.lineCap = 'round'; const w = g.lineWidth; g.setLineDash([2 * w, 3 * w]); g.stroke(); g.restore();
        g.save(); g.globalAlpha = 0.8; g.beginPath(); g.moveTo(-0.15 * W, -0.2 * W); g.quadraticCurveTo(0, -0.35 * W, 0.15 * W, -0.2 * W); g.strokeStyle = '${C.accent}'; g.lineWidth = 0.008 * W; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke(); g.restore();
      });
      group(0.75, 0.5, 1, -15, () => {
        group(0.05, 0, 0.5, 0, () => rect(0.5, -0.1, -0.1, 0.2, 0.2, '${C.accent}'));
        rect(1, -0.15, 0.12, 0.3, 0.04, '${C.danger}');
      });`,
  },
  {
    what: 'one symbol placed at three scales and four rotations in the colors given, the default colors where none is given, and a symbol placing it with its color passed on',
    symbols: { block, pair: [{ kind: 'use', symbol: 'block', x: 0, y: 0, color: 'given' }, { kind: 'use', symbol: 'block', x: 1.2, y: 0 }] },
    scene: [
      { kind: 'use', symbol: 'block', x: 0.05, y: 0.1, scale: 0.1, color: 'accent' },
      { kind: 'use', symbol: 'block', x: 0.25, y: 0.1, scale: 0.15, rotation: 30, color: 'rose' },
      { kind: 'use', symbol: 'block', x: 0.5, y: 0.1, scale: 0.2, rotation: 90, color: 'danger' },
      { kind: 'use', symbol: 'block', x: 0.75, y: 0.15, scale: 0.1, rotation: 225, color: 'success' },
      { kind: 'use', symbol: 'block', x: 0.1, y: 0.6, scale: 0.12 },
      { kind: 'use', symbol: 'pair', x: 0.5, y: 0.6, scale: 0.12, opacity: 0.6, color: 'rose' },
    ],
    code: `${GROUND}${HELPERS}${BLOCK}
      group(0.05, 0.1, 0.1, 0, () => block(1, '${C.accent}', '${C.accent}'));
      group(0.25, 0.1, 0.15, 30, () => block(1, '${C.rose}', '${C.rose}'));
      group(0.5, 0.1, 0.2, 90, () => block(1, '${C.danger}', '${C.danger}'));
      group(0.75, 0.15, 0.1, 225, () => block(1, '${C.success}', '${C.success}'));
      group(0.1, 0.6, 0.12, 0, () => block(1, '${C.accent}', '${C.text}'));
      group(0.5, 0.6, 0.12, 0, () => { group(0, 0, 1, 0, () => block(0.6, '${C.rose}', '${C.rose}')); group(1.2, 0, 1, 0, () => block(0.6, '${C.accent}', '${C.text}')); });`,
  },
];

for (const gpu of [false, true]) {
  const where = gpu ? 'where Chrome may fill pixels on the graphics card' : 'with pixels filled on the processor';
  test(`a group and placed symbols are drawn as the same figure drawn directly on a plain canvas, ${where}`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu);
    try {
      for (const [i, f] of FIGURES.entries()) {
        await p.show([pad(`/figure-${i}`, f.scene, f.symbols === undefined ? {} : { symbols: f.symbols })]);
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

test('the color a placement gives is where its symbol says given, and the limit of shapes counts the shapes of every placement', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false);
  try {
    const square: Json[] = [{ kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: 'given' }];
    await p.show([pad('/colors', [{ kind: 'use', symbol: 'sq', x: 0.1, y: 0.1, scale: 0.2, color: 'danger' }, { kind: 'use', symbol: 'sq', x: 0.6, y: 0.1, scale: 0.2 }], { symbols: { sq: square } })]);
    assert.equal(await p.value(`window.__rgb('/colors', 0.2, 0.3)`), C.danger, 'in the color given');
    assert.equal(await p.value(`window.__rgb('/colors', 0.7, 0.3)`), C.accent, 'in the default color of a fill where none is given');
    // 600 placements of ten rectangles: each is 11 shapes, so 454 are drawn whole and the 455th with 5 of its rectangles. Not quite opaque, the scene is drawn whole each time.
    const ten: Json[] = Array.from({ length: 10 }, (_, i) => ({ kind: 'rect', x: i, y: 0, width: 1, height: 1, fill: 'given' }));
    const uses: Json[] = Array.from({ length: 600 }, (_, i) => ({ kind: 'use', symbol: 'ten', x: (i % 20) / 20, y: Math.floor(i / 20) / 30, scale: 0.004, opacity: 0.99, color: 'accent' }));
    await p.show([pad('/many', uses, { symbols: { ten } })]);
    assert.equal(await p.value(`window.__fills('/many')`), 454 * 10 + 5);
  } finally {
    await p.browser.stop();
  }
});

test('a pointer on a placed symbol, turned and scaled, reports the outermost id where it is drawn', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false);
  try {
    const symbols = { block, marked: [{ kind: 'use', id: 'mark', symbol: 'block' }] };
    const scene: Json[] = [
      { kind: 'group', id: 'board', x: 0.05, y: 0.1, shapes: [{ kind: 'use', id: 'cell', symbol: 'block', x: 0, y: 0, scale: 0.1 }] },
      { kind: 'use', id: 'turned', symbol: 'block', x: 0.5, y: 0.2, scale: 0.15, rotation: 90 },
      { kind: 'use', symbol: 'marked', x: 0.75, y: 0.2, scale: 0.1 },
    ];
    await p.show([pad('/touch', scene, { symbols }, { events: ['pointer'], handled: ['pointer'] })]);
    const y = (widths: number): number => widths * ASPECT;
    assert.equal(await p.press('/touch', 0.1, 0.1 + y(0.05)), 'board', 'the group with an id holds the placement with one');
    assert.equal(await p.press('/touch', 0.5 - 0.075, 0.2 + y(0.075)), 'turned', 'turned a quarter turn, the block reaches left and down from its origin');
    assert.equal(await p.press('/touch', 0.5 + 0.075, 0.2 + y(0.075)), null, 'where it lay before the turn');
    assert.equal(await p.press('/touch', 0.8, 0.2 + y(0.05)), 'mark', 'a placement with an id inside a symbol placed without one');
  } finally {
    await p.browser.stop();
  }
});

/** A rectangle drawn directly at x of the width, as the scene places it. */
const square = (x: number, y = 0.3, w = 0.1, rot = 0): string => `${GROUND} g.save(); const x = ${x} * W, y = ${y} * H, w = ${w} * W, h = ${w} * H; ${rot === 0 ? '' : `g.translate(x + w / 2, y + h / 2); g.rotate(${rot} * Math.PI / 180); g.translate(-x - w / 2, -y - h / 2);`} g.fillStyle = '${C.accent}'; g.fillRect(x, y, w, h); g.restore();`;
const mover = (x: number, motion: Json, extra: Record<string, Json> = {}): Json => ({ kind: 'rect', id: 'm', x, y: 0.3, width: 0.1, height: 0.1, fill: 'accent', motion, ...extra });

test('a shape moves on the page\'s clock: halfway it is drawn halfway, eased as its motion says, and at the end exactly as without motion', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false);
  try {
    const at = async (clock: number): Promise<void> => {
      await p.value(`(window.__clock = ${clock}, window.__frames(3))`);
    };
    const same = async (key: string, code: string, what: string): Promise<void> => {
      const r = await p.value<{ bytes: number; pixels: number; inked: number }>(`window.__direct(${JSON.stringify(key)}, ${JSON.stringify(code)})`);
      assert.ok(r.inked > 1000, `${what}: there is ink`);
      assert.equal(r.bytes, 0, `${what}: ${r.pixels} pixels differ`);
    };
    const linear: Json = { over: 'PT1S', ease: 'linear' };
    // Linear over a second: halfway through, exactly halfway.
    await at(1000);
    await p.show([pad('/m1', [mover(0.1, linear)])]);
    await p.show([pad('/m1', [mover(0.6, linear)])]);
    await same('/m1', square(0.1), 'the move starts where the shape was');
    await at(1500);
    const half = 0.1 + (0.6 - 0.1) * 0.5;
    await same('/m1', square(half), 'halfway through a linear move');
    // A change while it moves starts from where it is drawn, toward the new place, over a second again.
    await p.show([pad('/m1', [mover(0.9, linear)])]);
    await at(2000);
    await same('/m1', square(half + (0.9 - half) * 0.5), 'a change during a move starts where the shape was drawn');
    // At the end, exactly the scene drawn without motion.
    await at(2600);
    await p.show([pad('/m1', [mover(0.9, linear)]), pad('/still', [mover(0.9, 'none')])]);
    assert.equal((await p.value<{ bytes: number }>(`window.__compare('/m1', '/still')`)).bytes, 0, 'after the move, the pixels of the scene without motion');
    // The design's slow token, eased: halfway through its time, seven eighths of the way, the rotation the shorter way round.
    await at(10_000);
    await p.show([pad('/m2', [mover(0.1, 'slow', { rotation: 350 })])]);
    await at(20_000);
    await p.show([pad('/m2', [mover(0.5, 'slow', { rotation: 10 })])]);
    await at(20_000 + MOTION.slow / 2);
    const e = 1 - 0.5 ** 3;
    await same('/m2', square(0.1 + (0.5 - 0.1) * e, 0.3, 0.1, 350 + 20 * e), 'halfway through the design\'s slow motion, eased and turned the shorter way');
    // The canvas's own motion moves a shape that gives none; a shape without an id never moves.
    const plain = (x: number, id?: string): Json => ({ kind: 'rect', ...(id === undefined ? {} : { id }), x, y: 0.3, width: 0.1, height: 0.1, fill: 'accent' });
    await at(30_000);
    await p.show([pad('/m3', [plain(0.1, 'm')], { motion: linear })]);
    await p.show([pad('/m3', [plain(0.3, 'm')], { motion: linear })]);
    await at(30_500);
    await same('/m3', square(0.1 + (0.3 - 0.1) * 0.5), 'the canvas\'s motion');
    await p.show([pad('/m4', [plain(0.1)], { motion: linear })]);
    await p.show([pad('/m4', [plain(0.3)], { motion: linear })]);
    await same('/m4', square(0.3), 'a shape without an id changes at once');
  } finally {
    await p.browser.stop();
  }
});

test('a group with an id moves as one and its shapes move inside it, and the pointer finds a moving shape where it is going', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false);
  try {
    const linear: Json = { over: 'PT1S', ease: 'linear' };
    const scene = (gx: number, dx: number): Json[] => [{ kind: 'group', id: 'g', x: gx, y: 0.2, motion: linear, shapes: [{ kind: 'rect', id: 'inner', x: dx, y: 0, width: 0.1, height: 0.1, fill: 'accent', motion: linear }] }];
    await p.value('(window.__clock = 1000, window.__frames(2))');
    await p.show([pad('/g', scene(0.1, 0), {}, { events: ['pointer'], handled: ['pointer'] })]);
    await p.show([pad('/g', scene(0.3, 0.2), {}, { events: ['pointer'], handled: ['pointer'] })]);
    await p.value('(window.__clock = 1500, window.__frames(3))');
    const gx = 0.1 + (0.3 - 0.1) * 0.5;
    const dx = 0 + (0.2 - 0) * 0.5;
    const code = `${GROUND} g.save(); g.translate(${gx} * W, 0.2 * H); g.scale(1, 1); g.save(); g.fillStyle = '${C.accent}'; g.fillRect(${dx} * W, 0 * W, 0.1 * W, 0.1 * W); g.restore(); g.restore();`;
    const r = await p.value<{ bytes: number; pixels: number }>(`window.__direct('/g', ${JSON.stringify(code)})`);
    assert.equal(r.bytes, 0, `the group and its shape, each halfway: ${r.pixels} pixels differ`);
    // Drawn from 0.3 of the width (0.2 + 0.1) while the scene puts it at 0.5 (0.3 + 0.2).
    assert.equal(await p.press('/g', 0.55, 0.2 + 0.05 * ASPECT), 'g', 'where the scene puts it');
    assert.equal(await p.press('/g', 0.35, 0.2 + 0.05 * ASPECT), null, 'not where it is drawn on its way');
  } finally {
    await p.browser.stop();
  }
});

test('with reduced motion nothing is drawn in between: a change is drawn at once', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false);
  try {
    await p.browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const linear: Json = { over: 'PT1S', ease: 'linear' };
    await p.value('(window.__clock = 1000, window.__frames(2))');
    await p.show([pad('/r', [mover(0.1, linear)])]);
    await p.show([pad('/r', [mover(0.6, linear)])]);
    for (const clock of [1000, 1500]) {
      await p.value(`(window.__clock = ${clock}, window.__frames(3))`);
      const r = await p.value<{ bytes: number }>(`window.__direct('/r', ${JSON.stringify(square(0.6))})`);
      assert.equal(r.bytes, 0, `drawn where the scene puts it, at ${clock}`);
    }
  } finally {
    await p.browser.stop();
  }
});

test('frames drawn each second while 5 of 300 shapes move, on the processor', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false);
  try {
    const scene = (shift: number): Json[] => Array.from({ length: 300 }, (_, i): Json => {
      const x = (i % 20) / 20 + 0.01;
      const y = Math.floor(i / 20) / 15 + 0.01;
      return i % 60 === 0
        ? { kind: 'circle', id: `moving-${i}`, x: x + shift, y, r: 0.015, fill: 'danger', motion: { over: 'PT5S', ease: 'linear' } }
        : i % 2 === 0
          ? { kind: 'rect', x, y, width: 0.04, height: 0.05, radius: 0.005, fill: 'accent' }
          : { kind: 'circle', x: x + 0.02, y: y + 0.02, r: 0.012, fill: 'rose', stroke: 'text', strokeWidth: 0.002 };
    });
    await p.show([pad('/fps', scene(0))]);
    await p.show([pad('/fps', scene(0.4))]);
    const from = await p.value<number>('window.__now()');
    await new Promise((r) => setTimeout(r, 2000));
    const frames = await p.value<number>(`window.__drawnSince('/fps', ${from})`);
    const fps = frames / 2;
    console.log(`# frames per second while 5 of 300 shapes move, on the processor: ${fps}`);
    assert.ok(fps >= 30, `at least 30 frames a second (${fps})`);
  } finally {
    await p.browser.stop();
  }
});
