/**
 * The playground in a page of someone else's, as the project's website
 * embeds it: the page takes the stylesheet, the content of <body> and the
 * module script of the built playground.html, from a folder at any path,
 * and puts its own header and footer around them. In a real browser.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, elsewhere, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

const FOLDER = '/deep/path/to/the/playground/';

/** The three parts an embedding page takes from the built playground.html. */
function parts(dir: string): { stylesheet: string; body: string; script: string } {
  const html = readFileSync(join(dir, 'playground.html'), 'utf8');
  const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1] as string);
  const script = /<script type="module" src="([^"]+)"><\/script>/.exec(html)?.[1];
  const body = /<body>\s*([\s\S]*?)\s*<\/body>/.exec(html)?.[1];
  assert.ok(links.includes('playground.css') && script !== undefined && body !== undefined, 'playground.html has the stylesheet, the module script and a body to take');
  return { stylesheet: 'playground.css', body, script };
}

/** A page of the test's own around the playground: a header, a footer, styles of its own and, when hostile, styles meant to bend everything. */
function page(dir: string, o: { theme?: string; hostile?: boolean; withPlayground?: boolean } = {}): string {
  const p = parts(dir);
  const hostile = o.hostile === true
    ? `<style>
* { box-sizing: content-box !important; letter-spacing: 3px !important; font: italic 23px/2.7 Georgia, serif !important; color: #c0f !important; text-transform: uppercase !important; }
div, span, button, a, p, h1, h2, h3, nav, ul, li, pre, textarea, section, header, main { padding: 9px !important; margin: 5px !important; border: 4px dashed lime !important; background: yellow !important; border-radius: 0 !important; }
.oadpg, .oadpg-bar, .oadpg-sample, .oadpg-tab, .oadpg-input { display: none !important; }
button { width: 300px !important; } iframe { display: none !important; } svg { width: 90px !important; }
</style>`
    : '';
  const head = o.withPlayground === false ? '' : `<link rel="stylesheet" href="${FOLDER}${p.stylesheet}"><script type="module" src="${FOLDER}${p.script}"></script>`;
  const body = o.withPlayground === false ? '' : p.body;
  return `<!doctype html><html lang="en"${o.theme === undefined ? '' : ` data-theme="${o.theme}"`}><head><meta charset="utf-8"><title>A page around the playground</title>
<style>html, body { margin: 0; } body { font: 16px/1.5 Georgia, serif; color: rgb(34, 34, 34); background: rgb(255, 255, 255); }
header { height: 64px; display: flex; align-items: center; gap: 16px; padding: 0 24px; } h1 { font-size: 20px; margin: 0; } a { color: rgb(6, 69, 173); }
button.page-button { padding: 4px 10px; } main { height: 600px; } footer { padding: 24px; }</style>
${hostile}${head}</head><body><header><h1 class="page-title">The page’s own heading</h1><a class="page-link" href="#">A link of the page</a><button class="page-button" type="button">A button of the page</button></header>
<main>${body}</main><footer><p class="page-foot">The page’s own footer</p></footer></body></html>`;
}

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, FOLDER, {
    '/site/': { body: page(dir), csp: "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'" },
    '/site/dark/': { body: page(dir, { theme: 'dark' }) },
    '/site/hostile/': { body: page(dir, { hostile: true }) },
    '/site/bare/': { body: page(dir, { withPlayground: false }) },
  });
  browser = await Browser.start(CHROME as string, 1280, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const PAGE_LOOK = `(() => {
  const pick = (el) => { const s = getComputedStyle(el); return [s.fontFamily, s.fontSize, s.lineHeight, s.color, s.backgroundColor, s.margin, s.padding, s.letterSpacing, s.boxSizing, s.display, s.overflow].join(' | '); };
  return { html: pick(document.documentElement), body: pick(document.body), h1: pick(document.querySelector('.page-title')), a: pick(document.querySelector('.page-link')), button: pick(document.querySelector('.page-button')), foot: pick(document.querySelector('.page-foot')), sheets: document.adoptedStyleSheets.length, styles: document.querySelectorAll('style').length };
})()`;

async function ready(b: Browser): Promise<void> {
  await b.waitFor('the app to run', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
}

test('the playground’s styles reach nothing of the page around it', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.send('Page.navigate', { url: `${server?.origin}/site/bare/` });
  await until('the bare page', async () => (await b.value('document.readyState === "complete" && !!document.querySelector(".page-title")')) === true);
  const without = (await b.value(PAGE_LOOK)) as Record<string, unknown>;
  await b.open(`${server?.origin}/site/?example=component-gallery`);
  await ready(b);
  const withIt = (await b.value(PAGE_LOOK)) as Record<string, unknown>;
  assert.deepEqual(withIt, without, 'the page’s html, body, heading, link, button and footer look the same with the playground in it');
  // Everything the playground draws is inside its one root element.
  const outside = (await b.value(`[...document.body.children].map((c) => c.localName).join(' ') + ' / ' + [...document.querySelector('main').children].map((c) => c.localName + '.' + c.className).join(' ')`)) as string;
  assert.equal(outside, 'header main footer / oad-playground.oadpg-root');
  const classes = (await b.value(`[...window.__pg.ui().querySelectorAll('[class]')].flatMap((e) => [...e.classList]).filter((c) => !c.startsWith('oadpg')).join(' ')`)) as string;
  assert.equal(classes, '', 'every class of the playground’s own carries its prefix');
});

test('a hostile page’s styles do not bend the playground', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const look = `(() => {
    const ui = window.__pg.ui();
    // Sizes that do not follow the width the page gives the root: heights of one line, and widths of controls that keep theirs.
    const pick = (sel, size = true) => { const el = ui.querySelector(sel); const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return [s.fontFamily, s.fontSize, s.fontStyle, s.fontWeight, s.color, s.backgroundColor, s.padding, s.margin, s.borderTopStyle, s.letterSpacing, s.textTransform, s.boxSizing, s.display, size ? Math.round(r.width) + 'x' + Math.round(r.height) : ''].join(' | '); };
    const root = window.__pg.host().getBoundingClientRect();
    const pg = window.__pg.pg().getBoundingClientRect();
    return { bar: pick('.oadpg-bar', false) + Math.round(ui.querySelector('.oadpg-bar').getBoundingClientRect().height), name: pick('.oadpg-current-name', false), seg: pick('.oadpg-seg > button'), tab: pick('.oadpg-tab[aria-selected="true"]'), chip: pick('.oadpg-chip'), undo: pick('.oadpg-doc-actions > button'), editor: pick('.oadpg-input', false), status: pick('.oadpg-status', false), frame: pick('.oadpg-device > iframe', false), fills: Math.round(pg.width) === Math.round(root.width) && Math.round(pg.height) === Math.round(root.height) };
  })()`;
  await b.open(`${server?.origin}/site/?example=component-gallery`);
  await ready(b);
  const plain = (await b.value(look)) as Record<string, unknown>;
  await b.open(`${server?.origin}/site/hostile/?example=component-gallery`);
  await ready(b);
  const bent = (await b.value(look)) as Record<string, unknown>;
  // The root element is the page's to size and frame; what is inside it is the playground's.
  assert.deepEqual(bent, plain, 'the playground looks the same inside a page whose styles try to bend everything, and fills the root the page gives it');
  const appFont = await b.value(`getComputedStyle(window.__pg.appRoot().querySelector('.oad-shell')).fontFamily`);
  assert.match(String(appFont), /Inter/, 'the app keeps its design inside its window');
});

