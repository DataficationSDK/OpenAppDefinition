/**
 * A choice drawn as a palette and a canvas drawn as one card with its title
 * bar and its tools, measured in a real browser: the painter is bundled with
 * the page, hand-built trees are drawn in headless Chrome, their boxes are
 * read back, and keys and presses are sent as a person sends them. Runs only
 * when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { build } from 'esbuild';
import type { Json, ViewNode } from '@openappdefinition/view';
import { pkg } from './helpers.ts';
import { node } from './paint-helpers.ts';

const CHROME = process.env['OAD_CHROME'];
const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to measure the drawing in a real browser' : false;

/** The page: draws the tree it is given with the real painter, and records every event and input it sends. */
const ENTRY = `
import { createHostRoot, mount } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
let tree = null;
const listeners = new Set();
window.__sent = [];
const session = {
  current: () => tree,
  subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  event: async (key, name, payload) => { window.__sent.push({ kind: 'event', key, name, payload }); return { ok: true }; },
  input: async (key, prop, value) => { window.__sent.push({ kind: 'input', key, prop, value }); return { ok: true }; }, back: async () => ({ ok: true }), setMode: async () => ({ ok: true }),
  chooseSection: async () => ({ ok: true }), answer: async () => ({ ok: true }), setShown: async () => ({ ok: true }), dispose: async () => {},
};
const root = createHostRoot(document.getElementById('stage'), { mode: 'light' });
let mounted;
window.__show = (surface) => { tree = surface; if (mounted === undefined) mounted = mount(session, root, { onRenderError: (e) => console.error(e.message) }); else for (const l of [...listeners]) l(tree); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 50)))); };
window.__q = (key) => [...root.app.querySelectorAll('[data-oad-key]')].find((e) => e.getAttribute('data-oad-key') === key);
window.__active = () => { const a = root.app.getRootNode().activeElement; return a ? { value: a.value ?? null, name: a.closest('label') ? a.closest('label').textContent : '', focusRing: a.closest('label') ? getComputedStyle(a.closest('label')).outlineStyle : '' } : null; };
window.__box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
`;

class Protocol {
  private id = 0;
  private buffer = '';
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private readonly input: Writable;
  constructor(input: Writable, output: Readable) {
    this.input = input;
    output.setEncoding('utf8');
    output.on('data', (chunk: string) => {
      this.buffer += chunk;
      let i: number;
      while ((i = this.buffer.indexOf('\0')) >= 0) {
        const msg = JSON.parse(this.buffer.slice(0, i)) as { id?: number; result?: unknown; error?: { message: string } };
        this.buffer = this.buffer.slice(i + 1);
        if (msg.id === undefined) continue;
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error !== undefined) p?.reject(new Error(msg.error.message));
        else p?.resolve(msg.result);
      }
    });
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = ++this.id;
    this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    return new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
  }
}

