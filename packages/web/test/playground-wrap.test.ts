/**
 * The editor wraps long lines at the width of its panel, in a real browser:
 * the rows it computes for every sample are the rows the text area lays out
 * (at panel widths from the narrowest to the widest the layouts give, for the
 * whole text and for several beginnings of it), the keys and the browser's
 * undo work on a wrapped line, a finding and the place where a text stops
 * being JSON are marked on the rows they are on, the line at the top of the
 * view stays there when the width changes, nothing scrolls sideways, a text
 * too large to wrap is shown unwrapped, and what wrapping costs is printed.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { repo } from './helpers.ts';
import { withoutDataText } from '../playground/pictures.ts';
import { WRAP_MAX_LINE } from '../playground/editor.ts';
import type { Agreement } from '../playground/editor.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, '/');
  browser = await Browser.start(CHROME as string, 1280, 800);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const names = readdirSync(join(repo, 'examples')).filter((n) => existsSync(join(repo, 'examples', n, `${n}.oad.json`))).sort();

/** A sample's text as the playground shows it: its file, with only the data of its pictures taken out. */
function shownText(name: string): string {
  const text = readFileSync(join(repo, 'examples', name, `${name}.oad.json`), 'utf8');
  return withoutDataText(text, JSON.parse(text)) as string;
}

const ED = 'window.__pg.host().oadPlayground.editor';
const ui = (q: string): string => `window.__pg.ui().querySelector(${JSON.stringify(q)})`;

async function open(b: Browser, example: string): Promise<void> {
  await b.open(`${server?.base}playground.html?example=${example}&file=1`);
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 30_000);
}

const frames = (b: Browser): Promise<unknown> => b.value('new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(true))))');

/** The agreement of the editor's rows with the text area's, required to be exact. */
function agrees(r: Agreement, what: string): void {
  assert.equal(r.firstDifferent, null, `${what}: line ${r.firstDifferent} differs (${JSON.stringify(r.beginnings.filter((x) => x.computed !== x.actual).slice(0, 3))})`);
  for (const x of r.beginnings) assert.equal(x.computed, x.actual, `${what}: the first ${x.k} lines`);
  if (r.whole !== null) assert.equal(r.whole.computed, r.whole.actual, `${what}: the whole text in the editor's own text area`);
}

/** The drawn row box of a line (from 1), relative to the viewport, from the line numbers beside it. */
async function lineBox(b: Browser, line: number): Promise<{ top: number; bottom: number; height: number } | null> {
  return (await b.value(`(() => { const n = [...window.__pg.ui().querySelectorAll('.oadpg-num')].find((x) => x.textContent === '${line}'); if (!n) return null; const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; })()`)) as { top: number; bottom: number; height: number } | null;
}

/** The line (from 1) at the top of the view, and how far its top is above the top of the text, from the numbers drawn beside the lines. */
async function topLine(b: Browser): Promise<{ line: number; above: number }> {
  return (await b.value(`(() => { const ta = window.__pg.editor(); const top = ta.getBoundingClientRect().top + 12; const n = [...window.__pg.ui().querySelectorAll('.oadpg-num')].find((x) => x.getBoundingClientRect().bottom > top); const r = n.getBoundingClientRect(); return { line: Number(n.textContent), above: Math.round(top - r.top) }; })()`)) as { line: number; above: number };
}

