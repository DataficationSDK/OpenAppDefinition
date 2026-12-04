/**
 * "Change it for me", in a real browser, for each sample of the row: the
 * press makes a real edit of the document, the file opens at the changed
 * lines marked with the highlighter and the words the change wrote marked
 * more strongly inside them, in view; the card shows the lines as the change
 * left them, its words marked; the check passes, the app starts again
 * and shows the change (with a ring round the part of it the change drew),
 * a note says what happened, and "Undo the change" returns the sample's own
 * text. On a phone the file is a sheet that leaves the changed part of the
 * app in sight above it.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { repo } from './helpers.ts';
import { SUGGESTIONS, applySuggestion } from '../playground/changes.ts';
import type { Suggestion } from '../playground/changes.ts';
import { withoutDataText } from '../playground/pictures.ts';
import { SAMPLE_ROW } from '../playground/samples.ts';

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

/** A sample's text as the playground shows it: its file, with only the data of its pictures taken out. */
function shownText(name: string): string {
  const text = readFileSync(join(repo, 'examples', name, `${name}.oad.json`), 'utf8');
  return withoutDataText(text, JSON.parse(text)) as string;
}

const ui = (q: string): string => `window.__pg.ui().querySelector(${JSON.stringify(q)})`;

async function ready(b: Browser): Promise<void> {
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 30_000);
}

/** What each change shows in the app, read from the app's own text; null where the change is in color or size only. */
const SEEN: Record<string, [RegExp, RegExp] | null> = {
  'trip-savings': [/Days to go/, /Weeks to go/],
  'book-club': [/5 of 8 books/, /6 of 8 books/],
  'support-dashboard': null,
  'table-for-two': null,
};

for (const name of SAMPLE_ROW) {
  test(`${name}: Change it for me makes the change, it passes, the app shows it, and Undo the change returns the file as it is written`, { skip: SKIP }, async () => {
    const b = browser as Browser;
    const s = SUGGESTIONS[name] as Suggestion;
    const before = shownText(name);
    const applied = applySuggestion(before, s);
    await b.open(`${server?.base}playground.html?example=${name}`);
    await ready(b);
    const runs = Number(await b.value("window.__pg.pg().dataset.runs"));
    const seen = SEEN[name];
    if (seen != null) await b.waitFor('the app as it came', `${seen[0]}.test(window.__pg.appText())`, 15_000);
    assert.equal(await b.value(`${ui('.oadpg-card-title')}.textContent`), s.title);
    await b.press('Change it for me', ui('[data-do=change]'));
    await b.waitFor('the note', `!${ui('.oadpg-happened')}.hidden`, 30_000);
    assert.equal(await b.value('window.__pg.pg().dataset.show'), 'work', 'the file is open');
    assert.equal(await b.value('window.__pg.editor().value'), applied.text, 'the change is a real edit of the text, every other line as it was');
    assert.equal(await b.value('window.__pg.check()'), 'passes');
    assert.ok(Number(await b.value("window.__pg.pg().dataset.runs")) > runs, 'the app started again');
    // The changed lines are marked with the highlighter, numbered as the editor numbers them.
    const marked = (await b.value("window.__pg.host().oadPlayground.editor.changed().map((l) => l + 1)")) as number[];
    assert.deepEqual(marked, [...applied.changed, ...applied.fresh].sort((x, y) => x - y));
    assert.ok(Number(await b.value("window.__pg.ui().querySelectorAll('.oadpg-band--changed').length")) >= 1, 'a marked line is in view');
    // The words the change wrote carry the stronger mark: exactly those, the first of them in view.
    const lines = applied.text.split('\n');
    const words = applied.words.map((w) => ({ line: w.line, text: (lines[w.line - 1] ?? '').slice(w.from, w.to) }));
    assert.deepEqual((await b.value("window.__pg.host().oadPlayground.editor.changedColumns().map((w) => ({ line: w.line + 1, from: w.from, to: w.to }))")), applied.words);
    const shown = (await b.value(`(() => { const ta = window.__pg.editor().getBoundingClientRect(); const runs = []; let last = null; for (const el of window.__pg.ui().querySelectorAll('.oadpg-w')) { if (last !== null && last.nextSibling === el) runs[runs.length - 1].text += el.textContent; else runs.push({ text: el.textContent, el }); last = el; } const drawn = [...window.__pg.ui().querySelectorAll('.oadpg-line')]; const numbers = [...window.__pg.ui().querySelectorAll('.oadpg-num')]; return runs.map((r) => { const q = r.el.getBoundingClientRect(); return { line: Number(numbers[drawn.indexOf(r.el.closest('.oadpg-line'))].textContent), text: r.text, inView: q.top >= ta.top && q.bottom <= ta.bottom && q.left >= ta.left && q.right <= ta.right }; }); })()`)) as { line: number; text: string; inView: boolean }[];
    // Only the lines in view are drawn: the words of each changed line drawn are exactly the words the change wrote there.
    const drawnLines = new Set(shown.map((x) => x.line));
    assert.ok(drawnLines.has(applied.words[0]?.line ?? 0), 'the line of the first words is drawn');
    assert.deepEqual(shown.map((x) => ({ line: x.line, text: x.text })), words.filter((w) => drawnLines.has(w.line)), 'the marked words are the words the change wrote, drawn as they are in the text');
    assert.equal(shown[0]?.inView, true, 'the first words the change wrote are in view');
    // The card says what is true now: the lines as the change left them, the same words marked.
    assert.equal(await b.value(`${ui('.oadpg-lines')}.dataset.lines`), 'made');
    assert.match(String(await b.value(`${ui('.oadpg-lines-head')}.textContent`)), / of the file after the change, the words it wrote marked$/);
    assert.deepEqual(await b.value(`[...window.__pg.ui().querySelectorAll('.oadpg-lines-number')].map((x) => Number(x.textContent))`), applied.after.map((l) => l.line));
    assert.deepEqual(await b.value(`[...window.__pg.ui().querySelectorAll('.oadpg-lines mark')].map((x) => x.textContent)`), words.map((w) => w.text));
    const note = String(await b.value(`${ui('.oadpg-happened p')}.textContent`));
    assert.match(note, /The check passed and the app started again: /);
    assert.match(note, /The file is yours now: edit any line, pause, and the app follows\.$/);
    assert.equal(await b.value('window.__pg.ui().activeElement?.className'), 'oadpg-happened', 'the focus is on the note, which is read');
    if (seen != null) await b.waitFor('the app as changed', `${seen[1]}.test(window.__pg.appText())`, 15_000);
    // The host says which element the changed part drew: the ring goes round it.
    assert.ok(Number(await b.value("window.__pg.pg().dataset.rings")) >= 1, 'a ring round what changed');
    // Undo the change: the sample's own text again, the check passes, and the app starts again.
    await b.press('Undo the change', ui('.oadpg-happened .oadpg-btn'));
    await b.waitFor('the sample as it came', `window.__pg.editor().value === ${JSON.stringify(before)} && window.__pg.check() === 'passes'`, 30_000);
    assert.equal(await b.value(`${ui('.oadpg-happened')}.hidden`), true);
    assert.equal(await b.value("window.__pg.host().oadPlayground.editor.changed().length"), 0);
    assert.equal(await b.value("window.__pg.ui().querySelectorAll('.oadpg-w').length + window.__pg.host().oadPlayground.editor.changedColumns().length"), 0, 'no word is marked');
    assert.equal(await b.value(`${ui('.oadpg-lines')}.dataset.lines`), undefined, 'the card shows the lines as they are again');
    if (seen != null) await b.waitFor('the app as it came again', `${seen[0]}.test(window.__pg.appText())`, 30_000);
    assert.equal(await b.value(`!${ui('.oadpg-suggest')}.hidden`), true, 'the change is offered again');
  });
}

