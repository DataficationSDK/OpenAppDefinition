/**
 * A control's actions, a button that shows its icon alone, a long button
 * label and a view's leading figures, measured in a real browser: the painter is bundled with the page,
 * hand-built trees are drawn in headless Chrome and their boxes are read
 * back. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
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
import { startChrome } from '../../host/test/start-chrome.ts';
import { endChrome } from './playground-browser.ts';
import { node } from './paint-helpers.ts';

const CHROME = process.env['OAD_CHROME'];
const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to measure the drawing in a real browser' : false;

/** The page: draws the tree it is given with the real painter, and holds every press until the test answers it. */
const ENTRY = `
import { createHostRoot, mount } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
let tree = null;
const listeners = new Set();
const waiting = [];
const session = {
  current: () => tree,
  subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  event: () => new Promise((r) => waiting.push(() => r({ ok: true }))),
  input: async () => ({ ok: true }), back: async () => ({ ok: true }), setMode: async () => ({ ok: true }),
  chooseSection: async () => ({ ok: true }), answer: async () => ({ ok: true }), setShown: async () => ({ ok: true }), dispose: async () => {},
};
const root = createHostRoot(document.getElementById('stage'), { mode: 'light' });
let mounted;
window.__show = (surface) => { tree = surface; if (mounted === undefined) mounted = mount(session, root, { onRenderError: (e) => console.error(e.message) }); else for (const l of [...listeners]) l(tree); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 50)))); };
window.__answer = () => { for (const w of waiting.splice(0)) w(); return true; };
window.__q = (key) => [...root.app.querySelectorAll('[data-oad-key]')].find((e) => e.getAttribute('data-oad-key') === key);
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
  dir = mkdtempSync(join(tmpdir(), 'oad-header-browser-'));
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
  chrome = (await startChrome(CHROME!, { profile: join(dir, 'profile'), transport: 'pipe', removeOnExit: dir, args: ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--hide-scrollbars', '--mute-audio', 'about:blank'] })).process;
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
    await endChrome(chrome, () => cdp.send('Browser.close'));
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

async function size(width: number): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 }, session);
}

/** Draws `nodes` in a stack as the view's body. */
async function show(width: number, ...nodes: ViewNode[]): Promise<void> {
  await size(width);
  const root = node('stack', {}, { key: '/root', children: nodes });
  const surface = { revision: Date.now(), ended: false, end: null, sections: null, navigation: null, views: [{ visit: 1, position: 0, view: 'home', title: 'Home', root, modal: null }], depth: 1, canGoBack: false, shown: 1, questions: [], design: { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: {}, space: {}, type: {}, radius: {}, motion: {} } }, diagnostics: [] };
  await evaluate(`window.__show(${JSON.stringify(surface)})`);
}

interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }
const box = (key: string, selector = ''): Promise<Box> => evaluate<Box>(`window.__box(${selector === '' ? `window.__q(${JSON.stringify(key)})` : `window.__q(${JSON.stringify(key)}).querySelector(${JSON.stringify(selector)})`})`);

const iconButton = (key: string): ViewNode => node('button', { label: 'Export', icon: 'download', iconOnly: true, emphasis: 'low' }, { key, events: ['press'], handled: ['press'] });
const withActions = (n: ViewNode, ...actions: ViewNode[]): ViewNode => ({ ...n, slots: { ...n.slots, actions: [{ id: '', nodes: actions }] } });
const chart = (key: string, label = 'Sales'): ViewNode => node('chart', { kind: 'bar', label, items: [{ m: 'Jan', v: 3 }, { m: 'Feb', v: 5 }], category: 'm', series: [{ field: 'v', label: 'Value' }, { field: 'v', label: 'Again' }] }, { key });
const group = (key: string, emphasis: string): ViewNode => node('group', { title: 'Figures', emphasis }, { key, children: [node('text', { value: 'Inside' }, { key: `${key}/t` })] });

test('a view drawn again while the page is scrolled to its end stays where it was: its leading figures are measured without moving the page', { skip: SKIP, timeout: 60_000 }, async () => {
  const figures = node('grid', { columns: 4 }, { key: '/figures', children: ['Saved so far', 'Still to save', 'Put aside each week', 'Days to go'].map((label, i) => node('stat', { label, value: 4825 * (i + 1), format: { style: 'currency', currency: 'USD' } }, { key: `/figures/${i}` })) });
  const below = Array.from({ length: 30 }, (_, i) => node('text', { value: `Line ${i + 1} of what follows the figures.` }, { key: `/below/${i}` }));
  // At this width the four figures do not fit beside the title: they are drawn in a row under it.
  await show(420, figures, ...below);
  assert.equal(await evaluate<string | null>(`window.__q('/figures').getAttribute('data-oad-summary')`), 'row');
  const end = await evaluate<number>('(document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight, document.scrollingElement.scrollTop)');
  assert.ok(end > 0, 'the page scrolls');
  const last = await box('/below/29');
  // The same view again, as an update of the app draws it.
  await show(420, figures, ...below);
  assert.equal(await evaluate<number>('document.scrollingElement.scrollTop'), end, 'the page has not scrolled');
  assert.deepEqual(await box('/below/29'), last, 'what is under the pointer has not moved');
});

test('a header with one icon button is no taller than without it, the content below does not move, and the button is centred on the title line', { skip: SKIP, timeout: 60_000 }, async () => {
  await show(1280, chart('/a'), withActions(chart('/b'), iconButton('/b/x')), group('/g1', 'high'), withActions(group('/g2', 'high'), iconButton('/g2/x')), group('/g3', 'medium'), withActions(group('/g4', 'medium'), iconButton('/g4/x')), group('/g5', 'low'), withActions(group('/g6', 'low'), iconButton('/g6/x')));
  const pairs: [string, string, string, string][] = [['/a', '/b', 'figcaption', '.oad-c-legend'], ['/g1', '/g2', '.oad-c-group-head', '.oad-c-group-body'], ['/g3', '/g4', '.oad-c-group-head', '.oad-c-group-body'], ['/g5', '/g6', '.oad-c-group-head', '.oad-c-group-body']];
  for (const [plain, acted, head, content] of pairs) {
    const [h0, h1, c0, c1, e0, e1] = await Promise.all([box(plain, head), box(acted, head), box(plain, content), box(acted, content), box(plain), box(acted)]);
    assert.equal(h1.height, h0.height, `${acted}: the header is as high`);
    assert.equal(c1.top - e1.top, c0.top - e0.top, `${acted}: the content starts at the same place`);
    const title = await box(acted, acted === '/b' ? '.oad-c-chart-name' : '.oad-c-group-title');
    const button = await box(`${acted}/x`);
    assert.equal(button.width, 44);
    assert.equal(button.height, 44);
    const lines = await evaluate<number>(`parseFloat(getComputedStyle(window.__q(${JSON.stringify(acted)}).querySelector(${JSON.stringify(acted === '/b' ? '.oad-c-chart-name' : '.oad-c-group-title')})).lineHeight)`);
    assert.ok(Math.abs(button.top + button.height / 2 - (title.top + lines / 2)) <= 1, `${acted}: centred on the title's first line`);
    const acts = await box(acted, '.oad-c-actions');
    assert.ok(Math.abs(acts.right - h1.right) <= 0.5, `${acted}: at the trailing end`);
    // A button without a box lines its icon up with the edge: its own box reaches past it by the icon's inset.
    assert.ok(button.right - h1.right <= 12.5, `${acted}: the icon lines up with the edge`);
  }
});

