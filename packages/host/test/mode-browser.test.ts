/**
 * The colour mode in a real browser: two pages of one person open at once
 * on the host's page, one with a dark colour scheme and one with a light
 * one, are each drawn whole in their own mode, although the host serves
 * both from the one session it keeps for that person on that device.
 * Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { approveInTerminal, runApp } from '../src/index.ts';
import { counterDefinition, tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP } from './chrome.ts';

/** The mode each part of the page is drawn in: the host's root and App info button, the app's frame and its drawing. */
const PARTS = `(() => {
  const all = [];
  const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } };
  walk(document);
  const at = (sel) => all.find((b) => b.matches(sel));
  const scheme = (sel) => { const b = at(sel); return b ? getComputedStyle(b).colorScheme : null; };
  return { root: at('.oad-root')?.getAttribute('data-mode') ?? null, frame: at('.oad-shell')?.getAttribute('data-mode') ?? null, drawing: at('.oad-surface')?.getAttribute('data-mode') ?? null, info: scheme('.oad-shell-info') };
})()`;

test('in Chrome two pages of one person open at once, one dark and one light, in either order, are each drawn whole in their own mode', { skip: SKIP, timeout: 100_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const data = join(dir, 'data');
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const running = await runApp({ definition: path, data, log: () => {} });
  t.after(() => running.close());
  await running.ready;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  const first = browser.session;

  /** Opens the app in the page `session` of this browser, with a colour scheme of its own. */
  const open = async (session: string, dark: boolean): Promise<void> => {
    browser.session = session;
    await browser.send('Page.enable');
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    await browser.send('Page.navigate', { url: running.url });
    await browser.waitText('the app', (s) => s.includes('Count 0'));
  };
  const parts = async (session: string): Promise<unknown> => {
    browser.session = session;
    return browser.value(PARTS);
  };
  const whole = (mode: 'light' | 'dark') => ({ root: mode, frame: mode, drawing: mode, info: mode });

  for (const darkFirst of [true, false]) {
    const { targetId } = (await browser.send('Target.createTarget', { url: 'about:blank' }, false)) as { targetId: string };
    const { sessionId: second } = (await browser.send('Target.attachToTarget', { targetId, flatten: true }, false)) as { sessionId: string };
    await open(first, darkFirst);
    assert.deepEqual(await parts(first), whole(darkFirst ? 'dark' : 'light'), 'the first page, alone');
    await open(second, !darkFirst);
    assert.deepEqual(await parts(second), whole(darkFirst ? 'light' : 'dark'), 'the second page, with the first open');
    assert.deepEqual(await parts(first), whole(darkFirst ? 'dark' : 'light'), 'the first page, with the second open');
    await browser.send('Target.closeTarget', { targetId }, false);
  }
});
