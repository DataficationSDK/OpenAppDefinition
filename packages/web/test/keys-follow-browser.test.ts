/**
 * The keyboard follows a game from one canvas to the next, in a real Chrome
 * with real key presses and mouse presses, on apps loaded on a runtime in the
 * page and drawn by the shell and the painter. When the canvas that has the
 * keys leaves the drawing and a canvas that takes keys arrives (by `when`,
 * as the body of a part's view, after a card of text between them, or as
 * the body of the view opened next), the arriving canvas has the focus and
 * the next key reaches the app with no press between. Nothing is taken at
 * the first draw, from a page around a frame that has the focus, by a canvas
 * that takes no keys, or after the person focused or pressed something else
 * in between; a focused button that leaves is as before. Runs only when
 * OAD_CHROME holds the path of a Chrome binary.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { pkg } from './helpers.ts';
import { Browser, CHROME, SKIP, serve, until } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';
import { key } from './key-burst.ts';
import type { BurstDriver } from './key-burst.ts';
import { FRAME, PAGE, arenas, follow, pageEntry, slowGo, titleAndStage } from './keys-follow-fixture.ts';

let dir = '';
let served: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = mkdtempSync(join(tmpdir(), 'oad-keys-follow-'));
  writeFileSync(join(dir, 'entry.js'), pageEntry());
  await build({ entryPoints: [join(dir, 'entry.js')], bundle: true, format: 'esm', platform: 'browser', outfile: join(dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
  served = await serve(dir, '/', { '/page/': { body: PAGE }, '/frame/': { body: FRAME } });
  browser = await Browser.start(CHROME as string, 1000, 900);
});

after(async () => {
  await browser?.stop();
  await served?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const value = async <T>(expression: string): Promise<T> => (await browser!.value(expression)) as T;
const driver: BurstDriver = { send: (method, params) => browser!.send(method, params), value, buttonAt: async () => ({ x: 0, y: 0 }) };
const active = (): Promise<string> => value<string>('window.__active()');
const line = (word: string): Promise<string> => value<string>(`window.__line(${JSON.stringify(word)})`);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A fresh page with the app open in it (`page`) or in its frame (`frame`); the page's field and the app have no focus. */
async function open(definitions: Record<string, unknown>[], where: 'page' | 'frame' = 'page'): Promise<void> {
  const b = browser!;
  await b.send('Page.navigate', { url: `${served!.origin}/page/` });
  await until('the page', async () => (await b.value('typeof window.__open === "function" && document.getElementById("frame").contentDocument?.readyState === "complete" && !!document.getElementById("frame").contentDocument.getElementById("app")').catch(() => false)) === true, 20_000);
  const opened = await value<string>(`window.__open(${JSON.stringify(definitions)}, ${JSON.stringify(where)})`);
  assert.equal(opened, 'open');
  await until('the app to be drawn', async () => ((await line('Heard')) !== '' ? true : null), 20_000);
}

/** A press and release of the left button at the middle of what `what` names, as a mouse does. */
async function pressAt(what: string): Promise<void> {
  const at = await until(`${what} to be there`, async () => await value<{ x: number; y: number } | null>(`window.__center(${JSON.stringify(what)})`), 10_000);
  await browser!.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' });
  for (const type of ['mousePressed', 'mouseReleased']) await browser!.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
}

/** A press and release of a key, as a keyboard sends them. */
async function tap(name: string): Promise<void> {
  await key(driver, name, 'down');
  await key(driver, name, 'up');
}

async function waitLine(word: string, includes: string): Promise<string> {
  return until(`"${word}" to show ${includes}`, async () => {
    const l = await line(word);
    return l.includes(includes) ? l : null;
  }, 10_000);
}

/** Waits until the arriving canvas is drawn and the paint that drew it has finished. */
async function settled(): Promise<void> {
  await value('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 30))))');
}

test('two canvases switched by when on a key press: the second has the focus, and the next key reaches the app with no click', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([follow({ next: 'two' })]);
  await pressAt('board:one');
  assert.match(await active(), /^board:.*one$/);
  await tap('ArrowRight');
  await waitLine('Mode', 'two');
  await settled();
  assert.match(await active(), /^board:.*two$/);
  await tap('ArrowLeft');
  await waitLine('Heard', 'two:ArrowLeft:down two:ArrowLeft:up');
});

