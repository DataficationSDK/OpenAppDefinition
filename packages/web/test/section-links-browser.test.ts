/**
 * Links to the app's main sections, in a real browser on the examples: a
 * link on the component gallery's Overview to one of its sections shows that
 * section in full, marked in the navigation, with no way back, as choosing
 * it in the navigation does, at desktop width and at phone width. A record
 * opened from a list, a view that is not a section, still opens beside the
 * list with its way back. With `OAD_SHOTS` set to a folder, the screens are
 * saved there.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

const SHOTS = process.env['OAD_SHOTS'];

/** A page of one app on its own, at the width and height its address names. */
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>One app</title>
<script>const q = new URLSearchParams(location.search); document.documentElement.setAttribute('data-theme', 'light');</script>
<link rel="stylesheet" href="/b/playground.css"><script type="module" src="/b/playground.js"></script>
<style>body { margin: 0; } oad-playground { display: block; }</style></head>
<body><main id="m"></main><script>
const e = document.createElement('oad-playground'); e.className = 'oadpg-root'; e.setAttribute('show', 'app'); e.setAttribute('example', q.get('example'));
e.style.width = q.get('w') + 'px'; e.style.height = q.get('h') + 'px'; document.getElementById('m').append(e);
</script></body></html>`;

/** Helpers in the page: the app's shadow root and what the person sees of the views and the navigation. */
const HELPERS = `(() => {
  const el = () => document.querySelector('oad-playground');
  const frame = () => el() && el().shadowRoot && el().shadowRoot.querySelector('iframe');
  const app = () => { const f = frame(); const h = f && f.contentDocument && f.contentDocument.querySelector('.oad-host'); return h && h.shadowRoot; };
  const seen = () => {
    const a = app();
    const views = [...a.querySelectorAll('.oad-view')].filter((v) => v.getBoundingClientRect().width > 0);
    const marked = [...a.querySelectorAll('.oad-shell-section[aria-current="page"]')].map((s) => s.textContent.trim());
    const main = a.querySelector('.oad-shell-main').getBoundingClientRect();
    return {
      views: views.map((v) => ({ title: v.querySelector('.oad-surface-title').textContent.trim(), panel: v.hasAttribute('data-panel'), width: Math.round(v.getBoundingClientRect().width), back: views.length > 0 && [...v.querySelectorAll('.oad-surface-back, .oad-surface-close')].some((b) => !b.hidden && b.getBoundingClientRect().width > 0) })),
      marked,
      main: Math.round(main.width),
    };
  };
  window.__s = { el, frame, app, seen };
  return true;
})()`;

interface Seen {
  views: { title: string; panel: boolean; width: number; back: boolean }[];
  marked: string[];
  main: number;
}

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, '/b/', { '/one/': { body: PAGE } });
  browser = await Browser.start(CHROME as string, 1280, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function shot(b: Browser, name: string): Promise<void> {
  if (SHOTS === undefined || SHOTS === '') return;
  writeFileSync(join(SHOTS, `${name}.png`), await b.screenshot());
}

/** Opens one app on its own in a window of its size, and answers its permission sheet as a person does, when it asks. */
async function openApp(b: Browser, example: string, w: number, h: number): Promise<void> {
  await b.size(w, h);
  await b.send('Page.navigate', { url: `${server?.origin}/one/?example=${example}&w=${w}&h=${h}` });
  await until('the page', async () => (await b.value('document.readyState === "complete" && !!document.querySelector("oad-playground")')) === true);
  await b.value(HELPERS);
  await b.waitFor('the app', `(() => { const a = window.__s.app(); return !!a && (!!a.querySelector('.oad-shell-main [data-oad-key]') || !!a.querySelector('dialog[open]')); })()`, 40_000);
  if ((await b.value(`!!window.__s.app().querySelector('dialog[open]')`)) === true) {
    await pressAt(b, `window.__s.app().querySelector('dialog[open] [data-action=confirm], dialog[open] [data-action=approve]')`);
    await b.waitFor('the sheet to close', `!window.__s.app().querySelector('dialog[open]')`, 10_000);
  }
  await b.waitFor('the view', `!!window.__s.app().querySelector('.oad-shell-main [data-oad-key]')`, 20_000);
  await wait(400);
}

/** Moves the mouse onto what the finder finds in the app's window, rests, and presses once. */
async function pressAt(b: Browser, finder: string): Promise<void> {
  const at = (await until('the target', async () => (await b.value(`(() => { const n = ${finder}; if (!n) return null; n.scrollIntoView({ block: 'center' }); const f = window.__s.frame().getBoundingClientRect(); const r = n.getBoundingClientRect(); return { x: f.left + r.left + r.width / 2, y: f.top + r.top + r.height / 2 }; })()`)) as { x: number; y: number } | null)) as { x: number; y: number };
  for (let k = 3; k >= 0; k--) await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x - k * 20, y: at.y });
  await wait(300);
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

const byText = (selector: string, text: string): string => `[...window.__s.app().querySelectorAll(${JSON.stringify(selector)})].find((x) => x.textContent.trim() === ${JSON.stringify(text)} && x.getBoundingClientRect().width > 0)`;
const seen = async (b: Browser): Promise<Seen> => (await b.value('window.__s.seen()')) as Seen;

/** Waits until one view shows with the title, and returns what the person sees. */
async function showing(b: Browser, title: string): Promise<Seen> {
  return until(`${title} shown`, async () => {
    const s = await seen(b);
    return s.views.length === 1 && s.views[0]!.title === title ? s : null;
  });
}

for (const [name, w, h] of [['desktop', 1280, 900], ['phone', 390, 844]] as const) {
  test(`at ${name} width, a link on the component gallery's Overview to one of its sections shows that section in full, marked in the navigation and with no way back; choosing Overview returns`, { skip: SKIP, timeout: 120_000 }, async () => {
    const b = browser as Browser;
    await openApp(b, 'component-gallery', w, h);
    const before = await showing(b, 'Component gallery');
    assert.deepEqual(before.marked, ['Overview']);
    await pressAt(b, byText('a, button', 'Open Words and figures'));
    const after = await showing(b, 'Words and figures');
    await wait(300);
    await shot(b, `section-link-${name}`);
    const now = await seen(b);
    assert.deepEqual(now.views.map((v) => [v.title, v.panel, v.back]), [['Words and figures', false, false]], 'one view, not a pane beside the Overview, and no way back');
    assert.deepEqual(now.marked, ['Words and figures'], 'the navigation marks the section');
    assert.ok(Math.abs(now.views[0]!.width - before.views[0]!.width) <= 2, `the section takes the width the Overview took (${now.views[0]!.width} and ${before.views[0]!.width})`);
    assert.equal(after.main, before.main);
    // Choosing the section in the navigation shows the same, and choosing Overview returns.
    await pressAt(b, `window.__s.app().querySelector('.oad-shell-section[data-view="overview"]')`);
    const back = await showing(b, 'Component gallery');
    assert.deepEqual(back.marked, ['Overview']);
    await pressAt(b, `window.__s.app().querySelector('.oad-shell-section[data-view="words"]')`);
    const chosen = await showing(b, 'Words and figures');
    assert.deepEqual(chosen.views.map((v) => [v.title, v.panel, v.back]), now.views.map((v) => [v.title, v.panel, v.back]), 'a link to a section and the navigation show the same');
    assert.deepEqual(chosen.marked, ['Words and figures']);
  });
}

test('at desktop width, a ticket opened from the support dashboard\'s list, a view that is not a section, opens beside the list with its way back, and the list stays marked', { skip: SKIP, timeout: 120_000 }, async () => {
  const b = browser as Browser;
  await openApp(b, 'support-dashboard', 1280, 900);
  await showing(b, 'Tickets');
  await pressAt(b, `window.__s.app().querySelector('.oad-shell-main table tbody tr')`);
  const s = await until('the ticket beside the list', async () => {
    const x = await seen(b);
    return x.views.length === 2 ? x : null;
  });
  assert.equal(s.views[0]!.title, 'Tickets');
  assert.equal(s.views[0]!.panel, false);
  assert.equal(s.views[1]!.panel, true, 'the ticket opens as a pane beside the list');
  assert.equal(s.views[1]!.back, true, 'with a way back');
  assert.deepEqual(s.marked, ['Tickets']);
});