test('when the actions would take more than half of the line they go under the title, at its start; with room they stay on its line', { skip: SKIP, timeout: 60_000 }, async () => {
  const wide = (key: string): ViewNode =>
    withActions(chart(key, 'Revenue by region'), node('stack', { direction: 'horizontal' }, { key: `${key}/s`, children: [node('button', { label: 'Choose the period' }, { key: `${key}/p`, events: ['press'] }), node('button', { label: 'Export the data' }, { key: `${key}/e`, events: ['press'] })] }));
  await show(390, wide('/n'));
  const [title, acts] = await Promise.all([box('/n', '.oad-c-chart-name'), box('/n', '.oad-c-actions')]);
  assert.ok(acts.top >= title.bottom, 'under the title');
  assert.ok(Math.abs(acts.left - title.left) <= 1, 'at its start');
  assert.equal(await evaluate(`window.__q('/n').querySelector('.oad-c-actions').hasAttribute('data-wrapped')`), true);
  assert.ok((await evaluate<number>('document.documentElement.scrollWidth')) <= 390, 'nothing overflows');
  await show(1280, wide('/n'));
  const [t2, a2] = await Promise.all([box('/n', '.oad-c-chart-name'), box('/n', '.oad-c-actions')]);
  assert.equal(a2.top, t2.top, 'on the title line');
  assert.ok(a2.left >= t2.right, 'after the title');
  assert.equal(await evaluate(`window.__q('/n').querySelector('.oad-c-actions').hasAttribute('data-wrapped')`), false);
});

