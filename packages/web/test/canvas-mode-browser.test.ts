/**
 * The colors of a canvas in the page's mode, drawn in headless Chrome by the
 * real painter on a root that follows the system's mode, once filling pixels
 * on the processor and once where it may use the graphics card, with a
 * design that carries its modes as the hosts give it. On a dark page every
 * token of a scene and its ground is drawn in its dark value, and the scene
 * follows a change of the system's mode and of the host's own switch while
 * it is open; `mode` keeps a scene in one mode whatever the page's; a
 * palette among the tools shows each color as the scene draws it; a heavy
 * scene lets its kept picture go when the mode changes and then keeps one
 * in the new mode, giving exactly the pixels of the scene drawn whole. Runs
 * only when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import type { Json, ViewNode } from '@openappdefinition/view';
import { pkg, repo } from './helpers.ts';
import { Browser, CHROME, SKIP, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { node } from './paint-helpers.ts';
import { COLORS, DARK, DOTS, INK, LIGHT, SPOTS, readCanvases } from './canvas-mode-fixture.ts';
import type { Read } from './canvas-mode-fixture.ts';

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
const root = createHostRoot(document.getElementById('stage'));
window.__root = root;
let mounted;
const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 40))));
window.__settle = settle;
window.__show = (surface) => { tree = surface; if (mounted === undefined) mounted = mount(session, root, { onRenderError: (e) => console.error(e.message) }); else for (const l of [...listeners]) l(tree); return settle(); };
const board = (key) => [...root.app.querySelectorAll('[data-oad-key]')].find((e) => e.getAttribute('data-oad-key') === key).querySelector('canvas');
const drawLog = new WeakMap();
const P = CanvasRenderingContext2D.prototype;
const fillRect = P.fillRect, drawImage = P.drawImage;
const begin = (c, kind) => { const l = drawLog.get(c) ?? []; l.push(kind); drawLog.set(c, l); };
P.fillRect = function (...a) { if (this.canvas.isConnected && a[0] === 0 && a[1] === 0 && a[2] === this.canvas.width && a[3] === this.canvas.height) begin(this.canvas, 'whole'); return fillRect.apply(this, a); };
P.drawImage = function (...a) { if (this.canvas.isConnected && a.length === 3 && a[0] instanceof HTMLCanvasElement && this.globalCompositeOperation === 'copy') begin(this.canvas, 'kept'); return drawImage.apply(this, a); };
window.__drawings = (key) => drawLog.get(board(key)) ?? [];
const pixels = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
window.__compare = (a, b) => { const ca = board(a), cb = board(b); if (ca.width !== cb.width || ca.height !== cb.height) return -1; const x = pixels(ca), y = pixels(cb); let n = 0; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++; return n; };
`;

const design = JSON.parse(readFileSync(join(repo, 'catalogs/core/default.oaddesign.json'), 'utf8')) as { id: string; version: string; tokens: Record<string, unknown>; modes: Record<string, unknown> };
/** The design as the hosts hand it to a page: the base tokens, no mode asked, and every mode the design offers. */
const WITH_MODES = { id: design.id, version: design.version, mode: null, tokens: design.tokens, modes: design.modes };

let dir = '';
let served: Served | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-canvas-mode-'));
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
  show: (nodes: ViewNode[], surfaceDesign?: Record<string, unknown>) => Promise<void>;
  value: <T>(e: string) => Promise<T>;
  scheme: (mode: 'light' | 'dark') => Promise<void>;
  read: () => Promise<Record<string, Read>>;
}

async function page(gpu: boolean, mode: 'light' | 'dark'): Promise<Page> {
  const browser = await Browser.start(CHROME!, 1280, 900, { gpu });
  const value = async <T>(e: string): Promise<T> => (await browser.value(e)) as T;
  const scheme = async (m: 'light' | 'dark'): Promise<void> => {
    await browser.colorScheme(m);
    await value('window.__settle ? window.__settle() : true');
  };
  await browser.colorScheme(mode);
  await browser.send('Page.navigate', { url: `${served!.origin}/page/` });
  for (let i = 0; i < 200 && (await browser.value('typeof window.__show === "function"').catch(() => false)) !== true; i++) await new Promise((r) => setTimeout(r, 50));
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1400, deviceScaleFactor: 1, mobile: false });
  let revision = 1;
  const show = async (nodes: ViewNode[], surfaceDesign: Record<string, unknown> = WITH_MODES): Promise<void> => {
    const root = node('stack', {}, { key: '/root', children: nodes });
    const surface = { revision: revision++, ended: false, end: null, sections: null, navigation: null, views: [{ visit: 1, position: 0, view: 'home', title: 'Home', root, modal: null }], depth: 1, canGoBack: false, shown: 1, questions: [], design: surfaceDesign, diagnostics: [] };
    await value(`window.__show(${JSON.stringify(surface)})`);
  };
  const read = async (): Promise<Record<string, Read>> => value<Record<string, Read>>(readCanvases('document'));
  return { browser, show, value, scheme, read };
}

