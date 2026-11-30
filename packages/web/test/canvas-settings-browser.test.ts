/**
 * The settings bar at the foot of a canvas card, measured in a real browser:
 * a bar whose settings take more than one line lines up its captioned
 * settings (every caption as wide as the widest, every slider's value as wide
 * as the widest value a slider of the bar can show), so tracks that stand one
 * under the other start and end at the same place and a list under a slider
 * starts where the track starts; a bar that fits one line is drawn with each
 * setting at its natural width. The painter is bundled with the page,
 * hand-built trees and the Rosette example's own tree are drawn in headless
 * Chrome, and their boxes are read back. Runs only when OAD_CHROME holds the
 * path of a Chrome binary.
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
import { endChrome } from './playground-browser.ts';
import { disposeCodeRunner, loadExample, node } from './paint-helpers.ts';

const CHROME = process.env['OAD_CHROME'];
const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to measure the settings bar in a real browser' : false;

/** The page: draws the tree it is given with the real painter. */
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
let mounted;
window.__show = (surface) => { tree = surface; if (mounted === undefined) mounted = mount(session, root, { onRenderError: (e) => console.error(e.message) }); else for (const l of [...listeners]) l(tree); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 50)))); };
window.__bar = () => root.app.querySelector('.oad-c-canvas-settings');
window.__read = () => {
  const bar = window.__bar();
  const b = bar.getBoundingClientRect();
  const rel = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left - b.left, right: r.right - b.left, top: r.top - b.top, width: r.width }; };
  return { aligned: bar.hasAttribute('data-aligned'), width: b.width, items: [...bar.children].map((c) => ({ key: c.getAttribute('data-oad-key'), box: rel(c), caption: rel(c.querySelector(':is(.oad-label, legend)')), track: rel(c.querySelector('input[type=range]')), value: rel(c.querySelector('output')), select: rel(c.querySelector('select')), text: c.querySelector('.oad-label')?.textContent ?? '' })) };
};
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
  dir = mkdtempSync(join(tmpdir(), 'oad-settings-browser-'));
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
  await cdp.send('Runtime.enable', {}, session);
  await size(1280);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` }, session);
  for (let i = 0; i < 200 && (await evaluate('typeof window.__show === "function"').catch(() => false)) !== true; i++) await new Promise((r) => setTimeout(r, 50));
});

after(async () => {
  disposeCodeRunner();
  if (chrome !== undefined) await endChrome(chrome, () => cdp.send('Browser.close'));
  await new Promise<void>((r) => (server === undefined ? r() : server.close(() => r())));
  // The browser's helper processes can still write into the profile for a moment after it ends.
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function evaluate<T = unknown>(expression: string): Promise<T> {
  const r = await cdp.send<{ result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails !== undefined) throw new Error(String(r.exceptionDetails.exception?.description ?? 'the page failed'));
  return r.result.value as T;
}

async function size(width: number): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 }, session);
}

/** Lets a change of the window's size reach the page and its observers. */
async function settle(): Promise<void> {
  await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 50))))');
}

function surfaceOf(root: ViewNode | Record<string, unknown>, design?: unknown): Record<string, unknown> {
  return { revision: Date.now(), ended: false, end: null, sections: null, navigation: null, views: [{ visit: 1, position: 0, view: 'home', title: 'Home', root, modal: null }], depth: 1, canGoBack: false, shown: 1, questions: [], design: design ?? { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: {}, space: {}, type: {}, radius: {}, motion: {} } }, diagnostics: [] };
}

interface Rect { left: number; right: number; top: number; width: number }
interface Item { key: string; box: Rect; caption: Rect | null; track: Rect | null; value: Rect | null; select: Rect | null; text: string }
interface Bar { aligned: boolean; width: number; items: Item[] }
const read = (): Promise<Bar> => evaluate<Bar>('window.__read()');

const slider = (key: string, label: string, min: number, max: number, step: number, value: number): ViewNode => node('slider', { label, min, max, step, value }, { key, events: ['change'], writable: { value: 'bound' } });
const PAPER = ['Plain', 'Lined', 'Dots', 'Grid', 'Music', 'Blank'].map((label, i) => ({ value: `p${i}`, label }));

/** Three sliders with captions of different lengths and a list, after a tool strip of three tools. */
interface Options { ink?: string; hideSpacing?: boolean; size?: number; sizeMax?: number }

function settings(opts: Options = {}): ViewNode[] {
  const spacing = slider('/c/spacing', 'Line spacing', 0, 2, 0.25, 1);
  return [
    node('choice', { label: 'Tool', options: [['edit', 'Pen'], ['eraser', 'Eraser'], ['line', 'Line']].map(([v, l]) => ({ value: v!, label: l!, icon: v! })), value: 'edit' }, { key: '/c/tool', events: ['change'], writable: { value: 'bound' } }),
    slider('/c/size', 'Size', 1, opts.sizeMax ?? 12, 1, opts.size ?? 4),
    slider('/c/ink', opts.ink ?? 'Ink', 0, 100, 1, 80),
    opts.hideSpacing === true ? { ...spacing, hidden: true } : spacing,
    node('choice', { label: 'Paper', options: PAPER as Json[], value: 'p0' }, { key: '/c/paper', events: ['change'], writable: { value: 'bound' } }),
  ];
}

async function show(width: number, opts: Options = {}): Promise<void> {
  await size(width);
  const n = node('canvas', { label: 'Board', aspect: 1.6, scene: [{ kind: 'circle', x: 0.5, y: 0.5, r: 0.1, fill: 'accent' }] }, { key: '/c', events: ['pointer'], handled: ['pointer'] });
  const board = { ...n, slots: { tools: [{ id: '', nodes: [node('stack', {}, { key: '/c/t', children: settings(opts) })] }] } };
  await evaluate(`window.__show(${JSON.stringify(surfaceOf(node('stack', {}, { key: '/root', children: [board] })))})`);
}

const near = (a: number, b: number, what: string): void => assert.ok(Math.abs(a - b) < 0.05, `${what}: ${a} and ${b}`);
const lines = (bar: Bar): number => new Set(bar.items.filter((i) => i.box.width > 0).map((i) => Math.round(i.box.top))).size;
const sliders = (bar: Bar): Item[] => bar.items.filter((i) => i.track !== null);

/** Every track starts and ends where the first does, the list's box starts there too, and every caption is as wide as the first. */
function linedUp(bar: Bar, what: string, rtl = false): void {
  const tracks = sliders(bar);
  assert.ok(tracks.length >= 2, `${what}: sliders in the bar`);
  const first = tracks[0]!;
  // Captions that share a column of the bar: the first item of every line.
  const column = bar.items.filter((i) => Math.abs((rtl ? bar.width - i.box.right : i.box.left) - (rtl ? bar.width - first.box.right : first.box.left)) < 0.5);
  assert.ok(column.length >= 2, `${what}: two settings or more stand one under the other`);
  for (const i of column) {
    if (i.track !== null) {
      near(i.track.left, first.track!.left, `${what}: ${i.key} starts its track where ${first.key} does`);
      near(i.track.right, first.track!.right, `${what}: ${i.key} ends its track where ${first.key} does`);
    }
    if (i.select !== null) near(rtl ? i.select.right : i.select.left, rtl ? first.track!.right : first.track!.left, `${what}: the list starts where the tracks start`);
  }
  for (const i of bar.items.filter((x) => x.caption !== null)) near(i.caption!.width, first.caption!.width, `${what}: the caption of ${i.key} is as wide as the others`);
  for (const i of tracks) near(i.box.width, first.box.width, `${what}: ${i.key} is as wide as every other slider`);
}

test('a bar whose settings take more than one line lines up its captioned settings: tracks one under the other start and end at the same place, the list starts there, the captions are equally wide', { skip: SKIP, timeout: 60_000 }, async () => {
  for (const width of [600, 390]) {
    await show(width);
    const bar = await read();
    assert.ok(lines(bar) >= 2, `${width}: the bar takes two lines or more`);
    assert.equal(bar.aligned, true, `${width}: marked as lined up`);
    linedUp(bar, `${width}`);
    const caption = Math.max(...bar.items.filter((i) => i.caption !== null).map((i) => i.caption!.width));
    const longest = bar.items.find((i) => i.key === '/c/spacing')!;
    assert.ok(caption >= 60 && longest.track!.left - longest.caption!.right < 8.5, `${width}: the widest caption keeps its natural width and the gap of 8 pixels`);
    // The value column holds the widest value any slider of the bar can show: "1.75" of the line spacing.
    for (const i of sliders(bar)) near(i.value!.width, longest.value!.width, `${width}: the value of ${i.key} is as wide as the widest`);
    // Captions stay where a caption starts: at the start of the setting.
    for (const i of bar.items.filter((x) => x.caption !== null)) near(i.caption!.left, i.box.left, `${width}: ${i.key} begins with its caption`);
    assert.ok((await evaluate<number>('document.documentElement.scrollWidth')) <= width, `${width}: nothing scrolls sideways`);
  }
  // A slider whose value is dragged to a wider one moves no track.
  await show(390);
  const at = await read();
  await evaluate(`(() => { const i = window.__bar().querySelector('[data-oad-key="/c/size"] input'); i.value = '12'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await settle();
  const dragged = await read();
  assert.equal(dragged.items.find((i) => i.key === '/c/size')!.value === null, false);
  assert.deepEqual(dragged.items.map((i) => [i.track?.left, i.track?.right, i.select?.left]), at.items.map((i) => [i.track?.left, i.track?.right, i.select?.left]), 'the tracks stay where they were while a value changes');
});

