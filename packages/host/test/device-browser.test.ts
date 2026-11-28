/**
 * The position and the clipboard of the person's device in a real browser:
 * the host's page in Chrome, with the permissions granted (or refused) and
 * a position set through the browser's own debugging interface. Runs only
 * when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { coarsen } from '@openappdefinition/providers';
import { COPY_STEP_WORDS } from '@openappdefinition/web';
import { DEVICE_WORDS, approveInTerminal, runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { COPIED, deviceApp } from './device-app.ts';
import { Browser, CHROME, OPEN_DIALOGS, SKIP, until } from './chrome.ts';

const HERE = { latitude: 51.50135, longitude: -0.14189, accuracy: 12 };

test('in Chrome the app shows where the device is, coarse for approximate, copies to and pastes from the browser clipboard, and is told of a refusal', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, deviceApp());
  const data = join(dir, 'data');
  // Approved beforehand, so the page opens straight to the app.
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const lines: string[] = [];
  const running = await runApp({ definition: path, data, log: (l) => lines.push(l), agent: true });
  t.after(() => running.close());
  const origin = new URL(running.url).origin;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Browser.grantPermissions', { origin, permissions: ['geolocation', 'clipboardReadWrite', 'clipboardSanitizedWrite'] }, false);
  await browser.send('Emulation.setGeolocationOverride', HERE);
  await browser.send('Page.enable');
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app', (s) => s.includes('Where am I'));
  await until('the page to say what it can do', () => (lines.some((l) => l.includes('can tell where the device is, copy, paste')) ? true : null));

  // Approximate: the provider made it coarse.
  const coarse = coarsen(HERE);
  await browser.press('Where am I');
  await browser.waitText('the coarse position', (s) => s.includes(`here ${coarse.latitude} ${coarse.longitude} ${coarse.accuracy}`));
  // Precise: as the browser measured it.
  await browser.press('Exactly where');
  await browser.waitText('the precise position', (s) => s.includes(`here ${HERE.latitude} ${HERE.longitude} ${HERE.accuracy}`));

  // The app's Copy puts the text on the browser's clipboard, and Paste reads it back.
  await browser.value('navigator.clipboard.writeText("before")', true);
  await browser.press('Copy');
  await browser.waitText('the copy', (s) => s.includes('copied yes'));
  assert.equal(await browser.value('navigator.clipboard.readText()', true), COPIED);
  await browser.value('navigator.clipboard.writeText("Put there by the person")', true);
  await browser.press('Paste');
  await browser.waitText('the paste', (s) => s.includes('pasted Put there by the person'));

  // With another tab in front the page has no focus, and Chrome refuses to copy ("Document is not focused"): an agent's
  // copy then shows the host's dialog in the page, and its Copy press, once the page is in front again, copies.
  await browser.openTabInFront();
  assert.equal(await browser.value('document.hasFocus()'), false);
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
  t.after(() => client.close());
  const copying = client.callTool({ name: 'copy', arguments: {} });
  await browser.waitText('the dialog', (s) => s.includes(COPY_STEP_WORDS.heading('“Whereabouts”')) && s.includes(COPIED));
  await browser.send('Page.bringToFront');
  await new Promise((r) => setTimeout(r, 800));
  await browser.press('Copy');
  assert.notEqual((await copying).isError, true);
  assert.equal(await browser.value(OPEN_DIALOGS), 0);
  assert.equal(await browser.value('navigator.clipboard.readText()', true), COPIED, 'copied from the press in the dialog');

  // With the permission refused in the browser, the app is told.
  await browser.send('Browser.setPermission', { origin, permission: { name: 'geolocation' }, setting: 'denied' }, false);
  await browser.press('Where am I');
  await browser.waitText('the refusal', (s) => s.includes('problem capability.unavailable') && s.includes(DEVICE_WORDS.positionRefused));
  await browser.send('Browser.setPermission', { origin, permission: { name: 'clipboard-read' }, setting: 'denied' }, false);
  await browser.press('Paste');
  await browser.waitText('the paste refused', (s) => s.includes('problem capability.unavailable') && s.includes(DEVICE_WORDS.pasteRefused));
  assert.equal(await browser.value(OPEN_DIALOGS), 0, 'a browser that refuses outright shows no dialog');
});
