/**
 * A page says its time zone and language in the address of its event
 * stream. The host checks each, gives what passes to that person's session
 * on that device only, and tells the page the place it holds, which the
 * page paints with. Pages without a browser here; the painter in a real
 * browser is in place-browser.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isKnownZone } from '@openappdefinition/expr';
import { ManualClock } from '@openappdefinition/runtime';
import { runApp } from '../src/index.ts';
import type { RunningApp, RunOptions } from '../src/index.ts';
import { hostPlace, placeSaid } from '../src/place.ts';
import { HeadlessPage, addressOf, byId, logger, tempDir, writeApp } from './helpers.ts';
import { dateIn, placeApp, readSaid } from './place-app.ts';
import type { Said } from './place-app.ts';

/** The host's own place: this process's, as the host reads it. */
const OWN = hostPlace();
/** Two places that are neither the host's nor each other's. */
const TOKYO = { timezone: OWN.timezone === 'Asia/Tokyo' ? 'Asia/Seoul' : 'Asia/Tokyo', locale: OWN.locale === 'de-DE' ? 'de-AT' : 'de-DE' };
const PARIS = { timezone: OWN.timezone === 'Europe/Paris' ? 'Europe/Madrid' : 'Europe/Paris', locale: OWN.locale === 'fr-FR' ? 'fr-CA' : 'fr-FR' };

/** What a page of this build says after `notify` in its stream's address. */
function says(place: { timezone: string; locale: string }): string {
  return `notify/${place.locale}/${place.timezone}`;
}

async function start(t: { after(fn: () => void | Promise<void>): void }, options: Partial<RunOptions> = {}, definition = placeApp()): Promise<{ running: RunningApp; lines: string[] }> {
  const dir = tempDir(t);
  const { lines, log } = logger();
  const running = await runApp({ definition: writeApp(dir, definition), data: join(dir, 'data'), log, ...options });
  t.after(() => running.close());
  return { running, lines };
}

/** The place the host said it holds, in the stream's first event. */
function held(page: HeadlessPage): unknown {
  const first = page.arrivals.find((a) => a.event === 'connection');
  return first === undefined ? undefined : (JSON.parse(first.data) as { place?: unknown }).place;
}

function saidOf(page: HeadlessPage): Said | undefined {
  return readSaid(String(byId(page.tree(), 'said').props['value']));
}

async function open(url: string, said: string): Promise<{ page: HeadlessPage; said: Said }> {
  const page = await HeadlessPage.open(url, said);
  await page.ready();
  return { page, said: saidOf(page)! };
}

async function saidWhere(page: HeadlessPage, test: (s: Said) => boolean): Promise<Said> {
  await page.treeWhere(() => {
    const s = saidOf(page);
    return s !== undefined && test(s);
  });
  return saidOf(page)!;
}

