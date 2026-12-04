/**
 * One app on its own: `<oad-playground show="app" example="...">` in a page
 * of the test's own, as a website's Components page embeds the component
 * gallery. Nothing of the playground around the app, the address left
 * alone, the editor never fetched, two on one page independent, a name
 * and a way in and out for the keyboard, the whole gallery under the
 * strict policy, and a drag of the mouse on its sketch drawn as one line,
 * a long one of several thousand moves to its end, and a page opened beside
 * the folded navigation that keeps one layout when scrolled to its end.
 * In a real browser.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, elsewhere, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

const FOLDER = '/assets/oad/';
const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

/** A page of the test's own: its header, the elements given, and text and a link after them; its styles in a file, so the policy needs nothing inline. */
function page(elements: string, o: { theme?: string } = {}): string {
  return `<!doctype html><html lang="en"${o.theme === undefined ? '' : ` data-theme="${o.theme}"`}><head><meta charset="utf-8"><title>Components</title>
<link rel="stylesheet" href="/site/page.css"><link rel="stylesheet" href="${FOLDER}playground.css"><script type="module" src="${FOLDER}playground.js"></script></head>
<body><header><a class="before" href="#top">Before the app</a></header><main>${elements}</main><p class="below">Text below the app.</p><a class="after" href="#end">After the app</a></body></html>`;
}
const CSS = 'body { margin: 0; font: 16px/1.5 serif; } main { padding: 16px; } oad-playground { height: 560px; } .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }';
const GALLERY = '<oad-playground class="oadpg-root" show="app" example="component-gallery"></oad-playground>';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, FOLDER, {
    '/site/page.css': { body: CSS },
    '/site/gallery/': { body: page(GALLERY), csp: POLICY },
    '/site/dark/': { body: page(GALLERY, { theme: 'dark' }) },
    '/site/pair/': { body: page('<div class="pair"><oad-playground class="oadpg-root" show="app" example="trip-savings"></oad-playground><oad-playground class="oadpg-root" show="app" example="trip-savings"></oad-playground></div>') },
    '/site/asks/': { body: page('<oad-playground class="oadpg-root" show="app" example="purchase-approval"></oad-playground>') },
    '/site/full/': { body: page('<oad-playground class="oadpg-root"></oad-playground>') },
    '/site/wide/': { body: page('<oad-playground class="oadpg-root" show="app" example="component-gallery" style="width: 1178px; height: 740px"></oad-playground>') },
  });
  browser = await Browser.start(CHROME as string, 1280, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The root an element of this form draws, and the app's shadow root in its window. */
const HELPERS = `(() => {
  const el = (i = 0) => document.querySelectorAll('oad-playground')[i];
  const root = (i = 0) => el(i).shadowRoot && el(i).shadowRoot.querySelector('.oadpg');
  const frame = (i = 0) => el(i).shadowRoot && el(i).shadowRoot.querySelector('iframe');
  const app = (i = 0) => { const f = frame(i); const h = f && f.contentDocument && f.contentDocument.querySelector('.oad-host'); return h && h.shadowRoot; };
  const button = (text, i = 0) => { const r = app(i); return r ? [...r.querySelectorAll('button, a')].find((b) => b.textContent.trim() === text && b.getClientRects().length > 0) || null : null; };
  const offset = (node, i = 0) => { const f = frame(i); const r = f.getBoundingClientRect(); const n = node.getBoundingClientRect(); return { x: r.left + n.left + n.width / 2, y: r.top + n.top + n.height / 2 }; };
  window.__one = { el, root, frame, app, button, offset, state: (i = 0) => root(i) && root(i).dataset.state, said: (i = 0) => { const m = el(i).shadowRoot.querySelector('.oadpg-alone-message'); return m && !m.hidden ? m.textContent : ''; } };
  return true;
})()`;

async function openPage(b: Browser, path: string): Promise<void> {
  await b.open(`${server?.origin}${path}`);
  await b.value(HELPERS);
}

/**
 * Presses what the finder finds in an element's window with the mouse, once
 * it is what lies under the middle of its box, as a person aims at what they
 * see; `settle` waits that long after the mouse came to it, as a person's
 * hand does.
 */
async function pressIn(b: Browser, what: string, finder: string, i = 0, settle = 0): Promise<void> {
  const at = await until(`${what} to be there`, async () => (await b.value(`(() => { const n = ${finder}; if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); const under = n.getRootNode().elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (under === null || !n.contains(under)) return null; return window.__one.offset(n, ${i}); })()`)) as { x: number; y: number } | null);
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  if (settle > 0) await new Promise((r) => setTimeout(r, settle));
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

/** Approves the permission sheet in an element's window, as a person does, after its activation delay. */
/** Whether a window shows a sheet. */
const sheetIn = (i = 0): string => `(() => { const a = window.__one.app(${i}); return !!(a && a.querySelector('dialog[open]')); })()`;

test('the gallery on its own: the app and nothing of the playground, named for the app, the address untouched, every page opened under the strict policy', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const s = server as Served;
  b.requests.length = 0;
  b.reports.length = 0;
  b.problems.length = 0;
  await b.send('Page.navigate', { url: 'about:blank' });
  await openPage(b, '/site/gallery/?keep=yes#top');
  const historyBefore = await b.value('history.length');
  await b.waitFor('the gallery to run', "window.__one.state() === 'ready'", 40_000);
  // Nothing of the full playground: no list, no document, no editor, no tabs, no faces, no bar.
  const parts = (await b.value(`[...window.__one.el().shadowRoot.querySelectorAll('.oadpg-rail, .oadpg-bar, .oadpg-doc, .oadpg-editor, textarea, .oadpg-tabs, .oadpg-screen, .oadpg-tools, button')].length`)) as number;
  assert.equal(parts, 0, 'the element holds the app alone');
  // The app fills the element.
  const fill = (await b.value(`(() => { const e = window.__one.el().getBoundingClientRect(); const f = window.__one.frame().getBoundingClientRect(); return [Math.round(e.width), Math.round(e.height), Math.round(f.width), Math.round(f.height)]; })()`)) as number[];
  assert.deepEqual(fill.slice(2), fill.slice(0, 2), 'the app’s window is as large as the element');
  assert.equal(fill[1], 560, 'the element is as tall as the page made it');
  // Named for what it is.
  assert.equal(await b.value(`window.__one.root().getAttribute('role') + ' ' + window.__one.root().getAttribute('aria-label')`), 'region Component gallery');
  assert.match(String(await b.value("window.__one.frame().getAttribute('aria-label')")), /^Component gallery/);
  // No title on the frame: a browser shows a title as a tip wherever the pointer rests in the app.
  assert.equal(await b.value("window.__one.frame().hasAttribute('title')"), false, 'the frame has no title');
  // Every page of the gallery, opened once through its own navigation.
  for (const label of ['Words and figures', 'Inputs', 'Forms and actions', 'Lists and tables', 'Charts', 'Diagrams', 'Layout', 'Canvas', 'Overview']) {
    await pressIn(b, label, `window.__one.button(${JSON.stringify(label)})`);
    await b.waitFor(`the page ${label}`, `(() => { const a = window.__one.app(); const h = a && a.querySelector('.oad-shell-main h1, .oad-shell-main h2'); return !!h && h.textContent.trim() === ${JSON.stringify(label === 'Overview' ? 'Component gallery' : label)}; })()`, 15_000);
    const failed = (await b.value(`[...window.__one.app().querySelectorAll('[data-oad-placeholder]')].map((p) => p.getAttribute('data-oad-placeholder')).filter((p) => /^(failed|malformed)/.test(p)).length`)) as number;
    assert.equal(failed, 0, `no control failed on ${label}`);
  }
  // The address: read and written by nothing.
  assert.equal(await b.value('location.search + location.hash'), '?keep=yes#top');
  assert.equal(await b.value('history.length'), historyBefore, 'nothing was pushed to the history');
  // The editor, the JSON reader and the rest of the full playground were never fetched.
  const files = s.asked.filter((p) => p.startsWith(FOLDER)).map((p) => p.slice(FOLDER.length));
  assert.ok(files.some((f) => /^playground-alone-/.test(f)), 'the chunk of this form was fetched');
  assert.ok(!files.some((f) => /^playground-full-/.test(f)), `the full playground was not fetched (${files.join(' ')})`);
  for (const f of files.filter((x) => x.endsWith('.js'))) {
    const text = readFileSync(join(dir, f), 'utf8');
    assert.ok(!text.includes('oadpg-gutter') && !text.includes('oadpg-outline'), `${f} holds nothing of the editor or the document`);
  }
  assert.deepEqual(elsewhere(b.requests, s.origin), [], 'nothing was asked of another origin');
  assert.deepEqual(b.reports.filter((r) => /Content Security Policy|Refused/i.test(r)), [], 'the policy refused nothing');
  assert.deepEqual(b.problems, [], 'no exception and no console error');
});

/**
 * Reads the gallery's sketch in the app's window: `box` is where its surface
 * lies on the outer page, `inked` tells for each point, given as fractions of
 * the surface, whether something is drawn there, by comparing the pixel with
 * the surface's empty top right corner.
 */
const SKETCH = `(() => {
  const board = () => window.__one.app().querySelector('canvas[aria-label="Sketch"]');
  const box = () => { const f = window.__one.frame().getBoundingClientRect(); const r = board().getBoundingClientRect(); return { left: f.left + r.left, top: f.top + r.top, width: r.width, height: r.height }; };
  const pixel = (fx, fy) => { const c = board(); return [...c.getContext('2d').getImageData(Math.round(fx * (c.width - 1)), Math.round(fy * (c.height - 1)), 1, 1).data]; };
  const inked = (points) => { const empty = pixel(0.99, 0.01); return points.map(([x, y]) => { const p = pixel(x, y); return Math.max(...p.slice(0, 3).map((v, i) => Math.abs(v - empty[i]))) > 48; }); };
  window.__sketch = { board, box, inked };
  return true;
})()`;

test('the gallery’s sketch draws one unbroken line along a drag of the pen, while it is dragged and after the release', { skip: SKIP }, async () => {
  const b = browser as Browser;
  b.problems.length = 0;
  await openPage(b, '/site/gallery/');
  await b.waitFor('the gallery to run', "window.__one.state() === 'ready'", 40_000);
  await pressIn(b, 'Canvas', `window.__one.button('Canvas')`);
  await b.waitFor('the sketch', `!!window.__one.app().querySelector('canvas[aria-label="Sketch"]')`, 15_000);
  await b.value(SKETCH);
  await b.value(`window.__sketch.board().scrollIntoView({ block: 'center' })`);
  const box = (await b.value('window.__sketch.box()')) as { left: number; top: number; width: number; height: number };
  const at = ([x, y]: number[]): { x: number; y: number } => ({ x: box.left + (x as number) * box.width, y: box.top + (y as number) * box.height });
  const under = (await b.value(`(() => { const p = ${JSON.stringify(at([0.2, 0.3]))}; const f = window.__one.frame().getBoundingClientRect(); return window.__one.app().elementFromPoint(p.x - f.left, p.y - f.top) === window.__sketch.board(); })()`)) as boolean;
  assert.equal(under, true, 'the surface is what lies under the start of the drag');

  // A drag through four points, the mouse moving in small steps between them as a hand does.
  const path = [[0.2, 0.3], [0.4, 0.6], [0.6, 0.35], [0.8, 0.65]];
  const along: number[][] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const [ax, ay] = path[i] as number[];
    const [bx, by] = path[i + 1] as number[];
    for (let k = 0; k < 30; k++) along.push([(ax as number) + ((bx as number) - (ax as number)) * (k / 30), (ay as number) + ((by as number) - (ay as number)) * (k / 30)]);
  }
  along.push(path[3] as number[]);
  const mouse = (type: string, p: number[], buttons: number): Promise<unknown> => b.send('Input.dispatchMouseEvent', { type, ...at(p), button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
  await mouse('mouseMoved', path[0] as number[], 0);
  await mouse('mousePressed', path[0] as number[], 1);
  for (let k = 1; k < 30 * 3 + 1; k += 3) await mouse('mouseMoved', along[k] as number[], 1);
  await mouse('mouseMoved', path[3] as number[], 1);

  // Drawn while the button is still down: every sampled point of the path is inked, so the line has no gap.
  const all = `window.__sketch.inked(${JSON.stringify(along)}).every(Boolean)`;
  await b.waitFor('the line while it is dragged', all, 10_000);
  const caption = `[...window.__one.app().querySelectorAll('*')].some((n) => n.children.length === 0 && n.textContent.trim() === '0 marks, drawing with the pen.')`;
  assert.equal(await b.value(caption), true, 'the stroke becomes a mark only when the button comes up');

  // Kept after the release, as one mark, with the surface away from the path left empty.
  await mouse('mouseReleased', path[3] as number[], 0);
  await b.waitFor('the stroke as one mark', caption.replace('0 marks', '1 marks'), 10_000);
  assert.equal(await b.value(all), true, 'the line is kept as it was drawn');
  assert.deepEqual(await b.value(`window.__sketch.inked(${JSON.stringify([[0.4, 0.3], [0.6, 0.6], [0.5, 0.9], [0.1, 0.8]])})`), [false, false, false, false], 'nothing is drawn away from the path');
  assert.deepEqual(b.problems, [], 'no exception and no console error');
});

test('a long stroke of several thousand moves of the mouse is drawn on the sketch to its end, as one mark, and the canvas draws all of it', { skip: SKIP, timeout: 100_000 }, async () => {
  const b = browser as Browser;
  b.problems.length = 0;
  await openPage(b, '/site/gallery/');
  await b.waitFor('the gallery to run', "window.__one.state() === 'ready'", 40_000);
  await pressIn(b, 'Canvas', `window.__one.button('Canvas')`);
  await b.waitFor('the sketch', `!!window.__one.app().querySelector('canvas[aria-label="Sketch"]')`, 15_000);
  await b.value(SKETCH);
  await b.value(`window.__sketch.board().scrollIntoView({ block: 'center' })`);
  const box = (await b.value('window.__sketch.box()')) as { left: number; top: number; width: number; height: number };
  const at = ([x, y]: number[]): { x: number; y: number } => ({ x: box.left + (x as number) * box.width, y: box.top + (y as number) * box.height });
  const mouse = (type: string, p: number[], buttons: number): Promise<unknown> => b.send('Input.dispatchMouseEvent', { type, ...at(p), button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });

  // Back and forth across the surface in four waving rows joined at their ends, one move about two pixels long.
  const rows = [0.2, 0.4, 0.6, 0.8];
  const along: number[][] = [];
  rows.forEach((row, r) => {
    for (let k = 0; k <= 900; k++) {
      const f = k / 900;
      const x = r % 2 === 0 ? 0.08 + 0.84 * f : 0.92 - 0.84 * f;
      along.push([x, row + 0.04 * Math.sin(f * Math.PI * 6)]);
    }
    const next = rows[r + 1];
    if (next !== undefined) for (let k = 1; k < 60; k++) along.push([r % 2 === 0 ? 0.92 : 0.08, row + ((next - row) * k) / 60]);
  });
  await mouse('mouseMoved', along[0] as number[], 0);
  await mouse('mousePressed', along[0] as number[], 1);
  // Sent twenty at a time, each answered once the page has taken it, as a quick hand's moves arrive.
  for (let i = 1; i < along.length; i += 20) await Promise.all(along.slice(i, i + 20).map((p) => mouse('mouseMoved', p, 1)));
  await mouse('mouseReleased', along[along.length - 1] as number[], 0);

  const caption = `[...window.__one.app().querySelectorAll('*')].some((n) => n.children.length === 0 && n.textContent.trim() === '1 marks, drawing with the pen.')`;
  await b.waitFor('the stroke as one mark', caption, 30_000);
  // Every fiftieth point of the way is inked, and so is the very end.
  const samples = [...along.filter((_, i) => i % 50 === 0), along[along.length - 1] as number[]];
  const inked = (await b.value(`window.__sketch.inked(${JSON.stringify(samples)})`)) as boolean[];
  assert.equal(along.length, 3781);
  assert.deepEqual(inked.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0), [], 'no point of the way is left blank');
  assert.deepEqual(await b.value(`window.__sketch.inked(${JSON.stringify([[0.5, 0.3], [0.5, 0.5], [0.5, 0.7], [0.5, 0.92]])})`), [false, false, false, false], 'nothing is drawn between the rows');
  assert.equal(await b.value(`window.__sketch.board().closest('[data-oad-degraded]') === null`), true, 'the canvas draws the whole scene');
  assert.deepEqual(b.problems, [], 'no exception and no console error');
});

test('the attributes: another sample or view starts without a reload, and a name that leads nowhere is said plainly', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openPage(b, '/site/gallery/');
  await b.waitFor('the gallery', "window.__one.state() === 'ready'", 40_000);
  await b.value('window.__stillHere = true');
  await b.value(`window.__one.el().setAttribute('view', 'charts')`);
  await b.waitFor('the charts', "window.__one.state() === 'ready' && window.__one.root().dataset.view === 'charts'", 20_000);
  await b.value(`window.__one.el().setAttribute('example', 'trip-savings'); window.__one.el().removeAttribute('view')`);
  await b.waitFor('trip savings', "window.__one.state() === 'ready' && window.__one.root().getAttribute('aria-label') === 'Trip savings'", 20_000);
  assert.equal(await b.value(sheetIn()), false, 'its bank is a demonstration service, so nothing is asked');
  await b.value(`window.__one.el().setAttribute('example', 'no-such-sample')`);
  await b.waitFor('the sentence', "window.__one.state() === 'said'", 20_000);
  assert.equal(await b.value('window.__one.said()'), 'There is no sample named “no-such-sample” here.');
  await b.value(`window.__one.el().setAttribute('example', 'component-gallery'); window.__one.el().setAttribute('view', 'nowhere')`);
  await b.waitFor('the sentence', "/no view/.test(window.__one.said())", 20_000);
  assert.equal(await b.value('window.__one.said()'), 'Component gallery has no view named “nowhere”.');
  await b.value(`window.__one.el().setAttribute('example', 'support-dashboard'); window.__one.el().setAttribute('view', 'ticket')`);
  await b.waitFor('the sentence', "/needs input/.test(window.__one.said())", 20_000);
  assert.match(String(await b.value('window.__one.said()')), /The view “ticket” of .+ needs input to open/);
  await b.value(`window.__one.el().removeAttribute('example')`);
  await b.waitFor('the sentence', "/attribute example/.test(window.__one.said())", 20_000);
  assert.equal(await b.value('window.__stillHere'), true, 'the page was not reloaded');
  assert.equal(await b.value('location.search'), '');
});