test('the rows the editor computes are the rows the text area lays out: every sample, at panel widths from the narrowest to the widest', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'goal');
  // A phone of 320 and of 390 pixels (the file is a sheet), the divider at its narrowest, the layout as it opens, a wide window, and the divider at its widest.
  const layouts: { size: [number, number]; doc?: string }[] = [
    { size: [320, 640] },
    { size: [390, 844] },
    { size: [1280, 800], doc: '320px' },
    { size: [1280, 800] },
    { size: [1920, 900] },
    { size: [1920, 900], doc: '1152px' },
  ];
  const widths: number[] = [];
  try {
    for (const l of layouts) {
      await b.size(...l.size);
      await b.value(`(() => { const p = window.__pg.pg(); ${l.doc === undefined ? "p.style.removeProperty('--pg-doc')" : `p.style.setProperty('--pg-doc', '${l.doc}')`}; return true; })()`);
      await frames(b);
      for (const name of names) {
        const r = (await b.value(`(() => { const ed = ${ED}; ed.setText(${JSON.stringify(shownText(name))}); return ed.agreement(); })()`)) as Agreement;
        assert.equal(r.wrapping, true, name);
        agrees(r, `${name} at ${l.size.join('x')}${l.doc === undefined ? '' : `, the file ${l.doc} wide`} (wrapping at ${r.width.toFixed(1)} px)`);
        if (name === 'trip-savings') {
          widths.push(Math.round(r.width));
          assert.ok((r.beginnings[r.beginnings.length - 1]?.computed ?? 0) > r.lines * 20, 'long lines take more than one row');
        }
      }
    }
  } finally {
    await b.size(1280, 800);
    await b.value("(() => { window.__pg.pg().style.removeProperty('--pg-doc'); return true; })()");
  }
  console.log(`every sample agrees, wrapping at ${widths.join(', ')} pixels`);
  assert.ok(Math.min(...widths) < 260 && Math.max(...widths) > 1000, `the widths cover the layouts: ${widths.join(', ')}`);
});

