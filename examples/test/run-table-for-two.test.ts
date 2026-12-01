/**
 * Table for two, driven end to end through the reference host: one card
 * with the restaurant's photo across the top, carried inside the app's own
 * file. It opens without asking for anything, on today, 7:30 PM and two
 * people; a person chooses a day, a time and how many people and asks for
 * the table, and the card says in one sentence what was asked for; the date
 * field takes today to 60 days ahead, and a day that has passed while the
 * card stood open is not sent; and the table asked for is kept when the app
 * is opened again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { assetsWithLocation, check, definitionDigestSync, digestBytesSync, decodeBase64, makeAssetEntry, pictureHasLocation, pictureShownSize, readPictureHeader, removePictureLocation, withoutAssetData } from '@openappdefinition/core';
import { main } from '@openappdefinition/cli';
import { loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { exampleDefinition, start } from './drive.ts';
import type { Page } from './drive.ts';

const PATH = exampleDefinition('table-for-two');
const TEXT = readFileSync(PATH, 'utf8');
const DEFINITION = JSON.parse(TEXT) as { assets: Record<string, Record<string, unknown>> };
/** Thursday 3 December 2026, at noon in UTC, the zone the reference host gives an app here. */
const CLOCK = '2026-12-03T12:00:00Z';

const DAY = { control: 'dateInput' };
const TIME = { control: 'choice', where: (n: { props: Record<string, unknown> }) => n.props['label'] === 'Time' };
const PEOPLE = { control: 'choice', where: (n: { props: Record<string, unknown> }) => n.props['label'] === 'People' };

/** The texts of the alerts the card shows, title and message. */
function alerts(page: Page): string[] {
  return page.findAll({ control: 'alert' }).map((n) => `${String(n.props['title'])}: ${String(n.props['message'])}`);
}

async function choose(page: Page, day: string, time: string, people: number): Promise<void> {
  assert.deepEqual(await page.input(DAY, day), { ok: true });
  assert.deepEqual(await page.input(TIME, time), { ok: true });
  assert.deepEqual(await page.input(PEOPLE, people), { ok: true });
}

test('the definition checks with no error and no warning, and its digest is the same with and without the photo’s data', async () => {
  const registry = await loadRegistryFromDirectory(new URL('../../catalogs', import.meta.url).pathname);
  const { ok, diagnostics } = check(JSON.parse(TEXT), registry);
  assert.equal(ok, true);
  assert.deepEqual(diagnostics.map((d) => `${d.severity} ${d.code} ${d.pointer}`), []);
  assert.equal(definitionDigestSync(withoutAssetData(DEFINITION)), definitionDigestSync(DEFINITION));
  assert.equal(Object.keys(DEFINITION).at(-1), 'assets', 'the pictures come last in the file');
});

test('the photo travels inside the file: a JPEG of 1280 by 720 pixels, with its credit and where it came from', () => {
  const hero = DEFINITION.assets['hero'] as Record<string, unknown>;
  assert.deepEqual(Object.keys(DEFINITION.assets), ['hero']);
  const bytes = decodeBase64(hero['data']);
  assert.ok(bytes !== undefined, 'the data is base64');
  assert.equal(bytes.length, 133_557);
  assert.equal(digestBytesSync(bytes), hero['digest']);
  const header = readPictureHeader(bytes);
  assert.deepEqual([header?.type, header?.width, header?.height], ['image/jpeg', 1280, 720]);
  assert.deepEqual([hero['type'], hero['width'], hero['height']], ['image/jpeg', 1280, 720]);
  assert.equal(hero['credit'], 'Photo: Mattes Boch, public domain, via Wikimedia Commons');
  assert.equal(hero['source'], 'https://commons.wikimedia.org/wiki/File:Spaghetti_alla_Carbonara.jpg');
});

test('the photo is not turned by an orientation, so the entry made of it today is the entry it carries: the same digest and the same sizes', () => {
  const hero = DEFINITION.assets['hero']!;
  const bytes = decodeBase64(hero['data'])!;
  assert.deepEqual(pictureShownSize(bytes), readPictureHeader(bytes));
  const made = makeAssetEntry(bytes);
  assert.ok(made.ok);
  assert.deepEqual(made.entry, { type: hero['type'], digest: hero['digest'], width: hero['width'], height: hero['height'] });
  assert.equal(hero['digest'], 'sha256-kSUfnWoEwY8aV1nGDNT--SXHWP_YXb2KNavY6dqo6ZQ');
});

