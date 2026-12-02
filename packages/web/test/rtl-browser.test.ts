/**
 * An app that declares Arabic as its language, drawn right to left in a real
 * browser from what its surface says: the direction is set on
 * the app's region and nowhere above it, a column of mixed Arabic and English
 * keeps one edge, figures keep their signs and symbols, the host's English
 * words keep their order, fields start at the app's edge, directional icons
 * turn, the narrow bar fades on the side that has more, the tip under a
 * section lands under it, and the permission sheet stays the host's.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MovePage, SKIP } from './move-harness.ts';
import { RTL_ASKING, RTL_PLAIN, RTL_SUBJECT } from './rtl-fixture.ts';

let page: MovePage;

before(async () => {
  if (SKIP !== false) return;
  page = await MovePage.start('test/rtl-page.ts');
});

after(async () => {
  if (page !== undefined) await page.stop();
});

/**
 * The left edge of each character of an element's text that is drawn, in
 * the order of the text. A text read left to right has them increasing.
 */
const LEFTS = `(el, only) => { const out = []; const w = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { for (let i = 0; i < n.data.length; i++) { if (/\\s/.test(n.data[i]) || (only !== undefined && !only.test(n.data[i]))) continue; const r = el.ownerDocument.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); if (b.width > 0) out.push(b.left); } } return out; }`;

/** Whether the characters of an element (those `only` matches, when given) are drawn from left to right in the order they are written. */
async function leftToRight(expression: string, only?: string): Promise<{ text: string; ordered: boolean }> {
  return page.eval<{ text: string; ordered: boolean }>(`(() => { const el = ${expression}; const xs = (${LEFTS})(el${only === undefined ? '' : `, ${only}`}); return { text: el.textContent, ordered: xs.length > 1 && xs.every((x, i) => i === 0 || x > xs[i - 1] - 0.5) }; })()`);
}

const open = async (config: Record<string, unknown>, width = 1280): Promise<void> => {
  await page.size(width, 900);
  await page.open(config);
};

test('the direction and the language are set on the app\'s region, and on nothing above it', { skip: SKIP }, async () => {
  await open({ definition: RTL_SUBJECT });
  const at = await page.eval<Record<string, (string | null)[]>>(`(() => { const a = (s) => { const el = window.__q(s); return [el.getAttribute('dir'), el.getAttribute('lang'), getComputedStyle(el).direction]; }; return { app: a('.oad-app'), layer: a('.oad-layer'), root: a('.oad-root') }; })()`);
  assert.deepEqual(at['app'], ['rtl', 'ar', 'rtl']);
  assert.deepEqual(at['layer'], [null, null, 'ltr'], 'the host\'s layer keeps its own direction');
  assert.deepEqual(at['root'], [null, null, 'ltr']);
  await open({ definition: RTL_PLAIN });
  const told = await page.eval<(string | null)[]>(`[window.__q('.oad-app').getAttribute('dir'), window.__q('.oad-app').getAttribute('lang')]`);
  assert.deepEqual(told, [null, null], 'an app that declares no language has neither attribute set');
});

test('a column of names in Arabic and in English keeps one edge in both directions', { skip: SKIP }, async () => {
  for (const [direction, definition] of [['rtl', RTL_SUBJECT], ['ltr', RTL_PLAIN]] as const) {
    await open({ definition });
    const edges = await page.eval<{ start: number[]; names: string[] }>(`(() => { const rtl = ${JSON.stringify(direction === 'rtl')}; const cells = Array.from(window.__qa('.oad-c-table-grid tbody tr')).map((tr) => tr.querySelector('td:not(.oad-c-pick-col) .oad-c-cell-text bdi')).filter(Boolean); return { names: cells.map((c) => c.textContent), start: cells.map((c) => { const b = c.getBoundingClientRect(); return Math.round(rtl ? b.right : b.left); }) }; })()`);
    assert.ok(edges.names.some((n) => /[\u0600-\u06ff]/u.test(n)) && edges.names.some((n) => /[A-Z]/.test(n)), `${direction}: the column holds both scripts: ${edges.names.join(', ')}`);
    assert.equal(new Set(edges.start).size, 1, `${direction}: every name starts at the same edge: ${edges.start.join(', ')}`);
  }
});

