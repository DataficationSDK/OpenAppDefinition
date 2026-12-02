/**
 * The pictures an app carries, in the desktop host: every door of a load
 * takes a document apart (the definition is refused, a registry document left
 * out, when the `data` of a picture breaks a rule or passes the sizes every
 * host accepts), the definition is measured without its pictures, the
 * files route serves a picture from the definition of the part that draws it,
 * and the download gives the file back with its pictures inside.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_BYTES, FLOOR_ASSET_COUNT, FLOOR_ASSET_DATA_CHARS, FLOOR_ASSETS_DATA_CHARS, decodeBase64, definitionSize, digestBytesSync, digestSync, encodeBase64, makeAssetEntry } from '@openappdefinition/core';
import type { AssetEntry } from '@openappdefinition/core';
import { HostError, loadSource, runApp } from '../src/index.ts';
import { CORE, addressOf, logger, raw, tempDir, writeApp } from './helpers.ts';
import { pictureApps } from '../../web/test/assets-fixture.ts';
import { gif, png, pngHeaderOnly, pngOfLength } from '../../core/test/pictures.ts';

type T = { after(fn: () => void | Promise<void>): void };

function entryOf(bytes: Uint8Array, withData = true): AssetEntry {
  const made = makeAssetEntry(bytes, { withData });
  if (!made.ok) throw new Error(made.message);
  return made.entry;
}

/** An entry made by hand, for a picture larger than `makeAssetEntry` makes one for. */
function pngEntry(bytes: Uint8Array): AssetEntry {
  return { type: 'image/png', digest: digestBytesSync(bytes), data: encodeBase64(bytes) };
}

/** A small app that shows its first picture, with the assets given. */
function app(assets: Record<string, unknown> | undefined, id = 'com.example.carried', extra: Record<string, unknown> = {}): Record<string, unknown> {
  const first = assets === undefined ? undefined : Object.keys(assets)[0];
  return {
    oad: '0.2',
    id,
    version: '1.0.0',
    meta: { name: 'Carried', description: 'Shows a picture it carries.' },
    uses: { catalogs: { core: CORE } },
    ...(assets === undefined ? {} : { assets }),
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: first === undefined ? { control: 'core:text', props: { value: 'No pictures.' } } : { control: 'core:image', props: { source: `asset:${first}`, alt: 'A picture' } } } } } },
    ...extra,
  };
}

/** Entries whose `data` breaks one rule each, and what the words say of each. */
function broken(): { what: string; name: string; entry: Record<string, unknown>; says: RegExp }[] {
  const good = entryOf(png(4, 4, [1, 2, 3]));
  const wide = pngHeaderOnly(5000, 20);
  return [
    { what: 'not base64', name: 'notBase', entry: { ...good, data: `${good.data!.slice(0, -4)}!!!!` }, says: /the picture "notBase" cannot be shown: data is not canonical base64/ },
    { what: 'another digest', name: 'otherDigest', entry: { ...good, digest: entryOf(png(4, 4, [9, 9, 9])).digest }, says: /the picture "otherDigest" cannot be shown: the bytes of data have the digest/ },
    { what: 'another type', name: 'otherType', entry: { ...good, type: 'image/gif' }, says: /the picture "otherType" cannot be shown: data is a PNG picture, so type is image\/png/ },
    { what: 'too many pixels', name: 'wide', entry: pngEntry(wide), says: /the picture "wide" cannot be shown: the picture is 5000 by 20 pixels; neither side may be more than 4096/ },
    { what: 'too large', name: 'heavy', entry: pngEntry(pngOfLength(FLOOR_ASSET_BYTES + 3)), says: /carries more pictures than this host takes: the data of heavy is 1048580 characters, 4 more than the 1048576 every host accepts/ },
  ];
}