test('a long label wraps inside its button, which grows in height, and nothing overflows; a label that fits is drawn on one line as before', { skip: SKIP, timeout: 60_000 }, async () => {
  const long = 'Send the signed purchase orders to the finance teams';
  assert.equal(long.length, 52);
  for (const width of [390, 1280]) {
    await show(width, node('button', { label: long, emphasis: 'high' }, { key: '/l', events: ['press'] }), node('button', { label: 'Save' }, { key: '/s', events: ['press'] }), node('group', { title: 'Card', emphasis: 'high' }, { key: '/g', children: [node('button', { label: long }, { key: '/gl', events: ['press'] })] }));
    const [l, s, g, gl] = await Promise.all([box('/l'), box('/s'), box('/g'), box('/gl')]);
    const scroll = await evaluate<number>('document.documentElement.scrollWidth');
    assert.ok(scroll <= width, `${width}: the page is ${scroll} wide`);
    assert.ok(l.right <= width, `${width}: the button stays inside`);
    assert.ok(gl.right <= g.right, `${width}: the button stays inside its card`);
    assert.equal(s.height, 44, `${width}: a label that fits keeps one line`);
    const clipped = await evaluate<boolean>(`(() => { const b = window.__q('/l'); const span = b.querySelector('.oad-c-button-icon + span'); return span.scrollWidth > span.clientWidth + 1 || span.getBoundingClientRect().right > b.getBoundingClientRect().right + 0.5; })()`);
    assert.equal(clipped, false, `${width}: the label is not cut`);
    if (width === 390) assert.ok(l.height > 44 && gl.height > 44, 'the buttons grow in height');
    else assert.equal(l.height, 44, 'at 1280 it fits on one line');
  }
});

test('a button that shows its icon alone is named by its label, shows the label as a tip on keyboard focus, and keeps its size while it works', { skip: SKIP, timeout: 60_000 }, async () => {
  await show(1280, withActions(chart('/c'), iconButton('/c/x')));
  const tip = `getComputedStyle(window.__q('/c/x').querySelector('.oad-c-button-tip'))`;
  assert.equal(await evaluate(`${tip}.opacity`), '0');
  await cdp.send('Accessibility.enable', {}, session);
  const tree = await cdp.send<{ nodes: { role?: { value: string }; name?: { value: string } }[] }>('Accessibility.getFullAXTree', {}, session);
  assert.ok(tree.nodes.some((n) => n.role?.value === 'button' && n.name?.value === 'Export'), 'a button named Export');
  assert.ok(tree.nodes.some((n) => n.role?.value === 'group' && n.name?.value === 'Actions for Sales'), 'a group named for the chart');
  // Keyboard focus: Tab from the start of the page reaches the button, after the title and before the plot.
  await evaluate('document.activeElement && document.activeElement.blur(), true');
  const order: string[] = [];
  for (let i = 0; i < 4; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }, session);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }, session);
    order.push(await evaluate<string>(`(() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a ? (a.getAttribute('data-oad-key') || a.className) : ''; })()`));
  }
  assert.equal(order[0], '/c/x', `the action comes first: ${order.join(', ')}`);
  assert.ok(order[1]!.includes('oad-c-chart-plot'), `then the plot: ${order.join(', ')}`);
  await evaluate(`window.__q('/c/x').focus({ focusVisible: true }), true`);
  assert.equal(await evaluate(`${tip}.opacity`), '1', 'the tip shows on focus, at once');
  const sizeBefore = await box('/c/x');
  await evaluate(`window.__q('/c/x').click(), true`);
  const working = `window.__q('/c/x').hasAttribute('data-working')`;
  for (let i = 0; i < 500 && (await evaluate(working)) !== true; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(await evaluate(working), true);
  assert.deepEqual(await box('/c/x'), sizeBefore, 'working keeps the size and place');
  await evaluate('window.__answer()');
  for (let i = 0; i < 500 && (await evaluate(working)) !== false; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(await evaluate(working), false);
});