test('a negative amount, a negative percent and an amount of money stay whole in a cell, a stat and a slider\'s value', { skip: SKIP }, async () => {
  await open({ definition: RTL_SUBJECT });
  const cells = await page.eval<number>(`window.__qa('.oad-c-table-grid tbody td bdi').length`);

  assert.ok(cells > 0);
  // The painter writes its figures in the locale of the app's own formats, which the session's surface says: Arabic
  // with the person's region (the page's host gives the person en-US).
  assert.equal(await page.eval<string>(`window.__locale()`), 'ar-US');
  const figure = (value: number, format: string, currency?: string): Promise<string> => page.eval<string>(`window.__figure(${value}, ${JSON.stringify(format)}${currency === undefined ? '' : `, ${JSON.stringify(currency)}`})`);
  const money = await figure(-1250, 'currency', 'USD');
  assert.equal(money, new Intl.NumberFormat('ar-US', { style: 'currency', currency: 'USD' }).format(-1250));
  const cell = (text: string): string => `Array.from(window.__qa('.oad-c-table-grid tbody td bdi')).find((b) => b.textContent === ${JSON.stringify(text)})`;
  const stat = (text: string): string => `Array.from(window.__qa('.oad-c-stat-value bdi')).find((b) => b.textContent === ${JSON.stringify(text)})`;
  const figures = [
    cell(money),
    cell(await figure(-0.12, 'percent')),
    cell('-1250'),
    stat(await figure(-1250, 'plain')),
    stat(await figure(-0.12, 'percent')),
    stat(await figure(-40.5, 'currency', 'USD')),
    `window.__q('.oad-c-range-value')`,
  ];
  for (const f of figures) {
    const found = await page.eval<boolean>(`Boolean(${f})`);
    assert.ok(found, `found: ${f}`);
    // The sign, the digits, their separators and a percent sign stay in one piece, in their order; where Arabic puts
    // the currency's symbol is the locale's own.
    const r = await leftToRight(f, '/[-+\\u2212%.,0-9\\u0660-\\u066c]/');
    assert.ok(r.ordered, `"${r.text}" reads in one piece, its sign with its digits`);
  }
  assert.equal(await page.eval<string>(`window.__q('.oad-c-range-value').textContent`), new Intl.NumberFormat('ar-US').format(-12), 'the slider writes its value in the same locale');
  // The figures keep the text a person copies: no character is added to them.
  assert.equal(await page.eval<boolean>(`window.__qa('.oad-c-stat-value, .oad-c-table-grid td, .oad-c-range-value').every((el) => !/[\\u2066-\\u2069]/u.test(el.textContent))`), true);
});

test('the pager\'s sentence reads in English order inside an app laid out right to left', { skip: SKIP }, async () => {
  await open({ definition: RTL_SUBJECT });
  const words = await page.eval<{ text: string; dir: string | null; lang: string | null }>(`(() => { const s = window.__q('.oad-c-pager [lang="en"]'); return { text: s.textContent, dir: s.getAttribute('dir'), lang: s.getAttribute('lang') }; })()`);
  assert.equal(words.text, '1 to 5 of 7');
  assert.deepEqual([words.dir, words.lang], ['ltr', 'en']);
  assert.ok((await leftToRight(`window.__q('.oad-c-pager [lang="en"]')`)).ordered, 'read left to right: "1 to 5 of 7"');
});

test('an empty field takes the app\'s direction and its edge; typed text takes its own; an email address reads left to right at the app\'s edge', { skip: SKIP }, async () => {
  await open({ definition: RTL_SUBJECT });
  const fields = await page.eval<{ dir: string; align: string; bidi: string; attr: string | null }[]>(`window.__qa('input.oad-input').map((i) => { const s = getComputedStyle(i); return { dir: s.direction, align: s.textAlign, bidi: s.unicodeBidi, attr: i.getAttribute('dir') }; })`);
  const plain = fields.find((f) => f.attr === null);
  const email = fields.find((f) => f.attr === 'ltr');
  assert.deepEqual(plain, { dir: 'rtl', align: 'right', bidi: 'plaintext', attr: null }, 'an empty field starts at the right, and typed text is ordered by its own first letter');
  assert.deepEqual(email, { dir: 'ltr', align: 'right', bidi: 'isolate', attr: 'ltr' }, 'an email address reads left to right and stays at the app\'s edge');
});

test('the directional icons turn with the app, and stay as drawn in an app that declares no language', { skip: SKIP }, async () => {
  await open({ definition: RTL_SUBJECT });
  const turned = await page.eval<string>(`getComputedStyle(window.__q('.oad-c-button .oad-icon--directional')).transform`);
  assert.equal(turned, 'matrix(-1, 0, 0, 1, 0, 0)');
  await open({ definition: RTL_PLAIN });
  assert.equal(await page.eval<string>(`getComputedStyle(window.__q('.oad-c-button .oad-icon--directional')).transform`), 'none');
});

