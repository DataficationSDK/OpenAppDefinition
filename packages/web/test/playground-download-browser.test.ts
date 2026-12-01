/**
 * The playground's Save, pressed in a real browser: the file is saved in
 * the browser's own download folder, inside the test's temporary folder,
 * under the name the playground gave it, from the first tab and again from
 * a tab opened later. The file is the sample's own, byte for byte.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { savedFile } from '../../host/test/start-chrome.ts';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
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
  await b.open(`${server?.origin}/site/?example=table-for-two`);
  await b.waitFor('the sample', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.press('Save', "window.__pg.uiButton('Save the document as a file')");
}

test('Save puts the file in the browser\'s own download folder, from the first tab and from a tab opened later', { skip: SKIP, timeout: 120_000 }, async () => {
  const b = browser as Browser;
  await save(b);
  assert.equal(String(await savedFile(b.downloads, NAME)), SAMPLE_TEXT);
  rmSync(join(b.downloads, NAME));

  const { targetId } = (await b.send('Target.createTarget', { url: 'about:blank' }, null)) as { targetId: string };
  b.session = ((await b.send('Target.attachToTarget', { targetId, flatten: true }, null)) as { sessionId: string }).sessionId;
  await b.size(1440, 900);
  await save(b);
  assert.equal(String(await savedFile(b.downloads, NAME)), SAMPLE_TEXT);
  assert.deepEqual(readdirSync(b.downloads), [NAME]);
});
