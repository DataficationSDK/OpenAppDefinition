/**
 * In Chrome, with real presses, on the page of `oad run`: App info says how
 * many apps the file holds before Download is pressed; the file saved is the
 * carried form, and loaded alone from an empty folder it runs with its
 * carried part's picture drawn. The permission sheet says that a part that
 * asks came with the app's file. Runs only when OAD_CHROME holds the path of
 * a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestSync } from '@openappdefinition/core';
import { runApp } from '../src/index.ts';
import { tempDir } from './helpers.ts';
import { Browser, CHROME, OPEN_DIALOGS, SKIP, until } from './chrome.ts';
import { savedFile } from './start-chrome.ts';
import { cardAskingMore, carriedTrip, tripApps, writeSeparate } from './carried-fixture.ts';

const NAME = 'com.example.trip.oad.json';

/** Presses, as a person does, the element the selector finds anywhere in the page, shadow roots included. */
async function pressAt(browser: Browser, what: string, selector: string): Promise<void> {
  const at = await until(what, async () => (await browser.value(`(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const e = all.find((x) => x.matches(${JSON.stringify(selector)}) && x.getClientRects().length > 0); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)) as { x: number; y: number } | null);
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

/** The text of the first element the selector finds, shadow roots included. */
function textAt(browser: Browser, selector: string): Promise<unknown> {
  return browser.value(`(() => { const walk = (n) => { for (const c of n.querySelectorAll('*')) { if (c.matches(${JSON.stringify(selector)})) return c; if (c.shadowRoot) { const f = walk(c.shadowRoot); if (f) return f; } } return null; }; const e = walk(document); return e ? e.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
}

/** The natural size of the picture with this alternative, once it is drawn. */
function drawn(browser: Browser, alt: string): Promise<unknown> {
  return browser.value(`(() => { const walk = (n) => { for (const c of n.querySelectorAll('*')) { if (c.tagName === 'IMG' && c.alt === ${JSON.stringify(alt)}) return c; if (c.shadowRoot) { const f = walk(c.shadowRoot); if (f) return f; } } return null; }; const i = walk(document); return i && i.complete && i.naturalWidth > 0 ? [i.naturalWidth, i.naturalHeight] : null; })()`);
}

test('in Chrome, App info says before the press that the file holds the 2 apps the trip includes and its design system, Download saves the carried form, and it runs alone with the carried part\'s picture', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const apps = tripApps();
  const path = writeSeparate(tempDir(t), apps);
  const running = await runApp({ definition: path, data: join(tempDir(t), 'data'), sample: false, log: () => {} });
  t.after(() => running.close());
  await running.ready;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the trip', (s) => s.includes('Booked'));
  await until('App info to offer the download', async () => {
    if ((await browser.value(OPEN_DIALOGS)) === 0) await pressAt(browser, 'App info', 'button[data-action="app-info"]');
    return (await browser.text()).includes('Download this app') ? true : null;
  });
  const line = await until('the line under the button', () => textAt(browser, '[data-part="download"] p'));
  assert.equal(line, `Saved as ${NAME}. The file holds the app, the 2 apps it includes and 1 design system, not what anyone entered in it.`);
  await pressAt(browser, 'Download this app', 'dialog[open] button[data-action="download"]');
  const bytes = await savedFile(browser.downloads, NAME);
  const file = JSON.parse(String(bytes)) as Record<string, unknown>;
  assert.deepEqual(file, await carriedTrip(apps));
  assert.equal(digestSync(file), digestSync(apps.trip));

  // The saved file alone in an empty folder runs, and the carried card draws its own picture.
  const lone = join(tempDir(t), NAME);
  writeFileSync(lone, bytes);
  const again = await runApp({ definition: lone, data: join(tempDir(t), 'data'), sample: false, log: () => {} });
  t.after(() => again.close());
  await again.ready;
  await browser.send('Page.navigate', { url: again.url });
  await browser.waitText('the trip from the saved file', (s) => s.includes('Booked'));
  assert.deepEqual(await until('the carried card\'s photo to be drawn', () => drawn(browser, 'Card photo')), [5, 3]);
  assert.deepEqual(await until('the trip\'s own logo to be drawn', () => drawn(browser, 'Trip logo')), [6, 4]);
});

test('in Chrome, the permission sheet says that the part that asks came with the app\'s file', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const apps = tripApps();
  // Asked as the app opens: a request the app cannot open without, since one person is not asked an optional one then.
  const more = cardAskingMore(apps.card) as { capabilities: { notify: { required: boolean } }; grants: { tellOthers: { required: boolean } } };
  more.capabilities.notify.required = true;
  more.grants.tellOthers.required = true;
  apps.card = more as unknown as Record<string, unknown>;
  const path = join(tempDir(t), 'trip.oad.json');
  writeFileSync(path, JSON.stringify(await carriedTrip(apps), null, 2));
  const running = await runApp({ definition: path, data: join(tempDir(t), 'data'), sample: false, log: () => {} });
  t.after(() => running.close());
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  await browser.send('Page.navigate', { url: running.url });
  await until('the permission sheet', async () => ((await browser.value(OPEN_DIALOGS)) === 1 ? true : null));
  await pressAt(browser, 'the details of the request', 'dialog[open] [data-action="details"]').catch(() => undefined);
  const ids = await until('the request\'s identifiers', () => textAt(browser, 'dialog[open] .oad-request-ids'));
  assert.match(String(ids), /asked by the included part card, which comes with this app's file/);
});
