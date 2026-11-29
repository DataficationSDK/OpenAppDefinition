/**
 * The canvas on the page of `oad run`, in a real browser: on a dark page a
 * scene draws its tokens and its ground in the dark values, follows a change
 * of the system's mode while it is open, a scene with `mode` light stays
 * light, each palette shows its scene's colors, and a stroke added to a
 * heavy board after a change of mode is drawn on a ground of the new mode.
 * Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { approveInTerminal, runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP } from './chrome.ts';
import { DARK, compared, expectedNow, modeDefinition, readCanvases } from '../../web/test/canvas-mode-fixture.ts';
import type { Read } from '../../web/test/canvas-mode-fixture.ts';

test('on the page of oad run a canvas draws in the dark values on a dark page, follows a change of the system’s mode, keeps a scene with mode light light, and shows each palette in its scene’s colors', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, modeDefinition());
  const data = join(dir, 'data');
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const running = await runApp({ definition: path, data, log: () => {} });
  t.after(() => running.close());
  await running.ready;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  const scheme = (mode: 'light' | 'dark') => browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
  await scheme('dark');
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app', (s) => s.includes('Canvas modes'));
  const read = async (): Promise<Record<string, Read>> => (await browser.value(readCanvases('document'))) as Record<string, Read>;
  /** Waits until every canvas shows what a page of this mode should, or gives what they show at the end. */
  const settled = async (mode: 'light' | 'dark', withAdded = false): Promise<Record<string, unknown>> => {
    let got: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) {
      got = compared(await read(), withAdded);
      if (JSON.stringify(got) === JSON.stringify(expectedNow(mode, withAdded))) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return got;
  };
  assert.deepEqual(await settled('dark'), expectedNow('dark'), 'on a dark page');
  assert.equal((await read())['Follows the page']!.lightGround, 0);
  await scheme('light');
  assert.deepEqual(await settled('light'), expectedNow('light'), 'after the system turned light');
  await scheme('dark');
  assert.deepEqual(await settled('dark'), expectedNow('dark'), 'after the system turned dark again');
  // A stroke added to the heavy board after the changes of mode is drawn on a ground of the dark mode, in the dark ink.
  await browser.press('Add a stroke');
  assert.deepEqual(await settled('dark', true), expectedNow('dark', true), 'after a stroke was added');
  const board = (await read())['Board']!;
  assert.equal(board.lightGround, 0, 'no pixel of the board keeps the light ground');
  assert.equal(board.at['added'], DARK.text);
});