test('a wrapped line: a double click selects the word drawn under the pointer, and typing, Tab, Shift+Tab, Enter, undo and redo work on it', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'trip-savings');
  const text = (): Promise<string> => b.value('window.__pg.editor().value') as Promise<string>;
  const original = await text();
  const line = original.split('\n').findIndex((l) => l.includes('"label": "Days to go"')) + 1;
  await b.value(`(() => { const t = window.__pg.editor(); ${ED}.goTo(t.value.indexOf('"Days to go"')); return true; })()`);
  await frames(b);
  const box = await lineBox(b, line);
  assert.ok(box !== null && box.height >= 60, `line ${line} is drawn on three rows or more: ${JSON.stringify(box)}`);
  // A double click on a word as it is drawn on each row of the line selects that word in the text area: the drawing sits on the text area's own rows.
  for (const word of ['control', 'daysLeft', 'Days', 'value']) {
    const at = (await b.value(`(() => { const ta = window.__pg.editor(); const lines = [...window.__pg.ui().querySelectorAll('.oadpg-line')]; const el = lines.find((x) => x.textContent.includes('"label": "Days to go"')); const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let node; while ((node = walker.nextNode())) { const i = node.data.indexOf(${JSON.stringify(word)}); if (i >= 0) { const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + ${word.length}); const q = r.getClientRects()[0]; return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; } } return null; })()`)) as { x: number; y: number } | null;
    assert.ok(at !== null, word);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 2 });
    const selected = await b.value('(() => { const t = window.__pg.editor(); return t.value.slice(t.selectionStart, t.selectionEnd); })()');
    assert.equal(selected, word, `a double click on ${word} as drawn`);
  }
  // Typing over the selected word: the line is drawn as it now is, on the rows the text area gives it.
  await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf('"Days to go"') + 1; t.setSelectionRange(i, i + 4); return true; })()`);
  await b.type('Weeks');
  await frames(b);
  assert.ok((await text()).includes('"label": "Weeks to go"'));
  assert.equal(await b.value(`[...window.__pg.ui().querySelectorAll('.oadpg-line')].some((x) => x.textContent.includes('"label": "Weeks to go"'))`), true, 'the drawing follows the text');
  agrees((await b.value(`${ED}.agreement()`)) as Agreement, 'after typing');
  // Tab with no selection inserts two spaces inside the line; with a selection on the last row, the whole line is indented, and Shift+Tab takes it back.
  await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf('"value": "=default', t.value.indexOf('"Weeks to go"')); t.setSelectionRange(i, i); return true; })()`);
  await b.key('Tab');
  assert.ok((await text()).includes('to go",   "value": "=default'), 'two spaces where the caret was');
  await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf('daysLeft, 0)', t.value.indexOf('"Weeks to go"')); t.setSelectionRange(i, i + 8); return true; })()`);
  const lineText = (): Promise<string> => b.value(`window.__pg.editor().value.split('\\n')[${line - 1}]`) as Promise<string>;
  const was = await lineText();
  await b.key('Tab');
  assert.equal(await lineText(), `  ${was}`, 'Tab indents the line the selection is on');
  assert.equal(await b.value('(() => { const t = window.__pg.editor(); return t.value.slice(t.selectionStart, t.selectionEnd); })()'), 'daysLeft', 'the same text stays selected');
  await b.key('Tab', true);
  assert.equal(await lineText(), was, 'Shift+Tab takes it back');
  // Enter after an opening brace on the second row keeps the indentation, one step deeper.
  await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf('"props": { "label": "Weeks') + '"props": { '.length; t.setSelectionRange(i, i); return true; })()`);
  await b.key('Enter');
  const indent = /^\s*/.exec(was)?.[0] ?? '';
  assert.ok((await text()).includes(`"props": { \n${indent}  "label": "Weeks to go"`), `the new line is one step deeper than the line it came from: ${JSON.stringify((await text()).split('\n').slice(line - 1, line + 1))}`);
  await frames(b);
  agrees((await b.value(`${ED}.agreement()`)) as Agreement, 'after Enter');
  const edited = await text();
  // The browser's undo takes each edit back, and its redo makes them again.
  const mac = process.platform === 'darwin';
  const undo = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: mac ? 4 : 2 };
  const redo = mac ? { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 4 | 8 } : { key: 'y', code: 'KeyY', windowsVirtualKeyCode: 89, modifiers: 2 };
  for (let i = 0; i < 5; i++) {
    await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...undo, commands: ['undo'] });
    await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...undo });
  }
  assert.equal(await text(), original, 'undo restores the file');
  for (let i = 0; i < 5; i++) {
    await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...redo, commands: ['redo'] });
    await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...redo });
  }
  assert.equal(await text(), edited, 'redo makes the edits again');
  await frames(b);
  agrees((await b.value(`${ED}.agreement()`)) as Agreement, 'after undo and redo');
});

test('a finding on a wrapped line marks every row of it, and going to it puts all of it in the middle of the view', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'trip-savings');
  await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf('"Days to go"') + 1; t.focus(); t.setSelectionRange(i, i + 4); return true; })()`);
  await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf('"core:stat", "when": "state.daysLeft'); t.setSelectionRange(i + 1, i + 10); return true; })()`);
  await b.type('core:nothing');
  await b.waitFor('the finding', "window.__pg.check() === 'fails'", 20_000);
  const findings = (await b.value('window.__pg.findings()')) as { line: number }[];
  const line = findings[0]?.line ?? 0;
  assert.match(String(await b.value(`window.__pg.editor().value.split('\\n')[${line - 1}]`)), /"core:nothing", "when": "state\.daysLeft/, 'the finding is on the long line');
  // From the top of the file, a press on the finding goes to it.
  await b.value('(() => { window.__pg.editor().scrollTop = 0; return true; })()');
  await frames(b);
  await b.press('the finding', ui('.oadpg-finding'));
  await frames(b);
  const place = (await b.value(`(() => { const ta = window.__pg.editor().getBoundingClientRect(); const band = window.__pg.ui().querySelector('.oadpg-band--danger').getBoundingClientRect(); return { band: { top: band.top, height: band.height }, view: { top: ta.top, bottom: ta.bottom } }; })()`)) as { band: { top: number; height: number }; view: { top: number; bottom: number } };
  const box = await lineBox(b, line);
  assert.ok(box !== null && box.height >= 60, `the line has three rows or more: ${JSON.stringify(box)}`);
  assert.equal(Math.round(place.band.top), Math.round(box.top), 'the mark starts at the line');
  assert.equal(Math.round(place.band.height), Math.round(box.height), 'the mark covers every row of the line');
  assert.ok(place.band.top >= place.view.top && place.band.top + place.band.height <= place.view.bottom, `all its rows are in view: ${JSON.stringify(place)}`);
  const middle = (place.view.top + place.view.bottom) / 2;
  assert.ok(Math.abs(place.band.top + place.band.height / 2 - middle) <= 20, `the line is in the middle of the view: ${JSON.stringify(place)}`);
});

