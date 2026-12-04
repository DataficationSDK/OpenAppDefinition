/**
 * The working view's other controls, in a real browser: the file's other
 * faces (As text, For an agent), Copy the document, the separator between
 * the app and the file moved with the keyboard, and `?developer=1`, which
 * gives App info its developer part.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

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

const ui = (q: string): string => `window.__pg.ui().querySelector(${JSON.stringify(q)})`;

async function ready(b: Browser): Promise<void> {
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready'", 30_000);
}

test('the file’s other faces: the screen as text follows the app, and the tools an agent is offered', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=expense-agent&file=1`);
  await ready(b);
  await b.press('As text', ui('#oadpg-tab-text'));
  await b.waitFor('the screen as text', `${ui('.oadpg-screen')}.textContent.length > 40`);
  assert.equal(await b.value(`${ui('#oadpg-panel-document')}.hidden`), true);
  await b.press('For an agent', ui('#oadpg-tab-agent'));
  await b.waitFor('the tools', `window.__pg.ui().querySelectorAll('.oadpg-tool').length > 0`);
  assert.ok(Number(await b.value("window.__pg.ui().querySelectorAll('.oadpg-tool').length")) >= 2);
  await b.press('Document', ui('#oadpg-tab-document'));
  assert.equal(await b.value(`${ui('#oadpg-panel-document')}.hidden`), false);
});

test('Copy the document says it copied, and the separator moves with the arrow keys', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=goal&file=1`);
  await ready(b);
  await b.press('Copy the document', "window.__pg.uiButton('Copy the document')");
  await b.waitFor('the words after Copy', `/^(Copied|Select the text and copy it with your keyboard)$/.test(${ui('.oadpg-said')}.textContent)`);
  const width = (): Promise<number> => b.value(`Math.round(${ui('.oadpg-doc')}.getBoundingClientRect().width)`) as Promise<number>;
  const before = await width();
  await b.value(`${ui('.oadpg-split')}.focus(); true`);
  assert.equal(await b.value(`${ui('.oadpg-split')}.getAttribute('aria-label')`), 'Width of the file');
  await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await b.waitFor('a wider file', `Math.round(${ui('.oadpg-doc')}.getBoundingClientRect().width) > ${before}`);
});

test('?developer=1 gives App info its developer part, as before', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await b.open(`${server?.base}playground.html?example=trip-savings&developer=1`);
  await ready(b);
  await b.press('App info', "window.__pg.appRoot().querySelector('button[data-action=\"app-info\"]')");
  await b.waitFor('App info', "!!window.__pg.appRoot().querySelector('dialog [role=tab]')", 10_000);
  const tabs = (await b.value("[...window.__pg.appRoot().querySelectorAll('dialog [role=tab]')].map((t) => t.textContent.trim())")) as string[];
  const developer = tabs.find((t) => /develop/i.test(t));
  assert.ok(developer !== undefined, `App info has a part for developers: ${tabs.join(', ')}`);
  await b.press(developer, `[...window.__pg.appRoot().querySelectorAll('dialog [role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(developer)})`);
  await b.waitFor('the developer part', "/Audit records/.test(window.__pg.appRoot().textContent)", 15_000);
});