test('every file is addressed from the module script, so the folder works at any path', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const s = server as Served;
  b.requests.length = 0;
  s.asked.length = 0;
  await b.open(`${s.origin}/site/?example=word-game`);
  await ready(b);
  await b.press('Start', "window.__pg.appButton('Start')");
  await b.press('the word field', "window.__pg.appField('Type a word')");
  await b.type('zzz');
  await b.press('Try it', "window.__pg.appButton('Try it')");
  await until('code to run through the worker', async () => Number(await b.value("window.__pg.pg().getAttribute('data-code-runs') || 0")) > 0, 30_000);
  const asked = s.asked.filter((p) => p !== '/site/' && p !== '/favicon.ico');
  assert.ok(asked.length >= 8, `the playground loaded its files (${asked.join(' ')})`);
  for (const p of asked) assert.ok(p.startsWith(FOLDER), `${p} is addressed from the playground’s own folder`);
  for (const f of ['playground.js', 'host.js', 'code-worker.js', 'quickjs.wasm', 'fonts/InterVariable.woff2', 'examples/word-game.json', 'examples/documents/org.openappdefinition.core@0.2.0.json']) assert.ok(asked.includes(`${FOLDER}${f}`), `${f} was loaded from the folder`);
  assert.deepEqual(elsewhere(b.requests, s.origin), [], 'nothing was asked of another origin');
});