test('right to left, with the person’s larger text, and with one captioned setting: the lined-up bar keeps its rules', { skip: SKIP, timeout: 60_000 }, async () => {
  try {
    await evaluate(`document.documentElement.dir = 'rtl'`);
    await show(390);
    const bar = await read();
    assert.equal(bar.aligned, true);
    linedUp(bar, 'right to left', true);
    for (const i of bar.items.filter((x) => x.caption !== null)) near(i.caption!.right, i.box.right, `right to left: ${i.key} begins with its caption, at its right`);
  } finally {
    await evaluate(`document.documentElement.dir = ''`);
  }
  try {
    await evaluate(`document.documentElement.style.fontSize = '24px'`);
    await show(390);
    const bar = await read();
    assert.equal(bar.aligned, true);
    linedUp(bar, 'larger text');
    assert.ok((await evaluate<number>('document.documentElement.scrollWidth')) <= 390, 'larger text: nothing scrolls sideways');
  } finally {
    await evaluate(`document.documentElement.style.fontSize = ''`);
  }
  // One captioned setting beside a switch, on two lines: its caption and its value keep their natural widths.
  await size(390);
  const n = node('canvas', { label: 'Board', aspect: 1.6, scene: [] }, { key: '/c', events: ['pointer'], handled: ['pointer'] });
  const toggle = node('toggle', { label: 'Snap to the grid of the paper', value: true }, { key: '/c/snap', events: ['change'], writable: { value: 'bound' } });
  const one = { ...n, slots: { tools: [{ id: '', nodes: [node('stack', {}, { key: '/c/t', children: [slider('/c/size', 'Size', 1, 12, 1, 4), toggle] })] }] } };
  await evaluate(`window.__show(${JSON.stringify(surfaceOf(node('stack', {}, { key: '/root', children: [one] })))})`);
  const bar = await read();
  assert.equal(lines(bar), 2, 'the slider and the switch take a line each');
  const size1 = bar.items.find((i) => i.key === '/c/size')!;
  near(size1.track!.left - size1.caption!.right, 8, 'the one caption keeps its natural width');
  assert.ok(size1.value!.width >= 17 && size1.value!.width < 19, `the value holds "12": ${size1.value!.width}`);
});

