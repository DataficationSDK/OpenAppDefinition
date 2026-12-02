/**
 * A file that carries copies of what it refers to (`included`): it loads and
 * runs alone, part and part of a part, with their pictures; a copy answers a
 * reference before anything found beside it; the copies are held to the
 * sizes in force and to the setting `maxIncluded`; nothing a file carries
 * reaches the registry; and a confined load reads no file for a copy.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_MAX_INCLUDED, MAX_INCLUDED_CEILING, decodeBase64, digestBytesSync, digestSync, encodeBase64, includedSize } from '@openappdefinition/core';
import type { AssetEntry } from '@openappdefinition/core';
import { HostError, MAX_INCLUDED_DEFINITIONS, definitionFileBytes, loadSource, runApp } from '../src/index.ts';
import { CORE, addressOf, logger, tempDir } from './helpers.ts';
import { carriedTrip, tripApps, writeSeparate } from './carried-fixture.ts';
import { pngOfLength } from '../../core/test/pictures.ts';

type T = { after(fn: () => void | Promise<void>): void };

/** Writes a definition alone into a new empty folder; returns its path. */
function alone(t: T, definition: unknown, name = 'trip.oad.json', indent = 2): string {
  const dir = tempDir(t);
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(definition, null, indent));
  return path;
}

async function refused(p: Promise<unknown>): Promise<HostError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof HostError, String(e));
    return e;
  }
  assert.fail('the load was not refused');
}

/** Every document the registry of a load holds, as `kind id@version`. */
function registryIds(registry: { documents(): Iterable<unknown> }): string[] {
  return [...registry.documents()].map((d) => `${String((d as { id?: unknown }).id)}@${String((d as { version?: unknown }).version)}`);
}

test('a carried file alone in an empty folder loads, with part and part of a part found in the file, and no copy in the registry', async (t) => {
  const carried = await carriedTrip();
  const path = alone(t, carried);
  const loaded = await loadSource({ definition: path, data: join(tempDir(t), 'data'), sample: false });
  const card = loaded.linked.parts['card']!;
  assert.equal(card.definition.id, 'com.example.trip.card');
  assert.equal(card.carried, true);
  assert.equal(card.parts['badge']?.definition.id, 'com.example.trip.badge');
  assert.equal(card.parts['badge']?.carried, true);
  assert.equal(loaded.linked.designCarried, true, 'the design system of its own came with the file');
  assert.deepEqual(loaded.warnings, []);
  // The registry holds the core catalog's documents and the app's own file, and nothing the file carries.
  const ids = registryIds(loaded.registry);
  for (const id of ['com.example.trip.card@1.0.0', 'com.example.trip.badge@1.0.0', 'com.example.trip.look@1.0.0']) assert.ok(!ids.includes(id), id);
  assert.ok(ids.includes('com.example.trip@1.0.0'));
  // The carried card's picture was taken apart: its bytes are held by digest, and no copy keeps its data.
  const photo = (card.definition.assets as Record<string, AssetEntry>)['photo']!;
  assert.equal(Object.hasOwn(photo, 'data'), false);
  const original = (tripApps().card['assets'] as Record<string, AssetEntry>)['photo']!;
  assert.deepEqual(loaded.assetBytes.get(photo.digest), decodeBase64(original.data!));
  for (const copy of (loaded.definition as unknown as { included: { assets?: Record<string, object> }[] }).included) {
    for (const a of Object.values(copy.assets ?? {})) assert.equal(Object.hasOwn(a, 'data'), false);
  }
  // The digest is the app's, with or without the copies.
  assert.equal(digestSync(loaded.definition), digestSync(tripApps().trip));
});

test('a carried file runs alone, and the carried part\'s picture is served from the part\'s own definition', async (t) => {
  const path = alone(t, await carriedTrip());
  const { log } = logger();
  const running = await runApp({ definition: path, data: join(tempDir(t), 'data'), sample: false, log, people: [{ id: 'ana', name: 'Ana' }] });
  t.after(() => running.close());
  assert.deepEqual(await running.ready, { ok: true });
  const port = Number(new URL(running.url).port);
  const at = new URL(addressOf(running, 'ana')).pathname;
  const r = await fetch(`http://127.0.0.1:${port}${at}files/card/asset%3Aphoto`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/gif');
  const original = (tripApps().card['assets'] as Record<string, AssetEntry>)['photo']!;
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), decodeBase64(original.data!));
});