/** Whether words hold any run of a picture's `data`. */
function holdsData(words: string, entries: Iterable<Record<string, unknown>>): boolean {
  for (const e of entries) {
    const data = typeof e['data'] === 'string' ? e['data'] : '';
    if (data.length >= 24 && (words.includes(data.slice(0, 24)) || words.includes(data.slice(-24)) || words.includes(data.slice(data.length >> 1, (data.length >> 1) + 24)))) return true;
  }
  return false;
}

async function refused(p: Promise<unknown>): Promise<HostError> {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  assert.ok(e instanceof HostError, `expected a HostError, got ${String(e)}`);
  return e;
}

test('the definition a load reads is refused, open or confined, when the data of a picture breaks a rule, and the words hold none of it', async (t) => {
  for (const b of broken()) {
    for (const confined of [false, true]) {
      const dir = tempDir(t);
      const path = writeApp(dir, app({ [b.name]: b.entry }));
      const e = await refused(loadSource({ definition: path, data: join(dir, 'data'), sample: false, ...(confined ? { confined: true } : {}) }));
      assert.equal(e.code, 'host.definition', b.what);
      assert.match(e.message, b.says, `${b.what}, confined ${confined}`);
      assert.equal(holdsData(`${e.message}\n${(e.warnings ?? []).join('\n')}`, [b.entry]), false, b.what);
    }
  }
});

test('a registry document whose picture data is bad is left out with a warning at every door, open and confined', async (t) => {
  const bad = broken();
  const four = Object.fromEntries(bad.slice(0, 4).map((b) => [b.name, b.entry]));
  const heavy = { [bad[4]!.name]: bad[4]!.entry };
  const entries = bad.map((b) => b.entry);
  for (const confined of [false, true]) {
    const options = confined ? { confined: true } : {};
    // Beside the app, and in a registry folder.
    const dir = tempDir(t);
    const reg = join(dir, 'reg');
    mkdirSync(reg);
    const path = writeApp(dir, app(undefined));
    writeApp(dir, app(four, 'com.example.stray'), 'stray');
    writeApp(reg, app(heavy, 'com.example.listed'), 'listed');
    const loaded = await loadSource({ definition: path, data: join(dir, 'data'), sample: false, registry: [reg], ...options });
    const warned = loaded.warnings.join('\n');
    assert.match(warned, /stray\.oad\.json" carries a picture this host cannot use: the picture "notBase" cannot be shown: .*; the picture "otherDigest" cannot be shown: .*; the picture "otherType" cannot be shown: .*; the picture "wide" cannot be shown: .*; it was left out/, `beside the app, confined ${confined}`);
    assert.match(warned, confined ? /listed\.oad\.json" carries more pictures than this host takes: the data of heavy is 1048580 characters/ : /"com\.example\.listed 1\.0\.0" in the registry directories carries more pictures than this host takes: the data of heavy is 1048580 characters/, `a registry folder, confined ${confined}`);
    assert.equal(loaded.registry.definition('com.example.stray', '1.0.0'), undefined);
    assert.equal(loaded.registry.definition('com.example.listed', '1.0.0'), undefined);
    assert.equal(holdsData(warned, entries), false);

    // Named by a source hint: the part is left out, so the app does not pass its checks, and the warning says why.
    const hinted = tempDir(t);
    mkdirSync(join(hinted, 'kid'));
    writeApp(join(hinted, 'kid'), app(four, 'com.example.kid'), 'kid');
    const parent = app(undefined, 'com.example.parent', { uses: { catalogs: { core: CORE }, definitions: { kid: { id: 'com.example.kid', version: '^1.0.0', source: './kid/kid.oad.json' } } }, parts: { kid: { definition: 'kid' } } });
    const e = await refused(loadSource({ definition: writeApp(hinted, parent), data: join(hinted, 'data'), sample: false, ...options }));
    assert.match((e.warnings ?? []).join('\n'), /the included definition "?[^"]*kid\.oad\.json" carries a picture this host cannot use: the picture "notBase" cannot be shown/);
    assert.equal(holdsData(`${e.message}\n${(e.warnings ?? []).join('\n')}`, entries), false);

    // Given by the caller (`included`).
    const given = tempDir(t);
    const withPart = { ...parent, uses: { catalogs: { core: CORE }, definitions: { kid: { id: 'com.example.kid', version: '^1.0.0' } } } };
    const g = await refused(loadSource({ definition: writeApp(given, withPart), data: join(given, 'data'), sample: false, included: [app(heavy, 'com.example.kid')], ...options }));
    assert.match((g.warnings ?? []).join('\n'), /the included definition "com\.example\.kid" carries more pictures than this host takes: the data of heavy is 1048580 characters, 4 more than the 1048576 every host accepts; it was left out/);
    assert.equal(holdsData(`${g.message}\n${(g.warnings ?? []).join('\n')}`, entries), false);
  }
});

test('the pictures of a definition are held to the sizes every host accepts, at their edges', async (t) => {
  const load = async (assets: Record<string, unknown>, name: string) => {
    const dir = tempDir(t);
    return loadSource({ definition: writeApp(dir, app(assets), name), data: join(dir, 'data'), sample: false });
  };
  const small = (n: number) => entryOf(png(1, 1, [n % 256, 3, 7]));
  const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, small(i)]));
  assert.equal((await load(many(FLOOR_ASSET_COUNT), 'count')).assetBytes.size, FLOOR_ASSET_COUNT);
  assert.match((await refused(load(many(FLOOR_ASSET_COUNT + 1), 'count-over'))).message, /carries more pictures than this host takes: the definition has 65 assets, 1 more than the 64 every host accepts/);

  const one = pngOfLength(FLOOR_ASSET_BYTES);
  assert.equal(encodeBase64(one).length, FLOOR_ASSET_DATA_CHARS);
  assert.equal((await load({ big: entryOf(one) }, 'each')).assetBytes.size, 1);
  assert.match((await refused(load({ big: pngEntry(pngOfLength(FLOOR_ASSET_BYTES + 3)) }, 'each-over'))).message, /the data of big is 1048580 characters, 4 more than the 1048576 every host accepts/);

  const third = ((FLOOR_ASSETS_DATA_CHARS - 2 * FLOOR_ASSET_DATA_CHARS) / 4) * 3;
  const atEdge = { a: entryOf(pngOfLength(FLOOR_ASSET_BYTES, 2, 2)), b: entryOf(pngOfLength(FLOOR_ASSET_BYTES, 3, 2)), c: entryOf(pngOfLength(third)) };
  assert.equal((await load(atEdge, 'total')).assetBytes.size, 3);
  assert.match((await refused(load({ ...atEdge, c: entryOf(pngOfLength(third + 3)) }, 'total-over'))).message, /the data of all assets together is 2621444 characters, 4 more than the 2621440 every host accepts/);
});

