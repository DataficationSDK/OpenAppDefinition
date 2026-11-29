/**
 * A small game in the playground, in a real browser: a clock that ticks
 * every 50 ms keeps that pace (about twenty ticks a second, as the
 * definition asks), while the arrow keys move a block one step for every
 * press, in the order pressed: four presses 30 ms apart, four at the same
 * moment, left and right in turn, and two after a press of the canvas's
 * own button with the pointer, with no press on the board between. Runs
 * only when OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { line, mover, moves } from './key-burst.ts';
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

test('in the playground, a rule every 50 ms keeps its pace and every quick key press moves the block one step, in order', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const b = browser!;
  await b.open(`${server?.origin}/site/?example=own`);
  await b.waitFor('the invitation', "window.__pg.state() === 'invite' || window.__pg.state() === 'ready'", 30_000);
  await b.value(`(() => { const t = window.__pg.editor(); t.focus(); t.select(); return true; })()`);
  await b.type(JSON.stringify(mover(), null, 2));
  await b.waitFor('the app', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 20_000);
  await b.approve();
  await b.waitFor('the app', "window.__pg.state() === 'ready' && window.__pg.appText().includes('X: 20.')", 20_000);
  const d: BurstDriver = {
    send: (method, params) => b.send(method, params),
    value: async <T>(expression: string) => (await b.value(`(() => { const W = window.__pg.frames()[0].contentWindow; return ${expression}; })()`)) as T,
    buttonAt: async (label) => (await b.value(`window.__pg.center(window.__pg.appButton(${JSON.stringify(label)}))`)) as { x: number; y: number },
  };
  await until('the clock to tick', async () => ((await line(d, 'Ticks')) !== 'Ticks: 0.' ? true : null), 10_000);

  const r = await moves(d);
  t.diagnostic(`ticks a second ${r.ticksPerSecond.toFixed(1)}; four presses 30 ms apart: ${r.apart}; four at once: ${r.atOnce}; left and right in turn: ${r.turns}; two after a press of the button: ${r.afterButton}; ${r.trail}`);

  // Twenty a second is what the rule asks for, and a busy machine may fall a little short of it. A clock that loses
  // the lateness of each firing gives about seventeen in this page, and a floor of 100 ms on `every` gives ten.
  assert.ok(r.ticksPerSecond >= 18.5 && r.ticksPerSecond <= 21, `the clock ticked ${r.ticksPerSecond.toFixed(1)} times a second`);
  assert.equal(r.apart, 'X: 24.');
  assert.equal(r.atOnce, 'X: 28.');
  assert.equal(r.turns, 'X: 28.');
  // A press of the canvas's own button with the pointer gives the keyboard back to the surface: the keys after it reach the app.
  assert.equal(r.afterButton, 'X: 22.');
  assert.equal(r.trail, 'Trail: RRRRRRRRLRLRLRLRCRR.');
});
