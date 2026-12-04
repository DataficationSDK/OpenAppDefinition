/**
 * A definition that carries its pictures, in the playground: the sample with
 * a photo (`table-for-two`) chosen, opened from a file, dropped and pasted,
 * run with its photo shown and nothing asked, saved with the photo back
 * inside; a file with a broken picture; and each size every host accepts,
 * at its edge. The editor never holds a run of a picture's base64. In a
 * real browser, under the strict policy, with nothing asked of any address
 * but the site's.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definitionDigestSync, digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import { MAX_FILE } from '../playground/reading.ts';
import { png } from '../../core/test/pictures.ts';
import { jpegWith } from '../../core/test/located-pictures.ts';
import { Browser, CHROME, SKIP, buildInto, elsewhere, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { repo } from './helpers.ts';

const FOLDER = '/try/';
const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
const SAMPLE_TEXT = readFileSync(join(repo, 'examples/table-for-two/table-for-two.oad.json'), 'utf8');
const SAMPLE = JSON.parse(SAMPLE_TEXT) as Record<string, unknown> & { assets: { hero: { data: string; digest: string } } };
const HERO = SAMPLE.assets.hero;
/** Runs of the photo's base64 from its start, its middle and its end: none may be in the editor's text. */
const RUNS = [HERO.data.slice(0, 48), HERO.data.slice(90_000, 90_048), HERO.data.slice(-48)];

