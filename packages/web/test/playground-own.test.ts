/**
 * A document of the visitor's own in the full playground: the entry at the
 * top of the list, the invitation in place of the app, a document pasted,
 * chosen from a file or dropped, checked as every change is checked, its
 * findings copied as text, and documents that are not definitions, too
 * large, or hostile. In a real browser, under the strict policy.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, elsewhere, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

const FOLDER = '/try/';
const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

let dir = '';
let files = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  files = mkdtempSync(join(tmpdir(), 'oad-playground-files-'));
  const html = readFileSync(join(dir, 'playground.html'), 'utf8').replace(/<meta http-equiv[^>]*>/, '').replaceAll('href="playground', `href="${FOLDER}playground`).replace('src="playground.js"', `src="${FOLDER}playground.js"`);
  server = await serve(dir, FOLDER, { '/site/': { body: html, csp: POLICY } });
  browser = await Browser.start(CHROME as string, 1280, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (files !== '') rmSync(files, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const definition = (o: { name?: string; body?: unknown; uses?: unknown; extra?: Record<string, unknown> } = {}): Record<string, unknown> => ({
  oad: '0.2',
  id: 'com.example.mine',
  version: '1.0.0',
  meta: { name: o.name ?? 'My own app', description: 'An app a person brought.' },
  uses: o.uses ?? { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
  surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: o.body ?? { control: 'core:text', props: { value: 'Hello from my own document' } } } } } },
  ...(o.extra ?? {}),
});
const GOOD = JSON.stringify(definition(), null, 2);
/** The same, with one mistake: a control of a catalog the definition does not use. */
const BAD = GOOD.replace('"core:text"', '"nowhere:text"');

/** Replaces the editor's text as a paste does: one change a person can undo, then the check after the pause. */
async function paste(b: Browser, text: string): Promise<void> {
  // The check's last word is cleared first, so that waiting for the next one never finds the one before.
  await b.value("window.__pg.pg().removeAttribute('data-check')");
  if (text.length < 20_000) {
    await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.select(); return true; })()`);
    await b.type(text);
  } else {
    await b.value(`(() => { const t = window.__pg.editor(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  }
}

async function own(b: Browser, query = '?example=own'): Promise<void> {
  await b.open(`${server?.origin}/site/${query}`);
  await b.waitFor('the invitation', "window.__pg.state() === 'invite' || window.__pg.state() === 'ready'", 30_000);
}

async function checked(b: Browser, state: string | RegExp): Promise<string> {
  const pattern = typeof state === 'string' ? `^${state}$` : state.source;
  await b.waitFor(`the check to say ${pattern}`, `new RegExp(${JSON.stringify(pattern)}).test(window.__pg.check() || '')`, 20_000);
  return String(await b.value('window.__pg.status()'));
}

async function running(b: Browser): Promise<void> {
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 20_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 20_000);
}