test("the second canvas is the body of a part's view, placed by the parent, and a timer rule makes the switch a moment after the last key", { skip: SKIP, timeout: 60_000 }, async () => {
  await open(titleAndStage());
  await pressAt('board:title');
  await tap('ArrowRight');
  // The rule leads on four ticks of 50 ms after the press; nothing is pressed meanwhile.
  await waitLine('Mode', 'stage1');
  await settled();
  assert.match(await active(), /^board:.*stage$/);
  await tap('a');
  await waitLine('Stage heard', 'stage:a:down stage:a:up');
});

test('a card of text between two canvases: the keyboard is owed and given to the canvas that arrives after it', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([follow({ next: 'card' })]);
  await pressAt('board:one');
  await tap('ArrowRight');
  await waitLine('Mode', 'card');
  await settled();
  const between = await active();
  assert.ok(!between.startsWith('board:') && !between.startsWith('button:'), `between the screens the focus is at ${between}`);
  assert.equal(await value('window.__invoke("go")'), true);
  await waitLine('Mode', 'two');
  await settled();
  assert.match(await active(), /^board:.*two$/);
  await tap('ArrowLeft');
  await waitLine('Heard', 'two:ArrowLeft:down');
});

test('a card between two canvases: the keyboard is not given when the person focused a button, or pressed the pointer elsewhere, in between', { skip: SKIP, timeout: 60_000 }, async (t) => {
  // Tab from where the canvas was: the focus lands on a control of the page, which settles where the keys go.
  await open([follow({ next: 'card' })]);
  await pressAt('board:one');
  await tap('ArrowRight');
  await waitLine('Mode', 'card');
  await settled();
  await browser!.key('Tab');
  const tabbed = await active();
  t.diagnostic(`after Tab between the screens the focus is at ${tabbed}`);
  assert.ok(tabbed.startsWith('button:'), `Tab put the focus at ${tabbed}`);
  await value('window.__invoke("go")');
  await waitLine('Mode', 'two');
  await settled();
  assert.doesNotMatch(await active(), /^board:/);
  await tap('ArrowLeft');
  await sleep(300);
  assert.ok(!(await line('Heard')).includes('two:'), 'no key reached the second canvas');

  // A press of the mouse on the app's text, which takes no focus.
  await open([follow({ next: 'card' })]);
  await pressAt('board:one');
  await tap('ArrowRight');
  await waitLine('Mode', 'card');
  await settled();
  await pressAt('text');
  await value('window.__invoke("go")');
  await waitLine('Mode', 'two');
  await settled();
  assert.doesNotMatch(await active(), /^board:/);
  await tap('ArrowLeft');
  await sleep(300);
  assert.ok(!(await line('Heard')).includes('two:'), 'no key reached the second canvas');
});

test('a move from a view with a focused canvas: to a view with a canvas that takes keys the canvas has the focus, to a view without one its title', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([arenas()]);
  await pressAt('board:a1');
  await tap('ArrowRight');
  await until('the second arena', async () => ((await value<string[]>('window.__boards()')).some((k) => k.endsWith('a2')) ? true : null), 10_000);
  await settled();
  assert.match(await active(), /^board:.*a2$/);
  await tap('a');
  await waitLine('Heard', 'a2:a:down');

  await open([arenas()]);
  await pressAt('board:a1');
  await tap('ArrowLeft');
  await until('the plain view', async () => ((await value<string[]>('window.__boards()')).length === 0 ? true : null), 10_000);
  await settled();
  assert.equal(await active(), 'heading:Plain');
});

