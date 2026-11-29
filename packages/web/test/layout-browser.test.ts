/**
 * Layout measured in a real browser, on the examples and the look scenes:
 * a view's title and the line under it keep whole words beside its figures
 * at every width, a search form keeps a usable field in a row of filters,
 * options in a row of actions share their lines evenly, a goal stays
 * readable over the marks it crosses, the chosen segment of a segmented
 * choice is told from its track, and the navigation keeps its edges.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

/** A page of one app on its own, at the width, height and colour mode its address names. */
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>One app</title>
<script>const q = new URLSearchParams(location.search); document.documentElement.setAttribute('data-theme', q.get('theme') || 'light');</script>
<link rel="stylesheet" href="/b/playground.css"><script type="module" src="/b/playground.js"></script>
<style>body { margin: 0; } oad-playground { display: block; }</style></head>
<body><main id="m"></main><script>
const e = document.createElement('oad-playground'); e.className = 'oadpg-root'; e.setAttribute('show', 'app'); e.setAttribute('example', q.get('example'));
e.style.width = q.get('w') + 'px'; e.style.height = q.get('h') + 'px'; document.getElementById('m').append(e);
</script></body></html>`;

/** Helpers in the page: the app's shadow root, boxes in the page's coordinates, and contrast between computed colours. */
const HELPERS = `(() => {
  const el = () => document.querySelector('oad-playground');
  const frame = () => el() && el().shadowRoot && el().shadowRoot.querySelector('iframe');
  const app = () => { const f = frame(); const h = f && f.contentDocument && f.contentDocument.querySelector('.oad-host'); return h && h.shadowRoot; };
  const parse = (c) => { let m = /rgba?\\(([^)]+)\\)/.exec(c); if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0] / 255, p[1] / 255, p[2] / 255, p[3] ?? 1]; } m = /color\\(srgb ([^)]+)\\)/.exec(c); if (m) { const p = m[1].split(/[ /]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; } return null; };
  const lum = (c) => { const f = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const over = (top, under) => { const a = top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]; };
  const ground = (node) => { const stack = []; for (let n = node; n && n.nodeType === 1; n = n.parentElement || (n.getRootNode() && n.getRootNode().host)) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c[3] > 0) { stack.push(c); if (c[3] >= 1) break; } } let r = [1, 1, 1, 1]; for (const c of stack.reverse()) r = over(c, r); return r; };
  // Words of three letters or more drawn on more than one line, in the text of the given elements.
  const broken = (els) => { const out = []; for (const e of els) { const w = e.ownerDocument.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const re = /\\S{3,}/g; let m; while ((m = re.exec(n.data))) { const r = e.ownerDocument.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const tops = new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))); if (tops.size > 1) out.push(m[0]); } } } return out; };
  window.__t = { el, frame, app, parse, ratio, over, ground, broken };
  return true;
})()`;

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, '/b/', { '/one/': { body: PAGE } });
  browser = await Browser.start(CHROME as string, 1400, 1000);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Opens one app on its own and answers its permission sheet as a person does, when it asks. */
async function openApp(b: Browser, example: string, w: number, h = 900, theme: 'light' | 'dark' = 'light', answer = true): Promise<void> {
  await b.colorScheme(theme);
  await b.send('Page.navigate', { url: `${server?.origin}/one/?example=${example}&w=${w}&h=${h}&theme=${theme}` });
  await until('the page', async () => (await b.value('document.readyState === "complete" && !!document.querySelector("oad-playground")')) === true);
  await b.value(HELPERS);
  await b.waitFor('the app', `(() => { const a = window.__t.app(); return !!a && (!!a.querySelector('.oad-shell-main [data-oad-key]') || !!a.querySelector('dialog[open]')); })()`, 40_000);
  if (!answer) return;
  if ((await b.value(`!!window.__t.app().querySelector('dialog[open]')`)) === true) {
    const finder = `window.__t.app().querySelector('dialog[open] [data-action=confirm], dialog[open] [data-action=approve]')`;
    await pressAt(b, finder);
    await b.waitFor('the sheet to close', `!window.__t.app().querySelector('dialog[open]')`, 10_000);
  }
  await b.waitFor('the view', `!!window.__t.app().querySelector('.oad-shell-main [data-oad-key]')`, 20_000);
  await wait(400);
}

/** Moves the mouse onto what the finder finds in the app's window, rests, and presses once. */
async function pressAt(b: Browser, finder: string): Promise<void> {
  const at = (await until('the target', async () => (await b.value(`(() => { const n = ${finder}; if (!n) return null; const f = window.__t.frame().getBoundingClientRect(); const r = n.getBoundingClientRect(); return { x: f.left + r.left + r.width / 2, y: f.top + r.top + r.height / 2 }; })()`)) as { x: number; y: number } | null)) as { x: number; y: number };
  for (let k = 3; k >= 0; k--) await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x - k * 20, y: at.y });
  await wait(700);
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

const WORDS_UNDER_TITLE = `(() => { const a = window.__t.app(); const t = a.querySelector('.oad-surface-title'); const caption = a.querySelector('.oad-view [data-oad-summary] + [data-style="caption"]'); return window.__t.broken([t, caption].filter(Boolean)); })()`;

test('a view’s title and the line under it keep whole words beside the figures at every width from 320 to 1280, going wider and going narrower', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openApp(b, 'support-dashboard', 320);
  const widths: number[] = [];
  for (let w = 320; w <= 1280; w += 40) widths.push(w);
  for (const w of [...widths, ...widths.slice().reverse()]) {
    await b.value(`window.__t.el().style.width = '${w}px'`);
    await wait(250);
    assert.deepEqual(await b.value(WORDS_UNDER_TITLE), [], `no word of the title or the line under it is broken at ${w}`);
  }
  // A panel opened beside the view narrows it: the title band follows.
  await openApp(b, 'expense-agent', 1280);
  await b.value(`[...window.__t.app().querySelectorAll('button')].find((x) => x.textContent.trim() === 'File a receipt').click()`);
  await b.waitFor('the panel', `!!window.__t.app().querySelector('.oad-view[data-panel]')`);
  for (let w = 1280; w >= 640; w -= 40) {
    await b.value(`window.__t.el().style.width = '${w}px'`);
    await wait(250);
    assert.deepEqual(await b.value(WORDS_UNDER_TITLE), [], `no word of the title is broken at ${w} with the panel open`);
  }
});

test('a search form in a row of filters keeps a field of at least 12rem, going onto a line of its own where the row cannot give it that', { skip: SKIP }, async () => {
  const b = browser as Browser;
  for (const example of ['support-dashboard', 'support-dashboard-premium']) {
    await openApp(b, example, 1280);
    for (let w = 1280; w >= 560; w -= 40) {
      await b.value(`window.__t.el().style.width = '${w}px'`);
      await wait(250);
      const field = (await b.value(`(() => { const a = window.__t.app(); const l = [...a.querySelectorAll('label')].find((x) => x.textContent.includes('Words in the subject')); return a.getElementById(l.getAttribute('for')).getBoundingClientRect().width; })()`)) as number;
      assert.ok(field >= 191.5, `${example} at ${w}: the search field is ${field}px wide`);
    }
  }
});

test('options in a row of actions that need two lines share them evenly: the four tools of Grid Sketch are two and two, never three and one', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openApp(b, 'grid-sketch', 600, 1000);
  const lines = `(() => { const a = window.__t.app(); const set = [...a.querySelectorAll('.oad-c-actions .oad-c-options')].find((o) => o.textContent.includes('Pencil')); const tops = [...set.children].map((c) => Math.round(c.getBoundingClientRect().top)); return [...new Set(tops)].map((t) => tops.filter((x) => x === t).length); })()`;
  // Where the picture's column is narrow: the app's one card in a phone's width, and beside the colors from 580 pixels on.
  for (const w of [380, 600, 700]) {
    await b.value(`window.__t.el().style.width = '${w}px'`);
    await wait(400);
    assert.deepEqual(await b.value(lines), [2, 2], `two and two at ${w}`);
  }
  await b.value(`window.__t.el().style.width = '1200px'`);
  await wait(400);
  assert.deepEqual(await b.value(lines), [4], 'one line where they fit');
});

/** The goals of the look scene: each dashed line against the band under it, each mark it crosses, and its label. */
const GOALS = `(() => {
  const t = window.__t; const roots = []; const walk = (r) => { roots.push(r); for (const e of r.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot); }; walk(document);
  const out = [];
  for (const r of roots) for (const g of r.querySelectorAll('.oad-c-chart-goal')) {
    const svg = g.ownerSVGElement; const surface = t.ground(svg);
    const dash = g.querySelector('line:not(.oad-c-chart-goal-casing)'); const casing = g.querySelector('.oad-c-chart-goal-casing'); const label = g.querySelector('text'); const plate = g.querySelector('.oad-c-chart-goal-plate');
    const dc = t.over(t.parse(getComputedStyle(dash).stroke), surface); const cc = casing ? t.parse(getComputedStyle(casing).stroke) : null;
    const lb = dash.getBoundingClientRect(); const tb = label.getBoundingClientRect();
    // Only filled marks (bars and areas) count as crossed: a goal is read against the surface where the marks are lines or points.
    const marks = [...svg.querySelectorAll('.oad-c-chart-marks .oad-c-bar, .oad-c-chart-marks .oad-c-area')];
    const points = [...svg.querySelectorAll('.oad-c-chart-marks .oad-c-point')];
    const covers = [...g.querySelectorAll('*')].filter((x) => x.matches('.oad-c-chart-goal-casing') || (x.tagName !== 'text' && x.tagName !== 'line' && getComputedStyle(x).fill !== 'none' && t.ratio(t.parse(getComputedStyle(x).fill), surface) < 1.01));
    const pointsHidden = points.filter((p) => { const pb = p.getBoundingClientRect(); return covers.some((c) => { const cb = c.getBoundingClientRect(); return cb.left < pb.right && cb.right > pb.left && cb.top < pb.bottom && cb.bottom > pb.top; }); }).length;
    const hits = (bx) => marks.filter((m) => { const mb = m.getBoundingClientRect(); return mb.width > 0 && mb.height > 0 && mb.left < bx.right && mb.right > bx.left && mb.top < bx.bottom && mb.bottom > bx.top; });
    const crossed = hits(lb).map((m) => t.over(t.parse(getComputedStyle(m).fill), surface));
    const pb = plate && plate.getBoundingClientRect();
    out.push({
      chart: svg.closest('[data-oad-key]').getAttribute('data-oad-key'),
      filled: marks.length > 0,
      band: !!casing,
      plate: !!plate,
      points: points.length,
      pointsHidden,
      dashOnBand: cc ? t.ratio(dc, cc) : 0,
      // Against each mark it crosses, the line reads by its dashes or by the band of the surface under them.
      worstCrossing: crossed.length === 0 ? Infinity : Math.min(...crossed.map((m) => Math.max(t.ratio(dc, m), cc ? t.ratio(cc, m) : 0))),
      labelOverMarks: hits(tb).length > 0,
      labelOnPlate: !!pb && pb.left <= tb.left && pb.right >= tb.right && pb.top <= tb.top + 0.5 && pb.bottom >= tb.bottom - 0.5 && t.ratio(t.parse(getComputedStyle(label).fill), t.parse(getComputedStyle(plate).fill)) >= 4.5,
    });
  }
  return out;
})()`;

test('a goal stays readable over the marks: its line keeps 3 to 1 against the surface and against each mark it crosses, and its label lies clear of the marks or on a plate of the surface, in the default design in both modes and in a monochrome one', { skip: SKIP }, async () => {
  const b = browser as Browser;
  for (const design of ['', 'brand']) {
    for (const mode of ['light', 'dark'] as const) {
      await b.colorScheme(mode);
      await b.send('Page.navigate', { url: `${server?.base}look.html?scene=chartGoals&mode=${mode}${design === '' ? '' : `&design=${design}`}` });
      await b.waitFor('the scene', `document.body.dataset.ready === 'yes'`);
      await wait(600);
      await b.value(HELPERS);
      const goals = (await b.value(GOALS)) as { chart: string; filled: boolean; band: boolean; plate: boolean; points: number; pointsHidden: number; dashOnBand: number; worstCrossing: number | null; labelOverMarks: boolean; labelOnPlate: boolean }[];
      assert.equal(goals.length, 6);
      const lines = goals.filter((g) => !g.filled);
      assert.ok(lines.length > 0 && lines.every((g) => g.points > 0), 'the scene has a chart of lines and points with a goal');
      for (const g of lines) {
        const where = `${design || 'default'} ${mode} ${g.chart}`;
        assert.deepEqual([g.band, g.plate, g.pointsHidden], [false, false, 0], `${where}: over lines and points the goal has no band and no plate and hides no point`);
      }
      for (const g of goals.filter((x) => x.filled)) {
        const where = `${design || 'default'} ${mode} ${g.chart}`;
        assert.ok(g.dashOnBand >= 3, `${where}: the dashes against their band ${g.dashOnBand}`);
        assert.ok(g.worstCrossing === null || g.worstCrossing >= 3, `${where}: the line against a mark it crosses ${g.worstCrossing}`);
        assert.ok(!g.labelOverMarks || g.labelOnPlate, `${where}: the label over the marks stands on a plate of the surface`);
      }
      assert.ok(goals.some((g) => g.labelOverMarks), `${design || 'default'} ${mode}: the scene has a label over the marks`);
    }
  }
});

test('the chosen segment is told from its track by an edge of at least 3 to 1, without changing its size, in the permission sheet and in the playground’s bar, in both modes', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const EDGE = `(() => { const t = window.__t; const c = SEG.querySelector('[aria-pressed=true]'); const track = t.ground(SEG); const fill = t.ground(c); const cs = getComputedStyle(c); const ring = /(rgba?\\([^)]+\\)|color\\([^)]+\\))\\s+0px\\s+0px\\s+0px\\s+1px/.exec(cs.boxShadow); const edge = ring ? t.over(t.parse(ring[1]), fill) : fill; const others = [...SEG.querySelectorAll('[aria-pressed=false]')]; return { fill: t.ratio(fill, track), edge: t.ratio(edge, track), height: c.getBoundingClientRect().height, others: others.map((o) => o.getBoundingClientRect().height) }; })()`;
  for (const mode of ['light', 'dark'] as const) {
    await openApp(b, 'purchase-approval', 900, 900, mode, false);
    await b.waitFor('the sheet', `!!window.__t.app().querySelector('dialog[open] .oad-segmented')`, 20_000);
    await b.value(`(() => { const s = window.__t.app().querySelector('dialog[open] .oad-segmented'); for (let n = s; n; n = n.parentElement) { if (n.tagName === 'DETAILS') n.open = true; } return true; })()`);
    await wait(300);
    const sheet = (await b.value(EDGE.replaceAll('SEG', `window.__t.app().querySelector('dialog[open] .oad-segmented')`))) as { fill: number; edge: number; height: number; others: number[] };
    assert.ok(Math.max(sheet.fill, sheet.edge) >= 3, `the sheet, ${mode}: fill ${sheet.fill}, edge ${sheet.edge}`);
    assert.ok(sheet.others.every((h) => Math.abs(h - sheet.height) < 0.5), 'the chosen segment is as tall as the others');
    await b.colorScheme(mode);
    await b.send('Page.navigate', { url: `${server?.base}playground.html?mode=${mode}&example=trip-savings` });
    await b.waitFor('the playground', `!!document.querySelector('oad-playground')?.shadowRoot?.querySelector('.oadpg-seg > button[aria-pressed=true]')`, 30_000);
    await b.value(HELPERS);
    for (const i of [0, 1]) {
      const bar = (await b.value(EDGE.replaceAll('SEG', `[...document.querySelector('oad-playground').shadowRoot.querySelectorAll('.oadpg-seg')].filter((s) => s.getClientRects().length)[${i}]`))) as { fill: number; edge: number; height: number; others: number[] };
      assert.ok(Math.max(bar.fill, bar.edge) >= 3, `the playground's choice ${i}, ${mode}: fill ${bar.fill}, edge ${bar.edge}`);
      assert.ok(bar.others.every((h) => Math.abs(h - bar.height) < 0.5));
    }
  }
});

