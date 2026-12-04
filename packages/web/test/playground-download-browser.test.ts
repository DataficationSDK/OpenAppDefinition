/**
 * The playground's Save, pressed in a real browser: the file is saved in
 * the browser's own download folder, inside the test's temporary folder,
 * under the name the playground gave it, from the first tab and again from
 * a tab opened later. The file is the sample's own, byte for byte. For a
 * sample that includes another app, the file carries a copy of it and is
 * what `oad pack` writes, the words after Save say so, and the file opens
 * on its own when it is opened again.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { savedFile } from '../../host/test/start-chrome.ts';
import { Browser, CHROME, SKIP, buildInto, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { repo } from './helpers.ts';

const FOLDER = '/try/';
const NAME = 'table-for-two.oad.json';
const SAMPLE_TEXT = readFileSync(join(repo, 'examples/table-for-two/table-for-two.oad.json'), 'utf8');

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  const html = readFileSync(join(dir, 'playground.html'), 'utf8').replace(/<meta http-equiv[^>]*>/, '').replaceAll('href="playground', `href="${FOLDER}playground`).replace('src="playground.js"', `src="${FOLDER}playground.js"`);
  server = await serve(dir, FOLDER, { '/site/': { body: html } });
  browser = await Browser.start(CHROME as string, 1440, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Opens the sample in the tab the browser drives now and presses Save as a person does. */
