/**
 * Quick acts of a person in the browser page of `oad run`, in a real
 * browser, while a rule ticks every fifth of a second:
 * twenty presses of a key fifteen milliseconds apart and two keys in turn
 * are each handled, in the order they were made; of ten quick presses of a
 * button, each one the button took is handled (a button takes no press
 * while its last one has no answer); and a key held down for five seconds
 * leaves the app at rest within a second of its release, with the release
 * as its last event. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { approveInTerminal, runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP, until } from './chrome.ts';
import { OWN_WINDOW, bursts, keyCount, keyToPicture, line, median } from '../../web/test/key-burst.ts';
import type { BurstDriver } from '../../web/test/key-burst.ts';

test('in the browser page of oad run, quick key presses and two keys in turn are each handled in order, every quick press a button took is handled, and a held key comes to rest at its release', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, keyCount());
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
  await browser.waitText('the app', (s) => s.includes('Count: 0.'));
  const d: BurstDriver = {
    send: (method, params) => browser.send(method, params),
    value: async <T>(expression: string) => (await browser.value(`(() => { const W = ${OWN_WINDOW}; return ${expression}; })()`)) as T,
    buttonAt: async (label) => (await browser.value(`(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const b = all.find((x) => x.matches('button') && x.textContent.trim() === ${JSON.stringify(label)}); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)) as { x: number; y: number },
  };
  await until('the clock to tick', async () => ((await line(d, 'Ticks')) !== 'Ticks: 0.' ? true : null), 10_000);

  const r = await bursts(d);
  t.diagnostic(`20 presses of a key 15 ms apart: ${r.count} (the twentieth shown ${r.countMs} ms after the first press); 10 presses of a button 15 ms apart: ${r.presses} (the button took ${r.taken}); two keys in turn: ${r.keys === r.expected ? 'in order' : r.keys}`);
  t.diagnostic(`a key held for 5 s with ${r.repeats} repeats: ${r.rest}, the release shown ${r.restMs} ms after it`);
  const times = await keyToPicture(d);
  t.diagnostic(`from a key to its picture: median ${median(times).toFixed(1)} ms of ${times.length}, from ${times[0]!.toFixed(1)} to ${times[times.length - 1]!.toFixed(1)} ms`);

  assert.equal(r.count, 'Count: 20.');
  // A button takes no press while its last one has no answer; every press it took is handled.
  assert.ok(r.taken >= 1);
  assert.equal(r.presses, `Presses: ${r.taken}.`);
  assert.equal(r.keys, r.expected);
  assert.match(r.rest, /^Last: up ArrowRight\./);
  assert.ok(r.restMs !== undefined && r.restMs < 1000, `the release was shown ${r.restMs} ms after it`);
});
