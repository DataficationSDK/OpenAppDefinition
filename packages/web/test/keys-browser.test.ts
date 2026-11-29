/**
 * Quick acts of a person in the playground, in a real browser, while a rule ticks every fifth of a second:
 * twenty presses of a key fifteen milliseconds apart and two keys in turn
 * are each handled, in the order they were made; of ten quick presses of a
 * button, each one the button took is handled (a button takes no press
 * while its last one has no answer); and a key held down for five seconds
 * leaves the app at rest within a second of its release, with the release
 * as its last event. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { bursts, keyCount, keyToPicture, line, median } from './key-burst.ts';
import type { BurstDriver } from './key-burst.ts';

const FOLDER = '/try/';
const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  const html = readFileSync(join(dir, 'playground.html'), 'utf8').replace(/<meta http-equiv[^>]*>/, '').replaceAll('href="playground', `href="${FOLDER}playground`).replace('src="playground.js"', `src="${FOLDER}playground.js"`);
  server = await serve(dir, FOLDER, { '/site/': { body: html, csp: POLICY } });
  browser = await Browser.start(CHROME as string, 1280, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('in the playground, quick key presses and two keys in turn are each handled in order, every quick press a button took is handled, and a held key comes to rest at its release', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const b = browser!;
  await b.open(`${server?.origin}/site/?example=own`);
  await b.waitFor('the invitation', "window.__pg.state() === 'invite' || window.__pg.state() === 'ready'", 30_000);
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.select(); return true; })()`);
  await b.type(JSON.stringify(keyCount(), null, 2));
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 20_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready' && window.__pg.appText().includes('Count: 0.')", 20_000);
  const d: BurstDriver = {
    send: (method, params) => b.send(method, params),
    value: async <T>(expression: string) => (await b.value(`(() => { const W = window.__pg.frames()[0].contentWindow; return ${expression}; })()`)) as T,
    buttonAt: async (label) => (await b.value(`window.__pg.center(window.__pg.appButton(${JSON.stringify(label)}))`)) as { x: number; y: number },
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