/** The boxes of the bar with a tool strip at 1280 pixels, read from the bar as it was drawn before captions were lined up. */
const ONE_LINE = {
  captions: [25.438, 17.906, 76.266, 35.109],
  items: [
    { key: '/c/size', box: [16, 194.75], track: [49.438, 169.438] },
    { key: '/c/ink', box: [218.75, 389.969], track: [244.656, 364.656] },
    { key: '/c/spacing', box: [413.969, 643.547], track: [498.234, 618.234] },
    { key: '/c/paper', box: [667.547, 796.656], select: [710.656, 796.656] },
  ],
};

test('a bar whose settings fit one line is drawn as it always was: each caption, track, value and list at its natural width', { skip: SKIP, timeout: 60_000 }, async () => {
  await show(1280);
  const bar = await read();
  assert.equal(lines(bar), 1, 'one line');
  assert.equal(bar.aligned, false, 'not marked');
  assert.deepEqual(await evaluate(`['--oad-settings-caption', '--oad-settings-value'].map((p) => window.__bar().style.getPropertyValue(p))`), ['', ''], 'no width is set on the bar');
  let left = 16;
  for (const i of bar.items) {
    near(i.box.left, left, `${i.key} follows the one before it after the gap of 24 pixels`);
    near(i.caption!.left, i.box.left, `${i.key} begins with its caption`);
    const control = i.track ?? i.select!;
    near(control.left, i.caption!.right + 8, `${i.key}: its control follows its caption after 8 pixels`);
    left = i.box.right + 24;
  }
  // With the fonts the numbers were taken in, every box is where it was, to a fraction of a pixel.
  if (bar.items.every((i, n) => Math.abs(i.caption!.width - ONE_LINE.captions[n]!) < 0.01)) {
    for (const [n, i] of bar.items.entries()) {
      const was = ONE_LINE.items[n]!;
      assert.equal(i.key, was.key);
      assert.deepEqual([i.box.left, i.box.right].map((v) => +v.toFixed(3)), was.box, `${i.key}: its box`);
      if (was.track !== undefined) assert.deepEqual([i.track!.left, i.track!.right].map((v) => +v.toFixed(3)), was.track, `${i.key}: its track`);
      if (was.select !== undefined) assert.deepEqual([i.select!.left, i.select!.right].map((v) => +v.toFixed(3)), was.select, `${i.key}: its list`);
    }
  }
});