const BLOCKS: Json[] = [
  { kind: 'rect', x: 0.05, y: 0.2, width: 0.2, height: 0.6, fill: 'text' },
  { kind: 'rect', x: 0.3, y: 0.2, width: 0.2, height: 0.6, fill: 'accent' },
  { kind: 'rect', x: 0.55, y: 0.2, width: 0.2, height: 0.6, fill: 'category1' },
];
const PALETTE_OPTIONS: Json[] = [
  { value: 'text', label: 'Black', swatch: 'text' },
  { value: 'accent', label: 'Teal', swatch: 'accent' },
  { value: 'danger', label: 'Red', swatch: 'danger' },
];
const palette = (key: string): ViewNode => node('choice', { label: 'Pen color', options: PALETTE_OPTIONS, value: 'text' }, { key, events: ['change'], writable: { value: 'bound' } });
const small = (key: string, label: string, extra: Record<string, Json> = {}, tools = false): ViewNode => {
  const n = node('canvas', { label, aspect: 4, scene: BLOCKS, ...extra }, { key });
  return tools ? { ...n, slots: { tools: [{ id: '', nodes: [palette(`${key}/color`)] }] } } : n;
};
/** The board's scene: the strokes given, each a straight path across it. */
const strokes = (ink: readonly { id: string; color: string; points: { x: number; y: number }[] }[]): Json[] => ink.map((s) => ({ kind: 'path', id: s.id, points: s.points, stroke: s.color, strokeWidth: 0.006 }));
const ADDED = (n: number) => ({ id: `added${n}`, color: 'text', points: [{ x: 0.1, y: Number((0.9 + n * 0.02).toFixed(3)) }, { x: 0.9, y: Number((0.9 + n * 0.02).toFixed(3)) }] });
const boardNode = (key: string, label: string, ink: readonly { id: string; color: string; points: { x: number; y: number }[] }[], tools = true): ViewNode => {
  const n = node('canvas', { label, aspect: 2, scene: strokes(ink) }, { key });
  return tools ? { ...n, slots: { tools: [{ id: '', nodes: [palette(`${key}/color`)] }] } } : n;
};

/** The colors expected at each spot of a small scene, in a mode. */
const smallSpots = (mode: 'light' | 'dark'): Record<string, string> => Object.fromEntries(Object.entries(SPOTS).map(([k, s]) => [k, COLORS[mode][s.name]]));

