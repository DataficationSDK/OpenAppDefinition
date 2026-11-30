/**
 * The page's place in a real browser: Chrome is given a language and a time
 * zone other than this machine's, and what the app formats itself in its
 * expressions and what the painter formats in a table are both in the
 * browser's, and agree. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runApp } from '../src/index.ts';
import type { RunningApp } from '../src/index.ts';
import { HeadlessPage, logger, tempDir, writeApp } from './helpers.ts';
import { Browser, CHROME, SKIP } from './chrome.ts';
import { dateIn, placeApp, readSaid, zoneOfAnotherDate } from './place-app.ts';
import type { Said } from './place-app.ts';

/** This machine's own zone and language, as the host reads them. */
const MACHINE = Intl.DateTimeFormat().resolvedOptions();

async function start(t: { after(fn: () => void | Promise<void>): void }, pageGraceMs?: number): Promise<{ running: RunningApp; lines: string[] }> {
  const dir = tempDir(t);
  const { lines, log } = logger();
  const running = await runApp({ definition: writeApp(dir, placeApp()), data: join(dir, 'data'), log, ...(pageGraceMs === undefined ? {} : { timeouts: { pageGraceMs } }) });
  t.after(() => running.close());
  return { running, lines };
}

async function chrome(t: { after(fn: () => void | Promise<void>): void }): Promise<Browser> {
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Page.enable');
  return browser;
}

/** Gives the page a time zone and a language: `navigator.language` follows the languages the browser asks pages in. */
async function placeChrome(browser: Browser, timeZone: string, language: string): Promise<void> {
  await browser.send('Emulation.setTimezoneOverride', { timezoneId: timeZone });
  await browser.send('Emulation.setLocaleOverride', { locale: language });
  const { userAgent } = (await browser.send('Browser.getVersion', {}, false)) as { userAgent: string };
  await browser.send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: `${language},${language.split('-')[0]}` });
}

interface Shown {
  said: Said;
  /** The table's one row as the painter drew it: its day, its moment and its amount. */
  cells: string;
}

async function shown(browser: Browser, test: (s: Shown) => boolean = () => true): Promise<Shown> {
  let last: Shown | undefined;
  await browser.waitText('the app in its place', (text) => {
    const said = readSaid(text);
    const cells = /Day When Amount (.+?) No rows to show/.exec(text)?.[1];
    if (said === undefined || cells === undefined) return false;
    last = { said, cells };
    return test(last);
  });
  return last!;
}

/** Text as the page's text reads it: every run of white space one space. */
function spaced(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/** The time of day, as a person in `zone` who reads `locale` reads it, at this moment or the one a minute either side. */
function clockTimes(locale: string, zone: string): string[] {
  const now = Date.now();
  return [now - 60_000, now, now + 60_000].map((t) => spaced(new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: zone }).format(t)));
}

/** A calendar date in a language, short, as a table cell shows a day: `Dec 1`, `1. Dez.`. */
function shortDay(locale: string, isoDate: string): string {
  return spaced(new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${isoDate}T12:00:00Z`)));
}

/** Everything the page shows is in this language and zone: the app's own line and the painter's table, which agree. */
function assertIn(s: Shown, locale: string, zone: string, at: Date): void {
  assert.equal(s.said.zone, zone, 'env.timezone');
  assert.equal(s.said.locale, locale, 'env.locale');
  assert.ok([dateIn(at, zone), dateIn(new Date(), zone)].includes(s.said.today), `env.today is the date in ${zone}: ${s.said.today}`);
  const number = spaced(new Intl.NumberFormat(locale).format(1234.5));
  assert.equal(s.said.number, number, 'formatNumber');
  const longDay = spaced(new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${s.said.today}T12:00:00Z`)));
  assert.ok(s.said.long.includes(longDay), `formatDate says ${longDay}: ${s.said.long}`);
  const time = clockTimes(locale, zone).find((c) => s.said.long.includes(c) && s.cells.includes(c));
  assert.ok(time !== undefined, `the app's line and the table say the same time of day in ${zone}: ${s.said.long} | ${s.cells}`);
  const day = shortDay(locale, s.said.today);
  assert.ok(s.cells.startsWith(`${day} ${day}`), `the table's day and moment are on ${day}: ${s.cells}`);
  assert.ok(s.cells.endsWith(` ${number}`), `the table's amount is ${number}: ${s.cells}`);
}

test("in a browser whose language and zone are not the machine's, what the app formats and what the painter formats are both the browser's, and agree", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const zone = zoneOfAnotherDate();
  const language = MACHINE.locale.startsWith('de') ? 'fr-FR' : 'de-DE';
  assert.notEqual(zone, MACHINE.timeZone);
  const { running } = await start(t);
  const browser = await chrome(t);
  await placeChrome(browser, zone, language);
  const at = new Date();
  await browser.send('Page.navigate', { url: running.url });
  assert.equal(await browser.value('navigator.language'), language);
  const s = await shown(browser);
  assertIn(s, language, zone, at);
  assert.equal(s.said.opened, `${zone} ${language}`, 'the app opened in the browser’s place');
});

test("in a browser whose zone alone is another date than the machine's, env.today and the painter's day are the browser's date; the app was set up as the host started, before any page, on the host's", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const zone = zoneOfAnotherDate();
  const startedAt = new Date();
  const { running } = await start(t);
  const browser = await chrome(t);
  await placeChrome(browser, zone, MACHINE.locale);
  await browser.send('Page.navigate', { url: running.url });
  const s = await shown(browser);
  assertIn(s, MACHINE.locale, zone, startedAt);
  assert.notEqual(s.said.today, dateIn(startedAt, MACHINE.timeZone), 'the browser’s date is not the machine’s');
  // The owner's session is loaded as the host starts, with nobody present, so `initial` is evaluated in the host's own place.
  assert.ok([dateIn(startedAt, MACHINE.timeZone), dateIn(new Date(), MACHINE.timeZone)].includes(s.said.setUp), `set up on the machine's date: ${s.said.setUp}`);
});

test('a reload in another language and zone moves the living session there, and a page of the same device elsewhere moves it and repaints the first', { skip: SKIP, timeout: 120_000 }, async (t) => {
  const zone = zoneOfAnotherDate();
  const { running, lines } = await start(t, 60_000);
  const browser = await chrome(t);
  await placeChrome(browser, zone, 'de-DE');
  await browser.send('Page.navigate', { url: running.url });
  assertIn(await shown(browser), 'de-DE', zone, new Date());

  // The person changes the browser's language and zone and reloads: the same session, within its grace period, follows.
  const tokyo = zone === 'Asia/Tokyo' ? 'Asia/Seoul' : 'Asia/Tokyo';
  await placeChrome(browser, tokyo, 'fr-FR');
  await browser.send('Page.reload');
  const reloaded = await shown(browser, (s) => s.said.locale === 'fr-FR');
  assertIn(reloaded, 'fr-FR', tokyo, new Date());
  assert.equal(reloaded.said.opened, `${zone} de-DE`, 'the same session: the app was not opened again');
  assert.equal(lines.filter((l) => l.startsWith('a session opened for')).length, 1);

  // Another page at the same address says another place: the session follows the newest page, and this one paints with it.
  const other = await HeadlessPage.open(running.url, `notify/de-DE/${zone}`);
  t.after(() => other.close());
  const followed = await shown(browser, (s) => s.said.locale === 'de-DE' && s.cells.endsWith(` ${new Intl.NumberFormat('de-DE').format(1234.5)}`));
  assertIn(followed, 'de-DE', zone, new Date());
});