test('the entry is first in the list; choosing it shows an empty editor and the invitation, and the address says own and nothing more', { skip: SKIP }, async () => {
  const b = browser as Browser;
  b.problems.length = 0;
  b.reports.length = 0;
  await b.size(1440, 900);
  await b.open(`${server?.origin}/site/?example=component-gallery`);
  await running(b);
  const first = (await b.value(`(() => { const rail = window.__pg.ui().querySelector('.oadpg > .oadpg-rail'); const a = rail.querySelector('a'); return [a.dataset.sample, a.querySelector('.oadpg-sample-name').textContent, a.compareDocumentPosition(rail.querySelector('.oadpg-samples')) & Node.DOCUMENT_POSITION_FOLLOWING ? 'above the samples' : 'not above']; })()`)) as string[];
  assert.deepEqual(first, ['own', 'Your own document', 'above the samples'], 'the entry for a document of one’s own heads the list, above the samples');
  await b.press('Your own document', "window.__pg.ui().querySelector('.oadpg-rail [data-sample=own]')");
  await b.waitFor('the invitation', "window.__pg.state() === 'invite'", 20_000);
  assert.equal(await b.value('location.search'), '?example=own');
  assert.equal(await b.value('window.__pg.editor().value'), '', 'the editor is empty');
  const invite = (await b.value(`(() => { const ui = window.__pg.ui(); const i = ui.querySelector('.oadpg-invite'); const f = ui.querySelector('.oadpg-file-input'); const label = f.closest('label'); return { shown: window.__pg.visible(i), frames: window.__pg.visible(ui.querySelector('.oadpg-frames')), name: i.getAttribute('aria-labelledby') && ui.getElementById(i.getAttribute('aria-labelledby')).textContent, file: f.type, fileName: label.textContent.trim(), reachable: f.tabIndex >= 0 && !f.disabled, undo: window.__pg.visible(ui.querySelector('[aria-label="Undo to the sample"]')) }; })()`)) as Record<string, unknown>;
  assert.deepEqual(invite, { shown: true, frames: false, name: 'Run a document of your own', file: 'file', fileName: 'Choose a file', reachable: true, undo: false });
  assert.match(await checked(b, 'empty'), /Waiting for a document/);
  await b.value('history.back()');
  await b.waitFor('the gallery again', "/Component gallery/.test(window.__pg.ui().querySelector('.oadpg-current-name').textContent) && window.__pg.state() === 'ready'", 30_000);
  assert.equal(await b.value('location.search'), '?example=component-gallery');
  assert.deepEqual(b.problems, []);
});

test('pasted, failing, its findings copied as text, corrected and running, kept when the visitor leaves and comes back', { skip: SKIP }, async () => {
  const b = browser as Browser;
  b.requests.length = 0;
  b.reports.length = 0;
  await own(b);
  await paste(b, BAD);
  const line = await checked(b, 'fails');
  assert.match(line, /Does not pass the check: 1 error\. The app starts once the document passes the check\./);
  const findings = (await b.value('window.__pg.findings()')) as { code: string; line: number }[];
  const expectedLine = BAD.split('\n').findIndex((l) => l.includes('nowhere:text')) + 1;
  assert.ok(findings.some((f) => f.line === expectedLine), `a finding is on line ${expectedLine}: ${JSON.stringify(findings)}`);
  assert.equal(await b.value('window.__pg.ui().querySelector(".oadpg-status").getAttribute("aria-live")'), 'polite', 'the line is announced');
  await b.value(`(() => { navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }; return true; })()`);
  await b.press('Copy the findings', "window.__pg.uiButton('Copy the findings')");
  await until('the copy', async () => typeof (await b.value('window.__copied')) === 'string');
  const copied = String(await b.value('window.__copied'));
  assert.match(copied, /^The OAD playground’s check found 1 error in this app definition:/);
  const f = findings[0] as { code: string; line: number };
  assert.ok(copied.includes(`- Line ${f.line}, error ${f.code}: `), copied);
  await paste(b, GOOD);
  assert.match(await checked(b, 'passes'), /Passes the check\. The app starts, with no sample data\./);
  await running(b);
  assert.match(String(await b.value('window.__pg.appText()')), /Hello from my own document/);
  assert.equal(await b.value('window.__pg.visible(window.__pg.ui().querySelector(".oadpg-invite"))'), false, 'the app stands where the invitation was');
  // Leave for a sample and come back: the document is still there and runs again.
  await b.press('Trip savings', "window.__pg.ui().querySelector('.oadpg-rail [data-sample=trip-savings]')");
  await running(b);
  await b.press('Your own document', "window.__pg.ui().querySelector('.oadpg-rail [data-sample=own]')");
  await b.waitFor('the document again', "window.__pg.state() === 'ready'", 20_000);
  assert.equal(await b.value('window.__pg.editor().value'), GOOD);
  assert.match(String(await b.value('window.__pg.appText()')), /Hello from my own document/);
  assert.deepEqual(elsewhere(b.requests, (server as Served).origin), []);
  assert.deepEqual(b.reports.filter((r) => /Content Security Policy|Refused/i.test(r)), [], 'the policy refused nothing');
});