test('two on one page are independent, and share their files with the full playground', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const s = server as Served;
  s.asked.length = 0;
  await openPage(b, '/site/pair/');
  await b.waitFor('both', "window.__one.state(0) === 'ready' && window.__one.state(1) === 'ready'", 30_000);
  assert.deepEqual([await b.value(sheetIn(0)), await b.value(sheetIn(1))], [false, false], 'neither asks: what they use is sample data');
  // Cash added in the first does not reach the second: each element runs an app, and data, of its own. Its bank books deposits on the real clock, so its figures are not compared.
  await pressIn(b, 'Add cash', "window.__one.button('Add cash', 0)", 0);
  const field = (label: string): string => `(() => { const a = window.__one.app(0); const l = a && [...a.querySelectorAll('label')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); const id = l && l.getAttribute('for'); return id ? a.getElementById(id) : null; })()`;
  for (const [label, text] of [['Amount', '25'], ['Note', 'Birthday money']] as [string, string][]) {
    await pressIn(b, label, field(label), 0);
    await b.type(text);
  }
  await pressIn(b, 'Add', "window.__one.button('Add', 0)", 0);
  await b.waitFor('the cash added in the first', `(() => { const a = window.__one.app(0); return !!a && /Birthday money/.test(a.textContent); })()`, 10_000);
  assert.ok(!/Birthday money/.test(String(await b.value('window.__one.app(1).textContent'))), 'the second app knows nothing of it');
  assert.equal(await b.value('window.__one.el().oadPlayground.liveApps()'), 2, 'two apps are open, one for each element');
  const aloneFiles = new Set(s.asked.filter((p) => /\/(host\.js|playground-engine-[^/]+\.js|playground-chunk-[^/]+\.js)$/.test(p)));
  s.asked.length = 0;
  await b.open(`${s.origin}/site/full/?example=trip-savings`);
  await b.waitFor('the full playground', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 40_000);
  const fullFiles = new Set(s.asked.filter((p) => /\/(host\.js|playground-engine-[^/]+\.js|playground-chunk-[^/]+\.js)$/.test(p)));
  assert.ok([...aloneFiles].some((f) => /playground-engine-/.test(f)) && aloneFiles.has(`${FOLDER}host.js`), 'the engine and host.js were fetched by the app on its own');
  for (const f of aloneFiles) assert.ok(fullFiles.has(f), `${f} is the same file for the full playground, so the browser's cache serves both`);
});

