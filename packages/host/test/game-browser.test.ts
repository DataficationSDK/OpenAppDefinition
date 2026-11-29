/**
 * A small game in the browser page of `oad run`, in a real browser: a
 * clock that ticks every 50 ms keeps that pace (about twenty ticks a
 * second, as the definition asks), and every tick's change reaches the
 * page, while the arrow keys move a block one step for every press, in the
 * order pressed: four presses 30 ms apart, four at the same moment, left
 * and right in turn, and two after a press of the canvas's own button with
 * the pointer, with no press on the board between. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { approveInTerminal, runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP, until } from './chrome.ts';
import { OWN_WINDOW, line, mover, moves } from '../../web/test/key-burst.ts';
import type { BurstDriver } from '../../web/test/key-burst.ts';

test('in the browser page of oad run, a rule every 50 ms keeps its pace and every quick key press moves the block one step, in order', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, mover());
  const data = join(dir, 'data');
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const running = await runApp({ definition: path, data, log: () => {} });
  t.after(() => running.close());
  await running.ready;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app', (s) => s.includes('X: 20.'));
  const d: BurstDriver = {
    send: (method, params) => browser.send(method, params),
    value: async <T>(expression: string) => (await browser.value(`(() => { const W = ${OWN_WINDOW}; return ${expression}; })()`)) as T,
    buttonAt: async (label) => (await browser.value(`(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const b = all.find((x) => x.matches('button') && x.textContent.trim() === ${JSON.stringify(label)}); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)) as { x: number; y: number },
  };
  await until('the clock to tick', async () => ((await line(d, 'Ticks')) !== 'Ticks: 0.' ? true : null), 10_000);

  const r = await moves(d);
  t.diagnostic(`ticks a second ${r.ticksPerSecond.toFixed(1)}; four presses 30 ms apart: ${r.apart}; four at once: ${r.atOnce}; left and right in turn: ${r.turns}; two after a press of the button: ${r.afterButton}; ${r.trail}`);

  // Twenty a second is what the rule asks for, and a busy machine may fall a little short of it.
  assert.ok(r.ticksPerSecond >= 18.5 && r.ticksPerSecond <= 21, `the clock ticked ${r.ticksPerSecond.toFixed(1)} times a second`);
  assert.equal(r.apart, 'X: 24.');
  assert.equal(r.atOnce, 'X: 28.');
  assert.equal(r.turns, 'X: 28.');
  // A press of the canvas's own button with the pointer gives the keyboard back to the surface: the keys after it reach the app.
  assert.equal(r.afterButton, 'X: 22.');
  assert.equal(r.trail, 'Trail: RRRRRRRRLRLRLRLRCRR.');
});