/** A table titled "Team" whose actions hold one button without a box, as the component gallery's table has. */
const team = (): ViewNode => {
  const names = ['Amara Okafor', 'Ben Carter', 'Chloe Nguyen', 'Diego Ramos', 'Elif Kaya'];
  const rows = names.map((name, index) => ({ id: String(index), index, selected: false, cells: [{ field: 'name', value: name, slot: null }] }));
  const table = node('table', { label: 'Team', columns: [{ field: 'name', label: 'Name' }] as never }, { key: '/t', display: { rows, count: rows.length, page: 1, pageCount: 1, pageSize: null, total: rows.length, sort: null, complete: true } as never });
  return withActions(table, node('button', { label: 'Clear the selection', emphasis: 'low' }, { key: '/t/clear', events: ['press'], handled: ['press'] }));
};

/**
 * Reads, on every frame for `ms`, where the table's actions are and how they
 * are marked, the table's height and the page's scroll, and returns each
 * value's distinct readings with how often it changed.
 */
const watchFrames = (ms: number): Promise<Record<string, { seen: string[]; changes: number }>> =>
  evaluate(`new Promise((done) => {
    const read = () => { const t = window.__q('/t'); const a = t.querySelector('.oad-c-actions'); const r = a.getBoundingClientRect(); const s = document.scrollingElement;
      return { wrapped: String(a.hasAttribute('data-wrapped')), actions: [r.left, r.top, r.width, r.height].join(), table: String(t.getBoundingClientRect().height), scrollHeight: String(s.scrollHeight), scrollTop: String(s.scrollTop) }; };
    const out = {};
    let last = null;
    const end = performance.now() + ${ms};
    const step = () => {
      const now = read();
      for (const k of Object.keys(now)) { const o = out[k] || (out[k] = { seen: [], changes: 0 }); if (!o.seen.includes(now[k])) o.seen.push(now[k]); if (last !== null && last[k] !== now[k]) o.changes++; }
      last = now;
      if (performance.now() < end) requestAnimationFrame(step); else done(out);
    };
    requestAnimationFrame(step);
  })`);

test('actions that fit beside the title only without the offset they take under it stay in one place: the line is the same whichever way it was reached, and nothing takes turns after a scroll to the end', { skip: SKIP, timeout: 60_000 }, async () => {
  const below = Array.from({ length: 40 }, (_, i) => node('text', { value: `Line ${i + 1} under the table.` }, { key: `/below/${i}` }));
  // Beside the title at a wide width: the room the actions take there.
  await show(1280, team(), ...below);
  const wide = await box('/t', '.oad-c-actions');
  assert.equal(await evaluate(`window.__q('/t').querySelector('.oad-c-actions').hasAttribute('data-wrapped')`), false);
  // The line at a narrow width, and how much narrower it is than the page.
  await show(420, team(), ...below);
  const line = await box('/t', '.oad-c-headline');
  // The title keeps half of the line and a gap of 12 before the actions: they fit beside it from a line of twice their width and 24.
  // A line 7 narrower is too narrow for them, by less than the 14 their button's words are moved to the start under the title.
  const width = Math.round(420 - line.width + (2 * wide.width + 24 - 7));
  const settle = async (): Promise<{ wrapped: boolean; title: Box; actions: Box; button: Box }> => ({
    wrapped: await evaluate<boolean>(`window.__q('/t').querySelector('.oad-c-actions').hasAttribute('data-wrapped')`),
    title: await box('/t', '.oad-c-head-title'),
    actions: await box('/t', '.oad-c-actions'),
    button: await box('/t/clear'),
  });
  // Reached from a wider page and from a narrower one: the same layout.
  await show(1280, team(), ...below);
  await show(width, team(), ...below);
  const fromWide = await settle();
  await show(300, team(), ...below);
  await show(width, team(), ...below);
  const fromNarrow = await settle();
  assert.deepEqual(fromNarrow, fromWide, 'the same layout whichever way it was reached');
  assert.equal(fromWide.wrapped, true, 'under the title');
  assert.ok(fromWide.actions.top >= fromWide.title.bottom, 'the actions are drawn under the title');
  // A button without a box lines its words up with the title, as before.
  assert.ok(Math.abs(fromWide.button.left + 14 - fromWide.title.left) <= 0.5, `the words start where the title starts (${fromWide.button.left} and ${fromWide.title.left})`);
  // Scrolled to the end at once, as a fast fling ends: for two seconds every reading stays the same.
  await evaluate('(document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight, true)');
  const seen = await watchFrames(2000);
  for (const [k, v] of Object.entries(seen)) assert.equal(v.changes, 0, `${k} took turns between ${v.seen.join(' and ')}`);
});