test('where a text stops being JSON on the second row of a wrapped line, the mark is under that place on that row', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'trip-savings');
  // The comma before "props" on the line of "Days to go", which wraps at this width with "props" on its second row.
  await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf('"state.daysLeft != null", "props"') + '"state.daysLeft != null"'.length; t.focus(); t.setSelectionRange(i, i + 1); return true; })()`);
  await b.key('Backspace');
  await b.waitFor('not JSON', "window.__pg.check() === 'not-json'", 20_000);
  await frames(b);
  const m = (await b.value(`(() => { const lines = [...window.__pg.ui().querySelectorAll('.oadpg-line')]; const el = lines.find((x) => x.textContent.includes('"state.daysLeft != null" "props"')); const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let node; let rect = null; while ((node = walker.nextNode())) { const i = node.data.indexOf('"props"'); if (i >= 0) { const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 1); rect = r.getClientRects()[0]; break; } } const line = el.getBoundingClientRect(); const stop = window.__pg.ui().querySelector('.oadpg-stop').getBoundingClientRect(); return { line: { top: line.top }, props: { left: rect.left, top: rect.top, bottom: rect.bottom }, stop: { left: stop.left, top: stop.top } }; })()`)) as { line: { top: number }; props: { left: number; top: number; bottom: number }; stop: { left: number; top: number } };
  assert.ok(m.props.top >= m.line.top + 19, `"props" is on the second row or later: ${JSON.stringify(m)}`);
  assert.ok(Math.abs(m.stop.left - m.props.left) <= 1, `the mark is under the place, across: ${JSON.stringify(m)}`);
  assert.ok(m.stop.top >= m.props.bottom - 4 && m.stop.top <= m.props.bottom + 1, `the mark is under the place, on its row: ${JSON.stringify(m)}`);
});

test('the width changing while a long file is open keeps the line at the top of the view', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=component-gallery&file=1`);
  await b.waitFor('the file', `window.__pg.editor().value.length > 100000`, 30_000);
  await b.value('(() => { window.__pg.editor().scrollTop = 40000; return true; })()');
  await frames(b);
  const start = await topLine(b);
  assert.ok(start.line > 1000, `the view is far into the file: line ${start.line}`);
  try {
    for (const step of [
      "window.__pg.pg().style.setProperty('--pg-doc', '320px')",
      "window.__pg.pg().style.setProperty('--pg-doc', '700px')",
      "window.__pg.pg().style.removeProperty('--pg-doc')",
    ]) {
      await b.value(`(() => { ${step}; return true; })()`);
      await frames(b);
      const now = await topLine(b);
      assert.equal(now.line, start.line, `${step}: the line at the top stays at the top`);
      assert.ok(Math.abs(now.above) <= 20, `${step}: within a row of where it was (${now.above} px)`);
      agrees((await b.value(`${ED}.agreement(6)`)) as Agreement, step);
    }
    for (const size of [[1920, 900], [1100, 800]] as const) {
      await b.size(size[0], size[1]);
      await frames(b);
      await frames(b);
      const now = await topLine(b);
      assert.equal(now.line, start.line, `the window at ${size.join('x')}: the line at the top stays at the top`);
    }
  } finally {
    await b.size(1280, 800);
    await b.value("(() => { window.__pg.pg().style.removeProperty('--pg-doc'); return true; })()");
  }
});

