/**
 * The canvas in the playground, in a real browser: on a dark page a scene
 * draws its tokens and its ground in the dark values, follows the
 * playground's own switch of the app's colors while it is open, a scene
 * with `mode` light stays light, each palette shows its scene's colors, and
 * a stroke added to a heavy board after a change of mode is drawn on a
 * ground of the new mode. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { DARK, compared, expectedNow, modeDefinition, readCanvases } from './canvas-mode-fixture.ts';
import type { Read } from './canvas-mode-fixture.ts';

let dir = '';
let server: Served | undefined;

before(() => {
  if (SKIP !== false) return;
  dir = buildInto();
});

after(async () => {
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('in the playground a canvas draws in the dark values on a dark page, follows the switch of the app’s colors, keeps a scene with mode light light, and shows each palette in its scene’s colors', { skip: SKIP, timeout: 120_000 }, async () => {
  server = await serve(dir, '/');
  const b = await Browser.start(CHROME as string, 1280, 1000);
  try {
    await b.colorScheme('dark');
    await b.open(`${server.origin}/playground.html?example=component-gallery`);
    await b.waitFor('the gallery', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
    await b.approve();
    await b.value(`(() => { const t = window.__pg.editor(); t.value = ${JSON.stringify(JSON.stringify(modeDefinition(), null, 2))}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await b.waitFor('the app', "window.__pg.state() === 'ready' && window.__pg.appText().includes('Canvas modes')", 30_000);
    const read = async (): Promise<Record<string, Read>> => (await b.value(readCanvases('document'))) as Record<string, Read>;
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
    await b.press('the Light switch', "window.__pg.uiButton('Light')");
    assert.deepEqual(await settled('light'), expectedNow('light'), 'after the switch chose light');
    await b.press('the Dark switch', "window.__pg.uiButton('Dark')");
    assert.deepEqual(await settled('dark'), expectedNow('dark'), 'after the switch chose dark again');
    // A stroke added to the heavy board after the changes of mode is drawn on a ground of the dark mode, in the dark ink.
    await b.press('the button that adds a stroke', "window.__pg.appButton('Add a stroke')");
    assert.deepEqual(await settled('dark', true), expectedNow('dark', true), 'after a stroke was added');
    const board = (await read())['Board']!;
    assert.equal(board.lightGround, 0, 'no pixel of the board keeps the light ground');
    assert.equal(board.at['added'], DARK.text);
  } finally {
    await b.stop();
  }
});
