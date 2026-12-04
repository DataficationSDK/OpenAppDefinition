/**
 * Editing the document in the playground, in a real browser: a change that
 * passes the check starts the app again with fresh sample data on the view
 * the visitor was on; one that does not pass keeps the app and lists what
 * the check found, each finding taking the visitor to its line; text that is
 * not JSON says where it stops being JSON; and the editor's keys.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, elsewhere, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, '/');
  browser = await Browser.start(CHROME as string, 1440, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function open(b: Browser, example: string): Promise<void> {
  // With its file open, where the editing happens.
  await b.open(`${server?.base}playground.html?example=${example}&file=1`);
  await b.waitFor('the app to run', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
}

/** Selects `inner` inside the first place the document holds `find`, as a person would with the mouse. */
async function select(b: Browser, find: string, inner = find): Promise<void> {
  await b.value(`(() => { const t = window.__pg.editor(); const i = t.value.indexOf(${JSON.stringify(find)}); if (i < 0) throw new Error('the document does not hold ' + ${JSON.stringify(find)}); const j = i + ${JSON.stringify(find)}.indexOf(${JSON.stringify(inner)}); t.focus(); t.setSelectionRange(j, j + ${JSON.stringify(inner)}.length); })()`);
}

const runs = (b: Browser): Promise<number> => b.value("Number(window.__pg.pg().getAttribute('data-runs'))") as Promise<number>;
/** The line (from 1) the editor's caret is on. */
const caretLine = (b: Browser): Promise<number> => b.value('(() => { const t = window.__pg.editor(); return t.value.slice(0, t.selectionStart).split("\\n").length; })()') as Promise<number>;

test('a change that passes the check starts the app again on the view the visitor was on', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'support-dashboard');
  await b.press('the Overview section', "[...window.__pg.appRoot().querySelectorAll('.oad-shell-section')].find((s) => s.textContent.trim() === 'Overview')");
  await b.waitFor('the overview', "window.__pg.pg().getAttribute('data-view') === 'overview'");
  const before = await runs(b);
  await select(b, '"title": "Overview"', 'Overview');
  await b.type('Overview, as changed');
  await b.waitFor('the app to start again', `window.__pg.check() === 'passes' && Number(window.__pg.pg().getAttribute('data-runs')) > ${before} && window.__pg.state() === 'ready'`, 20_000);
  assert.match(String(await b.value('window.__pg.status()')), /^Passes the check\. The app started again with fresh sample data\./);
  await b.waitFor('the changed title', "/Overview, as changed/.test(window.__pg.appText())", 10_000);
  assert.equal(await b.value("window.__pg.pg().getAttribute('data-view')"), 'overview', 'the visitor is still on the view they were on');
  assert.deepEqual(await b.value('window.__pg.failed()'), []);
});

test('the app started again has fresh sample data, and asks nothing it asked before', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'trip-savings');
  await b.press('Add cash', "window.__pg.appButton('Add cash')");
  await b.press('the amount', "window.__pg.appField('Amount')");
  await b.type('25');
  await b.press('the note', "window.__pg.appField('Note')");
  await b.type('Birthday money');
  await b.press('Add', "window.__pg.appButton('Add')");
  await b.waitFor('the cash in the list', "/Birthday money/.test(window.__pg.appText())", 10_000);
  const before = await runs(b);
  await select(b, '"name": "Trip savings"', 'Trip savings');
  await b.type('Trip savings, again');
  await b.waitFor('the app to start again', `Number(window.__pg.pg().getAttribute('data-runs')) > ${before} && window.__pg.state() === 'ready'`, 20_000);
  assert.equal(await b.value('!!window.__pg.dialog()'), false, 'the permission answered before is not asked again for a change that does not touch it');
  await b.waitFor('the new name', "/Trip savings, again/.test(window.__pg.appRoot().querySelector('.oad-shell-name').textContent)", 10_000);
  assert.doesNotMatch(String(await b.value('window.__pg.appText()')), /Birthday money/, 'the cash added before the change is gone');
});

