/**
 * Download writes the carried form: the app with a copy of every definition
 * its references reach and of the design systems they name, each with its
 * pictures, so that the one file opens alone. App info says, before the
 * press, how many apps the file will hold, or that it cannot hold them and
 * why.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestBytesSync, digestSync, encodeBase64, withIncluded } from '@openappdefinition/core';
import type { AssetEntry } from '@openappdefinition/core';
import { loadSource, runApp } from '../src/index.ts';
import { keptUnlessFailed } from '../src/run.ts';
import { HeadlessPage, addressOf, counterDefinition, examplePath, logger, raw, tempDir, writeApp } from './helpers.ts';
import { carriedTrip, registryOf, tripApps, writeSeparate } from './carried-fixture.ts';
import { gif } from '../../core/test/pictures.ts';

type T = { after(fn: () => void | Promise<void>): void };
const ANA = { id: 'ana', name: 'Ana' };

/** Runs the app at `path` for Ana, opens her page, and gives what App info's download part answers and the file saved. */
async function saved(t: T, path: string, options: { maxIncluded?: number; sample?: boolean } = {}): Promise<{ offered: unknown; body: string }> {
  const { log } = logger();
  const { sample, ...rest } = options;
  // With `sample`, the app's own sample data beside it, as `oad run` reads it.
  const running = await runApp({ definition: path, data: join(tempDir(t), 'data'), ...(sample === true ? {} : { sample: false as const }), log, people: [ANA], ...rest });
  t.after(() => running.close());
  const page = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => page.close());
  // An app that asks at load is allowed what it asks.
  await page.waitFor(() => page.open('approve').length > 0 || ['ready', 'failed', 'declined'].includes(String(page.status?.['state'])), 20_000, 'the sheet or the app');
  for (const req of page.open('approve')) await page.answer(req['id'], Object.fromEntries((req['requests'] as { key: string }[]).map((r) => [r.key, {}])));
  await page.ready();
  const offered = await page.info('download');
  assert.equal(offered.status, 200);
  const port = Number(new URL(running.url).port);
  const file = await raw(port, { path: `${new URL(addressOf(running, 'ana')).pathname}download` });
  assert.equal(file.status, 200);
  return { offered: offered.value, body: file.body };
}

/** Writes a file alone into a new empty folder; returns its path. */
function alone(t: T, text: string): string {
  const path = join(tempDir(t), 'saved.oad.json');
  writeFileSync(path, text);
  return path;
}

test('from separate files, Download writes the carried form with the digest of the app, and the file loads alone from an empty folder', async (t) => {
  const apps = tripApps();
  const path = writeSeparate(tempDir(t), apps);
  const { offered, body } = await saved(t, path);
  assert.deepEqual(offered, { name: 'com.example.trip.oad.json', included: 2, designs: 1 });
  const file = JSON.parse(body) as Record<string, unknown>;
  assert.deepEqual(file, await carriedTrip(apps));
  assert.equal(digestSync(file), digestSync(apps.trip));
  // Every copy carries its own pictures.
  const card = (file['included'] as Record<string, unknown>[]).find((c) => c['id'] === 'com.example.trip.card')!;
  assert.deepEqual(card['assets'], apps.card['assets']);
  const loaded = await loadSource({ definition: alone(t, body), data: join(tempDir(t), 'data'), sample: false });
  assert.equal(loaded.linked.parts['card']!.carried, true);
  assert.equal(loaded.linked.parts['card']!.parts['badge']!.carried, true);
  assert.deepEqual(loaded.warnings, []);
});

test('from a carried file, the file written again is byte for byte what withIncluded gives, and the same file', async (t) => {
  const first = await saved(t, writeSeparate(tempDir(t)));
  const again = await saved(t, alone(t, first.body));
  assert.deepEqual(again.offered, { name: 'com.example.trip.oad.json', included: 2, designs: 1 });
  assert.equal(again.body, first.body);
  const written = withIncluded(JSON.parse(first.body), await registryOf());
  assert.ok(written.ok);
  assert.equal(again.body, `${JSON.stringify(written.definition, null, 2)}\n`);
});

test('an app that includes nothing is offered as before, and one that includes one app says one', async (t) => {
  const counter = await saved(t, writeApp(tempDir(t), counterDefinition()));
  assert.deepEqual(counter.offered, { name: 'com.example.hostcounter.oad.json', included: 0 });
  assert.equal(Object.hasOwn(JSON.parse(counter.body), 'included'), false);
  const apps = tripApps();
  const dir = tempDir(t);
  writeFileSync(join(dir, 'badge.oad.json'), JSON.stringify(apps.badge));
  const card = await saved(t, writeApp(dir, apps.card, 'card'));
  assert.deepEqual(card.offered, { name: 'com.example.trip.card.oad.json', included: 1 });
});