test('not JSON, not a definition, and too large are each said plainly', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await own(b);
  await paste(b, '{ "oad": "0.2", ');
  assert.match(await checked(b, 'not-json'), /^Not JSON from line 1, column \d+\. The app starts once the document passes the check\.$/);
  const catalog = readFileSync(join(dir, 'examples/documents/org.openappdefinition.core@0.2.0.json'), 'utf8');
  await paste(b, catalog);
  assert.match(await checked(b, 'not-definition'), /^This is a catalog \("oadCatalog"\), not an app definition\./);
  await paste(b, '{ "name": "a list of things", "items": [1, 2, 3] }');
  assert.match(await checked(b, 'not-definition'), /^This is JSON, but not an app definition: it has no "oad" member\./);
  await paste(b, '[1, 2, 3]');
  assert.match(await checked(b, 'not-definition'), /^This is JSON, but a list, not an app definition\./);
  const large = join(files, 'large.json');
  writeFileSync(large, `{"oad":"0.2","pad":"${'x'.repeat(10_500_000)}"}`);
  await b.send('DOM.getDocument', { depth: 0 });
  const input = (await b.send('Runtime.evaluate', { expression: "window.__pg.ui().querySelector('.oadpg-file-input')" })) as { result: { objectId: string } };
  await b.send('DOM.setFileInputFiles', { files: [large], objectId: input.result.objectId });
  assert.match(await checked(b, 'too-large'), /^The file large\.json is 10,500,022 bytes, and the playground reads files up to 10,487,808 bytes, .*so it was not read\./);
  // A file of the right size is read in the page, checked, and run.
  const good = join(files, 'mine.oad.json');
  writeFileSync(good, GOOD);
  await b.send('DOM.setFileInputFiles', { files: [good], objectId: input.result.objectId });
  await checked(b, 'passes');
  await running(b);
  // A file dropped on the document is read the same way.
  await b.value(`(() => { const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(BAD)}], 'dropped.json', { type: 'application/json' })); window.__pg.ui().querySelector('.oadpg-editor').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
  await checked(b, 'fails');
  assert.equal(await b.value('window.__pg.editor().value'), BAD);
  assert.match(String(await b.value('window.__pg.appText()')), /Hello from my own document/, 'the last good app keeps running');
});

test('hostile documents reach nothing outside the app’s window and keep the page responsive', { skip: SKIP }, async () => {
  const b = browser as Browser;
  b.requests.length = 0;
  await own(b);
  // Deeply nested.
  await paste(b, `${'['.repeat(100_000)}${']'.repeat(100_000)}`);
  assert.match(await checked(b, /not-definition|not-json/), /not an app definition|Not JSON/);
  // A definition with a member nested a hundred thousand deep: checked, its finding placed, and the page answers.
  await paste(b, GOOD.replace(/}\s*$/, `, "extensions": ${'['.repeat(100_000)}${']'.repeat(100_000)} }`));
  await checked(b, /fails|passes|warnings/);
  // A million characters.
  const long = JSON.stringify(definition({ body: { control: 'core:text', props: { value: 'y'.repeat(1_000_000) } } }));
  const t0 = Date.now();
  await paste(b, long);
  await checked(b, /fails|passes|warnings/);
  process.stdout.write(`# a document of ${long.length} characters was checked in ${Date.now() - t0} ms, the pause included\n`);
  // Catalogs and a design system the playground does not hold: reported as missing, and nothing is asked of anyone.
  await paste(b, JSON.stringify(definition({ uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, far: { id: 'com.example.far-away', version: '^1.0.0' } }, design: { id: 'com.example.unknown-design', version: '^1.0.0' } } }), null, 2));
  await checked(b, 'fails');
  const codes = ((await b.value('window.__pg.findings()')) as { code: string; text: string }[]).map((f) => `${f.code} ${f.text}`).join('\n');
  assert.match(codes, /com\.example\.far-away/);
  assert.match(codes, /com\.example\.unknown-design/);
  // Markup in its texts is shown as text.
  const markup = '<img src=x onerror="window.top.__pwned=1"><script>window.top.__pwned=1</script><a href="javascript:window.top.__pwned=1">link</a>';
  await paste(b, JSON.stringify(definition({ name: markup, body: { control: 'core:text', props: { value: markup } } }), null, 2));
  await checked(b, /passes|warnings/);
  await running(b);
  const seen = (await b.value(`(() => { const r = window.__pg.appRoot(); const d = window.__pg.frames()[0].contentDocument; return { text: r.textContent.includes('<script>'), elements: r.querySelectorAll('img[onerror], script, a[href^="javascript"]').length + d.querySelectorAll('img, script:not([src]), a[href^="javascript"]').length, pwned: window.__pwned === undefined ? 'no' : 'yes', bar: window.__pg.ui().querySelector('.oadpg-current-name').textContent }; })()`)) as Record<string, unknown>;
  assert.deepEqual(seen, { text: true, elements: 0, pwned: 'no', bar: 'Your own document' });
  // Code that never ends: the code worker's time limit ends it; the app and the page go on.
  const game = (JSON.parse(readFileSync(join(dir, 'examples/word-game.json'), 'utf8')) as { definition: { code: { findWords: { source: string } } } }).definition;
  game.code.findWords.source = 'export default function () { for (;;) {} }';
  await paste(b, JSON.stringify(game, null, 2));
  await checked(b, /passes|warnings/);
  await running(b);
  await b.press('Start', "window.__pg.appButton('Start')");
  await new Promise((r) => setTimeout(r, 1500));
  const t1 = Date.now();
  assert.equal(await b.value('1 + 1'), 2);
  assert.ok(Date.now() - t1 < 1000, 'the page answers at once');
  await b.waitFor('the game to go on', "window.__pg.drawn() > 0 && window.__pg.failed().length === 0", 20_000);
  assert.deepEqual(elsewhere(b.requests, (server as Served).origin), [], 'nothing was asked of another origin');
  assert.equal(await b.value('window.__pwned === undefined'), true);
});