test('Start again returns the sample’s own text after an edit by hand, and the card says the file has changes of one’s own', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=trip-savings&file=1`);
  await ready(b);
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.setSelectionRange(t.value.indexOf('"Your savings"') + 1, t.value.indexOf('"Your savings"') + 1); document.execCommand('insertText', false, 'All '); return true; })()`);
  await b.waitFor('the edit to run', "window.__pg.check() === 'passes' && /All Your savings/.test(window.__pg.appText())", 30_000);
  assert.equal(await b.value(`${ui('.oadpg-suggest')}.hidden`), true, 'a change is offered only for the file as it came');
  assert.equal(await b.value(`${ui('.oadpg-lines')}`), null, 'with changes of one’s own, the card shows no lines of the file');
  await b.press('Undo to the sample', "window.__pg.uiButton('Undo to the sample')");
  await b.waitFor('the sample as it came', `window.__pg.editor().value === ${JSON.stringify(shownText('trip-savings'))}`, 30_000);
});

test('on a phone the file is a sheet over the app: after the change it leaves the changed part of the app in sight above it', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.size(390, 844);
  try {
    await b.open(`${server?.base}playground.html?example=trip-savings`);
    await ready(b);
    assert.equal(await b.value('window.__pg.pg().dataset.layout'), 'narrow');
    await b.press('Change it for me', ui('[data-do=change]'));
    await b.waitFor('the note', `!${ui('.oadpg-happened')}.hidden && window.__pg.pg().hasAttribute('data-rings')`, 30_000);
    const place = (await b.value(`(() => { const doc = ${ui('.oadpg-doc')}.getBoundingClientRect(); const ring = window.__pg.ui().querySelector('.oadpg-ring'); const r = ring ? ring.getBoundingClientRect() : null; return { role: ${ui('.oadpg-doc')}.getAttribute('role'), modal: ${ui('.oadpg-doc')}.getAttribute('aria-modal'), sheetTop: Math.round(doc.top), height: Math.round(doc.height), ring: r && { top: Math.round(r.top), bottom: Math.round(r.bottom) } }; })()`)) as { role: string; modal: string; sheetTop: number; height: number; ring: { top: number; bottom: number } | null };
    assert.equal(place.role, 'dialog');
    assert.equal(place.modal, 'true');
    assert.ok(Math.abs(place.height - 844 * 0.62) < 4, `the sheet stops at 62% of the screen: ${place.height}`);
    assert.ok(place.ring !== null && place.ring.top >= 0 && place.ring.bottom <= place.sheetTop, `the changed part is in sight above the sheet: ${JSON.stringify(place)}`);
    assert.match(String(await b.value('window.__pg.appText()')), /Weeks to go/);
    // The first words the change wrote are in view in the sheet, below the note.
    const word = (await b.value(`(() => { const ta = window.__pg.editor().getBoundingClientRect(); const q = window.__pg.ui().querySelector('.oadpg-w').getBoundingClientRect(); return { word: [Math.round(q.top), Math.round(q.bottom)], view: [Math.round(ta.top), Math.round(ta.bottom)] }; })()`)) as { word: number[]; view: number[] };
    assert.ok((word.word[0] as number) >= (word.view[0] as number) && (word.word[1] as number) <= (word.view[1] as number), `the changed words are in view: ${JSON.stringify(word)}`);
  } finally {
    await b.size(1280, 800);
  }
});
