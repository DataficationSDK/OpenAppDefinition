/**
 * Download this app, pressed in Chrome on the page of `oad run`: the file
 * is saved in the browser's own download folder, inside the run's temporary
 * folder, under the name the host gave it, from the first tab and again
 * from a tab opened later. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { approveInTerminal, runApp } from '../src/index.ts';
import { counterDefinition, tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, OPEN_DIALOGS, SKIP, until } from './chrome.ts';
import { savedFile } from './start-chrome.ts';

const NAME = 'com.example.hostcounter.oad.json';

/** Presses, as a person does, the element the selector finds anywhere in the page, shadow roots included. */
async function pressAt(browser: Browser, what: string, selector: string): Promise<void> {
  const at = await until(what, async () => (await browser.value(`(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const e = all.find((x) => x.matches(${JSON.stringify(selector)}) && x.getClientRects().length > 0); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)) as { x: number; y: number } | null);
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

/** Opens App info, as a person does, and presses Download this app in it. */
async function download(browser: Browser): Promise<void> {
  await until('App info to offer the download', async () => {
    if ((await browser.value(OPEN_DIALOGS)) === 0) await pressAt(browser, 'App info', 'button[data-action="app-info"]');
    return (await browser.text()).includes('Download this app') ? true : null;
  });
  await pressAt(browser, 'Download this app', 'dialog[open] button[data-action="download"]');
}

test('in Chrome, Download this app saves the file in the run\'s own download folder, from the first tab and from a tab opened later', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const dir = tempDir(t);
  const definition = counterDefinition();
  const path = writeApp(dir, definition);
  const data = join(dir, 'data');
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const running = await runApp({ definition: path, data, log: () => {} });
  t.after(() => running.close());
  await running.ready;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());

  await browser.send('Page.enable');
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app', (s) => s.includes('Count 0'));
  await download(browser);
  assert.deepEqual(JSON.parse(String(await savedFile(browser.downloads, NAME))), definition);
  rmSync(join(browser.downloads, NAME));

  const { targetId } = (await browser.send('Target.createTarget', { url: 'about:blank' }, false)) as { targetId: string };
  browser.session = ((await browser.send('Target.attachToTarget', { targetId, flatten: true }, false)) as { sessionId: string }).sessionId;
  await browser.send('Page.enable');
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app in the later tab', (s) => s.includes('Count 0'));
  await download(browser);
  assert.deepEqual(JSON.parse(String(await savedFile(browser.downloads, NAME))), definition);
  assert.deepEqual(readdirSync(browser.downloads), [NAME]);
});