test('a change that does not pass keeps the app and lists the finding with its line, apart from warnings', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'support-dashboard');
  const before = await runs(b);
  const shown = await b.value('window.__pg.appText()');
  await select(b, '"start": "home"', 'home');
  await b.type('nowhere');
  await b.waitFor('the findings', "window.__pg.check() === 'fails'", 20_000);
  assert.match(String(await b.value('window.__pg.status()')), /^Does not pass the check: 1 error\. The last good app keeps running\./);
  const findings = (await b.value('window.__pg.findings()')) as { severity: string; code: string; line: number; text: string }[];
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.severity, 'error');
  assert.equal(findings[0]?.code, 'view.unknown');
  assert.match(findings[0]?.text ?? '', /nowhere is not a view/);
  const line = (await b.value(`window.__pg.editor().value.split('\\n')[${(findings[0]?.line ?? 1) - 1}]`)) as string;
  assert.match(line, /"start": "nowhere"/, 'the finding names the line that holds the value it is about');
  assert.deepEqual(await b.value("[...window.__pg.ui().querySelectorAll('.oadpg-findings-head')].map((x) => x.textContent)"), ['1 Error']);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(await runs(b), before, 'the app was not started again');
  assert.equal(await b.value('window.__pg.appText()'), shown, 'the last good app keeps running as it was');
  // A press on the finding takes the visitor to its line.
  await select(b, '"oad": "0.2"', '0.2');
  await b.press('the finding', "window.__pg.ui().querySelector('.oadpg-finding')");
  assert.equal(await caretLine(b), findings[0]?.line);
  assert.equal(await b.value("window.__pg.ui().activeElement === window.__pg.editor()"), true, 'the editor has the focus, on that line');
  // A warning is listed apart from the error: a design system that is not there, for which the host's own stands in.
  await select(b, '"org.openappdefinition.design.default", "version": "^0.2.0"', '^0.2.0');
  await b.type('^9.0.0');
  await b.waitFor('two kinds of finding', "window.__pg.findings().length === 2", 20_000);
  assert.deepEqual(await b.value("[...window.__pg.ui().querySelectorAll('.oadpg-findings-head')].map((x) => x.textContent)"), ['1 Error', '1 Warning']);
  assert.deepEqual(((await b.value('window.__pg.findings()')) as { severity: string; code: string }[]).map((f) => `${f.severity} ${f.code}`), ['error view.unknown', 'warning uses.designNotFound']);
  assert.match(String(await b.value('window.__pg.status()')), /^Does not pass the check: 1 error and 1 warning\./);
  assert.equal(await b.value("window.__pg.ui().querySelector('.oadpg-status').getAttribute('aria-live')"), 'polite', 'the summary is announced politely');
});

test('text that is not JSON says where it stops being JSON, and the app keeps running', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'trip-savings');
  const before = await runs(b);
  await select(b, '"version": "1.0.0",', ',');
  await b.key('Backspace');
  await b.waitFor('not JSON', "window.__pg.check() === 'not-json'", 20_000);
  const at = (await b.value('(() => { const t = window.__pg.editor(); return t.value.slice(0, t.value.indexOf(\'"version": "1.0.0"\')).split("\\n").length; })()')) as number;
  assert.match(String(await b.value('window.__pg.status()')), new RegExp(`^Not JSON from line ${at + 1}, column \\d+\\. The last good app keeps running\\.`));
  const findings = (await b.value('window.__pg.findings()')) as { line: number; text: string }[];
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.line, at + 1, 'the place is the line after the missing comma, where the text stops being JSON');
  assert.match(findings[0]?.text ?? '', /a comma is missing before this name/);
  assert.equal(await runs(b), before);
  assert.equal(await b.value('window.__pg.state()'), 'ready');
  // Putting the comma back passes again.
  await b.type(',');
  await b.waitFor('passes again', "window.__pg.check() === 'passes'", 20_000);
});

test('the editor: Tab and Shift+Tab indent, Enter keeps the indentation, Escape then Tab leaves, and the caret never jumps', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'component-gallery');
  const text = (): Promise<string> => b.value('window.__pg.editor().value') as Promise<string>;
  const original = await text();
  // Tab with no selection inserts two spaces where the caret is.
  await select(b, '"oad": "0.2"', '"oad"');
  await b.value('(() => { const t = window.__pg.editor(); t.setSelectionRange(t.selectionStart, t.selectionStart); })()');
  await b.key('Tab');
  assert.ok((await text()).includes('    "oad": "0.2"'), 'two spaces were inserted');
  assert.equal(await b.value('window.__pg.ui().activeElement === window.__pg.editor()'), true, 'Tab did not move the focus');
  // Tab over three lines indents each; Shift+Tab takes it back.
  await select(b, '"id": "com.example.component-gallery",\n  "version": "1.0.0",\n  "meta"');
  await b.key('Tab');
  assert.ok((await text()).includes('    "id": "com.example.component-gallery",\n    "version": "1.0.0",\n    "meta"'), 'each line of the selection was indented');
  await b.key('Tab', true);
  await b.key('Tab', true);
  assert.ok((await text()).includes('\n"id": "com.example.component-gallery",\n"version": "1.0.0",\n"meta"'), 'each line was outdented, no further than its start');
  // The browser's undo takes the edits back one by one.
  const undo = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: process.platform === 'darwin' ? 4 : 2 };
  for (let i = 0; i < 4; i++) {
    await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...undo, commands: ['undo'] });
    await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...undo });
  }
  assert.equal(await text(), original, 'undo restores the document');
  // Enter keeps the line's indentation, one step deeper after an opening bracket.
  await select(b, '"meta": {', '"meta": {');
  await b.value('(() => { const t = window.__pg.editor(); t.setSelectionRange(t.selectionEnd, t.selectionEnd); })()');
  await b.key('Enter');
  await b.type('"x": 1,');
  assert.ok((await text()).includes('  "meta": {\n    "x": 1,'), 'the new line is one step deeper than the line it came from');
  // The caret stays where the visitor types while the check runs and the app starts again.
  const before = await b.value('window.__pg.editor().selectionStart');
  await b.waitFor('the check', "window.__pg.check() === 'passes' || window.__pg.check() === 'warnings' || window.__pg.check() === 'fails'", 20_000);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(await b.value('window.__pg.editor().selectionStart'), before, 'the caret did not move');
  // Escape and then Tab leave the editor.
  await b.key('Escape');
  await b.key('Tab');
  assert.equal(await b.value('window.__pg.ui().activeElement === window.__pg.editor()'), false, 'the focus left the editor');
  assert.match(String(await b.value("window.__pg.ui().getElementById(window.__pg.editor().getAttribute('aria-describedby').split(' ')[0]).textContent")), /Escape and then Tab/);
});