test('what a page says of its place is checked field by field: a zone this Intl knows, a canonical language tag of letters, digits and hyphens', () => {
  assert.deepEqual(placeSaid(['de-DE', 'Asia', 'Tokyo']), { timezone: 'Asia/Tokyo', locale: 'de-DE' });
  assert.deepEqual(placeSaid(['en-US', 'America', 'Argentina', 'Buenos_Aires']), { timezone: 'America/Argentina/Buenos_Aires', locale: 'en-US' });
  assert.deepEqual(placeSaid(['en-US', 'Etc', 'GMT+5']), { timezone: 'Etc/GMT+5', locale: 'en-US' });
  assert.deepEqual(placeSaid(['en-IN', 'Asia', 'Kolkata']), { timezone: 'Asia/Kolkata', locale: 'en-IN' }, 'the name the page gave');
  // Intl takes a zone in any letter case, and answers Asia/Kolkata with Asia/Calcutta, but the runtime's expressions take a
  // zone only as the time zone database spells it: in another spelling, formatDate, dateIn and atTime would fail.
  assert.equal(new Intl.DateTimeFormat('en-US', { timeZone: 'asia/kolkata' }).resolvedOptions().timeZone !== '', true, 'Intl takes it');
  assert.equal(isKnownZone('asia/kolkata'), false, 'the expressions do not');
  assert.deepEqual(placeSaid(['ja-JP', 'asia', 'tokyo']), { locale: 'ja-JP' }, 'a zone in another letter case');
  assert.deepEqual(placeSaid(['en-IN', 'asia', 'kolkata']), { locale: 'en-IN' }, 'a zone Intl renames, in another letter case');
  assert.deepEqual(placeSaid(['en-IN', 'ASIA', 'KOLKATA']), { locale: 'en-IN' });
  assert.deepEqual(placeSaid(['en-GB', 'Europe', 'Belfast']), { locale: 'en-GB' }, 'an old link name the expressions do not take');
  assert.deepEqual(placeSaid(['en-US', 'Etc', 'GMT-14']), { timezone: 'Etc/GMT-14', locale: 'en-US' });
  assert.deepEqual(placeSaid(['uk-UA', 'Europe', 'Kyiv']), { timezone: 'Europe/Kyiv', locale: 'uk-UA' });
  assert.deepEqual(placeSaid(['de-DE', 'Mars', 'Olympus_Mons']), { locale: 'de-DE' }, 'a zone Intl does not know');
  assert.deepEqual(placeSaid(['de-DE', 'a', 'b', 'c', 'd']), { locale: 'de-DE' }, 'a zone of more parts than any');
  assert.deepEqual(placeSaid(['de-DE', 'Asia%2FTokyo']), { locale: 'de-DE' }, 'an escaped zone');
  assert.deepEqual(placeSaid(['de-DE', 'Asia', 'Tok%3Cyo']), { locale: 'de-DE' });
  assert.deepEqual(placeSaid(['de-DE', 'Asia', '']), { locale: 'de-DE' });
  assert.deepEqual(placeSaid(['de_DE', 'Asia', 'Tokyo']), { timezone: 'Asia/Tokyo' }, 'a malformed tag');
  assert.deepEqual(placeSaid(['de-de', 'Asia', 'Tokyo']), { timezone: 'Asia/Tokyo' }, 'a tag not in its canonical form');
  assert.deepEqual(placeSaid(['de-DE-x-aaaaaaaa-bbbbbbbb-cccccccc-dddddddd', 'Asia', 'Tokyo']), { timezone: 'Asia/Tokyo' }, 'a well formed tag that is too long');
  assert.equal(Intl.getCanonicalLocales('de-DE-x-aaaaaaaa-bbbbbbbb-cccccccc-dddddddd')[0], 'de-DE-x-aaaaaaaa-bbbbbbbb-cccccccc-dddddddd', 'only its length keeps it out');
  assert.deepEqual(placeSaid(['de%2DDE', 'Asia', 'Tokyo']), { timezone: 'Asia/Tokyo' });
  assert.deepEqual(placeSaid(['de-DE;x=1', 'Asia', 'Tokyo!']), {});
  assert.deepEqual(placeSaid(['', 'Asia', 'Tokyo']), { timezone: 'Asia/Tokyo' });
  assert.deepEqual(placeSaid([]), {});
});

test("a page's place runs its person's session: env.timezone, env.locale, env.today and the format functions, and the page is told the place the host holds", async (t) => {
  const { running } = await start(t);
  const before = new Date();
  const { page, said } = await open(running.url, says(TOKYO));
  t.after(() => page.close());
  assert.deepEqual(held(page), TOKYO);
  assert.equal(said.zone, TOKYO.timezone);
  assert.equal(said.locale, TOKYO.locale);
  assert.equal(said.number, new Intl.NumberFormat(TOKYO.locale).format(1234.5), 'formatNumber speaks the page’s language');
  assert.ok([dateIn(before, TOKYO.timezone), dateIn(new Date(), TOKYO.timezone)].includes(said.today), `env.today is the date in ${TOKYO.timezone}: ${said.today}`);
  assert.equal(said.opened, `${TOKYO.timezone} ${TOKYO.locale}`, 'the open rules run in the place of the page that opens the app');
});