test('nothing is taken at the first draw, and nothing while the document does not have the focus: the field of the page around the frame keeps it', { skip: SKIP, timeout: 90_000 }, async () => {
  for (const where of ['page', 'frame'] as const) {
    await open([follow({ next: 'two' })], where);
    await settled();
    assert.equal(await active(), 'body', `at the first draw in the ${where}`);
  }

  // In the frame, with the focus in the frame, the keyboard follows as in a page of its own.
  await open([follow({ next: 'two' })], 'frame');
  await pressAt('board:one');
  assert.match(await active(), /^board:.*one$/);
  assert.equal(await value('window.__invoke("go")'), true);
  await waitLine('Mode', 'two');
  await settled();
  assert.match(await active(), /^board:.*two$/);

  // The person moves to the page's field; the app then switches its canvases.
  await open([follow({ next: 'two' })], 'frame');
  await pressAt('board:one');
  await pressAt('field');
  assert.equal(await active(), 'field');
  assert.equal(await value('window.__hasFocus()'), false);
  assert.equal(await value('window.__invoke("go")'), true);
  await waitLine('Mode', 'two');
  await settled();
  assert.equal(await active(), 'field');
  // Nor did the frame's document move its own focus to the canvas, which would take the keys when the person comes back.
  assert.doesNotMatch(await value<string>('window.__appActive()'), /^board:/);
  await tap('a');
  await tap('a');
  assert.equal(await value('document.getElementById("field").value'), 'aa');
  assert.ok(!(await line('Heard')).includes('two:'), 'no key reached the app');

});

test('in a frame, a keyboard owed across a card of text is not taken from the field of the page around it while the person types there', { skip: SKIP, timeout: 60_000 }, async () => {
  // The card gives way to the second canvas by a rule, 1.5 s after it shows.
  await open([follow({ next: 'card', cardTicks: 30 })], 'frame');
  await pressAt('board:one');
  await tap('ArrowRight');
  await waitLine('Mode', 'card');
  await pressAt('field');
  assert.equal(await active(), 'field');
  // Typing goes on while the second canvas arrives, and a little after.
  let typed = 0;
  let after = 0;
  const end = Date.now() + 8000;
  while (after < 8 && Date.now() < end) {
    await tap('a');
    typed++;
    if ((await line('Mode')).includes('two')) after++;
    await sleep(40);
  }
  assert.ok(after >= 8, 'the second canvas arrived while the person typed');
  await settled();
  assert.equal(await active(), 'field');
  assert.equal(await value('document.getElementById("field").value'), 'a'.repeat(typed));
  assert.ok(!(await line('Heard')).includes('two:'), 'no key reached the app');
  // A press on the canvas, and the keys reach the app.
  await pressAt('board:two');
  await tap('ArrowLeft');
  await waitLine('Heard', 'two:ArrowLeft:down two:ArrowLeft:up');
});

test('in a frame, a view the app opens while the person types in the page around it does not take the focus from the field', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([slowGo()], 'frame');
  await pressAt('button:Go');
  await pressAt('field');
  assert.equal(await active(), 'field');
  // Typing goes on while the service answers and the app opens its next view.
  let typed = 0;
  for (let i = 0; i < 4; i++, typed++) await tap('a');
  assert.ok((await value<number>('window.__answer()')) >= 1, 'the service was asked');
  let after = 0;
  const end = Date.now() + 8000;
  while (after < 6 && Date.now() < end) {
    await tap('a');
    typed++;
    if ((await line('Heard')).includes('other')) after++;
    await sleep(40);
  }
  assert.ok(after >= 6, 'the next view opened while the person typed');
  await settled();
  assert.equal(await active(), 'field');
  assert.equal(await value('document.getElementById("field").value'), 'a'.repeat(typed));
});

test('with the focus in the document, a view the app opens takes it at its title, and so does the view gone back to, whose button that opened the other is drawn anew', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([slowGo()]);
  await pressAt('button:Go');
  assert.equal(await active(), 'button:Go');
  await until('the service to be asked', async () => ((await value<number>('window.__answer()')) >= 1 ? true : null), 10_000);
  await waitLine('Heard', 'other');
  await settled();
  assert.equal(await active(), 'heading:Other');
  // One view is shown at a time: the view gone back to is drawn anew, so the button that opened the other is a new
  // element and the title takes the focus.
  await pressAt('button:Back');
  await waitLine('Heard', 'home');
  await settled();
  assert.equal(await active(), 'heading:Home');
});