test('the navigation keeps its edges: the fold control keeps the row’s inset, a 99+ mark stays inside its square, and the narrow window’s panel has an edge that shows in dark mode', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const look = async (query: string, mode: 'light' | 'dark', w: number, h: number): Promise<void> => {
    await b.size(w, h);
    await b.colorScheme(mode);
    await b.send('Page.navigate', { url: `${server?.base}look.html?scene=record&mode=${mode}&${query}` });
    await b.waitFor('the scene', `document.body.dataset.ready === 'yes'`);
    await wait(600);
    await b.value(HELPERS);
  };
  const R = `document.querySelector('.oad-host').shadowRoot`;
  try {
    await look('', 'light', 1100, 700);
    const row = (await b.value(`(() => { const r = ${R}; const box = (s) => r.querySelector(s).getBoundingClientRect(); return { fold: box('.oad-shell-fold').right, section: box('.oad-shell-section').right, nav: box('.oad-shell-nav').right }; })()`)) as { fold: number; section: number; nav: number };
    assert.ok(Math.abs(row.fold - row.section) < 0.5, `the fold control ends where the sections do (${row.fold}, ${row.section})`);
    assert.ok(row.nav - row.fold >= 12, `and keeps the row's inset from the border (${row.nav - row.fold}px)`);
    await look('folded=1&sections=many', 'light', 1100, 700);
    const marks = (await b.value(`(() => { const r = ${R}; const s = [...r.querySelectorAll('.oad-shell-section')].filter((x) => x.getClientRects().length).slice(0, 3); ['7', '99', '99+'].forEach((m, i) => s[i].setAttribute('data-mark', m)); return s.map((x) => { const a = getComputedStyle(x, '::after'); return { mark: x.getAttribute('data-mark'), end: parseFloat(a.insetInlineEnd), ring: 2 }; }); })()`)) as { mark: string; end: number; ring: number }[];
    const wide = marks.find((m) => m.mark === '99+') as { end: number; ring: number };
    assert.ok(wide.end >= wide.ring, `the 99+ mark and its ring stay inside the square (${wide.end}px from its edge)`);
    assert.deepEqual(marks.filter((m) => m.mark !== '99+').map((m) => m.end), [-3, -3], 'shorter marks sit where they did');
    await look('sections=groups', 'dark', 420, 800);
    await b.value(`${R}.querySelector('.oad-shell-menu').click()`);
    await wait(500);
    const edge = (await b.value(`(() => { const t = window.__t; const r = ${R}; const p = r.querySelector('.oad-shell-nav[data-open] > .oad-shell-sections'); return t.ratio(t.parse(getComputedStyle(p).borderTopColor), t.parse(getComputedStyle(r.querySelector('.oad-shell')).backgroundColor)); })()`)) as number;
    assert.ok(edge >= 2, `the panel's edge against the ground behind it in dark mode: ${edge}`);
  } finally {
    await b.size(1400, 1000);
  }
});