test('focus enters the app and leaves it in the page’s order, and is never kept', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openPage(b, '/site/gallery/');
  await b.waitFor('the gallery', "window.__one.state() === 'ready'", 40_000);
  await b.value(`document.querySelector('.before').focus()`);
  const where = `(() => { const a = document.activeElement; if (a === document.querySelector('.after')) return 'after'; if (a && a.localName === 'oad-playground') return 'app'; if (a === document.querySelector('.before')) return 'before'; return a ? a.localName : 'none'; })()`;
  let inside = false;
  let reached = '';
  for (let i = 0; i < 80; i++) {
    await b.key('Tab');
    reached = String(await b.value(where));
    if (reached === 'app') inside = true;
    if (reached === 'after') break;
  }
  assert.ok(inside, 'Tab went into the app');
  assert.equal(reached, 'after', 'Tab came out of the app to the next link of the page');
  for (let i = 0; i < 80; i++) {
    await b.key('Tab', true);
    reached = String(await b.value(where));
    if (reached === 'before') break;
  }
  assert.equal(reached, 'before', 'Shift+Tab went back through the app to the page before it');
});

test('the colour mode follows the page, and at a phone’s width nothing scrolls sideways', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openPage(b, '/site/dark/');
  await b.waitFor('the gallery', "window.__one.state() === 'ready'", 40_000);
  const mode = `[window.__one.root().dataset.mode, window.__one.app().querySelector('.oad-root').getAttribute('data-mode')]`;
  assert.deepEqual(await b.value(mode), ['dark', 'dark']);
  await b.value(`document.documentElement.setAttribute('data-theme', 'light')`);
  await until('the light mode', async () => ((await b.value(mode)) as string[]).join() === 'light,light', 3000);
  await b.size(390, 860);
  await openPage(b, '/site/gallery/');
  await b.waitFor('the gallery', "window.__one.state() === 'ready'", 40_000);
  assert.ok(Number(await b.value('document.documentElement.scrollWidth')) <= 390, 'the page does not scroll sideways');
  await b.size(1280, 900);
});