test('a page in the background takes nothing: its document keeps the canvas as its focused element, the canvas that arrives does not take the focus, and it takes the keyboard when the page is brought to the front', { skip: SKIP, timeout: 60_000 }, async () => {
  // A browser of its own: the page here does not keep the focus whatever happens, as the others do.
  const shared = browser;
  browser = await Browser.start(CHROME as string, 1000, 900);
  try {
    await open([follow({ next: 'two' })]);
    await pressAt('board:one');
    await browser.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    const { targetId } = (await browser.send('Target.createTarget', { url: 'about:blank' }, null)) as { targetId: string };
    await browser.send('Target.activateTarget', { targetId }, null);
    await until('the page to lose the focus', async () => ((await value('document.hasFocus()')) === false ? true : null), 10_000);
    assert.match(await active(), /^board:.*one$/);
    assert.equal(await value('window.__invoke("go")'), true);
    await waitLine('Mode', 'two');
    // A page in the background draws no frames: a moment instead of the frames the others wait for.
    await sleep(300);
    assert.doesNotMatch(await active(), /^board:/);

    // The page comes to the front again: the keyboard owed since the switch goes to the canvas that takes keys.
    const targets = (await browser.send('Target.getTargets', {}, null)) as { targetInfos: { targetId: string; url: string }[] };
    const mine = targets.targetInfos.find((x) => x.url.endsWith('/page/'));
    assert.ok(mine !== undefined);
    await browser.send('Target.activateTarget', { targetId: mine.targetId }, null);
    await browser.send('Target.closeTarget', { targetId }, null);
    await until('the page to have the focus', async () => ((await value('document.hasFocus()')) === true ? true : null), 10_000);
    await settled();
    assert.match(await active(), /^board:.*two$/);
    await tap('ArrowLeft');
    await waitLine('Heard', 'two:ArrowLeft:down two:ArrowLeft:up');
  } finally {
    await browser.stop();
    browser = shared;
  }
});

test('a view the app opens while its page is in the background takes nothing, and its title has the focus when the page is brought to the front', { skip: SKIP, timeout: 60_000 }, async () => {
  // A browser of its own: the page here does not keep the focus whatever happens, as the others do.
  const shared = browser;
  browser = await Browser.start(CHROME as string, 1000, 900);
  try {
    await open([slowGo()]);
    await pressAt('button:Go');
    await browser.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    const { targetId } = (await browser.send('Target.createTarget', { url: 'about:blank' }, null)) as { targetId: string };
    await browser.send('Target.activateTarget', { targetId }, null);
    await until('the page to lose the focus', async () => ((await value('document.hasFocus()')) === false ? true : null), 10_000);
    assert.ok((await value<number>('window.__answer()')) >= 1, 'the service was asked');
    await waitLine('Heard', 'other');
    // A page in the background draws no frames: a moment instead of the frames the others wait for.
    await sleep(300);
    assert.doesNotMatch(await active(), /^heading:/);
    const targets = (await browser.send('Target.getTargets', {}, null)) as { targetInfos: { targetId: string; url: string }[] };
    const mine = targets.targetInfos.find((x) => x.url.endsWith('/page/'));
    assert.ok(mine !== undefined);
    await browser.send('Target.activateTarget', { targetId: mine.targetId }, null);
    await browser.send('Target.closeTarget', { targetId }, null);
    await until('the page to have the focus', async () => ((await value('document.hasFocus()')) === true ? true : null), 10_000);
    await settled();
    assert.equal(await active(), 'heading:Other');
  } finally {
    await browser.stop();
    browser = shared;
  }
});

test('a focused button that leaves the drawing: the focus is where it was before the keyboard followed canvases, and no canvas takes it', { skip: SKIP, timeout: 60_000 }, async (t) => {
  await open([follow({ next: 'two', start: 'button' })]);
  await browser!.key('Tab');
  await browser!.key('Tab');
  // The shell's own controls may come first; Tab on until the app's button has the focus.
  for (let i = 0; i < 6 && (await active()) !== 'button:Leave'; i++) await browser!.key('Tab');
  assert.equal(await active(), 'button:Leave');
  await browser!.key('Enter');
  await waitLine('Mode', 'two');
  await settled();
  const after = await active();
  t.diagnostic(`after the focused button left, the focus is at ${after}`);
  assert.equal(after, 'body');
});