test('the bar is judged again when the width changes, when a caption changes and when a setting is hidden, and nothing is measured while it rests', { skip: SKIP, timeout: 60_000 }, async () => {
  await show(1280);
  const wide = await read();
  assert.equal(wide.aligned, false);
  for (const width of [600, 1280, 600]) {
    await size(width);
    await settle();
    const bar = await read();
    if (width === 1280) assert.deepEqual(bar, wide, 'back on one line, every box is where it was');
    else {
      assert.equal(bar.aligned, true, `${width}: lined up`);
      linedUp(bar, `${width} after a change of width`);
    }
  }
  // A caption that changes while the bar wraps: the captions take the width of the new widest.
  await show(600, { ink: 'Ink of the pen nib' });
  let bar = await read();
  const ink = bar.items.find((i) => i.key === '/c/ink')!;
  assert.equal(ink.text, 'Ink of the pen nib');
  assert.ok(ink.caption!.width > bar.items.find((i) => i.key === '/c/spacing')!.caption!.width - 0.5 && ink.caption!.width > 100, 'the new caption is the widest');
  linedUp(bar, 'after the caption changed');
  // A setting that is hidden no longer counts: at 600 pixels the others fit one line and are drawn at their natural
  // widths; at 390 they wrap, and the widest caption is now the shorter one's.
  await show(600, { hideSpacing: true });
  bar = await read();
  assert.equal(lines(bar), 1);
  assert.equal(bar.aligned, false);
  await show(390, { hideSpacing: true });
  bar = await read();
  assert.equal(bar.aligned, true);
  assert.equal(bar.items.find((i) => i.key === '/c/spacing')!.box.width, 0);
  const shown = bar.items.filter((i) => i.box.width > 0 && i.caption !== null);
  assert.ok(shown.every((i) => Math.abs(i.caption!.width - 36) < 1.5), `the widest shown caption is "Paper": ${shown.map((i) => i.caption!.width)}`);
  // At rest, the bar is not measured again: nothing is written on it for two seconds.
  const writes = await evaluate<number>(`new Promise((r) => { let n = 0; const o = new MutationObserver((m) => { n += m.length; }); o.observe(window.__bar(), { attributes: true, attributeFilter: ['data-aligned', 'style'] }); setTimeout(() => { o.disconnect(); r(n); }, 2000); })`);
  assert.equal(writes, 0, 'no measurement at rest');
});