test('the gallery as wide as a website shows it, its navigation folded: the page "Lists and tables" opened from the overview takes the whole content and keeps one layout when scrolled to its end at once', { skip: SKIP, timeout: 90_000 }, async () => {
  const b = browser as Browser;
  // Scrollbars that lie over the content, as a Mac shows them without a mouse: the page keeps its whole width.
  await b.send('Emulation.setScrollbarsHidden', { hidden: true });
  try {
    await openPage(b, '/site/wide/');
    await b.waitFor('the gallery', "window.__one.state() === 'ready'", 40_000);
    await pressIn(b, 'the button that folds the navigation', `window.__one.app().querySelector('.oad-shell-fold')`);
    await b.waitFor('the folded navigation', `window.__one.app().querySelector('.oad-shell').hasAttribute('data-folded')`);
    await pressIn(b, 'the link to Lists and tables', `[...window.__one.app().querySelectorAll('.oad-shell-main a')].find((a) => (a.getAttribute('aria-label') || a.textContent).trim() === 'Open Lists and tables') || null`);
    const page = `(window.__one.app().querySelector('.oad-c-table') || { closest: () => null }).closest('section.oad-view')`;
    await b.waitFor('the page in place of the overview', `!!${page} && !!window.__one.app().querySelector('.oad-c-table .oad-c-actions') && window.__one.app().querySelectorAll('section.oad-view').length === 1`, 15_000);
    const width = Number(await b.value(`${page}.clientWidth`));
    assert.ok(width > 900, `the page takes the whole content beside the folded navigation (${width})`);
    assert.equal(await b.value(`${page}.hasAttribute('data-panel')`), false, 'a section opened from a link is not a panel');
    // What scrolls the page: the nearest element around it that scrolls, or else the app's window.
    const scroller = `(() => { for (let n = ${page}; n; n = n.parentElement || (n.getRootNode() && n.getRootNode().host)) { const o = n.ownerDocument.defaultView.getComputedStyle(n).overflowY; if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) return n; } return window.__one.frame().contentDocument.scrollingElement; })()`;
    // A fast fling of the wheel over the page, then its end at once.
    const at = (await b.value(`window.__one.offset(${page})`)) as { x: number; y: number };
    for (let i = 0; i < 12; i++) await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: 600 });
    await b.value(`(() => { const p = ${scroller}; p.scrollTop = p.scrollHeight; return true; })()`);
    // For two seconds after the scroll, on every frame of the app's window: nothing takes turns.
    const seen = (await b.value(`new Promise((done) => {
      const win = window.__one.frame().contentWindow;
      const p = ${page};
      const s = ${scroller};
      const read = () => { const t = p.querySelector('.oad-c-table'); const a = t.querySelector('.oad-c-actions'); const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(); };
        return { wrapped: String(a.hasAttribute('data-wrapped')), actions: box(a), table: box(t), clientWidth: String(p.clientWidth), scrollHeight: String(s.scrollHeight), scrollTop: String(s.scrollTop), app: box(window.__one.app().querySelector('.oad-shell')) }; };
      const out = {};
      let last = null;
      const end = win.performance.now() + 2000;
      const step = () => {
        const now = read();
        for (const k of Object.keys(now)) { const o = out[k] || (out[k] = { seen: [], changes: 0 }); if (!o.seen.includes(now[k])) o.seen.push(now[k]); if (last !== null && last[k] !== now[k]) o.changes++; }
        last = now;
        if (win.performance.now() < end) win.requestAnimationFrame(step); else done(out);
      };
      win.requestAnimationFrame(step);
    })`)) as Record<string, { seen: string[]; changes: number }>;
    for (const [k, v] of Object.entries(seen)) assert.equal(v.changes, 0, `${k} took turns between ${v.seen.slice(0, 3).join(' and ')}`);
    assert.ok(Number(await b.value(`${scroller}.scrollTop`)) > 0, 'the page is scrolled');
  } finally {
    await b.send('Emulation.setScrollbarsHidden', { hidden: false });
  }
});