test('nothing scrolls sideways, and a line longer than is colored is drawn to its end', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const longest = shownText('stackfall').split('\n').reduce((a, l) => (l.length > a.length ? l : a), '');
  assert.ok(longest.length > 5000);
  try {
    for (const size of [[1280, 800], [1280, 700], [390, 844]] as const) {
      await b.size(size[0], size[1]);
      await open(b, 'stackfall');
      await b.value(`(() => { const t = window.__pg.editor(); ${ED}.goTo(t.value.indexOf(${JSON.stringify(longest.slice(0, 60))})); return true; })()`);
      await frames(b);
      const m = (await b.value(`(() => { const ta = window.__pg.editor(); const doc = ${ui('.oadpg-doc')}; const page = ${ui('.oadpg-page')}; return { ta: [ta.scrollWidth, ta.clientWidth, ta.scrollLeft], page: [document.documentElement.scrollWidth, innerWidth], doc: [doc.scrollWidth, doc.clientWidth], frame: page ? [page.scrollWidth, page.clientWidth] : [0, 0] }; })()`)) as { ta: number[]; page: number[]; doc: number[]; frame: number[] };
      const at = size.join('x');
      assert.ok((m.ta[0] as number) <= (m.ta[1] as number) && m.ta[2] === 0, `${at}: the file does not scroll sideways: ${JSON.stringify(m)}`);
      assert.ok((m.page[0] as number) <= (m.page[1] as number), `${at}: the page does not scroll sideways: ${JSON.stringify(m)}`);
      assert.ok((m.doc[0] as number) <= (m.doc[1] as number) && (m.frame[0] as number) <= (m.frame[1] as number), `${at}: nor does the playground: ${JSON.stringify(m)}`);
      // The long line is drawn whole, its last character on the last row of its mark.
      const drawn = (await b.value(`(() => { const el = [...window.__pg.ui().querySelectorAll('.oadpg-line')].find((x) => x.textContent.startsWith(${JSON.stringify(longest.slice(0, 60))})); const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let last = null; let node; while ((node = walker.nextNode())) if (node.data !== '\\n') last = node; const r = document.createRange(); r.setStart(last, last.data.length - 1); r.setEnd(last, last.data.length); const q = [...r.getClientRects()].pop(); const box = el.getBoundingClientRect(); return { length: el.textContent.length - 1, bottom: q.bottom - box.top, height: box.height }; })()`)) as { length: number; bottom: number; height: number };
      assert.equal(drawn.length, longest.length, `${at}: every character of the line is drawn`);
      assert.ok(drawn.height > 20 * 40 && Math.abs(drawn.bottom - drawn.height) <= 4, `${at}: the line's last character ends its last row: ${JSON.stringify(drawn)}`);
      agrees((await b.value(`${ED}.agreement(6)`)) as Agreement, at);
    }
  } finally {
    await b.size(1280, 800);
  }
});

test('a text with a line too long to wrap affordably is shown unwrapped, and the next one wraps again', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'goal');
  const long = JSON.stringify({ oad: '0.2', meta: { description: 'word '.repeat(Math.ceil((WRAP_MAX_LINE + 1000) / 5)) } }, null, 2);
  const r = (await b.value(`(() => { const ed = ${ED}; ed.setText(${JSON.stringify(long)}); const ta = window.__pg.editor(); return { wraps: ed.wraps(), wrap: ta.getAttribute('wrap'), scrolls: ta.scrollWidth > ta.clientWidth, agreement: ed.agreement(4) }; })()`)) as { wraps: boolean; wrap: string; scrolls: boolean; agreement: Agreement };
  assert.equal(r.wraps, false);
  assert.equal(r.wrap, 'off');
  assert.equal(r.scrolls, true, 'the text area scrolls sideways, one row per line');
  agrees(r.agreement, 'unwrapped');
  const back = (await b.value(`(() => { const ed = ${ED}; ed.setText(${JSON.stringify(shownText('goal'))}); return { wraps: ed.wraps(), wrap: window.__pg.editor().getAttribute('wrap') }; })()`)) as { wraps: boolean; wrap: string | null };
  assert.deepEqual(back, { wraps: true, wrap: null });
});

