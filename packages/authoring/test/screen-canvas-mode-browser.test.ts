/**
 * The canvas in the chat's frame, in a real browser: in a dark chat a scene
 * draws its tokens and its ground in the dark values, follows the chat's
 * change of theme while it is open, a scene with `mode` light stays light,
 * each palette shows its scene's colors, and a stroke added to a heavy board
 * after a change of theme is drawn on a ground of the new mode. Runs only
 * when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenPage } from '../src/screen-page.ts';
import { FAKE_ADDRESS, framedDocument, withChrome } from './screen-browser-host.ts';
import { DARK, compared, expectedNow, modeDefinition, readCanvases } from '../../web/test/canvas-mode-fixture.ts';
import type { Read } from '../../web/test/canvas-mode-fixture.ts';

const CHROME = process.env['OAD_CHROME'];

test('in the chat’s frame a canvas draws in the dark values in a dark chat, follows the chat’s change of theme, keeps a scene with mode light light, and shows each palette in its scene’s colors', { skip: CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the frame in a real browser' : false, timeout: 120_000 }, async () => {
  const html = framedDocument((await screenPage()).html);
  await withChrome(CHROME!, async (browser) => {
    const host = await browser.open(html, { result: { content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: { oadScreen: 1, app: 'modes', definition: modeDefinition(), version: '1', address: FAKE_ADDRESS } } });
    await host.waitText('Canvas modes', 20_000);
    const read = async (): Promise<Record<string, Read>> => host.inFrame<Record<string, Read>>(readCanvases('document'));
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
    const theme = (mode: 'light' | 'dark') => host.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: mode } });
    assert.deepEqual(await settled('dark'), expectedNow('dark'), 'in a dark chat');
    assert.equal((await read())['Follows the page']!.lightGround, 0);
    await theme('light');
    assert.deepEqual(await settled('light'), expectedNow('light'), 'after the chat turned light');
    await theme('dark');
    assert.deepEqual(await settled('dark'), expectedNow('dark'), 'after the chat turned dark again');
    // A stroke added to the heavy board after the changes of theme is drawn on a ground of the dark mode, in the dark ink.
    await host.press('Add a stroke');
    assert.deepEqual(await settled('dark', true), expectedNow('dark', true), 'after a stroke was added');
    const board = (await read())['Board']!;
    assert.equal(board.lightGround, 0, 'no pixel of the board keeps the light ground');
    assert.equal(board.at['added'], DARK.text);
    assert.deepEqual(host.errors(), []);
    await host.teardown();
  });
});