for (const gpu of [false, true]) {
  const where = gpu ? 'where it may use the graphics card' : 'on the processor';

  test(`${where}: on a dark page a scene draws every token and its ground in the dark values, a scene with mode light keeps the light ones, and each palette shows its scene's colors`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu, 'dark');
    try {
      await p.show([small('/follows', 'Follows the page', {}, true), small('/light', 'Always light', { mode: 'light' }, true), small('/dark', 'Always dark', { mode: 'dark' })]);
      assert.equal(await p.value(`window.__root.mode`), 'dark');
      const r = await p.read();
      assert.deepEqual(r['Follows the page']!.at, smallSpots('dark'));
      assert.deepEqual(r['Always light']!.at, smallSpots('light'));
      assert.deepEqual(r['Always dark']!.at, smallSpots('dark'));
      assert.deepEqual(r['Follows the page']!.dots, DOTS.map((n) => DARK[n]), 'the dot for text is light in a dark scene');
      assert.deepEqual(r['Always light']!.dots, DOTS.map((n) => LIGHT[n]));
      assert.equal(r['Follows the page']!.lightGround, 0, 'no pixel keeps the light ground');
    } finally {
      await p.browser.stop();
    }
  });

  test(`${where}: a scene follows a change of the system's mode and of the host's own switch while it is open, and a scene with a mode stays in it`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu, 'light');
    try {
      await p.show([small('/follows', 'Follows the page', {}, true), small('/light', 'Always light', { mode: 'light' }, true), small('/dark', 'Always dark', { mode: 'dark' }, true)]);
      let r = await p.read();
      assert.deepEqual(r['Follows the page']!.at, smallSpots('light'));
      assert.deepEqual(r['Always dark']!.at, smallSpots('dark'), 'a scene with mode dark is dark on a light page');
      assert.deepEqual(r['Always dark']!.dots, DOTS.map((n) => DARK[n]));
      await p.scheme('dark');
      r = await p.read();
      assert.deepEqual(r['Follows the page']!.at, smallSpots('dark'), 'after the system turned dark');
      assert.deepEqual(r['Follows the page']!.dots, DOTS.map((n) => DARK[n]));
      assert.deepEqual(r['Always light']!.at, smallSpots('light'));
      assert.deepEqual(r['Always light']!.dots, DOTS.map((n) => LIGHT[n]));
      await p.value(`(window.__root.setMode('light'), window.__settle())`);
      r = await p.read();
      assert.deepEqual(r['Follows the page']!.at, smallSpots('light'), "after the host's switch chose light");
      assert.deepEqual(r['Follows the page']!.dots, DOTS.map((n) => LIGHT[n]));
      assert.deepEqual(r['Always dark']!.at, smallSpots('dark'));
      await p.value(`(window.__root.setMode('dark'), window.__settle())`);
      r = await p.read();
      assert.deepEqual(r['Follows the page']!.at, smallSpots('dark'), "after the host's switch chose dark");
      assert.deepEqual(r['Always light']!.at, smallSpots('light'));
    } finally {
      await p.browser.stop();
    }
  });

  test(`${where}: a heavy scene lets its kept picture go when the mode changes, and the next stroke gives exactly the pixels of the scene drawn whole in the new mode`, { skip: SKIP, timeout: 120_000 }, async () => {
    const p = await page(gpu, 'light');
    try {
      // The reference holds from the start the scene the board ends with, so that both are drawn and read the same number of times.
      const ink = [...INK, ADDED(0), ADDED(1), ADDED(2)];
      const both = (board: typeof ink, ref: typeof ink): Promise<void> => p.show([boardNode('/board', 'Board', board), boardNode('/reference', 'Reference', ref)]);
      // Drawn in the light mode stroke by stroke, so that the board holds a picture of all but its last stroke.
      await both(INK, ink);
      await both([...INK, ADDED(0)], ink);
      await both([...INK, ADDED(0), ADDED(1)], ink);
      const lightLog = await p.value<string[]>(`window.__drawings('/board')`);
      if (!gpu) assert.equal(lightLog.at(-1), 'kept', `the board drew on its kept picture: ${lightLog.join(' ')}`);
      const before = lightLog.length;
      await p.scheme('dark');
      const changed = (await p.value<string[]>(`window.__drawings('/board')`)).slice(before);
      assert.deepEqual(changed, ['whole'], 'the change of mode drew the whole scene again');
      await both(ink, ink);
      const darkLog = (await p.value<string[]>(`window.__drawings('/board')`)).slice(before + 1);
      if (!gpu) assert.deepEqual(darkLog, ['kept'], 'the next stroke drew on a picture kept in the dark mode');
      assert.equal(await p.value(`window.__compare('/board', '/reference')`), 0, 'the board and the same scene drawn whole differ in no byte');
      let r = await p.read();
      assert.deepEqual(r['Board']!.at, { ground: DARK.surface, first: DARK.text, accent: DARK.accent, added: DARK.text });
      assert.equal(r['Board']!.lightGround, 0);
      assert.deepEqual(r['Board']!.dots, DOTS.map((n) => DARK[n]));
      // And back to light: the same again in the light values.
      await p.scheme('light');
      await both([...ink, ADDED(3)], [...ink, ADDED(3)]);
      assert.equal(await p.value(`window.__compare('/board', '/reference')`), 0, 'back in the light mode, the board and the scene drawn whole differ in no byte');
      r = await p.read();
      assert.deepEqual(r['Board']!.at, { ground: LIGHT.surface, first: LIGHT.text, accent: LIGHT.accent, added: LIGHT.text });
    } finally {
      await p.browser.stop();
    }
  });
}

test('on a dark page a design without a dark mode draws its base values, and a surface the session drew in the dark mode, carrying no modes, draws its own tokens', { skip: SKIP, timeout: 120_000 }, async () => {
  const p = await page(false, 'dark');
  try {
    await p.show([small('/follows', 'Follows the page', {}, true), small('/light', 'Always light', { mode: 'light' })], { ...WITH_MODES, modes: {} });
    let r = await p.read();
    assert.deepEqual(r['Follows the page']!.at, smallSpots('light'));
    assert.deepEqual(r['Follows the page']!.dots, DOTS.map((n) => LIGHT[n]));
    const darkTokens = { ...(design.tokens as Record<string, Record<string, unknown>>), color: { ...((design.tokens as Record<string, Record<string, unknown>>)['color'] ?? {}), ...(((design.modes['dark'] as Record<string, unknown>)['color'] as Record<string, unknown>) ?? {}) } };
    await p.show([small('/follows', 'Follows the page', {}, true)], { id: design.id, version: design.version, mode: 'dark', tokens: darkTokens });
    r = await p.read();
    assert.deepEqual(r['Follows the page']!.at, smallSpots('dark'));
    assert.deepEqual(r['Follows the page']!.dots, DOTS.map((n) => DARK[n]));
  } finally {
    await p.browser.stop();
  }
});