test('a copy the file carries answers its reference before a higher fitting version in the folder, whose file is not read', async (t) => {
  const apps = tripApps();
  const carried = await carriedTrip(apps);
  const dir = tempDir(t);
  // A newer card beside the app, and another one the source hint names: the copy is still the one in use.
  const newer = { ...apps.card, version: '1.5.0', meta: { name: 'Newer card', description: 'Not the carried one.' } };
  mkdirSync(join(dir, 'parts'));
  writeFileSync(join(dir, 'parts', 'card.oad.json'), JSON.stringify(newer));
  writeFileSync(join(dir, 'newer.oad.json'), JSON.stringify({ ...newer, version: '1.6.0' }));
  const hinted = structuredClone(carried) as { uses: { definitions: Record<string, Record<string, unknown>> } };
  hinted.uses.definitions['card']!['source'] = './parts/card.oad.json';
  const path = join(dir, 'trip.oad.json');
  writeFileSync(path, JSON.stringify(hinted, null, 2));
  for (const confined of [false, true]) {
    const loaded = await loadSource({ definition: path, data: join(dir, 'data'), sample: false, confined });
    assert.equal(loaded.linked.parts['card']!.definition.version, '1.0.0', `confined: ${confined}`);
    assert.equal(loaded.linked.parts['card']!.carried, true);
    // The hint of the reference the copy answers was not followed: its file did not reach the registry.
    assert.ok(!registryIds(loaded.registry).includes('com.example.trip.card@1.5.0'), `confined: ${confined}`);
    // A document beside the app is read as before.
    assert.ok(registryIds(loaded.registry).includes('com.example.trip.card@1.6.0'));
  }
});

test('a confined load of a carried file reads no file for a copy, and holds its other bounds', async (t) => {
  const apps = tripApps();
  const carried = await carriedTrip(apps);
  const dir = tempDir(t);
  // Hints that lead outside the folder, or to an address, are passed over for a reference a copy answers, with no warning.
  const outside = structuredClone(carried) as { uses: { definitions: Record<string, Record<string, unknown>> } };
  outside.uses.definitions['card']!['source'] = '../../elsewhere/card.oad.json';
  const path = join(dir, 'trip.oad.json');
  writeFileSync(path, JSON.stringify(outside, null, 2));
  const loaded = await loadSource({ definition: path, data: join(dir, 'data'), sample: false, confined: true, within: dir.replace(/\/[^/]+$/, '') });
  assert.equal(loaded.linked.parts['card']!.carried, true);
  assert.deepEqual(loaded.warnings, []);
  // The confined load still refuses a sample outside the app's folder.
  const e = await refused(loadSource({ definition: path, data: join(dir, 'data'), sample: join(dir, '..', 'sample-data.json'), confined: true }));
  assert.equal(e.code, 'host.options');
});