test('a drag on a lined-up bar adds nothing to the bar and moves no track; a wider range is still followed; a bar on one line is not written to', { skip: SKIP, timeout: 60_000 }, async () => {
  await show(390);
  const at = await read();
  assert.equal(at.aligned, true);
  // Elements added anywhere in the bar while the value is dragged and each new value comes back as an update of the canvas.
  await evaluate(`(() => { window.__added = 0; window.__watch = new MutationObserver((m) => { for (const r of m) for (const n of r.addedNodes) if (n.nodeType === 1) window.__added++; }); window.__watch.observe(window.__bar(), { childList: true, subtree: true }); return true; })()`);
  for (let i = 0; i < 20; i++) {
    const v = 1 + ((i + 4) % 12);
    await evaluate(`(() => { const i = window.__bar().querySelector('[data-oad-key="/c/size"] input'); i.value = '${v}'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await show(390, { size: v });
  }
  assert.equal(await evaluate<number>('(() => { window.__watch.disconnect(); return window.__added; })()'), 0, 'no element was added to the bar during the drag');
  const dragged = await read();
  assert.deepEqual(dragged.items.map((i) => [i.track?.left, i.track?.right, i.select?.left]), at.items.map((i) => [i.track?.left, i.track?.right, i.select?.left]), 'the tracks stay where they were');
  // A range up to 1,000 shows a wider value than any before: the value column grows and the tracks stay under each other.
  await show(390, { sizeMax: 1000 });
  const wider = await read();
  const valueOf = (b: Bar): number => b.items.find((i) => i.key === '/c/size')!.value!.width;
  assert.ok(valueOf(wider) > valueOf(at) + 4, `the value column grew: ${valueOf(at)} to ${valueOf(wider)}`);
  linedUp(wider, 'after the range grew');
  // A bar on one line that was never lined up is not written to on an update.
  await show(1280);
  assert.equal((await read()).aligned, false);
  await evaluate(`(() => { window.__writes = 0; window.__watch = new MutationObserver((m) => { window.__writes += m.length; }); window.__watch.observe(window.__bar(), { attributes: true, attributeFilter: ['data-aligned', 'style'] }); return true; })()`);
  for (let i = 0; i < 5; i++) await show(1280, { size: 1 + i });
  assert.equal(await evaluate<number>('(() => { window.__watch.disconnect(); return window.__writes; })()'), 0, 'no mark is cleared or set on a bar that fits one line');
});

test('the Rosette at 390 pixels: its three tracks start and end at the same place, and its list starts there too', { skip: SKIP, timeout: 120_000 }, async () => {
  const loaded = await loadExample('rosette');
  try {
    await size(390);
    await evaluate(`window.__show(${JSON.stringify(loaded.session.current())})`);
    const bar = await read();
    assert.equal(sliders(bar).length, 3);
    assert.ok(lines(bar) >= 3);
    linedUp(bar, 'Rosette');
  } finally {
    await loaded.session.dispose();
    await loaded.app.dispose();
  }
});