test('a document of 150 KB stays quick to type in', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await open(b, 'component-gallery');
  // The gallery with enough members to make 150 KB.
  await b.value(`(() => {
    const t = window.__pg.editor();
    const doc = JSON.parse(t.value);
    const one = doc.state.members.initial[0];
    while (JSON.stringify(doc, null, 2).length < 150000) doc.state.members.initial.push({ ...one, id: 'm' + doc.state.members.initial.length });
    window.__pg.host().oadPlayground.editor.setText(JSON.stringify(doc, null, 2));
    return t.value.length;
  })()`);
  const size = (await b.value('window.__pg.editor().value.length')) as number;
  assert.ok(size >= 150000, `the document is ${size} characters`);
  await select(b, '"name": "Amara Okafor"', 'Amara');
  await b.value('(() => { const t = window.__pg.editor(); t.setSelectionRange(t.selectionEnd, t.selectionEnd); })()');
  await new Promise((r) => setTimeout(r, 300));
  // The time between frames while a person types: one keystroke at a time, as fast as the protocol sends them.
  await b.value("window.__frames = []; window.__typing = true; (function loop(t0) { requestAnimationFrame((t) => { window.__frames.push(t - t0); if (window.__typing) loop(t); }); })(performance.now()); true");
  const keys = ' Okafor-Lee'.repeat(4);
  const t0 = Date.now();
  for (const ch of keys) await b.type(ch);
  const wall = (Date.now() - t0) / keys.length;
  await b.value('window.__typing = false');
  const frames = ((await b.value('window.__frames.slice(1)')) as number[]).sort((x, y) => x - y);
  const handled = ((await b.value(`window.__pg.host().oadPlayground.editor.costs().slice(-${keys.length})`)) as number[]).sort((x, y) => x - y);
  const drawings = ((await b.value(`window.__pg.host().oadPlayground.editor.drawings().slice(-${keys.length})`)) as number[]).sort((x, y) => x - y);
  const at = (list: number[], q: number): number => list[Math.min(list.length - 1, Math.floor(list.length * q))] ?? 0;
  console.log(`typing in a ${Math.round(size / 1000)} KB document, ${keys.length} keystrokes: the editor handles one in ${at(handled, 0.5).toFixed(2)} ms (at most ${at(handled, 1).toFixed(2)}) and draws the lines in view in ${at(drawings, 0.5).toFixed(2)} ms (at most ${at(drawings, 1).toFixed(2)}); frames ${at(frames, 0.5).toFixed(1)} ms apart in the median, ${at(frames, 0.95).toFixed(1)} ms at the 95th percentile; ${wall.toFixed(1)} ms a keystroke from the keyboard's side, the protocol included`);
  assert.equal(handled.length, keys.length);
  // The medians: what a keystroke costs whatever else the machine is doing. The rest is said above.
  assert.ok(at(handled, 0.5) < 5, 'handling a keystroke takes a few milliseconds at most');
  assert.ok(at(drawings, 0.5) < 5, 'drawing the lines in view takes a few milliseconds at most');
  const drawn = (await b.value("window.__pg.ui().querySelectorAll('.oadpg-line').length")) as number;
  assert.ok(drawn < 120, `only the lines in view are drawn (${drawn})`);
  assert.deepEqual(elsewhere(b.requests, server?.origin ?? ''), []);
});