test('the setting maxIncluded bounds the apps an app includes in all, carried or found, and the refusal says the number and how to raise it', async (t) => {
  const carried = await carriedTrip();
  const path = alone(t, carried);
  const data = join(tempDir(t), 'data');
  assert.equal(DEFAULT_MAX_INCLUDED, 16);
  assert.equal(MAX_INCLUDED_DEFINITIONS, MAX_INCLUDED_CEILING);
  // Two apps in all: the card and its badge.
  const one = await refused(loadSource({ definition: path, data, sample: false, maxIncluded: 1 }));
  assert.equal(one.code, 'host.definition');
  assert.match(one.message, /carries 2 apps in included, 1 more than the 1 this host takes \(the setting maxIncluded is 1, and --max-included raises it\)/);
  await loadSource({ definition: path, data, sample: false, maxIncluded: 2 });
  // Found in the folder, not carried: the same count.
  const dir = tempDir(t);
  const separate = writeSeparate(dir);
  const found = await refused(loadSource({ definition: separate, data, sample: false, maxIncluded: 1 }));
  assert.match(found.message, /includes 2 apps in all, counting the parts of its parts once each, 1 more than the 1 this host takes \(the setting maxIncluded is 1, and --max-included raises it\)/);
  await loadSource({ definition: separate, data, sample: false, maxIncluded: 2 });
  // The setting itself: a whole number from 0 to 1024.
  for (const bad of [-1, 1.5, 1025, Number.NaN, '3']) {
    const e = await refused(loadSource({ definition: separate, data, sample: false, maxIncluded: bad as number }));
    assert.equal(e.code, 'host.options');
    assert.match(e.message, /maxIncluded must be a whole number from 0 to 1024/);
  }
  // The caller's own list is held to it too.
  const listed = await refused(loadSource({ definition: separate, data, sample: false, maxIncluded: 1, included: [tripApps().card, tripApps().badge] }));
  assert.match(listed.message, /included lists 2 definitions, 1 more than the 1 this host takes/);
});

test('copies beyond each size in force are refused with words that name the size and by how much', async (t) => {
  const carried = await carriedTrip();
  const data = join(tempDir(t), 'data');
  // Bytes: the copies together, without the data of their pictures, against the bound on one definition.
  const bytes = includedSize(carried).bytes;
  const small = await refused(loadSource({ definition: alone(t, carried), data, sample: false }, { definitionBytes: bytes - 10 }));
  assert.match(small.message, /the copies the definition file .* carries in included are .* as compact JSON, .* more than the .* this host takes/);
  // Design systems: one more than maxIncluded.
  const looks = structuredClone(carried) as { included: Record<string, unknown>[] };
  const look = looks.included.find((c) => c['id'] === 'com.example.trip.look')!;
  for (let i = 0; i < 5; i++) looks.included.push({ ...look, version: `1.0.${i + 1}` });
  const designs = await refused(loadSource({ definition: alone(t, looks), data, sample: false, maxIncluded: 4 }));
  assert.match(designs.message, /carries [67] design systems in included, [12] more than the 5 this host takes: one for the app and one for each app it may include \(the setting maxIncluded is 4, and --max-included raises it\)/);
  // Pictures: all the data of the copies' pictures together beyond what every host accepts.
  const heavy = structuredClone(carried) as { included: Record<string, unknown>[] };
  const card = heavy.included.find((c) => c['id'] === 'com.example.trip.card')!;
  const assets = card['assets'] as Record<string, AssetEntry>;
  const photo = assets['photo']!;
  for (let i = 0; i < 70; i++) assets[`p${i}`] = { ...photo };
  const pictures = await refused(loadSource({ definition: alone(t, heavy), data, sample: false }));
  assert.match(pictures.message, /carries more pictures in the apps it includes than this host takes: the carried copies have 71 assets, 7 more than the 64 every host accepts/);
});

test('a hostile included is refused in bounded time: ten thousand entries, entries that are not objects, a copy naming itself', async (t) => {
  const carried = await carriedTrip();
  const data = join(tempDir(t), 'data');
  const started = Date.now();
  const many = { ...carried, included: Array.from({ length: 10_000 }, (_, i) => ({ oad: '0.2', id: `com.example.many${i}`, version: '1.0.0' })) };
  const e1 = await refused(loadSource({ definition: alone(t, many), data, sample: false }));
  assert.match(e1.message, /has 10000 entries in included, 9967 more than the 33 this host takes: 16 apps and 17 design systems \(the setting maxIncluded is 16, and --max-included raises it\)/);
  const junk = { ...carried, included: [...(carried['included'] as unknown[]), 1, 'two', null, [3]] };
  const e2 = await refused(loadSource({ definition: alone(t, junk), data, sample: false }));
  assert.match(e2.message, /does not pass its checks/);
  assert.match(e2.message, /included\.kind/);
  // A copy that names the app itself as its part: a cycle, refused as any cycle is.
  const self = structuredClone(carried) as { id: string; included: Record<string, unknown>[] };
  const card = self.included.find((c) => c['id'] === 'com.example.trip.card')!;
  card['uses'] = { ...(card['uses'] as object), definitions: { ...((card['uses'] as { definitions: object }).definitions), back: { id: 'com.example.trip.card', version: '^1.0.0' } } };
  card['parts'] = { ...(card['parts'] as object), back: { definition: 'back' } };
  const e3 = await refused(loadSource({ definition: alone(t, self), data, sample: false }));
  assert.match(e3.message, /does not pass its checks/);
  assert.ok(Date.now() - started < 20_000, 'refused in bounded time');
});

