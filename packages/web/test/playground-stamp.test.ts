/**
 * The built playground, from a plain static server, in a real browser: a
 * sample that runs code, so that the worker starts and fetches the engine
 * binary. The browser's own list of what it fetched holds host.js once,
 * code-worker.js and quickjs.wasm, each at the address that carries the
 * stamp of its content, and none of them without it.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, elsewhere, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, '/');
  browser = await Browser.start(CHROME as string, 1280, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function stampOf(name: string): string {
  return createHash('sha256').update(readFileSync(join(dir, name))).digest('hex').slice(0, 10);
}

test('the page fetches host.js once, and host.js, code-worker.js and quickjs.wasm only with the stamps of their content', { skip: SKIP }, async () => {
  const b = browser as Browser;
  const s = server as Served;
  b.requests.length = 0;
  await b.open(`${s.origin}/playground.html?example=word-game`);
  await b.waitFor('the app to run', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
  await b.press('Start', "window.__pg.appButton('Start')");
  await b.press('the word field', "window.__pg.appField('Type a word')");
  await b.type('zzz');
  await b.press('Try it', "window.__pg.appButton('Try it')");
  await until('code to run through the worker', async () => Number(await b.value("window.__pg.pg().getAttribute('data-code-runs') || 0")) > 0, 30_000);
  assert.equal(await b.value('window.__pg.state()'), 'ready', 'the app runs');
  assert.match(String(await b.value('window.__pg.appText()')), /Letters [A-Z ]+\..*seconds left/, 'a round of the game is under way');

  const fetched = b.requests.filter((u) => u.startsWith(`${s.origin}/`)).map((u) => new URL(u));
  const of = (name: string): string[] => fetched.filter((u) => u.pathname === `/${name}`).map((u) => u.search);
  assert.deepEqual(of('host.js'), [`?v=${stampOf('host.js')}`], 'host.js was fetched once, at its stamped address');
  for (const name of ['code-worker.js', 'quickjs.wasm']) {
    const asked = of(name);
    assert.ok(asked.length >= 1, `${name} was fetched`);
    for (const search of asked) assert.equal(search, `?v=${stampOf(name)}`, `${name} was fetched at its stamped address`);
  }
  assert.deepEqual(elsewhere(b.requests, s.origin), [], 'nothing was asked of another origin');
});