test('a canvas that takes no keys never gets the focus this way, and the keyboard stays owed to the next canvas that takes keys', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([follow({ next: 'still' })]);
  await pressAt('board:one');
  await tap('ArrowRight');
  await waitLine('Mode', 'still');
  await settled();
  assert.equal(await active(), 'body');
  assert.equal(await value('window.__invoke("go")'), true);
  await waitLine('Mode', 'two');
  await settled();
  assert.match(await active(), /^board:.*two$/);
});

test('a key held down across the switch: the canvas that left hears its release at the switch; the arriving canvas hears the repeats, marked as repeats, and the real release; in a part the app that heard the press hears the release when its canvas leaves', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([follow({ next: 'two' })]);
  await pressAt('board:one');
  await key(driver, 'ArrowRight', 'down');
  await waitLine('Mode', 'two');
  await settled();
  await waitLine('Heard', 'one:ArrowRight:up');
  for (let i = 0; i < 2; i++) {
    await key(driver, 'ArrowRight', 'down', true);
    await waitLine('Heard', `two:ArrowRight:down:repeat${i === 0 ? '' : ' two:ArrowRight:down:repeat'}`);
  }
  await key(driver, 'ArrowRight', 'up');
  assert.equal(await waitLine('Heard', 'two:ArrowRight:up'), 'Heard: one:ArrowRight:down one:ArrowRight:up two:ArrowRight:down:repeat two:ArrowRight:down:repeat two:ArrowRight:up.');

  await open(titleAndStage());
  await pressAt('board:title');
  await key(driver, 'ArrowRight', 'down');
  await waitLine('Mode', 'stage1');
  await settled();
  // The title's canvas left with the key down: its app hears the release then.
  assert.equal(await waitLine('Heard', 'title:ArrowRight:up'), 'Heard: title:ArrowRight:down title:ArrowRight:up.');
  await key(driver, 'ArrowRight', 'down', true);
  await waitLine('Stage heard', 'stage:ArrowRight:down:repeat');
  await key(driver, 'ArrowRight', 'up');
  assert.equal(await waitLine('Stage heard', 'stage:ArrowRight:up'), 'Stage heard: stage:ArrowRight:down:repeat stage:ArrowRight:up.');
  await sleep(200);
  assert.equal(await line('Heard'), 'Heard: title:ArrowRight:down title:ArrowRight:up.');
});

test('a dialog the app opens while keys are held on the canvas: the app hears each release once, nothing more when the keys are let go, and the person sees no message', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([follow({ next: 'two' })]);
  await pressAt('board:one');
  await key(driver, 'a', 'down');
  await waitLine('Heard', 'one:a:down');
  // b opens the app's dialog over the canvas while a and b are both down.
  await key(driver, 'b', 'down');
  await until('the dialog', async () => ((await value<string>('window.__dialog()')) !== '' ? true : null), 10_000);
  assert.equal(await waitLine('Heard', 'one:b:up'), 'Heard: one:a:down one:b:down one:a:up one:b:up.');
  await key(driver, 'a', 'up');
  await key(driver, 'b', 'up');
  await sleep(300);
  assert.equal(await line('Heard'), 'Heard: one:a:down one:b:down one:a:up one:b:up.');
  assert.deepEqual(await value('window.__messages()'), []);
  // Once the dialog is closed, a key held on the canvas repeats as before: the canvas's count of key events without
  // an answer came back down after the releases the session refused.
  await browser!.key('Escape');
  await until('the dialog to close', async () => ((await value<string>('window.__dialog()')) === '' ? true : null), 10_000);
  await pressAt('board:one');
  await key(driver, 'ArrowLeft', 'down');
  await waitLine('Heard', 'one:ArrowLeft:down');
  await key(driver, 'ArrowLeft', 'down', true);
  await waitLine('Heard', 'one:ArrowLeft:down one:ArrowLeft:down:repeat');
  await key(driver, 'ArrowLeft', 'down', true);
  await waitLine('Heard', 'one:ArrowLeft:down:repeat one:ArrowLeft:down:repeat');
  await key(driver, 'ArrowLeft', 'up');
  await waitLine('Heard', 'one:ArrowLeft:down:repeat one:ArrowLeft:up');
  assert.deepEqual(await value('window.__messages()'), []);
});