test('what the host is told is checked: a field that does not pass is ignored, the other still counts, nothing fails, and the page is told what the host holds', async (t) => {
  const { running } = await start(t, { timeouts: { pageGraceMs: 0 } });
  const cases: [string, { timezone: string; locale: string }][] = [
    [`notify/${TOKYO.locale}/Mars/Olympus_Mons`, { timezone: OWN.timezone, locale: TOKYO.locale }],
    [`notify/de_DE/${TOKYO.timezone}`, { timezone: TOKYO.timezone, locale: OWN.locale }],
    [`notify/de-DE-x-aaaaaaaa-bbbbbbbb-cccccccc-dddddddd/${TOKYO.timezone}`, { timezone: TOKYO.timezone, locale: OWN.locale }],
    [`notify/de%2DDE/Asia%2FTokyo`, OWN],
    [`notify/${TOKYO.locale};x=1/${TOKYO.timezone}!`, OWN],
    [`notify/${TOKYO.locale}/Asia/Tok%3Cyo`, { timezone: OWN.timezone, locale: TOKYO.locale }],
    [`notify/${TOKYO.locale}/a/b/c/d/e/f`, { timezone: OWN.timezone, locale: TOKYO.locale }],
    // A spelling Intl takes but the runtime's date functions do not: the session keeps the host's zone, and formats.
    [`notify/${TOKYO.locale}/asia/kolkata`, { timezone: OWN.timezone, locale: TOKYO.locale }],
  ];
  for (const [path, want] of cases) {
    const { page, said } = await open(running.url, path);
    assert.ok(said !== undefined, `the app's own line, with formatDate in it, is drawn: ${path}`);
    assert.deepEqual(held(page), want, path);
    assert.deepEqual({ timezone: said.zone, locale: said.locale }, want, `the session runs in what the host holds: ${path}`);
    page.close();
  }
});

test('a page that says nothing of its place has the host’s own, as before', async (t) => {
  const { running } = await start(t, { timeouts: { pageGraceMs: 0 } });
  for (const path of ['', 'notify']) {
    const { page, said } = await open(running.url, path);
    assert.deepEqual(held(page), OWN);
    assert.deepEqual({ timezone: said.zone, locale: said.locale }, OWN);
    page.close();
  }
});

test("two devices of one person and two people each keep their own place, and none changes another's", async (t) => {
  const { running } = await start(t, { people: [{ id: 'ana', name: 'Ana', devices: ['laptop', 'phone'] }, { id: 'ben', name: 'Ben' }] });
  const laptop = await open(addressOf(running, 'ana', 'laptop'), says(TOKYO));
  t.after(() => laptop.page.close());
  const phone = await open(addressOf(running, 'ana', 'phone'), says(PARIS));
  t.after(() => phone.page.close());
  const ben = await open(addressOf(running, 'ben'), 'notify');
  t.after(() => ben.page.close());
  assert.equal(laptop.said.zone, TOKYO.timezone);
  assert.equal(laptop.said.locale, TOKYO.locale);
  assert.equal(phone.said.zone, PARIS.timezone);
  assert.equal(phone.said.locale, PARIS.locale);
  assert.deepEqual({ timezone: ben.said.zone, locale: ben.said.locale }, OWN, 'a person whose page says nothing has the host’s own');
  // A second page of Ben's, in Tokyo: Ben's session follows it, and nobody else's moves.
  const ben2 = await HeadlessPage.open(addressOf(running, 'ben'), says(TOKYO));
  t.after(() => ben2.close());
  await saidWhere(ben.page, (s) => s.zone === TOKYO.timezone && s.locale === TOKYO.locale);
  assert.equal(saidOf(phone.page)!.zone, PARIS.timezone);
  assert.equal(saidOf(laptop.page)!.zone, TOKYO.timezone);
  assert.deepEqual(held(phone.page), PARIS);
});

