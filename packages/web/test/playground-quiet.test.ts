/**
 * Samples whose requests all stay inside the app open in the playground with
 * no permission sheet: a code module, sample data and notices shown in the
 * page are not asked for. App info lists each such permission with why
 * nobody was asked. A sample that reaches something real still asks for that
 * alone. With `OAD_SHOTS` set to a folder, the screens are saved there.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

const SHOTS = process.env['OAD_SHOTS'];

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir, '/');
  browser = await Browser.start(CHROME as string, 1280, 860);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function shot(b: Browser, name: string): Promise<void> {
  if (SHOTS === undefined || SHOTS === '') return;
  writeFileSync(join(SHOTS, `${name}.png`), await b.screenshot());
}

/** Opens a sample and waits until it runs or asks. */
async function openSample(b: Browser, name: string): Promise<void> {
  await b.open(`${server?.base}playground.html?example=${name}`);
  await b.waitFor(`${name} or its sheet`, "window.__pg.state() === 'ready' || window.__pg.state() === 'failed' || !!window.__pg.dialog()", 30_000);
}

/** The rows of App info's Permissions, as title and notes. */
async function permissionRows(b: Browser): Promise<{ key: string; title: string; notes: string[]; turn: string | null }[]> {
  await b.press('App info', "window.__pg.appRoot().querySelector('button[data-action=\"app-info\"]')");
  await b.waitFor('App info', "!!window.__pg.appRoot().querySelector('dialog [role=tab]')", 10_000);
  await b.press('Permissions', "[...window.__pg.appRoot().querySelectorAll('dialog [role=tab]')].find((t) => t.textContent === 'Permissions')");
  await b.waitFor('the permissions', "window.__pg.appRoot().querySelectorAll('[data-part=permissions] .oad-info-row').length > 0", 10_000);
  return (await b.value(
    "[...window.__pg.appRoot().querySelectorAll('[data-part=permissions] .oad-info-row')].map((r) => ({ key: r.dataset.key, title: r.querySelector('.oad-info-row-title').textContent, notes: [...r.querySelectorAll('.oad-info-row-note')].map((n) => n.textContent), turn: r.querySelector('button[data-turn]') ? r.querySelector('button[data-turn]').dataset.turn : null }))",
  )) as never;
}

for (const [name, key, note, picture] of [
  ['word-game', 'wordList', 'Not asked: it runs in a sandbox, with no network and no access to your files.', ''],
  ['support-dashboard', 'readTickets', 'Not asked: sample data, not a real service.', 'support-dashboard-playground-1280-light-after'],
  ['trip-savings', 'readSavingsDeposits', 'Not asked: sample data, not a real service.', 'trip-savings-playground-1280-light-after'],
] as const) {
  test(`${name} opens with no sheet, and App info says why nobody was asked`, { skip: SKIP }, async () => {
    const b = browser as Browser;
    await openSample(b, name);
    assert.equal(await b.value('!!window.__pg.dialog()'), false, 'no sheet');
    await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
    assert.equal(await b.value('!!window.__pg.dialog()'), false, 'no sheet once it runs either');
    if (picture !== '') {
      await new Promise((r) => setTimeout(r, 600));
      await shot(b, picture);
    }
    const rows = await permissionRows(b);
    const row = rows.find((r) => r.key === key);
    assert.ok(row !== undefined, JSON.stringify(rows));
    assert.equal(row.notes[0], note);
    assert.equal(row.turn, 'off', 'it can be turned off');
  });
}

test('trip savings lists its notices as kept inside the app', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openSample(b, 'trip-savings');
  await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
  // Optional, and needing no answer, it is given as the app opens.
  const rows = await permissionRows(b);
  const notices = rows.find((r) => r.key === 'progressNotices');
  assert.ok(notices !== undefined, JSON.stringify(rows));
  assert.equal(notices.notes[0], 'Not asked: notices are shown inside this app.');
});

test('purchase approvals still asks, for what reaches other people and runs while nobody is present, and for nothing else', { skip: SKIP }, async () => {
  const b = browser as Browser;
  await openSample(b, 'purchase-approval');
  await b.waitFor('its sheet', '!!window.__pg.dialog()', 30_000);
  const keys = (await b.value("[...window.__pg.dialog().querySelectorAll('section.oad-request[data-key]')].map((r) => r.dataset.key)")) as string[];
  assert.deepEqual([...new Set(keys)].sort(), ['escalateUnattended', 'notifyApprovers']);
});
