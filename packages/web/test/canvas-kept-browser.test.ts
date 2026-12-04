/**
 * A canvas that has drawn keeps its picture while a later scene cannot be
 * drawn. In a real Chrome, an app loaded on a runtime in the page and drawn
 * by the shell and the painter steps a square across its canvas; on every
 * odd frame the scene reads past the end of a list, and the tree holds the
 * host's placeholder in place of the canvas. Over twenty frames the canvas
 * is the same element throughout, its box and the page's height do not
 * change, the pixels after a failed frame are those of the last good one,
 * and no placeholder is in the page. Assistive technology is told once, in
 * the placeholder's words, and the return is not announced. A canvas whose
 * first scene fails shows the placeholder, and draws in its place once a
 * scene is good. Focus on the canvas survives a failed frame, and a key or a
 * press on a kept picture starts nothing and throws nothing; a key the
 * canvas listed does not scroll the page either. The picture is kept for a
 * short time only (`keptPictureMs`, set short or long here so no test waits
 * for the default): a scene that fails for good shows the placeholder and
 * its note after that time, and a canvas drawn again is kept again without a
 * second announcement. A painter disposed during a kept stretch draws
 * nothing more. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { pkg, repo } from './helpers.ts';
import { Browser, CHROME, SKIP, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { key } from './key-burst.ts';
import type { BurstDriver } from './key-burst.ts';
import { coreCatalogs } from './keys-follow-fixture.ts';
import { blink } from './canvas-kept-fixture.ts';
import type { BlinkOptions } from './canvas-kept-fixture.ts';

/**
 * The page's script: `__open(definition, mode)` loads the app on a runtime in the page and draws it with the shell;
 * `__invoke(action)` runs an action as its own rule would; `__frame()` says what is drawn now; `__watch()` starts
 * counting what the page announces and the elements it adds and removes.
 */