async function save(b: Browser): Promise<void> {
  await b.open(`${server?.origin}/site/?example=table-for-two&file=1`);
  await b.waitFor('the sample', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.press('Save', "window.__pg.uiButton('Save the document as a file')");
}

/** The words said after the last press of Save. */
async function said(b: Browser): Promise<string> {
  return until('the words after Save', async () => String(await b.value("window.__pg.ui().querySelector('.oadpg-said').textContent")) || null);
}

/** The tone the words after Save are said in: `warning` for a caution, null for a success. */
async function tone(b: Browser): Promise<unknown> {
  return b.value("window.__pg.ui().querySelector('.oadpg-said').getAttribute('data-tone')");
}

/**
 * Where the words after Save stand against the privacy sentence: `beside` it
 * at the end of its line, or `under` it, starting where it starts; the
 * sentence on one line either way.
 */
async function placement(b: Browser): Promise<string> {
  return String(await b.value(`(() => {
    const ui = window.__pg.ui();
    const sentence = ui.querySelector('.oadpg-private-sentence').getBoundingClientRect();
    const said = ui.querySelector('.oadpg-said').getBoundingClientRect();
    const line = ui.querySelector('.oadpg-private-words').getBoundingClientRect();
    if (sentence.height > 24) return 'the sentence wraps';
    if (Math.abs(said.top - sentence.top) < 2 && Math.abs(said.right - line.right) < 1) return 'beside';
    if (said.top >= sentence.bottom && Math.abs(said.left - sentence.left) < 1 && said.right <= line.right + 0.5) return 'under';
    return 'elsewhere';
  })()`));
}

/** What `oad pack` writes for an example. */
function packed(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'oad-pg-pack-'));
  try {
    const out = join(dir, `${name}.oad.json`);
    execFileSync(process.execPath, [join(repo, 'packages/cli/src/bin.ts'), 'pack', join(repo, `examples/${name}/${name}.oad.json`), '--out', out], { stdio: 'pipe', timeout: 60_000 });
    return readFileSync(out, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Chooses a sample from the row over the app, or else from the full list, as a person does, and presses Save once it is shown (the file is open). */
async function chooseAndSave(b: Browser, name: string): Promise<void> {
  if (!(await b.value(`!!window.__pg.ui().querySelector('.oadpg-row [data-sample=${name}]')`))) await b.press('All examples', "window.__pg.ui().querySelector('.oadpg-all')");
  await b.press(name, `window.__pg.ui().querySelector('.oadpg-row [data-sample=${name}], .oadpg-library [data-sample=${name}]')`);
  await b.waitFor('the sample', `new URL(location.href).searchParams.get('example') === '${name}' && (window.__pg.state() === 'ready' || !!window.__pg.dialog())`, 30_000);
  await b.press('Save', "window.__pg.uiButton('Save the document as a file')");
}

/** The file saved under this name, taken out of the download folder. */
async function taken(b: Browser, name: string): Promise<string> {
  const text = String(await savedFile(b.downloads, name));
  rmSync(join(b.downloads, name));
  return text;
}

test('Save puts the file in the browser\'s own download folder, from the first tab and from a tab opened later', { skip: SKIP, timeout: 120_000 }, async () => {
  const b = browser as Browser;
  await save(b);
  assert.equal(String(await savedFile(b.downloads, NAME)), SAMPLE_TEXT);
  assert.equal(await said(b), 'Saved', 'a sample that includes nothing is saved with the word of before');
  assert.equal(await placement(b), 'beside', 'a short word stays at the end of the sentence’s line');
  rmSync(join(b.downloads, NAME));

  const { targetId } = (await b.send('Target.createTarget', { url: 'about:blank' }, null)) as { targetId: string };
  b.session = ((await b.send('Target.attachToTarget', { targetId, flatten: true }, null)) as { sessionId: string }).sessionId;
  await b.size(1440, 900);
  await save(b);
  assert.equal(String(await savedFile(b.downloads, NAME)), SAMPLE_TEXT);
  assert.deepEqual(readdirSync(b.downloads), [NAME]);
});

test('Book club, chosen from the list and saved, carries Goal: the bytes oad pack writes, the words say so, and the editor keeps its text', { skip: SKIP, timeout: 120_000 }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.origin}/site/?example=table-for-two&file=1`);
  await b.waitFor('the page', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await chooseAndSave(b, 'book-club');
  assert.equal(await said(b), 'Saved. The file holds the app and the app it includes.');
  assert.equal(await tone(b), null, 'said in the tone of a success');
  const file = await taken(b, 'book-club.oad.json');
  assert.equal(file, packed('book-club'), 'the same bytes as oad pack');
  assert.deepEqual((JSON.parse(file) as { included: { id: string }[] }).included.map((c) => c.id), ['com.example.goal']);
  assert.equal(String(await b.value('window.__pg.editor().value')).includes('"included"'), false, 'the editor holds no copies');

  // Trip planner carries Trip savings, and nothing of the catalog it uses, which the words name.
  await chooseAndSave(b, 'trip-planner');
  assert.equal(await said(b), 'Saved. The file holds the app and the app it includes. It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.');
  assert.equal(await placement(b), 'under', 'long words take a line of their own under the sentence');
  assert.equal(await taken(b, 'trip-planner.oad.json'), packed('trip-planner'));

  // Grid sketch carries only its design system.
  await chooseAndSave(b, 'grid-sketch');
  assert.equal(await said(b), 'Saved. The file holds the app and its design system.');
  assert.equal(await taken(b, 'grid-sketch.oad.json'), packed('grid-sketch'));
});

test('the saved Book club, opened again as a file of one’s own, runs on its own, shows its copy in the editor, and is saved as it came', { skip: SKIP, timeout: 120_000 }, async () => {
  const b = browser as Browser;
  const dir = mkdtempSync(join(tmpdir(), 'oad-pg-saved-'));
  try {
    const path = join(dir, 'book-club.oad.json');
    const text = packed('book-club');
    writeFileSync(path, text);
    await b.open(`${server?.origin}/site/?example=own`);
    await b.waitFor('the invitation', "window.__pg.state() === 'invite' || window.__pg.state() === 'ready'", 30_000);
    await b.send('DOM.getDocument', { depth: 0 });
    const input = (await b.send('Runtime.evaluate', { expression: "window.__pg.ui().querySelector('.oadpg-file-input')" })) as { result: { objectId: string } };
    await b.send('DOM.setFileInputFiles', { files: [path], objectId: input.result.objectId });
    await b.waitFor('the check to pass', "/^passes/.test(window.__pg.check() || '')", 20_000);
    await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 20_000);
    await b.approve();
    await b.waitFor('the part', "window.__pg.state() === 'ready' && /books/.test(window.__pg.appText())", 20_000);
    assert.equal(String(await b.value('window.__pg.editor().value')), text, 'the editor shows the file as it is, its copy in `included`');
    await b.press('Save', "window.__pg.uiButton('Save the document as a file')");
    assert.equal(await said(b), 'Saved. The file holds the app and the app it includes.', 'its own copy answers its reference: saved as before, and the words say what it carries');
    assert.equal(await taken(b, 'com.example.book-club.oad.json'), text, 'saved under the name a host’s Download gives the app, byte for byte as it came');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Book club edited to name an app nobody has is saved as it stands, and the words say it will not open alone', { skip: SKIP, timeout: 120_000 }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.origin}/site/?example=book-club&file=1`);
  await b.waitFor('the sample', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  const edited = String(await b.value('window.__pg.editor().value')).replace('"id": "com.example.goal"', '"id": "com.example.goalx"');
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.select(); return document.execCommand('insertText', false, ${JSON.stringify(edited)}); })()`);
  assert.equal(String(await b.value('window.__pg.editor().value')), edited);
  await b.press('Save', "window.__pg.uiButton('Save the document as a file')");
  assert.equal(await said(b), 'Saved. The file does not hold the apps it includes, so it will not open alone: the playground has no app com.example.goalx that fits ^1.0.0.');
  assert.equal(await tone(b), 'warning', 'said as a caution, not in the tone of a success');
  assert.equal(await placement(b), 'under');
  const colors = (await b.value("(() => { const s = window.__pg.ui().querySelector('.oadpg-said'); const c = getComputedStyle(s).color; s.removeAttribute('data-tone'); const plain = getComputedStyle(s).color; s.setAttribute('data-tone', 'warning'); return [c, plain]; })()")) as [string, string];
  assert.notEqual(colors[0], colors[1], 'the caution is not drawn in the color of a success');
  assert.equal(await taken(b, 'book-club.oad.json'), edited);
});