test('a progress bar with no known amount drifts its stripes one tile at a steady pace, endlessly, and stands still where less motion is asked; a bar with an amount does not move', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const READ = `(() => { const a = window.__t.app(); const bars = [...a.querySelectorAll('.oad-c-progress-bar')]; const ind = bars.find((x) => x.matches(':indeterminate')); const known = bars.find((x) => !x.matches(':indeterminate')); const cs = getComputedStyle(ind); let distance = null; for (const sheet of a.adoptedStyleSheets) for (const rule of sheet.cssRules) if (rule.type === CSSRule.KEYFRAMES_RULE && rule.name === cs.animationName) { const last = rule.cssRules[rule.cssRules.length - 1]; distance = last.style.backgroundPosition; } const t = window.__t; const stripes = cs.backgroundImage.match(/color\\([^)]+\\)|rgba?\\([^)]+\\)/g).map(t.parse).filter((c) => c[3] > 0); return { name: cs.animationName, duration: cs.animationDuration, count: cs.animationIterationCount, timing: cs.animationTimingFunction, tile: cs.backgroundSize.split(',')[0].trim(), distance, stripes: t.ratio(stripes[0], t.parse(cs.backgroundColor)), known: getComputedStyle(known).animationName }; })()`;
  try {
    for (const mode of ['light', 'dark'] as const) {
      await openApp(b, 'component-gallery', 1000, 900, mode);
      await b.value(`[...window.__t.app().querySelectorAll('button')].find((x) => x.textContent.trim() === 'Words and figures').click()`);
      await b.waitFor('the progress bars', `!!window.__t.app().querySelector('.oad-c-progress-bar:indeterminate')`);
      const moving = (await b.value(READ)) as { name: string; duration: string; count: string; timing: string; tile: string; distance: string; stripes: number; known: string };
      assert.equal(moving.name, 'oad-progress-drift', mode);
      assert.ok(Number.parseFloat(moving.duration) >= 1.2 && Number.parseFloat(moving.duration) <= 1.6, moving.duration);
      assert.deepEqual([moving.count, moving.timing, moving.known], ['infinite', 'linear', 'none']);
      const [tileW, tileH] = moving.tile.split(' ');
      assert.equal(tileW, tileH, 'a square tile');
      assert.equal(moving.distance.split(' ')[0], tileW, 'one cycle moves the stripes by one tile');
      assert.ok(moving.stripes >= 1.3, `${mode}: the stripes against the track ${moving.stripes}`);
      await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
      await wait(200);
      const still = (await b.value(READ)) as { name: string; tile: string };
      assert.equal(still.name, 'none', `${mode}: still where less motion is asked`);
      assert.equal(still.tile, moving.tile, 'the same stripes');
      await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    }
  } finally {
    await b.send('Emulation.setEmulatedMedia', { features: [] });
  }
});