function pageEntry(): string {
  const src = (p: string): string => JSON.stringify(join(repo, p));
  return `
import { mountLocalApp } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
import { Host } from ${src('packages/runtime/src/index.ts')};
import { MemoryRegistry } from ${src('packages/core/src/index.ts')};
const CATALOGS = ${JSON.stringify(coreCatalogs())};
let current;
window.__thrown = [];
window.addEventListener('error', (e) => window.__thrown.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => window.__thrown.push(String(e.reason)));
const all = () => { const out = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { out.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return out; };
const deep = () => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a; };
window.__notes = [];
window.__open = async (definition, mode, keptPictureMs) => {
  if (current) { await current.dispose(); current = undefined; }
  const registry = new MemoryRegistry();
  for (const c of CATALOGS) registry.tryAdd(c);
  const approver = { async decide(requests) { const out = {}; for (const r of requests) out[[...r.part, r.name].join('.')] = {}; return out; } };
  const host = new Host({ registry, minIntervalMs: 16, maxUnattended: 0, approver });
  const stage = document.getElementById('stage');
  stage.replaceChildren();
  current = await mountLocalApp(stage, { host, registry, definition, mode, paint: { keptPictureMs, onSimplified: (parts) => { window.__notes = parts.map((p) => p.label + ' ' + p.note); } }, load: { principal: { id: 'pat', kind: 'person', name: 'Pat', roles: [], onBehalfOf: null }, instance: 'blink', device: 'browser-pat' } });
  return current.loaded.ok ? 'open' : JSON.stringify(current.loaded.error ?? current.loaded);
};
window.__invoke = async (action) => (await current.app.invoke(action, {}, { surface: null })).ok;
window.__dispose = async () => { await current.dispose(); current = undefined; return true; };
// When the canvas first kept its picture and when the placeholder was first drawn after it (performance.now()).
window.__times = () => window.__timesSeen;
window.__timeWatch = () => {
  window.__timesSeen = { kept: null, placeholder: null };
  const look = () => { const t = window.__timesSeen; const els = all(); if (t.kept === null && els.some((x) => x.hasAttribute('data-oad-kept'))) t.kept = performance.now(); if (t.kept !== null && t.placeholder === null && els.some((x) => x.matches('.oad-placeholder'))) t.placeholder = performance.now(); };
  for (const r of [document.body, ...all().filter((x) => x.shadowRoot).map((x) => x.shadowRoot)]) new MutationObserver(look).observe(r, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-oad-kept'] });
  return true;
};
// Every change to the page from now on, counted.
window.__quietWatch = () => { window.__changes = 0; new MutationObserver((rs) => { window.__changes += rs.length; }).observe(document, { childList: true, subtree: true, attributes: true, characterData: true }); return true; };
const board = () => all().find((x) => x.matches('canvas.oad-c-canvas-board')) ?? null;
let marks = 0;
window.__mark = () => { const b = board(); if (!b) return 0; if (b.__oadMark === undefined) b.__oadMark = ++marks; return b.__oadMark; };
const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(','); };
window.__frame = () => {
  const b = board();
  const els = all();
  return {
    board: b ? (b.__oadMark ?? 0) : null,
    boards: els.filter((x) => x.matches('canvas.oad-c-canvas-board')).length,
    kept: els.some((x) => x.hasAttribute('data-oad-kept')),
    placeholders: els.filter((x) => x.matches('.oad-placeholder')).map((x) => [...x.querySelectorAll('.oad-placeholder-text > *')].map((w) => w.textContent.trim()).join(' ')),
    box: box(b),
    card: box(els.find((x) => x.matches('[data-card]')) ?? null),
    height: document.documentElement.scrollHeight,
    pixels: b ? b.toDataURL() : '',
    active: (() => { const a = deep(); return !a ? 'none' : a === b ? 'board' : a.tagName.toLowerCase(); })(),
    heard: (els.find((x) => x.children.length === 0 && (x.textContent || '').startsWith('Heard: ')) || { textContent: '' }).textContent,
    errors: els.filter((x) => x.matches('.oad-node-error, .oad-surface-message')).map((x) => x.textContent.trim()),
  };
};
window.__watch = () => {
  window.__said = [];
  window.__added = 0;
  window.__removed = 0;
  const count = (n) => n.nodeType === 1 ? 1 + n.querySelectorAll('*').length : 0;
  const observe = (target) => new MutationObserver((records) => { for (const r of records) { for (const n of r.addedNodes) window.__added += count(n); for (const n of r.removedNodes) window.__removed += count(n); } }).observe(target, { childList: true, subtree: true });
  const roots = [document.body, ...all().filter((x) => x.shadowRoot).map((x) => x.shadowRoot)];
  for (const r of roots) observe(r);
  for (const live of all().filter((x) => x.matches('.oad-surface-live'))) new MutationObserver(() => { const t = live.textContent.trim(); if (t !== '') window.__said.push(t); }).observe(live, { childList: true, characterData: true, subtree: true });
  return true;
};
window.__counts = () => ({ said: window.__said, added: window.__added, removed: window.__removed, thrown: window.__thrown, notes: window.__notes, changes: window.__changes });
// Waits until the canvas keeps its picture, then disposes the app at once; says whether a placeholder had been drawn by then.
window.__disposeWhenKept = () => new Promise((resolve) => { const look = () => { const els = all(); if (els.some((x) => x.hasAttribute('data-oad-kept'))) { const shown = els.some((x) => x.matches('.oad-placeholder')); current.dispose().then(() => { current = undefined; resolve(shown ? 'placeholder' : 'kept'); }); } else requestAnimationFrame(look); }; look(); });
window.__center = () => { const b = board(); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
`;
}

const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Blink</title><style>html,body{margin:0;font:16px sans-serif} #stage{width:720px}</style></head><body><div id="stage"></div><div id="below" style="height:3000px"></div><script type="module" src="/page.js"></script></body></html>';