test('the colour mode follows data-theme on the page’s <html> at once, and the system’s without it', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.colorScheme('light');
  await b.open(`${server?.origin}/site/dark/?example=support-dashboard`);
  await ready(b);
  const modes = `[window.__pg.pg().getAttribute('data-mode'), window.__pg.appRoot().querySelector('.oad-root').getAttribute('data-mode'), getComputedStyle(window.__pg.pg()).backgroundColor]`;
  const dark = (await b.value(modes)) as string[];
  assert.deepEqual(dark.slice(0, 2), ['dark', 'dark']);
  await b.value(`document.documentElement.setAttribute('data-theme', 'light')`);
  await until('the light mode', async () => ((await b.value(modes)) as string[])[1] === 'light', 3000);
  const light = (await b.value(modes)) as string[];
  assert.deepEqual(light.slice(0, 2), ['light', 'light']);
  assert.notEqual(light[2], dark[2], 'the playground’s own ground changed with it');
  await b.colorScheme('dark');
  await b.value(`document.documentElement.removeAttribute('data-theme')`);
  await until('the system’s mode', async () => ((await b.value(modes)) as string[])[0] === 'dark', 3000);
  assert.deepEqual(((await b.value(modes)) as string[]).slice(0, 2), ['dark', 'dark']);
  await b.colorScheme('light');
});

test('?example= chooses the sample and is kept in step, so a link can be shared and Back works, with no reload', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.origin}/site/?example=trip-savings&keep=yes`);
  await ready(b);
  assert.match(String(await b.value("window.__pg.ui().querySelector('.oadpg-current-name').textContent")), /Trip savings/);
  await b.value('window.__stillHere = true');
  await b.press('the samples button', "window.__pg.uiButton('Samples')");
  await b.press('Component gallery', `[...window.__pg.ui().querySelectorAll('.oadpg-drawer .oadpg-sample')].find((a) => a.dataset.sample === 'component-gallery')`);
  await b.waitFor('the gallery', "window.__pg.state() === 'ready' && /Component gallery/.test(window.__pg.ui().querySelector('.oadpg-current-name').textContent)", 30_000);
  assert.equal(await b.value('location.search'), '?example=component-gallery&keep=yes');
  assert.equal(await b.value('window.__stillHere'), true, 'the page was not reloaded');
  await b.value('history.back()');
  await b.waitFor('trip savings again', "/Trip savings/.test(window.__pg.ui().querySelector('.oadpg-current-name').textContent)", 10_000);
  await ready(b);
  assert.equal(await b.value('location.search'), '?example=trip-savings&keep=yes');
  assert.equal(await b.value('window.__stillHere'), true);
  assert.match(String(await b.value('window.__pg.appText()')), /saving|Savings|goal/i);
});

test('the root takes the height it is given and the page never scrolls sideways, down to a phone', { skip: SKIP }, async () => {
  const b = browser as Browser;
  for (const width of [1280, 720, 390]) {
    await b.size(width, 860);
    await b.open(`${server?.origin}/site/?example=purchase-approval`);
    await ready(b);
    const m = (await b.value(`({ root: Math.round(window.__pg.host().getBoundingClientRect().height), inner: Math.round(window.__pg.pg().getBoundingClientRect().height), scroll: document.documentElement.scrollWidth })`)) as { root: number; inner: number; scroll: number };
    assert.equal(m.root, 600, `at ${width} pixels the root is as tall as the page made it`);
    assert.equal(m.inner, 600);
    assert.ok(m.scroll <= width, `at ${width} pixels the page is ${m.scroll} pixels wide`);
  }
  await b.size(1280, 900);
});