let dir = '';
let files = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  files = mkdtempSync(join(tmpdir(), 'oad-playground-photo-'));
  const html = readFileSync(join(dir, 'playground.html'), 'utf8').replace(/<meta http-equiv[^>]*>/, '').replaceAll('href="playground', `href="${FOLDER}playground`).replace('src="playground.js"', `src="${FOLDER}playground.js"`);
  const alone = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Alone</title><link rel="stylesheet" href="/alone/page.css"><link rel="stylesheet" href="${FOLDER}playground.css"><script type="module" src="${FOLDER}playground.js"></script></head><body><oad-playground class="oadpg-root" show="app" example="table-for-two"></oad-playground></body></html>`;
  server = await serve(dir, FOLDER, { '/site/': { body: html, csp: POLICY }, '/alone/': { body: alone, csp: POLICY }, '/alone/page.css': { body: 'body { margin: 0; } oad-playground { height: 760px; }' } });
  browser = await Browser.start(CHROME as string, 1440, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (files !== '') rmSync(files, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The photo in the first window: whether it is loaded, and its natural size and alternative text. */
const PHOTO = `(() => { const r = window.__pg.appRoot(); const img = r && r.querySelector('img'); return img && img.complete && img.naturalWidth > 0 ? { width: img.naturalWidth, height: img.naturalHeight, alt: img.alt } : null; })()`;

async function checked(b: Browser, state: string | RegExp): Promise<string> {
  const pattern = typeof state === 'string' ? `^${state}$` : state.source;
  await b.waitFor(`the check to say ${pattern}`, `new RegExp(${JSON.stringify(pattern)}).test(window.__pg.check() || '')`, 30_000);
  return String(await b.value('window.__pg.status()'));
}

/** Waits for the app, and fails if it asked anything: an app that carries its pictures asks no question to show them. */
async function runsWithoutAsking(b: Browser): Promise<void> {
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  assert.equal(await b.value('!!window.__pg.dialog()'), false, 'no permission question');
  assert.equal(await b.value('window.__pg.state()'), 'ready');
}

async function photo(b: Browser): Promise<{ width: number; height: number; alt: string }> {
  await b.waitFor('the photo', `${PHOTO} !== null`, 20_000);
  return (await b.value(PHOTO)) as { width: number; height: number; alt: string };
}

async function editorHoldsNoData(b: Browser): Promise<void> {
  const text = String(await b.value('window.__pg.editor().value'));
  for (const run of RUNS) assert.ok(!text.includes(run), 'no run of the photo’s base64 is in the editor');
  assert.ok(!/"data"\s*:/.test(text), 'no asset has data in the editor');
}

const CARRIES = "window.__pg.ui().querySelector('.oadpg-carries-what').textContent";
const PASTED = "window.__pg.ui().querySelector('.oadpg-pasted').textContent";

/** Puts a text into the editor as a paste does: the paste event, then the text and its input. */
async function paste(b: Browser, text: string): Promise<void> {
  await b.value("window.__pg.pg().removeAttribute('data-check')");
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.dispatchEvent(new Event('paste', { bubbles: true })); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
}

async function openFile(b: Browser, path: string): Promise<void> {
  await b.value("window.__pg.pg().removeAttribute('data-check')");
  await b.send('DOM.getDocument', { depth: 0 });
  const input = (await b.send('Runtime.evaluate', { expression: "window.__pg.ui().querySelector('.oadpg-file-input')" })) as { result: { objectId: string } };
  await b.send('DOM.setFileInputFiles', { files: [path], objectId: input.result.objectId });
}

async function own(b: Browser): Promise<void> {
  await b.open(`${server?.origin}/site/?example=own`);
  await b.waitFor('the invitation', "window.__pg.state() === 'invite'", 30_000);
}

/** An entry for any bytes that start as a picture does, also bytes longer than every host accepts. */
function rawEntry(bytes: Uint8Array): Record<string, unknown> {
  return { type: 'image/png', digest: digestBytesSync(bytes), data: encodeBase64(bytes) };
}

/** Bytes of a PNG picture's header, made longer to a size, distinct by `seed`. */
function sized(n: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(n);
  bytes.set(png(4, 4, [10, 20, 30]).slice(0, 33));
  bytes[40] = seed;
  return bytes;
}

/** A small definition of one's own that shows a picture it carries, with these assets. */
function mine(assets: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    oad: '0.2',
    id: 'com.example.mine',
    version: '1.0.0',
    meta: { name: 'My own app', description: 'An app a person brought.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:text', props: { value: 'Hello from my own document' } } } } } },
    ...extra,
    assets,
  }, null, 2);
}

test('the sample chosen shows its photo at its natural size, asks nothing, and asks nothing of any address but the site', { skip: SKIP }, async () => {
  const b = browser as Browser;
  b.requests.length = 0;
  b.reports.length = 0;
  b.problems.length = 0;
  await b.open(`${server?.origin}/site/?example=component-gallery`);
  await b.waitFor('the gallery', "window.__pg.state() === 'ready'", 30_000);
  const row = (await b.value("[...window.__pg.ui().querySelectorAll('.oadpg-row [data-sample]')].map((a) => a.dataset.sample)")) as string[];
  assert.equal(row[3], 'table-for-two', 'fourth in the row');
  await b.press('Table for two', "window.__pg.ui().querySelector('.oadpg-row [data-sample=table-for-two]')");
  await runsWithoutAsking(b);
  assert.deepEqual(await photo(b), { width: 1280, height: 720, alt: 'A plate of spaghetti alla carbonara, glossy with egg and cheese, with pieces of crisp pork and black pepper.' });
  assert.match(String(await b.value('window.__pg.appText()')), /Trattoria Esempio/);
  assert.match(await checked(b, 'passes'), /^The sample passes the check\./);
  await editorHoldsNoData(b);
  const text = String(await b.value('window.__pg.editor().value'));
  assert.ok(text.includes(`"digest": "${HERO.digest}"`), 'the entry is in the editor');
  assert.ok(text.includes('"credit": "Photo: Mattes Boch, public domain, via Wikimedia Commons"'));
  assert.equal(await b.value(CARRIES), 'Carries 1 picture, 134 KB');
  // The photo's bytes came with the sample's file from the site: nothing else was asked for them.
  assert.deepEqual(elsewhere(b.requests, (server as Served).origin), []);
  assert.deepEqual(b.reports.filter((r) => /Content Security Policy|Refused/i.test(r)), [], 'the policy refused nothing');
  assert.deepEqual(b.problems, []);
  // Asking for a table works in the card.
  await b.press('Ask for the table', "window.__pg.appButton('Ask for the table')");
  await b.waitFor('the confirming line', "/A table for 2 people on/.test(window.__pg.appText())", 20_000);
});

test('Save gives a file equal to the sample’s own: the same digest, the photo back inside, assets last', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.origin}/site/?example=table-for-two&file=1`);
  await runsWithoutAsking(b);
  await b.value(`(() => { window.__saved = []; const make = URL.createObjectURL.bind(URL); URL.createObjectURL = (blob) => { if (blob.type === 'application/json') window.__saved.push(blob); return make(blob); }; return true; })()`);
  await b.press('Save', "window.__pg.uiButton('Save the document as a file')");
  await b.waitFor('the file', 'window.__saved.length === 1', 10_000);
  const saved = String(await b.value('window.__saved[0].text()'));
  const file = JSON.parse(saved) as typeof SAMPLE;
  assert.equal(definitionDigestSync(file), definitionDigestSync(SAMPLE));
  assert.equal(file.assets.hero.data, HERO.data, 'the photo is back inside');
  assert.equal(Object.keys(file).at(-1), 'assets');
  assert.equal(saved, SAMPLE_TEXT, 'the sample’s own file, byte for byte');
  // An edit stays in the file; the photo comes back with it.
  await paste(b, String(await b.value('window.__pg.editor().value')).replace('"version": "1.0.0"', '"version": "1.0.1"'));
  await checked(b, 'passes');
  await b.press('Save', "window.__pg.uiButton('Save the document as a file')");
  await b.waitFor('the second file', 'window.__saved.length === 2', 10_000);
  const second = JSON.parse(String(await b.value('window.__saved[1].text()'))) as typeof SAMPLE & { version: string };
  assert.equal(second.version, '1.0.1');
  assert.equal(second.assets.hero.data, HERO.data);
});