test('a definition is measured without the data of its pictures, against the host\'s own bound', async (t) => {
  const dir = tempDir(t);
  const definition = app({ big: entryOf(pngOfLength(500_000)) });
  const size = definitionSize(definition);
  assert.ok(size < 2000, 'the data is not counted');
  const path = writeApp(dir, definition);
  const taken = await loadSource({ definition: path, data: join(dir, 'data'), sample: false }, { definitionBytes: size });
  assert.equal(taken.assetBytes.size, 1);
  const over = await refused(loadSource({ definition: path, data: join(dir, 'data-2'), sample: false }, { definitionBytes: size - 1 }));
  assert.match(over.message, /^The definition file .*app\.oad\.json is [\d.]+ KB as compact JSON, more than the [\d.]+ KB this host takes\.$/);
});

test('a load keeps the bytes by digest and nothing it gives out holds them; a picture with no bytes is named in a warning', async (t) => {
  const apps = pictureApps();
  const dir = tempDir(t);
  const path = writeApp(dir, apps.parent);
  writeApp(dir, apps.kid, 'part');
  const loaded = await loadSource({ definition: path, data: join(dir, 'data'), sample: false });
  const parentAssets = apps.parent['assets'] as Record<string, AssetEntry>;
  const kidAssets = apps.kid['assets'] as Record<string, AssetEntry>;
  for (const e of [parentAssets['logo']!, parentAssets['sym']!, kidAssets['logo']!]) assert.deepEqual(loaded.assetBytes.get(e.digest), decodeBase64(e.data));
  assert.equal(loaded.assetBytes.size, 3);
  assert.equal(digestSync(loaded.definition), digestSync(apps.parent));
  const json = JSON.stringify({ definition: loaded.definition, part: loaded.linked.parts['kid']!.definition, registry: loaded.registry.documents() });
  assert.equal(json.includes('"data"'), false);
  const missing = loaded.warnings.filter((w) => /has no bytes here/.test(w));
  assert.deepEqual(missing, ['the picture "far" has no bytes here, so its alternative is shown in its place', 'the picture "none" has no bytes here, so its alternative is shown in its place']);

  const farDigest = Object.keys(apps.elsewhere)[0]!;
  const given = await loadSource({ definition: path, data: join(dir, 'data-2'), sample: false, assetSource: { get: (d) => (d === farDigest ? { type: 'image/png', bytes: decodeBase64(apps.elsewhere[d])! } : undefined) } });
  assert.deepEqual(given.warnings.filter((w) => /has no bytes here/.test(w)), ['the picture "none" has no bytes here, so its alternative is shown in its place']);
  // Bytes of another picture are not the asset's.
  const wrong = await loadSource({ definition: path, data: join(dir, 'data-3'), sample: false, assetSource: { get: () => ({ type: 'image/png', bytes: png(7, 5) }) } });
  assert.equal(wrong.warnings.filter((w) => /has no bytes here/.test(w)).length, 2);
});