test('what wrapping costs: opening the largest sample and a document of 150 KB, a keystroke in each, and a change of the panel width', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'goal');
  const gallery = shownText('component-gallery');
  const doc = JSON.parse(gallery) as { state: { members: { initial: Record<string, unknown>[] } } };
  const one = doc.state.members.initial[0] as Record<string, unknown>;
  while (JSON.stringify(doc, null, 2).length < 150_000) doc.state.members.initial.push({ ...one, id: `m${doc.state.members.initial.length}` });
  const texts: [string, string][] = [['the component gallery', gallery], ['a document of 150 KB', JSON.stringify(doc, null, 2)]];
  const at = (list: number[], q: number): number => [...list].sort((x, y) => x - y)[Math.min(list.length - 1, Math.floor(list.length * q))] ?? 0;
  for (const [what, text] of texts) {
    const opened = (await b.value(`(() => { const ed = ${ED}; const t0 = performance.now(); ed.setText(${JSON.stringify(text)}); void ed.textarea.scrollHeight; return { ms: performance.now() - t0, lines: ed.text().split('\\n').length, m: ed.measurings().slice(-1)[0] }; })()`)) as { ms: number; lines: number; m: { lines: number; ms: number } };
    assert.ok(opened.m.lines < opened.lines / 4, `${what}: only lines that may wrap are measured (${opened.m.lines} of ${opened.lines})`);
    await frames(b);
    await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf('"Amara Okafor"') + 6; ${ED}.goTo(i); return true; })()`);
    await frames(b);
    const keys = ' Okafor-Lee'.repeat(2);
    for (const ch of keys) await b.type(ch);
    await frames(b);
    const handled = (await b.value(`${ED}.costs().slice(-${keys.length})`)) as number[];
    const drawings = (await b.value(`${ED}.drawings().slice(-${keys.length})`)) as number[];
    const widths: string[] = [];
    for (const px of ['360px', '560px']) {
      const r = (await b.value(`new Promise((ok) => { const ed = ${ED}; const n = ed.measurings().slice(-1)[0].n; window.__pg.pg().style.setProperty('--pg-doc', '${px}'); requestAnimationFrame(() => requestAnimationFrame(() => { const m = ed.measurings().slice(-1)[0]; ok({ m: m.n > n ? m : null, d: ed.drawings().slice(-1)[0] }); })); })`)) as { m: { lines: number; ms: number } | null; d: number };
      widths.push(`to ${px}: ${r.m?.lines ?? 0} lines measured in ${(r.m?.ms ?? 0).toFixed(1)} ms`);
    }
    await b.value("(() => { window.__pg.pg().style.removeProperty('--pg-doc'); return true; })()");
    console.log(`${what} (${opened.lines} lines): opened in ${opened.ms.toFixed(1)} ms, ${opened.m.lines} lines measured in ${opened.m.ms.toFixed(1)} ms; a keystroke handled in ${at(handled, 0.5).toFixed(2)} ms (at most ${at(handled, 1).toFixed(2)}) and drawn in ${at(drawings, 0.5).toFixed(2)} ms (at most ${at(drawings, 1).toFixed(2)}); the panel's width changed ${widths.join(', ')}`);
    assert.ok(at(handled, 0.5) < 5 && at(drawings, 0.5) < 5, `${what}: a keystroke costs a few milliseconds at most`);
  }
});
