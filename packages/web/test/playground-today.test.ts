/**
 * The playground gives the app the visitor's own time zone: in a browser
 * whose zone has another date than UTC at this moment, the Orrery's Today
 * puts the model on the date in that zone, and the screen says that date.
 * At any moment either Kiritimati (UTC+14) or Pago Pago (UTC-11) has a date
 * other than UTC's, so the test picks the one that does.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Browser, CHROME, SKIP, buildInto, serve } from './playground-browser.ts';
import type { Served } from './playground-browser.ts';

let dir = '';
let server: Served | undefined;
let browser: Browser | undefined;

before(async () => {
  if (SKIP !== false) return;
  dir = buildInto();
  server = await serve(dir);
  browser = await Browser.start(CHROME as string, 1440, 900);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The calendar date of an instant in a zone, as `YYYY-MM-DD`. */
function dateIn(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** A date as the app says it in American English, such as `November 29, 2026`. */
function longDate(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'long' }).format(new Date(`${date}T12:00:00Z`));
}

/** The text the Orrery's canvas gives for a person who cannot see it. */
const SUMMARY = "(() => { const r = window.__pg.appRoot(); const b = r && r.querySelector('canvas.oad-c-canvas-board'); const id = b && b.getAttribute('aria-describedby'); const s = id ? r.getElementById(id) : null; return s ? s.textContent : ''; })()";

test("the Orrery's Today is the date in the visitor's time zone, not the date in UTC", { skip: SKIP }, async () => {
  const b = browser as Browser;
  const now = new Date();
  const zone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((z) => dateIn(now, z) !== dateIn(now, 'UTC')) as string;
  await b.send('Emulation.setTimezoneOverride', { timezoneId: zone });
  await b.send('Emulation.setLocaleOverride', { locale: 'en-US' });
  await b.open(`${server?.base}playground.html?example=orrery`);
  await b.waitFor('the app or its sheet', "window.__pg.state() === 'ready' || !!window.__pg.dialog()", 30_000);
  await b.approve();
  await b.waitFor('the app to run', "window.__pg.state() === 'ready'", 30_000);
  assert.equal(await b.value('Intl.DateTimeFormat().resolvedOptions().timeZone'), zone, 'the page runs in the zone');
  // Paused first, so that the model stands still on the date Today gives.
  await b.press('Pause', "window.__pg.appButton('Pause')");
  await b.press('Today', "window.__pg.appButton('Today')");
  await b.waitFor('the summary of a paused model', `/^Paused on /.test(${SUMMARY})`, 15_000);
  // The date may move on while the test runs, near midnight in the zone: either is the zone's own.
  const said = String(await b.value(SUMMARY));
  const dates = [dateIn(now, zone), dateIn(new Date(), zone)].map(longDate);
  assert.ok(dates.some((d) => said.startsWith(`Paused on ${d}. `)), `in ${zone} the model is on ${dates[0]}; it says: ${said}`);
  assert.ok(!said.startsWith(`Paused on ${longDate(dateIn(now, 'UTC'))}. `), 'not on the date in UTC');
});