test('a canvas that leaves and comes back while a key is still down: its release came when it left, and no release arrives without a press or a repeat before it', { skip: SKIP, timeout: 60_000 }, async () => {
  for (const repeat of [true, false]) {
    await open([follow({ next: 'two' })]);
    await pressAt('board:one');
    await key(driver, 'ArrowLeft', 'down');
    await waitLine('Heard', 'one:ArrowLeft:down');
    assert.equal(await value('window.__invoke("go")'), true);
    await waitLine('Heard', 'one:ArrowLeft:up');
    await settled();
    assert.equal(await value('window.__invoke("back")'), true);
    await waitLine('Mode', 'one');
    await settled();
    assert.match(await active(), /^board:.*one$/);
    if (repeat) {
      await key(driver, 'ArrowLeft', 'down', true);
      await waitLine('Heard', 'one:ArrowLeft:up one:ArrowLeft:down:repeat');
    }
    await key(driver, 'ArrowLeft', 'up');
    await sleep(300);
    assert.equal(await line('Heard'), repeat ? 'Heard: one:ArrowLeft:down one:ArrowLeft:up one:ArrowLeft:down:repeat one:ArrowLeft:up.' : 'Heard: one:ArrowLeft:down one:ArrowLeft:up.');
  }
});

test('a key held down when the person presses elsewhere: the canvas reports its release then, and not again when the key is let go on it later', { skip: SKIP, timeout: 60_000 }, async () => {
  await open([follow({ next: 'two' })]);
  await pressAt('board:one');
  await key(driver, 'a', 'down');
  await waitLine('Heard', 'one:a:down');
  // A press of the mouse on the app's text takes the focus from the surface while the key is still down.
  await pressAt('text');
  assert.equal(await waitLine('Heard', 'one:a:up'), 'Heard: one:a:down one:a:up.');
  // The key repeats and is let go elsewhere: the app hears nothing more.
  await key(driver, 'a', 'down', true);
  await key(driver, 'a', 'up');
  await sleep(300);
  assert.equal(await line('Heard'), 'Heard: one:a:down one:a:up.');

  // Held again, the person presses elsewhere and comes back to the surface, and lets the key go there: its release
  // was reported already and is not reported twice; the next press is heard as before.
  await pressAt('board:one');
  await key(driver, 'a', 'down');
  await waitLine('Heard', 'one:a:down one:a:up one:a:down');
  await pressAt('text');
  await waitLine('Heard', 'one:a:down one:a:up one:a:down one:a:up');
  await pressAt('board:one');
  await key(driver, 'a', 'up');
  await sleep(300);
  assert.equal(await line('Heard'), 'Heard: one:a:down one:a:up one:a:down one:a:up.');
  await tap('a');
  assert.equal(await waitLine('Heard', 'one:a:down one:a:up one:a:down one:a:up one:a:down one:a:up'), 'Heard: one:a:down one:a:up one:a:down one:a:up one:a:down one:a:up.');
});

test("a host's sheet open over the app: the canvas that arrives under it takes no focus, and after the sheet closes the keys reach nothing until the person presses the canvas", { skip: SKIP, timeout: 60_000 }, async (t) => {
  await open([follow({ next: 'two' })]);
  await pressAt('board:one');
  await pressAt('info');
  await until('the App info sheet', async () => ((await value<string>('window.__dialog()')) !== '' ? true : null), 10_000);
  const inSheet = await active();
  t.diagnostic(`with the sheet open the focus is at ${inSheet}`);
  assert.equal(await value('window.__invoke("go")'), true);
  await waitLine('Mode', 'two');
  await settled();
  assert.doesNotMatch(await active(), /^board:/);
  await browser!.key('Escape');
  await until('the sheet to close', async () => ((await value<string>('window.__dialog()')) === '' ? true : null), 10_000);
  await settled();
  const closed = await active();
  t.diagnostic(`after the sheet closed the focus is at ${closed}`);
  assert.doesNotMatch(closed, /^board:/);
  await tap('ArrowLeft');
  await sleep(300);
  assert.ok(!(await line('Heard')).includes('two:'), 'no key reached the second canvas');
  await pressAt('board:two');
  await tap('ArrowLeft');
  await waitLine('Heard', 'two:ArrowLeft:down');
});