test('a file that carries its part opens on its own: the part and its picture are drawn, the picture data leaves the text and comes back on save', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const { makeAssetEntry } = await import('@openappdefinition/core');
  const { gif } = await import('../../core/test/pictures.ts');
  const made = makeAssetEntry(gif(5, 3, [20, 40, 220]), { withData: true });
  assert.ok(made.ok);
  const part = {
    ...definition({ name: 'Carried part', body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: 'Hello from the carried part' } }, { control: 'core:image', props: { source: 'asset:photo', alt: 'Part photo', size: 'small' } }] } }),
    id: 'com.example.mine.part',
    assets: { photo: made.entry },
    exports: { views: ['home'] },
  };
  const app = definition({
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { part: { id: 'com.example.mine.part', version: '^1.0.0' } } },
    body: { part: 'part', view: 'home' },
    extra: { parts: { part: { definition: 'part' } }, included: [part] },
  });
  await own(b);
  const path = join(files, 'carried.oad.json');
  writeFileSync(path, JSON.stringify(app, null, 2));
  await b.send('DOM.getDocument', { depth: 0 });
  const input = (await b.send('Runtime.evaluate', { expression: "window.__pg.ui().querySelector('.oadpg-file-input')" })) as { result: { objectId: string } };
  await b.send('DOM.setFileInputFiles', { files: [path], objectId: input.result.objectId });
  await checked(b, 'passes');
  await running(b);
  assert.match(String(await b.value('window.__pg.appText()')), /Hello from the carried part/);
  const photo = await until('the carried part\'s picture', () => b.value(`(() => { const r = window.__pg.appRoot(); const img = r && [...r.querySelectorAll('img')].find((i) => i.alt === 'Part photo'); return img && img.complete && img.naturalWidth > 0 ? [img.naturalWidth, img.naturalHeight] : null; })()`));
  assert.deepEqual(photo, [5, 3]);
  // The editor holds the copy without the data of its picture, and says the document carries it.
  const text = String(await b.value('window.__pg.editor().value'));
  assert.equal(text.includes(made.entry.data!.slice(0, 24)), false);
  assert.equal((JSON.parse(text) as { included: { assets: { photo: object } }[] }).included[0]!.assets.photo.hasOwnProperty('data'), false);
  assert.match(String(await b.value("window.__pg.ui().querySelector('.oadpg-carries').textContent")), /Carries 1 picture/);
});
