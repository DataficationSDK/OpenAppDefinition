/**
 * Every sample's document in the playground is its file as the repository
 * has it, byte for byte: the build carries the file's own text, and the
 * editor shows it, with only the data of a picture the file carries taken
 * out (it is kept beside the editor). Undo to the sample and Start again
 * return to that text. In a real browser.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { repo } from './helpers.ts';
import { withoutDataText } from '../playground/pictures.ts';
import { SAMPLE_ORDER } from '../playground/samples.ts';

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

const file = (name: string): string => readFileSync(join(repo, 'examples', name, `${name}.oad.json`), 'utf8');

test('the build carries each sample’s file as it is written', { skip: SKIP }, () => {
  for (const name of SAMPLE_ORDER) {
    const bundle = JSON.parse(readFileSync(join(dir, 'examples', `${name}.json`), 'utf8')) as { text: string };
    assert.equal(bundle.text, file(name), name);
  }
});

test('the editor holds each sample’s file byte for byte, the data of its pictures alone taken out', { skip: SKIP, timeout: 100_000 }, async () => {
  const b = browser as Browser;
  let pictures = 0;
  for (const name of SAMPLE_ORDER) {
    const text = file(name);
    const shown = withoutDataText(text, JSON.parse(text)) as string;
    if (shown !== text) pictures++;
    await b.open(`${server?.base}playground.html?example=${name}&file=1`);
    await b.waitFor(`${name} in the editor`, `window.__pg.ui().querySelector('.oadpg-current-file').textContent === '${name}.oad.json' && window.__pg.editor().value.length > 0`, 30_000);
    assert.equal(await b.value('window.__pg.editor().value'), shown, name);
  }
  assert.equal(pictures, 1, 'one sample carries a picture: Table for two');
});

test('Undo to the sample and Start again return to the file’s own text', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=goal&file=1`);
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 30_000);
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.setSelectionRange(0, 0); document.execCommand('insertText', false, ' '); return true; })()`);
  await b.waitFor('the edit', `window.__pg.editor().value !== ${JSON.stringify(file('goal'))}`);
  await b.press('Undo to the sample', "window.__pg.uiButton('Undo to the sample')");
  await b.waitFor('the file again', `window.__pg.editor().value === ${JSON.stringify(file('goal'))}`, 15_000);
  await b.press('Start again', "window.__pg.uiButton('Start again')");
  await b.waitFor('the app again', "window.__pg.state() === 'ready'", 30_000);
  assert.equal(await b.value('window.__pg.editor().value'), file('goal'));
});