interface Frame {
  board: number | null;
  boards: number;
  kept: boolean;
  placeholders: string[];
  box: string | null;
  card: string | null;
  height: number;
  pixels: string;
  active: string;
  heard: string;
  errors: string[];
}

let dir = '';
let served: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-canvas-kept-'));
  writeFileSync(join(dir, 'entry.js'), pageEntry());
  await build({ entryPoints: [join(dir, 'entry.js')], bundle: true, format: 'esm', platform: 'browser', outfile: join(dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
  served = await serve(dir, '/', { '/page/': { body: PAGE } });
  browser = await Browser.start(CHROME as string, 900, 800);
});

after(async () => {
  await browser?.stop();
  await served?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const value = async <T>(expression: string): Promise<T> => (await browser!.value(expression)) as T;
const driver: BurstDriver = { send: (method, params) => browser!.send(method, params), value, buttonAt: async () => ({ x: 0, y: 0 }) };
const frame = (): Promise<Frame> => value<Frame>('window.__frame()');

/** Opens the app; the picture is kept for `keptMs` (long by default, so a busy machine does not end a stretch a test steps through by hand). */
async function open(o: BlinkOptions, keptMs = 10_000): Promise<void> {
  const b = browser!;
  await b.send('Page.navigate', { url: `${served!.origin}/page/` });
  await until('the page', async () => (await b.value('typeof window.__open === "function"').catch(() => false)) === true, 20_000);
  assert.equal(await value<string>(`window.__open(${JSON.stringify(blink(o))}, 'light', ${keptMs})`), 'open');
}

/** Waits until the frame `n` is drawn (an odd one kept, or shown as a placeholder; an even one drawn), and the canvas has drawn it. */
async function drawn(n: number): Promise<Frame> {
  await until(`frame ${n} to be drawn`, async () => {
    const f = await frame();
    const failed = f.kept || f.placeholders.length > 0;
    return (n % 2 === 1) === failed && (failed || f.boards === 1) ? true : null;
  }, 10_000);
  await value('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 30))))');
  return frame();
}

async function step(n: number): Promise<Frame> {
  assert.equal(await value<boolean>('window.__invoke("tick")'), true);
  return drawn(n);
}

async function pressBoard(): Promise<void> {
  const at = await value<{ x: number; y: number }>('window.__center()');
  await browser!.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' });
  for (const type of ['mousePressed', 'mouseReleased']) await browser!.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
}

const settle = (): Promise<unknown> => value('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 60))))');

test('over twenty frames, every other one failing, the canvas is one element of one size whose picture after a failed frame is the last good one, and it is announced once', { skip: SKIP, timeout: 90_000 }, async (t) => {
  await open({ start: 0 });
  const first = await drawn(0);
  assert.equal(first.boards, 1);
  const mark = await value<number>('window.__mark()');
  await value('window.__watch()');
  let last = await frame();
  const goodPictures = new Set<string>([last.pixels]);
  for (let n = 1; n <= 20; n++) {
    const f = await step(n);
    assert.equal(f.board, mark, `frame ${n}: the canvas is the same element`);
    assert.equal(f.boards, 1, `frame ${n}: one canvas`);
    assert.deepEqual(f.placeholders, [], `frame ${n}: no placeholder is drawn`);
    assert.equal(f.box, first.box, `frame ${n}: the canvas keeps its box`);
    assert.equal(f.card, first.card, `frame ${n}: the card keeps its box`);
    assert.equal(f.height, first.height, `frame ${n}: the page keeps its height`);
    assert.equal(f.kept, n % 2 === 1, `frame ${n}: kept only on a failed frame`);
    if (n % 2 === 1) assert.equal(f.pixels, last.pixels, `frame ${n}: the picture is the last good one`);
    else {
      assert.ok(!goodPictures.has(f.pixels), `frame ${n}: a good frame draws its own picture`);
      goodPictures.add(f.pixels);
    }
    last = f;
  }
  const counts = await value<{ said: string[]; added: number; removed: number; thrown: string[] }>('window.__counts()');
  t.diagnostic(`20 frames: ${counts.added} elements added, ${counts.removed} removed; announced ${JSON.stringify(counts.said)}`);
  assert.deepEqual(counts.said, ['Game screen cannot be shown by this host.']);
  assert.equal(counts.added, 0);
  assert.equal(counts.removed, 0);
  assert.deepEqual(counts.thrown, []);
});

test('a canvas whose first scene fails shows the placeholder, and draws in its place once a scene is good', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({ start: 1 });
  const failed = await drawn(1);
  assert.equal(failed.boards, 0);
  assert.equal(failed.kept, false);
  assert.deepEqual(failed.placeholders, ['Game screen cannot be shown by this host.']);
  const good = await step(2);
  assert.equal(good.boards, 1);
  assert.deepEqual(good.placeholders, []);
  // From here on the canvas has drawn, and keeps its picture.
  const mark = await value<number>('window.__mark()');
  const kept = await step(3);
  assert.equal(kept.board, mark);
  assert.equal(kept.kept, true);
  assert.deepEqual(kept.placeholders, []);
  assert.equal(kept.pixels, good.pixels);
});

test('focus on the canvas survives a failed frame; a key or a press on the kept picture starts nothing and throws nothing, and both work again with the next good scene', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({ start: 0, layout: 'heard' });
  await drawn(0);
  await pressBoard();
  await until('the press to be heard', async () => ((await frame()).heard.includes('press') ? true : null), 10_000);
  assert.equal((await frame()).active, 'board');
  await value('window.__watch()');

  const kept = await step(1);
  assert.equal(kept.kept, true);
  assert.equal(kept.active, 'board');
  const heard = kept.heard;
  await key(driver, 'ArrowRight', 'down');
  await key(driver, 'ArrowRight', 'up');
  await pressBoard();
  await settle();
  const still = await frame();
  assert.equal(still.heard, heard, 'nothing is heard while the picture is kept');
  assert.deepEqual(still.errors, []);
  assert.equal(still.active, 'board');

  const back = await step(2);
  assert.equal(back.kept, false);
  assert.equal(back.active, 'board');
  await key(driver, 'ArrowLeft', 'down');
  await key(driver, 'ArrowLeft', 'up');
  await until('the key to be heard', async () => ((await frame()).heard.includes('ArrowLeft:down ArrowLeft:up') ? true : null), 10_000);
  const counts = await value<{ said: string[]; thrown: string[] }>('window.__counts()');
  assert.deepEqual(counts.thrown, []);
  assert.deepEqual(counts.said, ['Game screen cannot be shown by this host.']);
  assert.deepEqual((await frame()).errors, []);
});

/** A key sent as a keyboard sends it, a press and its release, for keys the shared helper does not name. */
async function press(name: 'ArrowDown' | 'Space'): Promise<void> {
  const k = name === 'Space' ? { key: ' ', code: 'Space', vk: 32, text: ' ' } : { key: 'ArrowDown', code: 'ArrowDown', vk: 40 };
  for (const type of ['keyDown', 'keyUp']) await browser!.send('Input.dispatchKeyEvent', { type, key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, ...(type === 'keyDown' && 'text' in k ? { text: k.text } : {}) });
}

test('while the picture is kept, the keys the canvas listed do not scroll the page around it and start nothing', { skip: SKIP, timeout: 60_000 }, async () => {
  await open({ start: 0, layout: 'heard' });
  await drawn(0);
  await pressBoard();
  await until('the press to be heard', async () => ((await frame()).heard.includes('press') ? true : null), 10_000);
  assert.equal(await value<number>('(window.scrollTo(0, 0), window.scrollY)'), 0);
  const kept = await step(1);
  assert.equal(kept.kept, true);
  assert.equal(kept.active, 'board');
  await press('ArrowDown');
  await press('Space');
  await settle();
  const after = await frame();
  assert.equal(await value<number>('window.scrollY'), 0, 'a listed key scrolled the page while the picture was kept');
  assert.equal(after.heard, kept.heard);
  assert.equal(after.active, 'board');
  // A key the canvas did not list keeps what it does: the page scrolls.
  await browser!.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34 });
  await browser!.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34 });
  await until('the page to scroll', async () => ((await value<number>('window.scrollY')) > 0 ? true : null), 10_000);
  assert.deepEqual((await value<{ thrown: string[] }>('window.__counts()')).thrown, []);
});