/** A running app with the pictures of `pictureApps`, shared by Ana (the owner) and Ben. */
async function served(t: T, assetSource = true) {
  const apps = pictureApps();
  const dir = tempDir(t);
  const path = writeApp(dir, apps.parent);
  writeApp(dir, apps.kid, 'part');
  const { log } = logger();
  const options = { definition: path, data: join(dir, 'data'), log, sample: false as const, people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben', roles: [] as string[] }], ...(assetSource ? { assetSource: { get: (d: string) => (Object.hasOwn(apps.elsewhere, d) ? { type: 'image/png', bytes: decodeBase64(apps.elsewhere[d])! } : undefined) } } : {}) };
  const running = await runApp(options);
  t.after(() => running.close());
  await running.ready;
  const port = Number(new URL(running.url).port);
  const at = (person: string) => new URL(addressOf(running, person)).pathname;
  const get = async (person: string, rest: string) => {
    const r = await fetch(`http://127.0.0.1:${port}${at(person)}${rest}`);
    return { status: r.status, headers: r.headers, bytes: new Uint8Array(await r.arrayBuffer()) };
  };
  return { apps, dir, path, options, running, port, at, get };
}

test('the files route serves a picture from the definition of the part named in its address, to everyone the app is served to', async (t) => {
  const s = await served(t);
  const parentAssets = s.apps.parent['assets'] as Record<string, AssetEntry>;
  const kidAssets = s.apps.kid['assets'] as Record<string, AssetEntry>;
  for (const person of ['ana', 'ben']) {
    const own = await s.get(person, 'files/asset:logo');
    assert.equal(own.status, 200, person);
    assert.deepEqual(own.bytes, decodeBase64(parentAssets['logo']!.data));
    assert.equal(own.headers.get('content-type'), 'image/png');
    assert.equal(own.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(own.headers.get('cache-control'), 'no-store');
    assert.equal(own.headers.get('content-security-policy'), "sandbox; default-src 'none'; frame-ancestors 'none'");
    assert.equal(own.headers.get('content-disposition'), null);
    const part = await s.get(person, 'files/kid/asset%3Alogo');
    assert.equal(part.status, 200);
    assert.deepEqual(part.bytes, decodeBase64(kidAssets['logo']!.data));
    assert.equal(part.headers.get('content-type'), 'image/gif');
  }
  // A picture held elsewhere, through the asset source.
  const far = await s.get('ben', 'files/asset:far');
  assert.equal(far.status, 200);
  assert.equal(digestBytesSync(far.bytes), parentAssets['far']!.digest);
  // Unknown names and parts, a picture without bytes, and a part's picture asked of its parent, are as unknown as anything.
  const unknown = await raw(s.port, { path: `/${'x'.repeat(43)}/files/asset:logo` });
  for (const rest of ['files/asset:nothing', 'files/nobody/asset:logo', 'files/kid/asset:sym', 'files/asset:none', 'files/Kid/asset:logo', 'files/kid/kid/asset:logo', 'files/asset:Bad-name']) {
    const r = await raw(s.port, { path: `${s.at('ana')}${rest}` });
    assert.equal(r.status, 404, rest);
    assert.equal(r.body, unknown.body, rest);
  }
});

test('after an app is started in place of a running one, the same address gives the new picture', async (t) => {
  const s = await served(t);
  const before = await s.get('ana', 'files/asset:logo');
  const changed = structuredClone(s.apps.parent) as Record<string, unknown> & { assets: Record<string, AssetEntry> };
  const blue = gif(6, 4, [10, 20, 200]);
  changed.assets['logo'] = entryOf(blue);
  writeFileSync(s.path, JSON.stringify({ ...changed, version: '1.1.0' }, null, 2));
  const next = await runApp({ ...s.options, replaces: s.running });
  t.after(() => next.close());
  await next.ready;
  const after = await s.get('ana', 'files/asset:logo');
  assert.equal(after.status, 200);
  assert.notDeepEqual(after.bytes, before.bytes);
  assert.deepEqual(after.bytes, blue);
  assert.equal(after.headers.get('content-type'), 'image/gif');
});

test('the download gives the definition with its pictures inside, after its other members and before the copy of its part, which loads again with the same digest', async (t) => {
  const s = await served(t);
  const file = await raw(s.port, { path: `${s.at('ana')}download` });
  assert.equal(file.status, 200);
  const saved = JSON.parse(file.body) as Record<string, unknown> & { assets: Record<string, AssetEntry> };
  assert.deepEqual(Object.keys(saved).slice(-2), ['assets', 'included']);
  assert.deepEqual((saved['included'] as Record<string, unknown>[]).map((c) => c['id']), ['com.example.pictures.part']);
  assert.equal(digestSync(saved), digestSync(s.apps.parent));
  const parentAssets = s.apps.parent['assets'] as Record<string, AssetEntry>;
  assert.equal(saved.assets['logo']!.data, parentAssets['logo']!.data);
  assert.equal(saved.assets['sym']!.data, parentAssets['sym']!.data);
  assert.equal(saved.assets['far']!.data, Object.values(s.apps.elsewhere)[0], 'a picture held elsewhere is put inside');
  assert.equal(Object.hasOwn(saved.assets['none']!, 'data'), false, 'a picture with no bytes stays an entry without data');
  // A member is answered as at an unknown address.
  assert.equal((await raw(s.port, { path: `${s.at('ben')}download` })).status, 404);

  const again = tempDir(t);
  const path = join(again, 'saved.oad.json');
  writeFileSync(path, file.body);
  writeApp(again, s.apps.kid, 'part');
  const reloaded = await loadSource({ definition: path, data: join(again, 'data'), sample: false });
  assert.equal(digestSync(reloaded.definition), digestSync(s.apps.parent));
  for (const name of ['logo', 'sym', 'far']) assert.ok(reloaded.assetBytes.has(parentAssets[name]!.digest), name);

  // Without an asset source, the same download leaves that picture without data.
  const plain = await served(t, false);
  const bare = JSON.parse((await raw(plain.port, { path: `${plain.at('ana')}download` })).body) as { assets: Record<string, AssetEntry> };
  assert.equal(Object.hasOwn(bare.assets['far']!, 'data'), false);
  assert.equal(digestSync(bare), digestSync(s.apps.parent));
});