test('one word changed in the editor: Save writes the editor’s text with the photo’s data added to its entry, and that file, opened again, runs and shows its photo', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.origin}/site/?example=table-for-two&file=1`);
  await runsWithoutAsking(b);
  await b.value(`(() => { window.__saved = []; const make = URL.createObjectURL.bind(URL); URL.createObjectURL = (blob) => { if (blob.type === 'application/json') window.__saved.push(blob); return make(blob); }; return true; })()`);
  // The word changed as a person types it.
  const shown = String(await b.value('window.__pg.editor().value'));
  assert.ok(shown.includes('"name": "Table for two"'));
  const edited = shown.replace('"name": "Table for two"', '"name": "Table for three"');
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.select(); return document.execCommand('insertText', false, ${JSON.stringify(edited)}); })()`);
  assert.equal(String(await b.value('window.__pg.editor().value')), edited);
  await checked(b, 'passes');
  await b.press('Save', "window.__pg.uiButton('Save the document as a file')");
  await b.waitFor('the file', 'window.__saved.length === 1', 10_000);
  const saved = String(await b.value('window.__saved[0].text()'));
  // The editor's text, every character as it stands, with the data as the entry's last member, on a line of its own indented as the others.
  const last = `"source": "https://commons.wikimedia.org/wiki/File:Spaghetti_alla_Carbonara.jpg"`;
  assert.ok(edited.includes(`      ${last}\n    }`));
  assert.equal(saved, edited.replace(`      ${last}\n    }`, `      ${last},\n      "data": ${JSON.stringify(HERO.data)}\n    }`));
  assert.equal(saved, SAMPLE_TEXT.replace('"name": "Table for two"', '"name": "Table for three"'), 'the sample’s own file with the one word changed');
  assert.equal(String(await b.value('window.__pg.editor().value')), edited, 'the editor’s text is not changed by Save');
  // The saved file, opened again as a file of one's own.
  await own(b);
  const path = join(files, 'table-for-three.oad.json');
  writeFileSync(path, saved);
  await openFile(b, path);
  assert.match(await checked(b, 'passes'), /^Passes the check\./);
  await runsWithoutAsking(b);
  assert.deepEqual(await photo(b), { width: 1280, height: 720, alt: 'A plate of spaghetti alla carbonara, glossy with egg and cheese, with pieces of crisp pork and black pepper.' });
  assert.equal(await b.value(CARRIES), 'Carries 1 picture, 134 KB');
  assert.match(String(await b.value('window.__pg.editor().value')), /"name": "Table for three"/);
  await editorHoldsNoData(b);
});

