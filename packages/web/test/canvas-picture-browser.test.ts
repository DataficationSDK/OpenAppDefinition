/**
 * A canvas keeps the picture of its shapes before the last one between
 * drawings, so a pen on a full board draws only its stroke at each move.
 * Measured in headless Chrome, once filling pixels on the processor and
 * once where it may use the graphics card: what is drawn is the same, pixel
 * for pixel, as the same scene drawn whole on a canvas of its own; the
 * picture is used while a pen draws (on the processor, where taking it back
 * is exact); and it is let go, the whole scene drawn, whenever it could be
 * stale. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { build } from 'esbuild';
import type { Json, ViewNode } from '@openappdefinition/view';
import { pkg } from './helpers.ts';
import { Browser, CHROME, SKIP, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { node } from './paint-helpers.ts';

/** A small picture as a PNG data address: a blue square with a yellow middle. */
function picture(): string {
  const w = 40;
  const rows: number[] = [];
  for (let y = 0; y < w; y++) {
    rows.push(0);
    for (let x = 0; x < w; x++) rows.push(...((x - 20) ** 2 + (y - 20) ** 2 < 144 ? [245, 196, 0] : [42, 111, 219]));
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(w, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

/**
 * The page: draws the tree it is given with the real painter (an image shape
 * names a file of the host, whose picture is given a moment later), and
 * records each drawing of a canvas in it.
 */
const ENTRY = `
import { createHostRoot, mount } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
let tree = null;
const listeners = new Set();
const session = {
  current: () => tree,
  subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  event: async () => ({ ok: true }), input: async () => ({ ok: true }), back: async () => ({ ok: true }), setMode: async () => ({ ok: true }),
  chooseSection: async () => ({ ok: true }), answer: async () => ({ ok: true }), setShown: async () => ({ ok: true }), dispose: async () => {},
};
const root = createHostRoot(document.getElementById('stage'), { mode: 'light' });
const files = { url: () => new Promise((r) => setTimeout(() => r(${JSON.stringify(picture())}), 300)) };
let mounted;
window.__show = (surface) => { tree = surface; if (mounted === undefined) mounted = mount(session, root, { files, onRenderError: (e) => console.error(e.message) }); else for (const l of [...listeners]) l(tree); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 30)))); };
const board = (key) => [...root.app.querySelectorAll('[data-oad-key]')].find((e) => e.getAttribute('data-oad-key') === key).querySelector('canvas');
// Every drawing of a canvas in the page, in order: whether it began with its background ('whole') or with the kept picture copied back ('kept'), and how many line segments it drew.
const drawLog = new WeakMap();
const P = CanvasRenderingContext2D.prototype;
const fillRect = P.fillRect, drawImage = P.drawImage, lineTo = P.lineTo;
const begin = (c, kind) => { const l = drawLog.get(c) ?? []; l.push({ kind, lines: 0 }); drawLog.set(c, l); };
P.fillRect = function (...a) { if (this.canvas.isConnected && a[0] === 0 && a[1] === 0 && a[2] === this.canvas.width && a[3] === this.canvas.height) begin(this.canvas, 'whole'); return fillRect.apply(this, a); };
P.drawImage = function (...a) { if (this.canvas.isConnected && a.length === 3 && a[0] instanceof HTMLCanvasElement && a[1] === 0 && a[2] === 0 && this.globalCompositeOperation === 'copy') begin(this.canvas, 'kept'); return drawImage.apply(this, a); };
P.lineTo = function (...a) { const l = drawLog.get(this.canvas); if (l !== undefined && l.length > 0) l[l.length - 1].lines++; return lineTo.apply(this, a); };
window.__drawings = (key) => drawLog.get(board(key)) ?? [];
// How many bytes of two canvases' pixels differ (-1 when their sizes differ), and how many pixels of the first differ from its top left one.
window.__compare = (a, b) => {
  const ca = board(a), cb = board(b);
  if (ca.width !== cb.width || ca.height !== cb.height) return { differ: -1, inked: 0 };
  const da = ca.getContext('2d').getImageData(0, 0, ca.width, ca.height).data, db = cb.getContext('2d').getImageData(0, 0, cb.width, cb.height).data;
  let differ = 0, inked = 0;
  for (let i = 0; i < da.length; i++) if (da[i] !== db[i]) differ++;
  for (let i = 0; i < da.length; i += 4) if (da[i] !== da[0] || da[i + 1] !== da[1] || da[i + 2] !== da[2]) inked++;
  return { differ, inked };
};
// As a presenter gives trees: frozen all the way down, and a shape of a scene the same as one given before is the very same object.
const given = new Map();
const freeze = (v) => { if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) freeze(x); } return v; };
const share = (n) => {
  if (n.control === 'org.openappdefinition.core:canvas' && Array.isArray(n.props.scene)) n.props.scene = n.props.scene.map((s) => { const t = JSON.stringify(s); if (!given.has(t)) given.set(t, freeze(s)); return given.get(t); });
  for (const c of n.children ?? []) share(c);
  return n;
};
window.__showShared = (surface) => { for (const v of surface.views) if (v.root) share(v.root); return window.__show(freeze(surface)); };
`;

const COLORS = { surface: '#ffffff', text: '#16181d', accent: '#0f6e6e', danger: '#9c2f14', rose: '#c2185b' };
const DARK = { surface: '#1b1e24', text: '#e9ebef', accent: '#4db6ae', danger: '#ff8a65', rose: '#f48fb1' };

let dir = '';
let served: Served | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-canvas-picture-'));
  writeFileSync(join(dir, 'entry.js'), ENTRY);
  await build({ entryPoints: [join(dir, 'entry.js')], bundle: true, format: 'esm', platform: 'browser', outfile: join(dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
  served = await serve(dir, '/', { '/page/': { body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0}</style></head><body><div id="stage"></div><script type="module" src="/page.js"></script></body></html>' } });
});

after(async () => {
  await served?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** One Chrome with the page open, filling pixels on the processor, or where it may on the graphics card. */
async function page(gpu: boolean): Promise<{ browser: Browser; show: (width: number, nodes: ViewNode[], o?: { colors?: Record<string, string>; scale?: number; shared?: boolean }) => Promise<void>; value: <T>(e: string) => Promise<T> }> {
  const browser = await Browser.start(CHROME!, 1280, 900, { gpu });
  await browser.send('Page.navigate', { url: `${served!.origin}/page/` });
  for (let i = 0; i < 200 && (await browser.value('typeof window.__show === "function"').catch(() => false)) !== true; i++) await new Promise((r) => setTimeout(r, 50));
  const value = async <T>(e: string): Promise<T> => (await browser.value(e)) as T;
  const show = async (width: number, nodes: ViewNode[], o: { colors?: Record<string, string>; scale?: number; shared?: boolean } = {}): Promise<void> => {
    await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: o.scale ?? 1, mobile: false });
    const root = node('stack', {}, { key: '/root', children: nodes });
    const surface = { revision: Date.now(), ended: false, end: null, sections: null, navigation: null, views: [{ visit: 1, position: 0, view: 'home', title: 'Home', root, modal: null }], depth: 1, canGoBack: false, shown: 1, questions: [], design: { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: o.colors ?? COLORS, space: {}, type: {}, radius: {}, motion: {} } }, diagnostics: [] };
    await value(`window.${o.shared === true ? '__showShared' : '__show'}(${JSON.stringify(surface)})`);
  };
  return { browser, show, value };
}

/** Pen strokes as a whiteboard keeps them: `count` paths of `per` points each, in the colors and widths of a pen, crossing one another. */
function ink(count: number, per: number, seed = 3): Record<string, Json>[] {
  let s = seed;
  const rnd = (): number => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const colors = ['text', 'accent', 'danger', 'rose'];
  return Array.from({ length: count }, (_, n) => {
    let x = 0.1 + rnd() * 0.8;
    let y = 0.1 + rnd() * 0.8;
    let a = rnd() * Math.PI * 2;
    const points = Array.from({ length: per }, () => {
      a += (rnd() - 0.5) * 0.6;
      x = Math.min(0.98, Math.max(0.02, x + Math.cos(a) * 0.01));
      y = Math.min(0.98, Math.max(0.02, y + Math.sin(a) * 0.014));
      return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
    });
    return { kind: 'path', id: `s${n}`, points, stroke: colors[n % colors.length]!, strokeWidth: 0.002 * (1 + (n % 4) * 2) };
  });
}

/** The stroke a pen is drawing: its first `n` points, over the strokes of `ink`. */
const nowStroke = (n: number): Record<string, Json> => ({ kind: 'path', id: 'now', points: Array.from({ length: n }, (_, i) => ({ x: Number((0.2 + i * 0.006).toFixed(4)), y: Number((0.5 + Math.sin(i / 3) * 0.08).toFixed(4)) })), stroke: 'danger', strokeWidth: 0.008 });

const pad = (key: string, scene: Json[], props: Record<string, Json> = {}): ViewNode => node('canvas', { label: 'Board', aspect: 1.6, scene, ...props }, { key, events: ['pointer'], handled: ['pointer'] });
interface Drawing { kind: 'whole' | 'kept'; lines: number }

for (const gpu of [false, true]) {
  const where = gpu ? 'where Chrome may fill pixels on the graphics card' : 'with pixels filled on the processor';

  test(`a pen on a full board, ${where}: each move draws the same pixels as the whole scene drawn again, and on the processor only the stroke is drawn`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu);
    try {
      const last = async (key: string): Promise<Drawing> => (await p.value<Drawing[]>(`window.__drawings(${JSON.stringify(key)})`)).at(-1)!;
      const strokes = ink(120, 60);
      // A light scene is drawn whole at each move: no picture is kept of it.
      for (const n of [3, 4, 5]) await p.show(1100, [pad('/light', [...ink(5, 20), nowStroke(n)])]);
      const light = await p.value<Drawing[]>(`window.__drawings('/light')`);
      assert.ok(light.length >= 3 && light.every((d) => d.kind === 'whole'), 'a light scene is drawn whole each time');
      let kept = 0;
      for (const shared of [false, true]) {
        const key = `/pen-${shared}`;
        const step = async (scene: Json[]): Promise<Drawing> => {
          await p.show(1100, [pad(key, scene)], { shared });
          const d = await last(key);
          if (d.kind === 'kept') kept++;
          return d;
        };
        /** The scene on `key` and on a canvas of its own beside it, drawn whole there, compared; the compared canvas is then taken away. */
        const same = async (scene: Json[], what: string): Promise<void> => {
          await p.show(1100, [pad(key, scene), pad('/fresh', scene)], { shared });
          const r = await p.value<{ differ: number; inked: number }>(`window.__compare(${JSON.stringify(key)}, '/fresh')`);
          assert.ok(r.inked > 20000, `${what}: the board is full of ink (${r.inked} pixels)`);
          assert.equal(r.differ, 0, `${what}: the same pixels as the scene drawn whole`);
          await p.show(1100, [pad(key, scene)], { shared });
        };
        await step([...strokes, nowStroke(1)]);
        for (let n = 2; n <= 12; n++) {
          const d = await step([...strokes, nowStroke(n)]);
          if (!gpu) assert.deepEqual(d, { kind: 'kept', lines: n - 1 }, `move ${n}: the picture is copied back and only the stroke drawn`);
        }
        await same([...strokes, nowStroke(12)], 'after the moves');
        // The pen is lifted: the stroke is kept under an id of its own, and the next one, over it, begins. The picture grows by the kept stroke.
        const keptStroke = { ...nowStroke(12), id: 'kept-1' };
        const next = { ...nowStroke(9), stroke: 'accent', strokeWidth: 0.012 };
        const lifted = await step([...strokes, keptStroke]);
        if (!gpu) assert.deepEqual(lifted, { kind: 'kept', lines: 11 }, 'the kept stroke in place of the one drawn: only it is drawn');
        await step([...strokes, keptStroke, nowStroke(1)]);
        const over = await step([...strokes, keptStroke, next]);
        if (!gpu) assert.deepEqual(over, { kind: 'kept', lines: 8 });
        await same([...strokes, keptStroke, next], 'a stroke drawn over one the picture took in');
      }
      if (!gpu) assert.ok(kept >= 24, `the picture was used: ${kept} drawings`);
    } finally {
      await p.browser.stop();
    }
  });

  test(`the kept picture is let go and the whole scene drawn whenever it could be stale, ${where}; the pixels are always those of the scene drawn whole`, { skip: SKIP, timeout: 180_000 }, async () => {
    const p = await page(gpu);
    try {
      const drawings = (key: string): Promise<Drawing[]> => p.value<Drawing[]>(`window.__drawings(${JSON.stringify(key)})`);
      const strokes = ink(40, 50, 9);
      const base = [...strokes, nowStroke(6)];
      let n = 0;
      /** Draws `before` and one move, so the picture is in use; then `after`, which is drawn whole, and compares it with the same drawn whole on a canvas of its own. */
      const check = async (what: string, after: Json[], o: { props?: Record<string, Json>; colors?: Record<string, string>; width?: number; scale?: number; before?: Json[]; whole?: boolean; wait?: number; compare?: boolean } = {}): Promise<void> => {
        const key = `/stale-${n++}`;
        const before = o.before ?? base;
        await p.show(1100, [pad(key, [...before.slice(0, -1), nowStroke(5)])]);
        await p.show(1100, [pad(key, before)]);
        if (!gpu) assert.equal((await drawings(key)).at(-1)!.kind, 'kept', `${what}: the picture was in use before`);
        const count = (await drawings(key)).length;
        await p.show(o.width ?? 1100, [pad(key, after, o.props), pad(`/fresh-${n}`, after, o.props)], { colors: o.colors ?? COLORS, scale: o.scale ?? 1 });
        if (o.wait !== undefined) await new Promise((r) => setTimeout(r, o.wait));
        const since = (await drawings(key)).slice(count);
        assert.ok(since.length > 0, `${what}: drawn again`);
        if (o.whole !== false) assert.equal(since[0]!.kind, 'whole', `${what}: drawn whole`);
        if (o.compare === false) {
          // Drawn over what it drew before, as the canvas has always drawn on such a background: its pixels hold earlier drawings, unlike a canvas of its own.
          await p.show(o.width ?? 1100, [pad(key, [...after.slice(0, -1), nowStroke(8)], o.props)], { colors: o.colors ?? COLORS, scale: o.scale ?? 1 });
          assert.ok((await drawings(key)).slice(count).every((d) => d.kind === 'whole'), `${what}: every drawing whole`);
          return;
        }
        const r = await p.value<{ differ: number; inked: number }>(`window.__compare(${JSON.stringify(key)}, '/fresh-${n}')`);
        assert.ok(r.inked > 3000, `${what}: there is ink to compare (${r.inked} pixels)`);
        assert.equal(r.differ, 0, `${what}: the same pixels as drawn whole`);
      };
      const without = (i: number): Json[] => base.filter((_, j) => j !== i);
      await check('a stroke taken off (an eraser)', without(7));
      await check('the last kept stroke taken off (undo)', without(base.length - 2));
      await check('every stroke taken off (clear), with the pen still down', [{ ...ink(1, 200, 5)[0]!, strokeWidth: 0.03 }, nowStroke(7)]);
      await check('a stroke put in before the end', [...strokes.slice(0, 3), ink(1, 30, 77)[0]!, ...strokes.slice(3), nowStroke(7)]);
      await check('a stroke before the end that changed its color', base.map((s, i) => (i === 4 ? { ...(s as Record<string, Json>), stroke: 'accent' } : s)));
      await check('a shape that is not fully opaque', [{ ...(strokes[0] as Record<string, Json>), opacity: 0.5 }, ...strokes.slice(1), nowStroke(7)]);
      await check('the stroke being drawn not fully opaque', [...strokes, { ...nowStroke(7), opacity: 0.99 }]);
      await check('a text in the scene', [{ kind: 'text', x: 0.5, y: 0.1, text: 'Notes', size: 0.05 }, ...strokes, nowStroke(7)]);
      await check('a color token of the design changed', [...strokes, nowStroke(7)], { colors: { ...COLORS, rose: '#5a3e9b' } });
      await check('the dark mode', [...strokes, nowStroke(7)], { colors: DARK });
      await check('the background changed', [...strokes, nowStroke(7)], { props: { background: 'rose' } });
      await check('a background that lets what is under it show through', [...strokes, nowStroke(7)], { colors: { ...COLORS, surface: '#ffffff80' }, compare: false });
      await check('the canvas is narrower', [...strokes, nowStroke(7)], { width: 640 });
      await check('the screen is denser', [...strokes, nowStroke(7)], { scale: 2 });
      // An image under the ink is given a moment after it is first drawn: the drawing once it is there is whole.
      const image: Json = { kind: 'image', x: 0.3, y: 0.3, width: 0.4, height: 0.4, source: 'oad-file:picture' };
      const key = '/image';
      await p.show(1100, [pad(key, [image, ...strokes, nowStroke(5)])]);
      await p.show(1100, [pad(key, [image, ...strokes, nowStroke(6)])]);
      if (!gpu) assert.equal((await drawings(key)).at(-1)!.kind, 'kept', 'before the picture is there, the kept picture is in use');
      const count = (await drawings(key)).length;
      await new Promise((r) => setTimeout(r, 900));
      const since = (await drawings(key)).slice(count);
      assert.equal(since.length, 1, 'the image was given: drawn once again');
      assert.equal(since[0]!.kind, 'whole', 'once the image is there, the scene is drawn whole');
      await check('an image given, under the ink', [image, ...strokes, nowStroke(7)], { before: [image, ...strokes, nowStroke(6)], whole: false, wait: 900 });
    } finally {
      await p.browser.stop();
    }
  });
}