test('the photo says nothing of where it was taken, so oad validate and oad asset list pass it with no warning', async () => {
  const bytes = decodeBase64(DEFINITION.assets['hero']!['data'])!;
  assert.equal(pictureHasLocation(bytes), false);
  assert.equal(removePictureLocation(bytes).bytes, bytes, 'there is nothing to remove');
  assert.deepEqual(assetsWithLocation(DEFINITION), []);
  const said = async (...argv: string[]): Promise<{ code: number; out: string }> => {
    let out = '';
    const code = await main(argv, { stdout: (t) => { out += t; }, stderr: (t) => { out += t; }, stdin: Readable.from([]), cwd: process.cwd(), isTTY: {}, env: {} });
    return { code, out };
  };
  const validated = await said('validate', '--strict', PATH);
  assert.equal(validated.code, 0, validated.out);
  assert.match(validated.out, /definition passes \(0 errors, 0 warnings\)/);
  const listed = await said('asset', 'list', PATH);
  assert.equal(listed.code, 0, listed.out);
  assert.doesNotMatch(listed.out, /warning/);
});

test('it opens on one card asking for nothing: the photo, the restaurant, today at 7:30 PM for two people, and nothing asked for yet', async (t) => {
  const app = await start(t, { example: 'table-for-two', clock: CLOCK });
  const page = app.page;
  assert.deepEqual(app.reviewed, [], 'nothing is asked as the app opens');
  assert.deepEqual(page.titles(), ['Trattoria Esempio']);
  const photo = page.get({ control: 'image' });
  assert.equal(photo.props['source'], 'asset:hero');
  assert.match(String(photo.props['alt']), /^A plate of spaghetti alla carbonara/);
  assert.equal(page.get(DAY).props['value'], '2026-12-03');
  assert.equal(page.get(TIME).props['value'], '19:30');
  assert.deepEqual((page.get(TIME).props['options'] as { label: string }[]).map((o) => o.label), ['6:00 PM', '6:30 PM', '7:00 PM', '7:30 PM', '8:00 PM', '8:30 PM', '9:00 PM', '9:30 PM']);
  assert.equal(page.get(PEOPLE).props['value'], 2);
  assert.equal(page.get({ control: 'form' }).props['submitLabel'], 'Ask for the table');
  assert.deepEqual(alerts(page), [], 'no line says a table was asked for');
});

test('choosing a day, a time and how many people and asking: the card says what was asked for, and a new request takes its place', async (t) => {
  const app = await start(t, { example: 'table-for-two', clock: CLOCK });
  const page = app.page;
  await choose(page, '2026-12-05', '20:30', 4);
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => alerts(p).length === 1, 'the line that confirms the request');
  assert.deepEqual(alerts(page), ['Table asked for: A table for 4 people on Saturday, December 5, 2026, at 8:30 PM.']);
  await choose(page, '2026-12-03', '18:00', 1);
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => alerts(p).some((a) => a.includes('1 person')), 'the new request');
  assert.deepEqual(alerts(page), ['Table asked for: A table for 1 person on Thursday, December 3, 2026, at 6:00 PM.']);
});

test('the date field offers today to 60 days ahead; a day that has passed while the card stood open is not sent, and the request before stands', async (t) => {
  const app = await start(t, { example: 'table-for-two', clock: CLOCK });
  const page = app.page;
  assert.equal(page.get(DAY).props['min'], '2026-12-03');
  assert.equal(page.get(DAY).props['max'], '2027-02-01');
  assert.equal((await page.input(DAY, '2026-12-02')).ok, false, 'a day before today is not taken');
  assert.equal((await page.input(DAY, '2027-02-02')).ok, false, 'a day more than 60 days ahead is not taken');
  await choose(page, '2026-12-24', '19:00', 2);
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => alerts(p).length === 1, 'the line that confirms the request');
  // Today is chosen, and the card stays open past midnight.
  await choose(page, '2026-12-03', '19:00', 2);
  app.advance('PT24H');
  await page.waitFor((p) => p.get(DAY).props['min'] === '2026-12-04', 'the next day');
  assert.deepEqual(await page.submit(), { ok: false, error: { code: 'action.invalidInput', message: 'some inputs in the form are not acceptable yet' } });
  assert.deepEqual(alerts(page), ['Table asked for: A table for 2 people on Thursday, December 24, 2026, at 7:00 PM.'], 'the request before stands');
  // A request that is right clears the refusal.
  await choose(page, '2027-02-02', '21:30', 6);
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => alerts(p).length === 1, 'the refusal to go');
  assert.deepEqual(alerts(page), ['Table asked for: A table for 6 people on Tuesday, February 2, 2027, at 9:30 PM.']);
});

test('the table asked for is kept when the app is opened again', async (t) => {
  const app = await start(t, { example: 'table-for-two', clock: CLOCK });
  await choose(app.page, '2026-12-11', '19:30', 3);
  assert.deepEqual(await app.page.submit(), { ok: true });
  await app.page.waitFor((p) => alerts(p).length === 1, 'the line that confirms the request');
  const later = await app.restart();
  assert.deepEqual(alerts(later.page), ['Table asked for: A table for 3 people on Friday, December 11, 2026, at 7:30 PM.']);
  assert.equal(later.page.get(PEOPLE).props['value'], 2, 'the choices start again; the request is what is kept');
});
