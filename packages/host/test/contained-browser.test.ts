/**
 * In Chrome, the browser page of `oad run` asks nobody for what stays inside
 * the app: Word builder, whose one request is its code module, opens with no
 * sheet and a round runs the module; an app that also reads a real web
 * address shows the sheet with that request alone; App info lists the code
 * module with why nobody was asked, and its switch turns the module off and
 * on again; the bank of Trip savings, a demonstration service, and its
 * notices are listed the same way. With `OAD_SHOTS` set to a folder, the
 * screens are saved there. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, OPEN_DIALOGS, SKIP, until } from './chrome.ts';

const SHOTS = process.env['OAD_SHOTS'];
const repo = join(import.meta.dirname, '../../..');
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
const SANDBOX = 'Not asked: it runs in a sandbox, with no network and no access to your files.';

type T = { after(fn: () => void | Promise<void>): void };

async function shot(browser: Browser, name: string): Promise<void> {
  if (SHOTS === undefined || SHOTS === '') return;
  await browser.value('document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 400)))');
  const r = (await browser.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
}

async function look(browser: Browser, width: number, scheme: 'light' | 'dark'): Promise<void> {
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 844 : 860, deviceScaleFactor: 1, mobile: width < 600 });
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  await browser.value('new Promise((r) => setTimeout(r, 300))');
}

/** Starts `oad run` on a definition, with no answer given beforehand, and opens its page in Chrome. */
async function open(t: T, definition: string, waitFor: (text: string) => boolean): Promise<Browser> {
  const dir = tempDir(t);
  const running = await runApp({ definition, data: join(dir, 'data'), log: () => {} });
  t.after(() => running.close());
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  await look(browser, 1280, 'light');
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the page', (s) => waitFor(s) || /Open .*\?/.test(s));
  return browser;
}

/** Every element, shadow roots included, as an expression's prelude. */
const ALL = `const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document);`;

/** The permission rows of App info: key, title, notes and the switch. */
async function rows(browser: Browser): Promise<{ key: string; title: string; notes: string[]; turn: string | null }[]> {
  return (await browser.value(`(() => { ${ALL} return all.filter((r) => r.matches('[data-part=permissions] .oad-info-row')).map((r) => ({ key: r.dataset.key, title: r.querySelector('.oad-info-row-title').textContent, notes: [...r.querySelectorAll('.oad-info-row-note')].map((n) => n.textContent), turn: r.querySelector('button[data-turn]') ? r.querySelector('button[data-turn]').dataset.turn : null })); })()`)) as never;
}

/** The events App info lists, newest first. */
async function events(browser: Browser): Promise<string[]> {
  return (await browser.value(`(() => { ${ALL} return all.filter((e) => e.matches('[data-part=activity] .oad-info-event')).map((e) => e.textContent); })()`)) as string[];
}