test('what the file will hold is worked out once and kept, but a failure is not kept: the next reading works it out again', async () => {
  let tries = 0;
  const holds = keptUnlessFailed(async () => {
    tries++;
    if (tries === 1) throw new Error('the source of a picture could not be read');
    return { included: 2 };
  });
  // Two readings while the first try is under way share it, and both hear that it failed.
  const [a, b] = await Promise.allSettled([holds(), holds()]);
  assert.equal(a.status, 'rejected');
  assert.equal(b.status, 'rejected');
  assert.match(String((a as PromiseRejectedResult).reason), /could not be read/);
  assert.equal(tries, 1);
  // The next reading tries again, and what it works out is kept.
  assert.deepEqual(await holds(), { included: 2 });
  assert.deepEqual(await holds(), { included: 2 });
  assert.equal(tries, 2);
  // Work that throws before it returns a promise fails the reading the same way, and is not kept either.
  let calls = 0;
  const sync = keptUnlessFailed((): Promise<number> => {
    calls++;
    if (calls === 1) throw new Error('at once');
    return Promise.resolve(7);
  });
  await assert.rejects(sync(), /at once/);
  assert.equal(await sync(), 7);
  assert.equal(calls, 2);
});

test('when the copies cannot be carried together, the file is the app as before, and App info says why before the press', async (t) => {
  const apps = tripApps();
  // Each document within the sizes on its own, the copies' pictures together beyond them.
  const many = (n: number, from: number): Record<string, AssetEntry> => {
    const out: Record<string, AssetEntry> = {};
    for (let i = 0; i < n; i++) {
      const bytes = gif(2, 2, [from + i, 10, 10]);
      out[`p${i}`] = { type: 'image/gif', digest: digestBytesSync(bytes), data: encodeBase64(bytes) };
    }
    return out;
  };
  apps.card['assets'] = { ...(apps.card['assets'] as object), ...many(40, 0) };
  apps.badge['assets'] = many(30, 100);
  const path = writeSeparate(tempDir(t), apps);
  const { offered, body } = await saved(t, path);
  assert.equal((offered as { name: string }).name, 'com.example.trip.oad.json');
  assert.equal((offered as { included: number }).included, 0);
  assert.equal((offered as { notCarried: string }).notCarried, 'the apps it includes have 71 pictures together, 7 more than the 64 every host accepts');
  const file = JSON.parse(body) as Record<string, unknown>;
  assert.equal(Object.hasOwn(file, 'included'), false);
  assert.equal(digestSync(file), digestSync(apps.trip));
  assert.deepEqual(file['assets'], apps.trip['assets']);
});

test('App info names the catalog the file needs at hand, for Trip planner, and says the design system of Grid sketch', async (t) => {
  const trip = await saved(t, examplePath('trip-planner'), { sample: true });
  assert.deepEqual(trip.offered, { name: 'com.example.trip-planner.oad.json', included: 1, catalogs: ['com.example.finance'] });
  assert.deepEqual((JSON.parse(trip.body)['included'] as Record<string, unknown>[]).map((c) => c['id']), ['com.example.trip-savings']);
  const grid = await saved(t, examplePath('grid-sketch'), { sample: true });
  assert.deepEqual(grid.offered, { name: 'com.example.gridsketch.oad.json', included: 0, designs: 1 });
});

test('a limit the setting maxIncluded sets is said with the setting and how to raise it', async (t) => {
  // A reference no part draws: the load counts the parts drawn, the writer every definition a reference reaches.
  const apps = tripApps();
  const dir = tempDir(t);
  writeFileSync(join(dir, 'badge.oad.json'), JSON.stringify(apps.badge));
  const app = counterDefinition({ uses: { ...(counterDefinition()['uses'] as object), definitions: { badge: { id: 'com.example.trip.badge', version: '^1.0.0' } } } });
  const { offered, body } = await saved(t, writeApp(dir, app), { maxIncluded: 0 });
  assert.equal((offered as { included: number }).included, 0);
  assert.equal((offered as { notCarried: string }).notCarried, 'it includes more than 0 apps (the setting maxIncluded is 0, and --max-included raises it)');
  assert.equal(Object.hasOwn(JSON.parse(body), 'included'), false);
});