test('the largest definition file read makes room for the copies a file carries, derived from the sizes', async (t) => {
  const MiB = 1024 * 1024;
  // The app and its pictures, and the copies as large together as one more app with its pictures, each written with indentation.
  assert.equal(definitionFileBytes(2_621_440), 2 * (3 * 2_621_440 + 3 * MiB));
  // A file whose pictures, the app's and the copies', are each as large as every host accepts, written with indentation, is
  // read at a small bound on one definition: larger than the bound before copies were carried, within the one now.
  const limit = 64 * 1024;
  const picture = (n: number): AssetEntry => {
    const bytes = pngOfLength(780_000 + n);
    return { type: 'image/png', digest: digestBytesSync(bytes), data: encodeBase64(bytes) };
  };
  const apps = tripApps();
  apps.trip['assets'] = { ...(apps.trip['assets'] as object), big1: picture(1), big2: picture(2) };
  apps.card['assets'] = { ...(apps.card['assets'] as object), big3: picture(3), big4: picture(4) };
  const big = await carriedTrip(apps);
  const path = alone(t, big, 'trip.oad.json', 2);
  const size = statSync(path).size;
  assert.ok(size > 3 * limit + 3 * MiB, `the file, ${size} bytes, is larger than the bound before copies were carried`);
  assert.ok(size <= definitionFileBytes(limit));
  const loaded = await loadSource({ definition: path, data: join(tempDir(t), 'data'), sample: false }, { definitionBytes: limit });
  assert.equal(loaded.linked.parts['card']!.carried, true);
});

test('a part found in a registry folder that carries copies of its own keeps them to itself', async (t) => {
  const apps = tripApps();
  const dir = tempDir(t);
  const registry = join(dir, 'registry');
  mkdirSync(registry);
  // The card, carried form, in a registry folder: its badge comes from its own file.
  const { withIncluded } = await import('@openappdefinition/core');
  const { registryOf } = await import('./carried-fixture.ts');
  const card = withIncluded(apps.card, await registryOf(apps.badge));
  assert.ok(card.ok);
  writeFileSync(join(registry, 'card.oad.json'), JSON.stringify(card.definition));
  writeFileSync(join(registry, 'look.oaddesign.json'), JSON.stringify(apps.look));
  const app = { ...apps.trip, uses: { ...(apps.trip['uses'] as object), definitions: { card: { id: 'com.example.trip.card', version: '^1.0.0' } } } };
  const path = join(dir, 'app', 'trip.oad.json');
  mkdirSync(join(dir, 'app'));
  writeFileSync(path, JSON.stringify(app));
  const loaded = await loadSource({ definition: path, data: join(dir, 'data'), sample: false, registry: [registry] });
  const found = loaded.linked.parts['card']!;
  assert.equal(found.carried, undefined);
  assert.equal(found.parts['badge']!.carried, true);
  assert.ok(!registryIds(loaded.registry).includes('com.example.trip.badge@1.0.0'));
  // The badge's own document never answers another app: an app that names it directly does not find it.
  const other = { ...apps.trip, id: 'com.example.other', uses: { catalogs: { core: CORE }, definitions: { badge: { id: 'com.example.trip.badge', version: '^1.0.0' } } }, parts: { badge: { definition: 'badge' } }, assets: undefined };
  const otherPath = join(dir, 'app', 'other.oad.json');
  writeFileSync(otherPath, JSON.stringify(other));
  const e = await refused(loadSource({ definition: otherPath, data: join(dir, 'data2'), sample: false, registry: [registry] }));
  assert.match(e.message, /com\.example\.trip\.badge/);
});