test('on a narrow window the bar fades on the side that has more, and the tip under a section lands under it', { skip: SKIP }, async () => {
  await open({ definition: RTL_SUBJECT }, 420);
  await page.settle(200);
  const fade = await page.eval<{ end: boolean; start: boolean; mask: string }>(`(() => { const s = Array.from(window.__qa('.oad-shell-sections')).find((u) => u.scrollWidth > u.clientWidth + 1); if (!s) return null; const m = getComputedStyle(s).maskImage || getComputedStyle(s).webkitMaskImage; return { end: s.hasAttribute('data-more-end'), start: s.hasAttribute('data-more-start'), mask: m }; })()`);
  assert.ok(fade !== null, 'the bar has more sections than it shows');
  assert.equal(fade.end, true);
  assert.equal(fade.start, false);
  assert.match(fade.mask, /to left/, 'at the start (the right end) the fade is at the left end, where the rest is');
  // A section whose label is cut shows its whole label in a tip under it.
  await page.eval(`(() => { for (const l of window.__qa('.oad-shell-section .oad-shell-label')) l.style.maxWidth = '40px'; return true; })()`);
  const target = await page.box(`window.__qa('.oad-shell-section')[1]`);
  await page.mouse('move', MovePage.at(target));
  await page.until('the tip', () => page.eval<boolean>(`(() => { const t = window.__q('.oad-shell-tip'); return t !== null && !t.hidden; })()`));
  const tip = await page.box(`window.__q('.oad-shell-tip')`);
  assert.ok(Math.abs(tip.right - target.right) <= 2, `the tip's start edge (${tip.right}) is the section's (${target.right})`);
  assert.ok(tip.top >= target.bottom - 1, 'the tip is under the section');
});

test('the permission sheet over an app in Arabic reads as over an app in English, with the app\'s name and reason in one piece inside it', { skip: SKIP }, async () => {
  await open({ definition: RTL_ASKING, ask: true });
  const sheet = await page.eval<{ dir: string; first: string; nameDir: string | null; nameLang: string | null; name: string; rects: number; reasonLang: string | null; reasonDir: string | null; title: string }>(`(() => {
    const h = window.__q('.oad-sheet-title');
    const name = h.querySelector('bdi');
    const reason = window.__q('.oad-claim-text bdi');
    return { dir: getComputedStyle(h).direction, first: h.firstChild.nodeValue, title: h.textContent, name: name.textContent, nameDir: name.getAttribute('dir'), nameLang: name.getAttribute('lang'), rects: (() => { const rs = Array.from(name.getClientRects()); const lo = Math.min(...rs.map((r) => r.left)); const hi = Math.max(...rs.map((r) => r.right)); const tops = new Set(rs.map((r) => Math.round(r.top))); const inside = []; const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (name.contains(n)) continue; for (let i = 0; i < n.data.length; i++) { if (/\\s/.test(n.data[i])) continue; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); if (b.left > lo + 0.5 && b.right < hi - 0.5) inside.push(n.data[i]); } } return tops.size === 1 && inside.length === 0 ? 1 : 0; })(), reasonLang: reason ? reason.getAttribute('lang') : 'none', reasonDir: reason ? reason.getAttribute('dir') : 'none' };
  })()`);
  assert.equal(sheet.dir, 'ltr', 'the sheet keeps the host\'s direction');
  assert.equal(sheet.first, 'Open ');
  assert.equal(sheet.title, 'Open “لوحة الحسابات (Ledger v2)”?');
  assert.deepEqual([sheet.name, sheet.nameDir, sheet.nameLang, sheet.rects], ['لوحة الحسابات (Ledger v2)', 'rtl', 'ar', 1], 'the name is one piece in its own order, in the app\'s language: on one line, with no word of the host inside it');
  assert.ok((await leftToRight(`(() => { const h = window.__q('.oad-sheet-title').cloneNode(true); h.querySelector('bdi').remove(); window.__q('.oad-sheet-title').after(h); return h; })()`)).ordered, 'the host\'s words around it read left to right');
  assert.deepEqual([sheet.reasonDir, sheet.reasonLang], ['rtl', 'ar'], 'the app\'s reason reads in its own order, in the app\'s language');
});