test('a file with pictures, chosen and dropped, opens with its photo kept beside the editor and shown', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await own(b);
  const path = join(files, 'table.oad.json');
  writeFileSync(path, SAMPLE_TEXT);
  await openFile(b, path);
  assert.match(await checked(b, 'passes'), /^Passes the check\./);
  await runsWithoutAsking(b);
  assert.deepEqual(await photo(b), { width: 1280, height: 720, alt: 'A plate of spaghetti alla carbonara, glossy with egg and cheese, with pieces of crisp pork and black pepper.' });
  await editorHoldsNoData(b);
  assert.equal(await b.value(CARRIES), 'Carries 1 picture, 134 KB');
  assert.equal(await b.value(PASTED), '', 'a file says nothing of a paste');
  // The same file dropped on the document, with another name for the app.
  await b.value("window.__pg.pg().removeAttribute('data-check')");
  const dropped = SAMPLE_TEXT.replace('"name": "Table for two"', '"name": "Table for two, dropped"');
  await b.value(`(() => { const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(dropped)}], 'dropped.oad.json', { type: 'application/json' })); window.__pg.ui().querySelector('.oadpg-editor').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
  await checked(b, 'passes');
  await runsWithoutAsking(b);
  assert.match(String(await b.value('window.__pg.editor().value')), /Table for two, dropped/);
  await editorHoldsNoData(b);
  assert.deepEqual((await photo(b)).width, 1280);
  // The document is kept with its pictures while the visitor looks at a sample and comes back.
  await b.press('All examples', "window.__pg.ui().querySelector('.oadpg-all')");
  await b.press('Rosette', "window.__pg.ui().querySelector('.oadpg-library [data-sample=rosette]')");
  await b.waitFor('the rosette', "window.__pg.state() === 'ready' && /Rosette/.test(window.__pg.ui().querySelector('.oadpg-current-name').textContent)", 30_000);
  assert.equal(await b.value(CARRIES), '', 'a sample without pictures carries none');
  await b.press('Paste your own', "window.__pg.ui().querySelector('.oadpg-own-button')");
  await runsWithoutAsking(b);
  assert.deepEqual((await photo(b)).height, 720);
  assert.equal(await b.value(CARRIES), 'Carries 1 picture, 134 KB');
  assert.deepEqual(elsewhere(b.requests, (server as Served).origin), []);
});

test('a paste with data inside: the pictures leave the text, one line says they are kept, and the app shows them', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await own(b);
  await paste(b, SAMPLE_TEXT);
  await checked(b, 'passes');
  await editorHoldsNoData(b);
  assert.equal(await b.value(PASTED), 'The picture in the pasted text was taken out of the text and is kept beside it.');
  assert.equal(await b.value(CARRIES), 'Carries 1 picture, 134 KB');
  await runsWithoutAsking(b);
  assert.equal((await photo(b)).width, 1280);
  // The text as the editor now holds it, pasted again, brings no picture and keeps the one held.
  await paste(b, String(await b.value('window.__pg.editor().value')).replace('"version": "1.0.0"', '"version": "1.0.2"'));
  await checked(b, 'passes');
  assert.equal(await b.value(CARRIES), 'Carries 1 picture, 134 KB');
  await runsWithoutAsking(b);
  assert.equal((await photo(b)).height, 720);
});

test('a file with a broken picture: said as a finding in words that never repeat its data, its data out of the text, and not run', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await own(b);
  // One character of the photo's base64 changed: its bytes no longer have its digest.
  const at = 5000;
  const broken = SAMPLE_TEXT.replace(HERO.data, HERO.data.slice(0, at) + (HERO.data[at] === 'A' ? 'B' : 'A') + HERO.data.slice(at + 1));
  const path = join(files, 'broken.oad.json');
  writeFileSync(path, broken);
  await openFile(b, path);
  assert.match(await checked(b, 'fails'), /^Does not pass the check: 1 error\./);
  const findings = (await b.value('window.__pg.findings()')) as { code: string; line: number; text: string }[];
  assert.deepEqual(findings.map((f) => f.code), ['asset.digestMismatch']);
  assert.match(findings[0]!.text, /The picture "hero" was taken out of the text and not kept/);
  for (const run of RUNS) assert.ok(!findings[0]!.text.includes(run.slice(0, 16)));
  const text = String(await b.value('window.__pg.editor().value'));
  assert.equal(findings[0]!.line, text.split('\n').findIndex((l) => l.includes('"hero": {')) + 1, 'the finding is on the entry’s line');
  await editorHoldsNoData(b);
  assert.equal(await b.value(CARRIES), '', 'it carries no picture');
  assert.equal(await b.value('window.__pg.state()'), 'invite', 'the app does not start');
  // Taking the entry out, and the reference to it, clears the finding; the app runs without a picture.
  const fixed = JSON.parse(text) as Record<string, unknown> & { assets: Record<string, unknown> };
  delete fixed.assets['hero'];
  const body = fixed['surfaces'] as { visual: { views: { home: { body: { children: unknown[] } } } } };
  body.visual.views.home.body.children.splice(0, 1);
  await paste(b, JSON.stringify(fixed, null, 2));
  await checked(b, 'passes');
  await runsWithoutAsking(b);
});

test('a file whose photo tells where it was taken: a warning among the findings, the photo kept as it is, and the app runs', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await own(b);
  const photo = jpegWith({ exif: { gps: 'full' }, xmp: true });
  const located = JSON.parse(SAMPLE_TEXT) as typeof SAMPLE;
  located.assets.hero = { ...located.assets.hero, data: encodeBase64(photo), digest: digestBytesSync(photo), type: 'image/jpeg', width: 7, height: 9 } as typeof HERO;
  const path = join(files, 'located.oad.json');
  writeFileSync(path, JSON.stringify(located, null, 2));
  await openFile(b, path);
  assert.match(await checked(b, 'warnings'), /^Passes the check, with 1 warning\./);
  const findings = (await b.value('window.__pg.findings()')) as { code: string; line: number; text: string }[];
  const warning = findings.filter((f) => f.code === 'asset.location');
  assert.equal(warning.length, 1, JSON.stringify(findings));
  assert.match(warning[0]!.text, /The picture "hero" tells where it was taken: .*oad asset clean removes it\./);
  await runsWithoutAsking(b);
  await b.waitFor('the photo', `${PHOTO} !== null`, 20_000);
  const shown = (await b.value(PHOTO)) as { width: number; height: number };
  // The photo is stored 9 by 7 pixels and says it is turned a quarter (EXIF orientation 6), which the browser follows, as its entry does.
  assert.deepEqual([shown.width, shown.height], [7, 9], 'the photo is shown as it is, turned as it says');
  // The sample's own photo tells nothing: no such warning.
  await paste(b, SAMPLE_TEXT);
  await checked(b, 'passes');
  const plain = (await b.value('window.__pg.findings()')) as { code: string }[];
  assert.deepEqual(plain.filter((f) => f.code === 'asset.location'), []);
});

test('each size every host accepts, at its edge: the file, the definition, the number of assets, one picture and all of them together', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await own(b);
  // The file: one of MAX_FILE bytes is read (and then said to be a definition larger than every host accepts), one byte more is not.
  const file = (n: number): string => {
    const head = '{"oad":"0.2","pad":"';
    return `${head}${'x'.repeat(n - head.length - 2)}"}`;
  };
  const edge = join(files, 'edge.json');
  writeFileSync(edge, file(MAX_FILE));
  await openFile(b, edge);
  assert.match(await checked(b, 'too-large'), /^This definition is more than every host accepts, so the playground does not check or run it\. Without the data of its assets the definition is \d+ bytes/);
  const over = join(files, 'over.json');
  writeFileSync(over, file(MAX_FILE + 1));
  await openFile(b, over);
  assert.match(await checked(b, 'too-large'), /^The file over\.json is 10,487,809 bytes, and the playground reads files up to 10,487,808 bytes, a definition of up to 7,864,320 characters written with indentation and the data of its pictures, so it was not read\./);

  // The definition: as large as every host accepts, without the data of its pictures, is checked; one byte more is not.
  const base = JSON.parse(mine({})) as Record<string, unknown> & { meta: Record<string, unknown> };
  base['extensions'] = { pad: '' };
  const compact = JSON.stringify(base).length;
  const sizedDefinition = (n: number): string => JSON.stringify({ ...base, extensions: { pad: 'y'.repeat(n - compact) } });
  await paste(b, sizedDefinition(2_621_440));
  assert.notEqual(await checked(b, /passes|warnings|fails|too-large/), '');
  assert.notEqual(await b.value('window.__pg.check()'), 'too-large', 'a definition at the size every host accepts is checked');
  await paste(b, sizedDefinition(2_621_441));
  assert.match(await checked(b, 'too-large'), /Without the data of its assets the definition is 2621441 bytes, 1 more than the 2621440 every host accepts\./);

  // The number of assets: 64 entries are checked, 65 are not.
  const entries = (n: number): Record<string, unknown> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, { type: 'image/jpeg', digest: HERO.digest }]));
  await paste(b, mine(entries(64)));
  await checked(b, /passes|warnings/);
  await paste(b, mine(entries(65)));
  assert.match(await checked(b, 'too-large'), /The definition has 65 assets, 1 more than the 64 every host accepts\./);

  // One picture: 1,048,576 characters of data are kept; the next length base64 has, 1,048,580, is not.
  await paste(b, mine({ one: rawEntry(sized(786_432, 1)) }));
  await checked(b, /passes|warnings/);
  assert.equal(await b.value(CARRIES), 'Carries 1 picture, 786 KB');
  await paste(b, mine({ one: rawEntry(sized(786_433, 1)) }));
  assert.match(await checked(b, 'fails'), /^Does not pass the check: 1 error[ .]/);
  assert.match(String(((await b.value('window.__pg.findings()')) as { text: string }[])[0]?.text), /asset\.dataBeyondFloor.*the data of one is 1048580 characters, 4 more than the 1048576 every host accepts/);
  assert.equal(await b.value(PASTED), 'The picture in the pasted text was taken out of the text and could not be used: see the findings.');
  await editorHoldsNoData(b);

  // All of them together: 2,621,440 characters are kept; more are not, and none of them is.
  const three = { a: rawEntry(sized(786_432, 2)), b: rawEntry(sized(786_432, 3)), c: rawEntry(sized(393_216, 4)) };
  await paste(b, mine(three));
  await checked(b, /passes|warnings/);
  assert.equal(await b.value(CARRIES), 'Carries 3 pictures, 2.0 MB');
  // Other pictures than those held already, so that none of them is kept from before.
  await paste(b, mine({ a: rawEntry(sized(786_432, 6)), b: rawEntry(sized(786_432, 7)), c: rawEntry(sized(393_216, 8)), d: rawEntry(sized(48, 5)) }));
  assert.match(await checked(b, 'fails'), /^Does not pass the check: 4 errors[ .]/);
  const codes = ((await b.value('window.__pg.findings()')) as { code: string; severity: string }[]).filter((f) => f.severity === 'error').map((f) => f.code);
  assert.deepEqual(codes, ['asset.totalBeyondFloor', 'asset.totalBeyondFloor', 'asset.totalBeyondFloor', 'asset.totalBeyondFloor']);
  await editorHoldsNoData(b);
  assert.deepEqual(elsewhere(b.requests, (server as Served).origin), []);
});

test('the sample on its own, as a page embeds it, shows its photo too', { skip: SKIP }, async () => {
  const b = browser as Browser;
  b.requests.length = 0;
  b.reports.length = 0;
  await b.open(`${server?.origin}/alone/`);
  const found = `(() => { const el = document.querySelector('oad-playground'); const f = el.shadowRoot && el.shadowRoot.querySelector('iframe'); const h = f && f.contentDocument && f.contentDocument.querySelector('.oad-host'); const img = h && h.shadowRoot && h.shadowRoot.querySelector('img'); return img && img.complete && img.naturalWidth > 0 ? [img.naturalWidth, img.naturalHeight] : null; })()`;
  await b.waitFor('the photo', `${found} !== null`, 30_000);
  assert.deepEqual(await b.value(found), [1280, 720]);
  assert.deepEqual(elsewhere(b.requests, (server as Served).origin), []);
  assert.deepEqual(b.reports.filter((r) => /Content Security Policy|Refused/i.test(r)), []);
});