test('a canvas whose scene fails for good keeps its picture for its time only, then shows the placeholder and its note; a good scene draws a canvas again, which is kept again and not announced again', { skip: SKIP, timeout: 60_000 }, async () => {
  const BOUND = 600;
  await open({ start: 0 }, BOUND);
  await drawn(0);
  await value('window.__watch()');
  await value('window.__timeWatch()');
  assert.equal(await value<boolean>('window.__invoke("tick")'), true);
  // Frames that fail too keep arriving; they do not make the stretch longer.
  assert.equal(await value<boolean>('window.__invoke("fail")'), true);
  assert.equal(await value<boolean>('window.__invoke("fail")'), true);
  await until('the placeholder to be drawn', async () => ((await frame()).placeholders.length > 0 ? true : null), 10_000);
  const times = await value<{ kept: number | null; placeholder: number | null }>('window.__times()');
  assert.ok(times.kept !== null && times.placeholder !== null, 'the picture was kept before the placeholder was drawn');
  const kept = times.placeholder - times.kept;
  assert.ok(kept >= BOUND - 50 && kept < BOUND + 5000, `the picture was kept for ${Math.round(kept)} ms`);
  await settle();
  const replaced = await frame();
  assert.equal(replaced.boards, 0, 'the canvas element is gone');
  assert.equal(replaced.kept, false);
  assert.deepEqual(replaced.placeholders, ['Game screen cannot be shown by this host.']);
  assert.deepEqual((await value<{ notes: string[] }>('window.__counts()')).notes, ['Game screen cannot be shown by this host.']);

  const again = await step(6);
  assert.equal(again.boards, 1);
  assert.deepEqual(again.placeholders, []);
  assert.deepEqual((await value<{ notes: string[] }>('window.__counts()')).notes, []);
  const mark = await value<number>('window.__mark()');
  await value('window.__timeWatch()');
  await step(7);
  const second = await value<{ kept: number | null; placeholder: number | null }>('window.__times()');
  assert.ok(second.kept !== null, 'the canvas drawn again keeps its picture again');
  const f = await frame();
  if (f.boards === 1) assert.equal(f.board, mark);
  const counts = await value<{ said: string[]; thrown: string[] }>('window.__counts()');
  assert.deepEqual(counts.said, ['Game screen cannot be shown by this host.'], 'the second stretch began within the quiet time and is not announced');
  assert.deepEqual(counts.thrown, []);
});

test('the painter disposed while a canvas keeps its picture leaves no timer that paints or throws', { skip: SKIP, timeout: 60_000 }, async () => {
  const BOUND = 800;
  await open({ start: 0 }, BOUND);
  await drawn(0);
  assert.equal(await value<boolean>('window.__invoke("tick")'), true);
  assert.equal(await value<string>('window.__disposeWhenKept()'), 'kept');
  await settle();
  await value('window.__quietWatch()');
  await value(`new Promise((r) => setTimeout(() => r(true), ${BOUND + 600}))`);
  const counts = await value<{ changes: number; thrown: string[] }>('window.__counts()');
  assert.equal(counts.changes, 0, 'something was drawn after the painter was disposed');
  assert.deepEqual(counts.thrown, []);
});