/** Presses, as a person does, the element the selector finds anywhere in the page. */
async function pressAt(browser: Browser, what: string, selector: string): Promise<void> {
  const at = await until(what, async () => (await browser.value(`(() => { ${ALL} const e = all.find((x) => x.matches(${JSON.stringify(selector)}) && x.getClientRects().length > 0); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)) as { x: number; y: number } | null);
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

async function openInfo(browser: Browser, part: 'Permissions' | 'Activity'): Promise<void> {
  const id = part === 'Permissions' ? 'permissions' : 'activity';
  const shown = `(() => { ${ALL} return all.some((e) => e.matches('[role=tabpanel][data-part=${id}]:not([hidden]) ${part === 'Permissions' ? '.oad-info-row' : '.oad-info-event'}') && e.getClientRects().length > 0); })()`;
  // A press that comes while the panel is still being drawn is pressed again, as a person would.
  for (let i = 0; i < 5; i++) {
    if ((await browser.value(OPEN_DIALOGS)) === 0) await pressAt(browser, 'App info', 'button[data-action="app-info"]');
    await pressAt(browser, part, `dialog[open] [role=tab][data-part=${id}]`);
    try {
      await until(`App info: ${part}`, async () => ((await browser.value(shown)) === true ? true : null), 3000);
      return;
    } catch {
      // Pressed again below.
    }
  }
  throw new Error(`App info: ${part} was not shown; ${(await browser.text()).slice(-500)}`);
}

async function closeInfo(browser: Browser): Promise<void> {
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until('App info to close', async () => ((await browser.value(OPEN_DIALOGS)) === 0 ? true : null));
}

/** Plays one round as far as its letters: Start (or Play again), then End round. */
async function round(browser: Browser, start: 'Start' | 'Play again'): Promise<void> {
  await browser.press(start);
  await browser.waitText('the round', (s) => s.includes('End round'));
  await browser.press('End round');
  await browser.waitText('the round to end', (s) => s.includes('Play again'));
}

test('in Chrome, Word builder opens with no sheet, a round runs its code, and App info turns the code off and on', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const browser = await open(t, join(repo, 'examples/word-game/word-game.oad.json'), (s) => s.includes('Start'));
  assert.equal(await browser.value(OPEN_DIALOGS), 0, 'no sheet is shown');
  assert.doesNotMatch(await browser.text(), /Open .*Word builder.*\?/);
  await shot(browser, 'word-game-oad-run-1280-light-after');
  await round(browser, 'Start');
  await openInfo(browser, 'Activity');
  assert.ok((await events(browser)).some((e) => /The app ran its own code/.test(e)), 'the module ran');
  assert.ok((await events(browser)).some((e) => /Given without asking: word ?list/i.test(e)), 'its grant reads as given without asking');
  await openInfo(browser, 'Permissions');
  let code = (await rows(browser)).find((r) => r.key === 'wordList');
  assert.ok(code !== undefined);
  assert.equal(code.title, 'Run its own code');
  assert.equal(code.notes[0], SANDBOX);
  assert.match(code.notes[1] ?? '', /^At most .+\.$/, 'its limits stay where they are');
  assert.equal(code.turn, 'off');
  for (const [width, scheme] of [[1280, 'light'], [1280, 'dark'], [390, 'light'], [390, 'dark']] as const) {
    await look(browser, width, scheme);
    await shot(browser, `word-game-app-info-code-row-oad-run-${width}-${scheme}`);
  }
  await look(browser, 1280, 'light');
  // Off: the app needs it, so the panel asks once; then the module no longer runs.
  await pressAt(browser, 'Turn off', '[data-key="wordList"] button[data-turn="off"]');
  // The panel asks once, with the focus on keeping it; the second press turns it off.
  const isOff = async (): Promise<boolean> => (await rows(browser)).find((r) => r.key === 'wordList')?.turn === 'on';
  for (let i = 0; i < 5 && !(await isOff()); i++) {
    await pressAt(browser, 'Turn off anyway', '[data-key="wordList"] [data-action="turn-off"]').catch(() => undefined);
    await until('the code row to be off', async () => ((await isOff()) ? true : null), 3000).catch(() => undefined);
  }
  assert.equal(await isOff(), true, 'the code row is off');
  code = (await rows(browser)).find((r) => r.key === 'wordList');
  assert.equal(code?.notes[0], 'Off. You can turn it on again.');
  await shot(browser, 'word-game-app-info-code-row-off-oad-run-1280-light');
  await closeInfo(browser);
  const before = (await events(browser)).length;
  await round(browser, 'Play again');
  await openInfo(browser, 'Activity');
  const off = (await events(browser)).slice(0, Math.max(1, (await events(browser)).length - before));
  assert.ok(off.some((e) => /own code failed to run/.test(e)), `the module did not run: ${off.join(' | ')}`);
  // On again: the person allows it in App info, and the next round runs the module.
  await openInfo(browser, 'Permissions');
  const isOn = async (): Promise<boolean> => (await rows(browser)).find((r) => r.key === 'wordList')?.turn === 'off';
  for (let i = 0; i < 5 && !(await isOn()); i++) {
    await pressAt(browser, 'Turn on', '[data-key="wordList"] button[data-turn="on"]').catch(() => undefined);
    await until('the code row to be on', async () => ((await isOn()) ? true : null), 3000).catch(() => undefined);
  }
  assert.ok(await isOn(), `the code row is on: ${JSON.stringify(await rows(browser))} ${(await browser.text()).slice(-400)}`);
  await closeInfo(browser);
  await round(browser, 'Play again');
  await openInfo(browser, 'Activity');
  assert.match((await events(browser)).find((e) => /own code/.test(e)) ?? '', /The app ran its own code/, 'the newest run went through');
});

test('in Chrome, an app with a code module and a web address it reads shows the sheet with the web request alone', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, {
    oad: '0.2',
    id: 'com.example.rates',
    version: '1.0.0',
    meta: { name: 'Exchange rates', description: 'Reads the day’s rates and rounds them.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { rates: { contract: 'core:http', description: 'The exchange rate service.', config: { origin: 'https://rates.example.com' } } },
    code: { round: { description: 'Rounds a rate.', runtime: 'js', input: { n: { type: 'number' } }, output: 'number', source: 'export default ({ n }) => Math.round(n * 100) / 100;' } },
    grants: {
      readRates: { capability: 'rates', scopes: ['http.read'], reason: 'Read today’s exchange rates.' },
      rounding: { code: 'round', reason: 'Round each rate to cents.' },
    },
    actions: { refresh: { description: 'Refresh.', steps: [{ call: 'rates.get', with: { path: '/today' }, as: 'r' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Rates', body: { control: 'core:text', props: { value: 'Rates of the day.' } } } } } },
  });
  const browser = await open(t, path, (s) => s.includes('Rates of the day.'));
  await until('the sheet', async () => ((await browser.value(OPEN_DIALOGS)) === 1 ? true : null));
  const keys = (await browser.value(`(() => { ${ALL} return all.filter((e) => e.matches('dialog[open] section.oad-request[data-key]')).map((e) => e.dataset.key); })()`)) as string[];
  assert.deepEqual(keys, ['readRates']);
  const text = await browser.text();
  assert.match(text, /rates\.example\.com/);
  assert.doesNotMatch(text, /Run its own code/, 'the code module is not on the sheet');
  await shot(browser, 'rates-sheet-web-request-oad-run-1280-light');
});

test('in Chrome, Trip savings opens with no sheet, and App info lists its sample bank and its notices with why nobody was asked', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const browser = await open(t, join(repo, 'examples/trip-savings/trip-savings.oad.json'), (s) => s.includes('Your savings'));
  assert.equal(await browser.value(OPEN_DIALOGS), 0, 'no sheet is shown');
  await openInfo(browser, 'Permissions');
  const all = await rows(browser);
  assert.equal(all.find((r) => r.key === 'readSavingsDeposits')?.notes[0], 'Not asked: sample data, not a real service.');
  assert.equal(all.find((r) => r.key === 'progressNotices')?.notes[0], 'Not asked: notices are shown inside this app.');
  for (const scheme of ['light', 'dark'] as const) {
    await look(browser, 1280, scheme);
    await shot(browser, `trip-savings-app-info-sample-and-notices-oad-run-1280-${scheme}`);
  }
});

test('in Chrome, Support dashboard opens with no sheet', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const browser = await open(t, join(repo, 'examples/support-dashboard/support-dashboard.oad.json'), (s) => s.includes('Tickets'));
  assert.equal(await browser.value(OPEN_DIALOGS), 0, 'no sheet is shown');
  await openInfo(browser, 'Permissions');
  assert.equal((await rows(browser)).find((r) => r.key === 'readTickets')?.notes[0], 'Not asked: sample data, not a real service.');
});