let dir = '';
let server: Server | undefined;
let chrome: ChildProcess | undefined;
let cdp: Protocol;
let session = '';

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-drawing-browser-'));
  writeFileSync(join(dir, 'entry.js'), ENTRY);
  await build({ entryPoints: [join(dir, 'entry.js')], bundle: true, format: 'esm', platform: 'browser', outfile: join(dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0}</style></head><body><div id="stage"></div><script type="module" src="page.js"></script></body></html>';
  const page = readFileSync(join(dir, 'page.js'));
  server = createServer((req, res) => {
    if (req.url === '/page.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(page);
    else if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html' }).end(html);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  chrome = spawn(CHROME!, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  cdp = new Protocol(chrome.stdio[3] as Writable, chrome.stdio[4] as Readable);
  const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
  session = (await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await cdp.send('Page.enable', {}, session);
  await cdp.send('Runtime.enable', {}, session);
  await size(1280);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` }, session);
  for (let i = 0; i < 200 && (await evaluate('typeof window.__show === "function"').catch(() => false)) !== true; i++) await new Promise((r) => setTimeout(r, 50));
});

after(async () => {
  if (chrome !== undefined) {
    await cdp.send('Browser.close').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
  }
  await new Promise<void>((r) => (server === undefined ? r() : server.close(() => r())));
  // The browser's helper processes can still write into the profile for a moment after it ends.
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function evaluate<T = unknown>(expression: string): Promise<T> {
  const r = await cdp.send<{ result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails !== undefined) throw new Error(String(r.exceptionDetails.exception?.description ?? 'the page failed'));
  return r.result.value as T;
}

async function size(width: number, height = 900): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 }, session);
}

const COLORS = { surface: '#ffffff', text: '#16181d', accent: '#0f6e6e', danger: '#9c2f14', rose: '#c2185b' };

/** Draws `nodes` in a stack as the view's body, with the given colors as the design's. */
async function show(width: number, nodes: ViewNode[], colors: Record<string, string> = COLORS, height = 900): Promise<void> {
  await size(width, height);
  const root = node('stack', {}, { key: '/root', children: nodes });
  const surface = { revision: Date.now(), ended: false, end: null, sections: null, navigation: null, views: [{ visit: 1, position: 0, view: 'home', title: 'Home', root, modal: null }], depth: 1, canGoBack: false, shown: 1, questions: [], design: { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: colors, space: {}, type: {}, radius: {}, motion: {} } }, diagnostics: [] };
  await evaluate(`window.__show(${JSON.stringify(surface)})`);
}

interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }
const box = (key: string, selector = ''): Promise<Box> => evaluate<Box>(`window.__box(${selector === '' ? `window.__q(${JSON.stringify(key)})` : `window.__q(${JSON.stringify(key)}).querySelector(${JSON.stringify(selector)})`})`);
const sent = (): Promise<{ kind: string; key: string; name?: string; prop?: string; payload?: Record<string, Json>; value?: Json }[]> => evaluate('window.__sent');
const clear = (): Promise<unknown> => evaluate('window.__sent.length = 0');

async function click(x: number, y: number): Promise<void> {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, session);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, session);
  await new Promise((r) => setTimeout(r, 80));
}

async function key(name: 'Tab' | 'ArrowRight' | 'ArrowLeft' | 'ArrowDown'): Promise<void> {
  const code = { Tab: 9, ArrowLeft: 37, ArrowRight: 39, ArrowDown: 40 }[name];
  for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }, session);
  await new Promise((r) => setTimeout(r, 80));
}

const COLOR_OPTIONS = [['text', 'Black'], ['accent', 'Teal'], ['danger', 'Red'], ['rose', 'Rose'], ['plum', 'Plum']].map(([v, l]) => ({ value: v!, label: l!, swatch: v! }));
const TOOL_OPTIONS = [['pointer', 'Select'], ['edit', 'Pen'], ['eraser', 'Eraser'], ['line', 'Line'], ['rectangle', 'Rectangle'], ['ellipse', 'Ellipse'], ['text', 'Text'], ['fill', 'Fill'], ['hand', 'Move']].map(([v, l]) => ({ value: v!, label: l!, icon: v! }));
const choice = (key: string, label: string, options: Json[], value: Json): ViewNode => node('choice', { label, options, value }, { key, events: ['change'], writable: { value: 'bound' } });
const iconButton = (key: string, label: string, icon: string): ViewNode => node('button', { label, icon, iconOnly: true, emphasis: 'low' }, { key, events: ['press'], handled: ['press'] });
function canvas(key: string, opts: { actions?: boolean; tools?: number } = {}): ViewNode {
  const n = node('canvas', { label: 'Board', aspect: 2, scene: [{ kind: 'circle', x: 0.5, y: 0.5, r: 0.1, fill: 'rose' }] }, { key, events: ['pointer'], handled: ['pointer'] });
  const slots: ViewNode['slots'] = {};
  if (opts.actions === true) slots['actions'] = [{ id: '', nodes: [node('stack', { direction: 'horizontal' }, { key: `${key}/a`, children: [iconButton(`${key}/undo`, 'Undo', 'undo'), iconButton(`${key}/clear`, 'Clear', 'delete')] })] }];
  if (opts.tools !== undefined) slots['tools'] = [{ id: '', nodes: [node('stack', {}, { key: `${key}/t`, children: [choice(`${key}/tool`, 'Tool', TOOL_OPTIONS.slice(0, opts.tools) as Json[], 'edit'), choice(`${key}/color`, 'Pen color', COLOR_OPTIONS.slice(0, 4) as Json[], 'accent')] })] }];
  return { ...n, slots };
}

test('the pointer positions a canvas sends are fractions of its surface alone, with a title bar and a tool strip beside or above it; the surface keeps its aspect', { skip: SKIP, timeout: 120_000 }, async () => {
  for (const [width, height] of [[1280, 900], [1100, 500], [700, 900], [390, 844]] as const) {
    for (const opts of [{}, { actions: true }, { actions: true, tools: 6 }, { tools: 9 }]) {
      const what = `${width} by ${height}, ${JSON.stringify(opts)}`;
      await show(width, [canvas('/c', opts)], COLORS, height);
      await clear();
      const board = await box('/c', 'canvas');
      // Within the pixel a border takes from the height of a surface drawn without a card, as before.
      assert.ok(Math.abs(board.width / 2 - board.height) <= 1.5, `${what}: the surface keeps its aspect (${board.width} by ${board.height})`);
      await click(board.left + board.width * 0.25, board.top + board.height * 0.75);
      const pointer = (await sent()).filter((e) => e.kind === 'event' && e.name === 'pointer');
      assert.deepEqual(pointer.map((e) => e.payload!['phase']), ['down', 'up'], what);
      for (const e of pointer) {
        assert.ok(Math.abs(Number(e.payload!['x']) - 0.25) < 0.005, `${what}: x is ${String(e.payload!['x'])}`);
        assert.ok(Math.abs(Number(e.payload!['y']) - 0.75) < 0.005, `${what}: y is ${String(e.payload!['y'])}`);
      }
      const card = await box('/c', '.oad-c-canvas-card');
      const carded = await evaluate<boolean>(`window.__q('/c').querySelector('.oad-c-canvas-card').hasAttribute('data-card')`);
      assert.equal(carded, Object.keys(opts).length > 0, `${what}: drawn as a card`);
      if (opts.actions === true) {
        const head = await box('/c', '.oad-c-head');
        assert.ok(Math.abs(head.left - card.left - 1) < 0.5 && Math.abs(card.right - head.right - 1) < 0.5, `${what}: the bar is as wide as the card`);
        assert.ok(head.bottom <= board.top + 0.5, `${what}: the bar is above the surface`);
        await clear();
        await click(head.left + 40, head.top + head.height / 2);
        assert.deepEqual((await sent()).filter((e) => e.name === 'pointer'), [], `${what}: a press on the bar is not a press on the surface`);
      }
      if (opts.tools !== undefined) {
        const strip = await box('/c', '.oad-c-canvas-tools');
        if (width >= 700) {
          assert.ok(strip.right <= board.left + 0.5, `${what}: the strip is beside the surface`);
          assert.ok(Math.abs(card.width - 2 - strip.width - board.width) < 1, `${what}: the card is as wide as strip and surface`);
        } else {
          assert.ok(strip.bottom <= board.top + 0.5, `${what}: the strip is above the surface`);
          assert.ok(Math.abs(strip.width - board.width) < 1, `${what}: the strip is as wide as the surface`);
        }
        await clear();
        await click(strip.left + strip.width - 3, strip.bottom - 3);
        assert.deepEqual((await sent()).filter((e) => e.name === 'pointer'), [], `${what}: a press on the strip is not a press on the surface`);
      } else {
        assert.equal(await evaluate(`!!window.__q('/c').querySelector('.oad-c-canvas-tools')`), false, `${what}: no strip`);
      }
      assert.ok((await evaluate<number>('document.documentElement.scrollWidth')) <= width, `${what}: nothing overflows`);
    }
  }
});

test('a palette is one radio group: one tab stop, arrow keys move and choose, keyboard focus is shown, and each option is named by its label', { skip: SKIP, timeout: 60_000 }, async () => {
  await show(1280, [choice('/colors', 'Pen color', COLOR_OPTIONS as Json[], 'accent'), choice('/tools', 'Tool', TOOL_OPTIONS.slice(0, 6) as Json[], 'edit')]);
  await clear();
  await key('Tab');
  let active = await evaluate<{ value: string; name: string; focusRing: string }>('window.__active()');
  assert.deepEqual(active, { value: 'accent', name: 'Teal', focusRing: 'solid' }, 'Tab reaches the picked color');
  await key('ArrowRight');
  assert.deepEqual((await sent()).at(-1), { kind: 'input', key: '/colors', prop: 'value', value: 'danger' });
  await key('Tab');
  active = await evaluate('window.__active()');
  assert.deepEqual(active, { value: 'edit', name: 'Pen', focusRing: 'solid' }, 'the next Tab leaves the colors and reaches the picked tool');
  await key('ArrowLeft');
  assert.deepEqual((await sent()).at(-1), { kind: 'input', key: '/tools', prop: 'value', value: 'pointer' });
});

test('a color dot has one small size whatever the column, the picked one is ringed, the row takes only the width of its dots and wraps on a phone', { skip: SKIP, timeout: 60_000 }, async () => {
  const twelve = Array.from({ length: 12 }, (_, i) => ({ value: `c${i}`, label: `Color ${i + 1}`, swatch: i % 2 === 0 ? 'accent' : 'surface' }));
  for (const width of [1280, 390]) {
    await show(width, [choice('/colors', 'Pen color', twelve, 'c1'), choice('/tools', 'Tool', TOOL_OPTIONS.slice(0, 6) as Json[], 'edit')]);
    const dots = await evaluate<Box[]>(`[...window.__q('/colors').querySelectorAll('.oad-c-dot')].map(window.__box)`);
    const items = await evaluate<Box[]>(`[...window.__q('/colors').querySelectorAll('.oad-c-palette-item')].map(window.__box)`);
    for (const d of dots) assert.deepEqual([d.width, d.height], [24, 24]);
    for (const it of items) assert.deepEqual([it.width, it.height], [44, 44]);
    const tools = await evaluate<Box[]>(`[...window.__q('/tools').querySelectorAll('.oad-c-palette-item')].map(window.__box)`);
    for (const t of tools) assert.deepEqual([t.width, t.height], [44, 44]);
    const ring = await evaluate<string[]>(`[...window.__q('/colors').querySelectorAll('.oad-c-dot')].map((d) => getComputedStyle(d).outlineStyle)`);
    assert.deepEqual(ring.map((r, i) => [i, r]).filter(([, r]) => r !== 'none'), [[1, 'solid']]);
    const row = await box('/colors', '.oad-c-palette-row');
    const lines = new Set(items.map((i) => i.top)).size;
    if (width === 1280) {
      assert.equal(lines, 1);
      assert.equal(row.width, 12 * 44, 'the row is as wide as its dots');
    } else assert.ok(lines > 1, 'the row wraps');
    assert.ok((await evaluate<number>('document.documentElement.scrollWidth')) <= width, `${width}: nothing overflows`);
  }
});

test('a dot shows the color its design gives the name, as a canvas paints it, a color the design adds included, in each mode', { skip: SKIP, timeout: 60_000 }, async () => {
  const pixel = async (): Promise<number[]> => evaluate<number[]>(`(() => { const c = window.__q('/c').querySelector('canvas'); const g = c.getContext('2d'); return [...g.getImageData(Math.round(c.width / 2), Math.round(c.height / 2), 1, 1).data].slice(0, 3); })()`);
  const dot = (i: number): Promise<string> => evaluate<string>(`getComputedStyle(window.__q('/colors').querySelectorAll('.oad-c-dot')[${i}]).backgroundColor`);
  await show(1280, [choice('/colors', 'Pen color', COLOR_OPTIONS as Json[], 'rose'), canvas('/c')]);
  assert.equal(await dot(3), 'rgb(194, 24, 91)');
  assert.deepEqual(await pixel(), [194, 24, 91]);
  assert.equal(await dot(4), 'rgb(15, 110, 110)', 'a name the design does not have falls back to accent, as a canvas fill does');
  await show(1280, [choice('/colors', 'Pen color', COLOR_OPTIONS as Json[], 'rose'), canvas('/c')], { ...COLORS, surface: '#1b1e24', text: '#e9ebef', accent: '#4db6ae', rose: '#f48fb1' });
  assert.equal(await dot(3), 'rgb(244, 143, 177)');
  assert.deepEqual(await pixel(), [244, 143, 177]);
});

test('the tool strip: one column up to eight tools, two above that and the colors in the same columns; labels are names only; the strip is a group named for the canvas', { skip: SKIP, timeout: 60_000 }, async () => {
  for (const [count, columns] of [[8, 1], [9, 2]] as const) {
    await show(1280, [canvas('/c', { actions: true, tools: count })]);
    const lefts = await evaluate<number[]>(`[...window.__q('/c/tool').querySelectorAll('.oad-c-palette-item')].map((e) => e.getBoundingClientRect().left)`);
    assert.equal(new Set(lefts).size, columns, `${count} tools`);
    const dotLefts = await evaluate<number[]>(`[...window.__q('/c/color').querySelectorAll('.oad-c-palette-item')].map((e) => e.getBoundingClientRect().left)`);
    assert.equal(new Set(dotLefts).size, columns, `${count} tools: the colors share the columns`);
    assert.equal(await evaluate(`window.__q('/c').querySelector('.oad-c-canvas-tools').getAttribute('role')`), 'group');
    assert.equal(await evaluate(`window.__q('/c').querySelector('.oad-c-canvas-tools').getAttribute('aria-label')`), 'Tools for Board');
    const legend = await box('/c/tool', 'legend');
    assert.ok(legend.width <= 1 && legend.height <= 1, 'the label is not drawn');
    assert.equal(await evaluate(`window.__q('/c/tool').querySelector('fieldset').getAttribute('aria-labelledby') === window.__q('/c/tool').querySelector('legend').id`), true);
  }
});

test('in a row, a palette of symbols is as tall as a text field and a button beside it, and lines up with them, each symbol still a whole press target', { skip: SKIP, timeout: 60_000 }, async () => {
  const field = node('textInput', { label: 'Name', value: 'Front garden' }, { key: '/name', events: ['change'], writable: { value: 'bound' } });
  const save = node('button', { label: 'Save', emphasis: 'high' }, { key: '/save', events: ['press'], handled: ['press'] });
  for (const align of ['end', 'stretch']) {
    const row = node('stack', { direction: 'horizontal', align }, { key: '/row', children: [field, choice('/tools', 'Tool', TOOL_OPTIONS.slice(0, 4) as Json[], 'edit'), choice('/colors', 'Ink', COLOR_OPTIONS.slice(0, 4) as Json[], 'accent'), save] });
    await show(1280, [row]);
    const input = await box('/name', 'input');
    const tools = await box('/tools', '.oad-c-palette-row');
    const button = await evaluate<Box>(`window.__box(window.__q('/save').matches('button') ? window.__q('/save') : window.__q('/save').querySelector('button'))`);
    assert.deepEqual([tools.top, tools.bottom], [input.top, input.bottom], `${align}: the symbols line up with the text field`);
    assert.equal(tools.height, button.height, `${align}: as tall as the button`);
    const items = await evaluate<Box[]>(`[...window.__q('/tools').querySelectorAll('.oad-c-palette-item')].map(window.__box)`);
    for (const it of items) assert.ok(it.width >= 44 && it.height >= 44, `${align}: a symbol is ${it.width} by ${it.height}`);
    // The picked symbol is drawn raised inside its press target.
    const raised = await evaluate<{ inset: string; shadow: string }>(`(() => { const s = getComputedStyle(window.__q('/tools').querySelector('.oad-c-palette-item[data-checked]'), '::before'); return { inset: s.inset, shadow: s.boxShadow }; })()`);
    assert.equal(raised.inset, '2px');
    assert.notEqual(raised.shadow, 'none');
  }
});

test('a strip of tools taller than its surface shows a cue only at the side that hides more, and the arrow keys bring the chosen tool into view', { skip: SKIP, timeout: 60_000 }, async () => {
  const strip = (aspect: number): ViewNode => {
    const n = node('canvas', { label: 'Board', aspect, scene: [] }, { key: '/c', events: ['pointer'], handled: ['pointer'] });
    const tools = node('stack', {}, { key: '/c/t', children: [choice('/c/tool', 'Tool', TOOL_OPTIONS as Json[], 'pointer'), choice('/c/color', 'Pen color', COLOR_OPTIONS as Json[], 'accent')] });
    return { ...n, slots: { tools: [{ id: '', nodes: [tools] }] } };
  };
  const edges = (): Promise<{ scrolls: boolean; above: boolean; below: boolean; top: number; image: string }> =>
    evaluate(`(() => { const t = window.__q('/c').querySelector('.oad-c-canvas-tools'); return { scrolls: t.hasAttribute('data-scrolls'), above: t.hasAttribute('data-more-above'), below: t.hasAttribute('data-more-below'), top: t.scrollTop, image: getComputedStyle(t).backgroundImage }; })()`);
  // A strip that fits beside its surface scrolls not and shows no cue.
  await show(1280, [strip(1.5)]);
  let e = await edges();
  assert.deepEqual([e.scrolls, e.above, e.below, e.image], [false, false, false, 'none']);
  // A low surface: the strip scrolls, and at its top only the end below is marked.
  await show(1280, [strip(4)]);
  e = await edges();
  assert.deepEqual([e.scrolls, e.above, e.below], [true, false, true]);
  assert.match(e.image, /linear-gradient/);
  // The arrow keys move through the tools; each one chosen is in view, inside the strip.
  await evaluate(`window.__q('/c/tool').querySelector('input:checked').focus()`);
  for (let i = 1; i < TOOL_OPTIONS.length; i++) {
    await key('ArrowDown');
    const inView = await evaluate<{ value: string; item: Box; strip: Box }>(`(() => { const a = window.__q('/c').getRootNode().activeElement; return { value: a.value, item: window.__box(a.closest('label')), strip: window.__box(window.__q('/c').querySelector('.oad-c-canvas-tools')) }; })()`);
    assert.equal(inView.value, (TOOL_OPTIONS[i] as { value: string }).value);
    assert.ok(inView.item.top >= inView.strip.top - 0.5 && inView.item.bottom <= inView.strip.bottom + 0.5, `${inView.value} is in view: ${JSON.stringify(inView)}`);
  }
  assert.equal((await sent()).filter((s) => s.kind === 'input' && s.key === '/c/tool').at(-1)?.value, (TOOL_OPTIONS.at(-1) as { value: string }).value);
  // Scrolled to its end, only the side above is marked; in the middle, both.
  await evaluate(`(() => { const t = window.__q('/c').querySelector('.oad-c-canvas-tools'); t.scrollTop = t.scrollHeight; })()`);
  await new Promise((r) => setTimeout(r, 100));
  e = await edges();
  assert.deepEqual([e.above, e.below], [true, false]);
  await evaluate(`(() => { const t = window.__q('/c').querySelector('.oad-c-canvas-tools'); t.scrollTop = (t.scrollHeight - t.clientHeight) / 2; })()`);
  await new Promise((r) => setTimeout(r, 100));
  e = await edges();
  assert.deepEqual([e.above, e.below], [true, true]);
  // The cue is drawn behind the tools: a press at the edge reaches the tool there.
  const last = await evaluate<Box>(`(() => { const t = window.__q('/c').querySelector('.oad-c-canvas-tools'); const items = [...t.querySelectorAll('.oad-c-palette-item')]; const r = t.getBoundingClientRect(); const edge = items.find((i) => { const b = i.getBoundingClientRect(); return b.top < r.bottom - 4 && b.bottom > r.bottom - 4; }); return edge ? window.__box(edge) : null; })()`);
  if (last !== null) {
    await clear();
    const stripBox = await box('/c', '.oad-c-canvas-tools');
    await click(last.left + last.width / 2, stripBox.bottom - 4);
    assert.equal((await sent()).filter((s) => s.kind === 'input').length, 1, 'the tool under the cue takes the press');
  }
});