test("a page that connects again with another place moves the living session and its other pages there, and what reads env is evaluated again", async (t) => {
  const { running, lines } = await start(t, { timeouts: { pageGraceMs: 60_000 } });
  const first = await open(running.url, says(TOKYO));
  assert.equal(first.said.opened, `${TOKYO.timezone} ${TOKYO.locale}`);
  // A reload: the page goes and comes back saying another place, within the grace period, so the session lives on.
  first.page.close();
  const second = await open(running.url, says(PARIS));
  t.after(() => second.page.close());
  assert.deepEqual(held(second.page), PARIS);
  const now = await saidWhere(second.page, (s) => s.zone === PARIS.timezone);
  assert.equal(now.locale, PARIS.locale);
  assert.equal(now.number, new Intl.NumberFormat(PARIS.locale).format(1234.5), 'formatNumber speaks the new language');
  assert.equal(now.opened, `${TOKYO.timezone} ${TOKYO.locale}`, 'the same session: the app was not opened again');
  assert.equal(lines.filter((l) => l.startsWith('a session opened for')).length, 1);
  // Another page of the same person on the same device, in Tokyo: the session follows the newest, and the page in Paris is told.
  const third = await HeadlessPage.open(running.url, says(TOKYO));
  t.after(() => third.close());
  await second.page.waitFor(() => second.page.host.some((m) => m.type === 'place' && m['timezone'] === TOKYO.timezone && m['locale'] === TOKYO.locale), 10_000, 'the new place');
  await saidWhere(second.page, (s) => s.zone === TOKYO.timezone && s.locale === TOKYO.locale && s.number === new Intl.NumberFormat(TOKYO.locale).format(1234.5));
});

test("a rule that fires with nobody present sees the host's own place, whatever the pages said", async (t) => {
  const definition = placeApp({
    capabilities: { clock: { contract: 'core:scheduler', description: 'Wakes the app at a time.' } },
    grants: { wakeMe: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Notes the hour while the app is closed.' } },
  });
  const state = definition['state'] as Record<string, unknown>;
  state['ruleSaw'] = { type: 'string', initial: '', scope: 'shared', description: 'Where the hourly rule ran.' };
  (definition['rules'] as Record<string, unknown>)['hourly'] = { description: 'Notes where it ran.', when: { every: 'PT1H' }, do: [{ set: 'state.ruleSaw', to: '=`${env.timezone} ${env.locale}`' }] };
  const view = ((definition['surfaces'] as Record<string, Record<string, Record<string, Record<string, Record<string, unknown>>>>>)['visual']!['views']!['home']!['body']!['children'] as Record<string, unknown>[]);
  view.push({ control: 'core:text', id: 'rule', props: { value: '=`rule ${state.ruleSaw}`' } });
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const { running, lines } = await start(t, { clock, timeouts: { pageGraceMs: 0 } }, definition);
  const page = await HeadlessPage.open(running.url, says(TOKYO));
  const sheet = await page.nextRequest('approve');
  const answer: Record<string, unknown> = {};
  for (const r of sheet['requests'] as { key: string }[]) answer[r.key] = {};
  await page.answer(sheet['id'], answer);
  await page.ready();
  assert.equal(saidOf(page)!.zone, TOKYO.timezone);
  page.close();
  for (let i = 0; i < 200 && !lines.includes('the app is running with no page open: it holds permission to run in the background'); i++) await new Promise((r) => setTimeout(r, 25));
  clock.advance(3_600_001);
  const again = await HeadlessPage.open(running.url, says(PARIS));
  t.after(() => again.close());
  await again.ready();
  const rule = await again.treeWhere((tree) => String(byId(tree, 'rule').props['value']) !== 'rule ');
  assert.equal(String(byId(rule, 'rule').props['value']), `rule ${OWN.timezone} ${OWN.locale}`);
  assert.equal(saidOf(again)!.zone, PARIS.timezone, 'while the page in Paris shows its own');
});
