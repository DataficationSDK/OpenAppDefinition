/**
 * The number of views side by side in a real browser: two pages of one
 * person open at once, one at a phone's width and one at a desktop's, each
 * show what fits their own width, although the host serves both from the one
 * session it keeps for that person on that device.
 * Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { approveInTerminal, runApp } from '../src/index.ts';
import { counterDefinition, tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP, until } from './chrome.ts';

/** The counter with a second view that a button opens on top of the first. */
function withDetail(): Record<string, unknown> {
  const def = counterDefinition();
  const visual = (def['surfaces'] as { visual: { views: Record<string, { body: { children: unknown[] } }> } }).visual;
  visual.views['home']!.body.children.push({ control: 'core:button', id: 'open', props: { label: 'Open the detail' }, on: { press: { navigate: 'detail' } } });
  visual.views['detail'] = { title: 'Detail', body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: 'The detail' } }] } } as never;
  return def;
}

/** How many views the page's drawing shows side by side, as it marks them. */
const SHOWN = `(() => { const walk = (n) => { for (const c of n.querySelectorAll('*')) { if (c.classList.contains('oad-surface') && c.hasAttribute('data-shown')) return c.getAttribute('data-shown'); if (c.shadowRoot) { const f = walk(c.shadowRoot); if (f) return f; } } return null; }; return walk(document); })()`;

test('in Chrome a narrow page and a wide page of one person each show the views that fit their own width', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, withDetail());
  const data = join(dir, 'data');
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const running = await runApp({ definition: path, data, log: () => {} });
  t.after(() => running.close());
  await running.ready;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());

  const open = async (session: string, width: number, height: number): Promise<void> => {
    browser.session = session;
    await browser.send('Page.enable');
    await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await browser.send('Page.navigate', { url: running.url });
    await browser.waitText('the app', (s) => s.includes('Count 0'));
  };
  const shownIn = async (session: string, want: string): Promise<string> => {
    browser.session = session;
    return until(`${want} view(s) side by side`, async () => ((await browser.value(SHOWN)) === want ? want : null));
  };

  const narrow = browser.session;
  await open(narrow, 390, 844);
  const { targetId } = (await browser.send('Target.createTarget', { url: 'about:blank' }, false)) as { targetId: string };
  const { sessionId: wide } = (await browser.send('Target.attachToTarget', { targetId, flatten: true }, false)) as { sessionId: string };
  await open(wide, 1280, 900);
  await browser.press('Open the detail');
  await browser.waitText('the detail beside the counter', (s) => s.includes('The detail') && s.includes('Count 0'));
  assert.equal(await shownIn(wide, '2'), '2', 'the wide page shows the detail beside the view it was opened from');
  browser.session = narrow;
  await browser.waitText('the detail on the narrow page', (s) => s.includes('The detail'));
  assert.equal(await shownIn(narrow, '1'), '1', 'the narrow page shows the detail alone');
  // A while later, neither page has changed what the other shows.
  await new Promise((r) => setTimeout(r, 1500));
  browser.session = wide;
  assert.equal(await browser.value(SHOWN), '2');
  browser.session = narrow;
  assert.equal(await browser.value(SHOWN), '1');
});
