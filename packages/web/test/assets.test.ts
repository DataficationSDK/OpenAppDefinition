/**
 * The pictures an app carries, in the host that runs in a page: the door of
 * `mountLocalApp` refuses a document whose pictures break a rule or pass the
 * sizes every host accepts, `fileAccessFor` resolves `asset:<name>` in the
 * definition of the part that draws it, and the painter says which part that
 * is.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { FLOOR_ASSET_BYTES, FLOOR_ASSET_COUNT, FLOOR_ASSET_DATA_CHARS, FLOOR_ASSETS_DATA_CHARS, digestBytesSync, encodeBase64, makeAssetEntry } from '@openappdefinition/core';
import type { AssetEntry, Definition, Linked } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import { createShellRouter, fileAccessFor, mountLocalApp, webControls } from '../src/index.ts';
import { takeApartAssets } from '../src/assets.ts';
import { alice, registry } from './helpers.ts';
import { node, paint, settle, view } from './paint-helpers.ts';
import { gif, png, pngHeaderOnly, pngOfLength } from '../../core/test/pictures.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function entryOf(bytes: Uint8Array, withData = true): AssetEntry {
  const made = makeAssetEntry(bytes, { withData });
  if (!made.ok) throw new Error(made.message);
  return made.entry;
}

/** An entry made by hand, for a picture larger than `makeAssetEntry` makes one for. */
function pngEntry(bytes: Uint8Array): AssetEntry {
  return { type: 'image/png', digest: digestBytesSync(bytes), data: encodeBase64(bytes) };
}

/** An app that shows each of its assets in a `core:image`, with a part when `kid` is given. */
function pictures(assets: Record<string, unknown>, kid?: { id: string }): Definition {
  return {
    oad: '0.2',
    id: 'com.example.pictures',
    version: '1.0.0',
    meta: { name: 'Pictures', description: 'Shows pictures it carries.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, ...(kid === undefined ? {} : { definitions: { kid: { id: kid.id, version: '^1.0.0' } } }) },
    ...(kid === undefined ? {} : { parts: { kid: { definition: 'kid' } } }),
    assets,
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:stack', children: Object.keys(assets).slice(0, 3).map((name) => ({ control: 'core:image', props: { source: `asset:${name}`, alt: `Picture ${name}` } })) } } } } },
  } as unknown as Definition;
}

/** A part definition with its own assets. */
function part(id: string, assets: Record<string, unknown>): Definition {
  return { ...pictures(assets), id } as Definition;
}

/** Mounts `definition` in a page with a runtime host, as a person opens it. */
async function mountIn(definition: unknown, extra: Definition[] = []) {
  const w = new Window({ url: 'http://localhost/', width: 1000, height: 800 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const reg = registry();
  for (const d of extra) reg.add(d);
  const router = createShellRouter();
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  const set = providersFor({ definition: { oad: '0.2', id: 'x', version: '1.0.0' }, catalogs: {}, catalogLinks: new Map(), parts: {} } as unknown as Linked, { clock, interactions: router.interactions });
  const host = new Host({ registry: reg, providers: set.providers, approver: router.approver, clock, random: new SeededRandom(3), storage: new MemoryStorage(), controls: webControls, isHostReference: set.isHostReference });
  const container = doc.createElement('div');
  doc.body.append(container);
  const mounted = await mountLocalApp(container, { host, router, definition, load: { principal: alice, instance: 'pictures' }, files: set.files, registry: reg, activationDelayMs: 0, mode: 'light' });
  return { mounted, text: () => (mounted.shell.root.shadow as ShadowRoot).textContent ?? '' };
}

/** Documents whose `data` breaks one rule each, with what the words say. */
function broken(): { what: string; entry: Record<string, unknown>; says: RegExp }[] {
  const good = entryOf(png(4, 4, [1, 2, 3]));
  const wide = pngHeaderOnly(5000, 20);
  const heavy = pngOfLength(FLOOR_ASSET_BYTES + 3);
  return [
    { what: 'not base64', entry: { ...good, data: `${good.data!.slice(0, -4)}!!!!` }, says: /the picture "logo" cannot be shown: data is not canonical base64/ },
    { what: 'another digest', entry: { ...good, digest: entryOf(png(4, 4, [9, 9, 9])).digest }, says: /the picture "logo" cannot be shown: the bytes of data have the digest/ },
    { what: 'another type', entry: { ...good, type: 'image/gif' }, says: /the picture "logo" cannot be shown: data is a PNG picture, so type is image\/png/ },
    { what: 'too many pixels', entry: { type: 'image/png', digest: digestBytesSync(wide), data: encodeBase64(wide) }, says: /the picture "logo" cannot be shown: the picture is 5000 by 20 pixels/ },
    { what: 'too large', entry: pngEntry(heavy), says: /carries more pictures than this host takes: the data of logo is 1048580 characters, 4 more than the 1048576 every host accepts/ },
  ];
}

test('mountLocalApp refuses a definition whose picture data breaks a rule, naming the picture, and never repeats its data', async () => {
  for (const b of broken()) {
    const entry = b.entry;
    const { mounted, text } = await mountIn(pictures({ logo: entry }));
    assert.equal(mounted.app, undefined, b.what);
    assert.equal(mounted.loaded.ok, false, b.what);
    const message = mounted.loaded.ok ? '' : mounted.loaded.error.message;
    assert.match(message, b.says, b.what);
    const data = String(entry['data']);
    for (const words of [message, text()]) {
      assert.equal(words.includes(data.slice(0, 24)), false, `${b.what}: the words hold none of the data`);
      assert.equal(words.includes(data.slice(-24)), false, `${b.what}: the words hold none of the data`);
    }
    assert.match(text(), /did not open/);
    await mounted.dispose();
  }
});

test('mountLocalApp refuses an included definition whose picture data breaks a rule, naming the included app', async () => {
  const good = entryOf(png(2, 2));
  const kid = part('com.example.kid', { logo: { ...good, type: 'image/jpeg' } });
  const { mounted } = await mountIn(pictures({ logo: good }, kid), [kid]);
  assert.equal(mounted.app, undefined);
  const message = mounted.loaded.ok ? '' : mounted.loaded.error.message;
  assert.match(message, /^The included app "com\.example\.kid" carries a picture this host cannot use: the picture "logo" cannot be shown: data is a PNG picture/);
  assert.equal(message.includes(good.data!.slice(0, 24)), false);
  await mounted.dispose();
});

test('the sizes every host accepts, at their edges: count, each picture, and all together', () => {
  const small = (n: number) => entryOf(png(1, 1, [n % 256, (n >> 8) % 256, 7]));
  const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, small(i)]));
  assert.equal(takeApartAssets(pictures(many(FLOOR_ASSET_COUNT))).ok, true);
  const tooMany = takeApartAssets(pictures(many(FLOOR_ASSET_COUNT + 1)));
  assert.equal(tooMany.ok, false);
  assert.match(!tooMany.ok ? tooMany.message : '', /has 65 assets, 1 more than the 64 every host accepts/);

  const one = pngOfLength(FLOOR_ASSET_BYTES);
  assert.equal(encodeBase64(one).length, FLOOR_ASSET_DATA_CHARS);
  assert.equal(takeApartAssets(pictures({ big: entryOf(one) })).ok, true);
  // Three bytes more are four characters more.
  const over = takeApartAssets(pictures({ big: pngEntry(pngOfLength(FLOOR_ASSET_BYTES + 3)) }));
  assert.equal(over.ok, false);
  assert.match(!over.ok ? over.message : '', /the data of big is 1048580 characters, 4 more than the 1048576 every host accepts/);

  // Two of the largest and one of half that are all that together may be.
  const half = (FLOOR_ASSETS_DATA_CHARS - 2 * FLOOR_ASSET_DATA_CHARS) / 4 * 3;
  const atEdge = { a: entryOf(pngOfLength(FLOOR_ASSET_BYTES, 2, 2)), b: entryOf(pngOfLength(FLOOR_ASSET_BYTES, 3, 2)), c: entryOf(pngOfLength(half)) };
  assert.equal(takeApartAssets(pictures(atEdge)).ok, true);
  const beyond = takeApartAssets(pictures({ ...atEdge, c: entryOf(pngOfLength(half + 3)) }));
  assert.equal(beyond.ok, false);
  assert.match(!beyond.ok ? beyond.message : '', /all assets together is 2621444 characters, 4 more than the 2621440 every host accepts/);
});

test('mountLocalApp opens an app with 64 pictures and refuses one with 65, saying the sizes', async () => {
  const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, entryOf(png(1, 1, [i, 0, 0]))]));
  const fits = await mountIn(pictures(many(64)));
  assert.notEqual(fits.mounted.app, undefined);
  await fits.mounted.dispose();
  const over = await mountIn(pictures(many(65)));
  assert.equal(over.mounted.app, undefined);
  assert.match(over.text(), /carries more pictures than this host takes: the definition has 65 assets, 1 more than the 64 every host accepts/);
  await over.mounted.dispose();
});

test('mountLocalApp loads the definition without picture data and shows each part its own picture', async () => {
  const red = entryOf(png(3, 2, [220, 20, 20]));
  const blue = entryOf(gif(5, 4, [20, 20, 220]));
  const kid = part('com.example.kid', { logo: blue });
  const parent = pictures({ logo: red }, kid);
  const body = parent.surfaces!.visual!.views!['home']!.body as { children: unknown[] };
  body.children.push({ part: 'kid', view: 'home' });
  (kid as unknown as { exports: unknown }).exports = { views: ['home'] };
  const made: string[] = [];
  const create = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob: Blob) => {
    const u = create(blob);
    made.push(u);
    return u;
  };
  const { mounted } = await mountIn(parent, [kid]);
  assert.ok(mounted.app !== undefined, mounted.loaded.ok ? '' : mounted.loaded.error.message);
  assert.equal(Object.hasOwn(mounted.app.linked.definition.assets!['logo']!, 'data'), false);
  assert.equal(Object.hasOwn(mounted.app.linked.parts['kid']!.definition.assets!['logo']!, 'data'), false);
  await mounted.session?.settled();
  // The page made an address for each picture; a page without a picture decoder (this one) then shows the alternative.
  for (let i = 0; i < 50 && made.length < 2; i++) await settle(2);
  assert.equal(made.length, 2);
  const types = await Promise.all(made.map(async (s) => (await (await fetch(s)).blob()).type));
  assert.deepEqual(types.sort(), ['image/gif', 'image/png']);
  await mounted.dispose();
  URL.createObjectURL = create;
  // The addresses are released when the mount ends.
  for (const s of made) await assert.rejects(fetch(s));
});

/** An app whose part (with its own picture) comes in the app's own file, in `included`. */
function carriedPictures(): { parent: Definition; kid: Definition; red: AssetEntry; blue: AssetEntry } {
  const red = entryOf(png(3, 2, [220, 20, 20]));
  const blue = entryOf(gif(5, 4, [20, 20, 220]));
  const kid = part('com.example.carriedkid', { logo: blue });
  (kid as unknown as { exports: unknown }).exports = { views: ['home'] };
  const parent = pictures({ logo: red }, kid);
  (parent.surfaces!.visual!.views!['home']!.body as { children: unknown[] }).children.push({ part: 'kid', view: 'home' });
  (parent as unknown as { included: unknown[] }).included = [kid];
  return { parent, kid, red, blue };
}

test('takeApartAssets takes the pictures of the copies a file carries apart with its own, keeping every member and entry in its place', () => {
  const { parent, blue, red } = carriedPictures();
  const design = { oadDesign: '0.2', id: 'com.example.look', version: '1.0.0', tokens: {} };
  const withMore = { ...parent, included: [...(parent as unknown as { included: unknown[] }).included, design, 7] };
  const taken = takeApartAssets(withMore);
  assert.ok(taken.ok);
  assert.deepEqual(Object.keys(taken.definition), Object.keys(withMore));
  const included = (taken.definition as unknown as { included: unknown[] }).included;
  assert.equal(included.length, 3);
  assert.equal(Object.hasOwn((included[0] as Definition).assets!['logo']!, 'data'), false);
  assert.equal(included[1], design, 'a design system passes as it is');
  assert.equal(included[2], 7, 'an entry that is no document is left for the checks');
  assert.ok(taken.bytes.has(blue.digest) && taken.bytes.has(red.digest));
  // The input is untouched.
  assert.equal(Object.hasOwn((withMore.included[0] as Definition).assets!['logo']!, 'data'), true);
  // A copy whose picture breaks a rule is refused by its id; the copies' pictures together are held to the sizes every host accepts.
  const bad = { ...parent, included: [{ ...(withMore.included[0] as object), assets: { logo: { ...blue, type: 'image/png' } } }] };
  const refused = takeApartAssets(bad);
  assert.match(refused.ok ? '' : refused.message, /^The app carries the included app "com\.example\.carriedkid" with a picture this host cannot use: the picture "logo" cannot be shown: data is a GIF picture/);
  const small = (n: number) => entryOf(png(1, 1, [n % 256, 3, 7]));
  const heavy = { ...parent, included: [part('com.example.a', Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, small(i)]))), part('com.example.b', Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`q${i}`, small(100 + i)])))] };
  const over = takeApartAssets(heavy);
  assert.match(over.ok ? '' : over.message, /^The app carries more pictures in the apps it includes than this host takes: the carried copies have 70 assets, 6 more than the 64 every host accepts together\.$/);
});

test('mountLocalApp opens a file that carries its part alone, and shows the carried part its own picture', async () => {
  const { parent } = carriedPictures();
  const made: string[] = [];
  const create = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob: Blob) => {
    const u = create(blob);
    made.push(u);
    return u;
  };
  // Nothing but the core catalog in the registry: the part comes from the file.
  const { mounted } = await mountIn(parent);
  assert.ok(mounted.app !== undefined, mounted.loaded.ok ? '' : mounted.loaded.error.message);
  assert.equal(mounted.app.linked.parts['kid']!.carried, true);
  assert.equal(Object.hasOwn(mounted.app.linked.parts['kid']!.definition.assets!['logo']!, 'data'), false);
  await mounted.session?.settled();
  for (let i = 0; i < 50 && made.length < 2; i++) await settle(2);
  const types = await Promise.all(made.map(async (s) => (await (await fetch(s)).blob()).type));
  assert.deepEqual(types.sort(), ['image/gif', 'image/png']);
  await mounted.dispose();
  URL.createObjectURL = create;
});

/** A stand-in app: what `fileAccessFor` reads of one, its linked tree of definitions. */
function fakeApp(root: Record<string, unknown>, kid: Record<string, unknown>): never {
  const l = (assets: Record<string, unknown>, parts: Record<string, unknown> = {}) => ({ definition: { assets }, parts, catalogs: {}, catalogLinks: new Map() });
  return { ref: { app: 'a', instance: 'i' }, session: { person: null }, linked: l(root, { kid: l(kid) }) } as never;
}

test('fileAccessFor resolves an asset in the drawing part\'s own definition, keyed by part and value', async () => {
  const red = png(2, 2, [255, 0, 0]);
  const green = png(2, 2, [0, 255, 0]);
  const rootLogo = entryOf(red, false);
  const kidLogo = entryOf(green, false);
  const missing = entryOf(png(1, 1, [7, 7, 7]), false);
  const access = fileAccessFor(undefined, fakeApp({ logo: rootLogo, nobytes: missing }, { logo: kidLogo }), { addresses: 'data', assetBytes: new Map([[rootLogo.digest, red], [kidLogo.digest, green]]) });
  assert.equal(await access.url('asset:logo'), `data:image/png;base64,${encodeBase64(red)}`);
  assert.equal(await access.url('asset:logo', { part: [] }), `data:image/png;base64,${encodeBase64(red)}`);
  assert.equal(await access.url('asset:logo', { part: ['kid'] }), `data:image/png;base64,${encodeBase64(green)}`);
  assert.equal(await access.url('asset:nobytes'), undefined, 'an asset with no bytes has no address');
  assert.equal(await access.url('asset:nobytes', { part: ['kid'] }), undefined, 'a part never shows its parent\'s pictures');
  assert.equal(await access.url('asset:logo', { part: ['nobody'] }), undefined, 'an unknown part has no pictures');
  assert.equal(await access.url('asset:unknown'), undefined);
  assert.equal(await access.url('asset:Not-a-name'), undefined);
  assert.equal(access.add, undefined, 'without a store no file can be added');
  access.dispose();
  assert.equal(await access.url('asset:logo'), undefined, 'nothing is given after dispose');
});

test('fileAccessFor checks the bytes an asset source gives against the entry, once for each digest', async () => {
  const red = png(2, 2, [255, 0, 0]);
  const asGif = gif(2, 2);
  const rootLogo = entryOf(red, false);
  const typed = { ...entryOf(asGif, false), type: 'image/png' as const };
  const asked: string[] = [];
  const answers = new Map<string, Uint8Array>([[rootLogo.digest, red], [typed.digest, asGif]]);
  const source = { get: async (digest: string) => (asked.push(digest), answers.has(digest) ? { type: 'image/png', bytes: answers.get(digest)! } : undefined) };
  const wrong = { ...entryOf(png(3, 3), false) };
  answers.set(wrong.digest, red);
  const access = fileAccessFor(undefined, fakeApp({ logo: rootLogo, typed, wrong }, { logo: rootLogo }), { assetSource: source });
  const first = await access.url('asset:logo');
  assert.ok(typeof first === 'string' && first.startsWith('blob:'));
  assert.equal((await (await fetch(first)).blob()).type, 'image/png');
  const inPart = await access.url('asset:logo', { part: ['kid'] });
  assert.ok(typeof inPart === 'string' && inPart !== first, 'the part has its own address');
  assert.equal(await access.url('asset:wrong'), undefined, 'bytes of another digest are not shown');
  assert.equal(await access.url('asset:typed'), undefined, 'bytes of another type than the entry says are not shown');
  assert.equal(asked.filter((d) => d === rootLogo.digest).length, 1, 'the source is asked once for a digest');
  access.dispose();
  await assert.rejects(fetch(first));
});

test('the painter tells a host the part of the image it draws', async () => {
  const seen: { uri: string; part: readonly string[] | undefined }[] = [];
  const files = { url: (uri: string, from?: { part: readonly string[] }) => (seen.push({ uri, part: from?.part }), undefined) };
  const p = paint(
    view(node('stack', {}, { key: '/root', children: [node('image', { source: 'asset:logo', alt: 'Own' }, { key: '/a' }), node('image', { source: 'asset:logo', alt: 'Part' }, { key: '/kid/a', part: ['kid'] })] })),
    { files },
  );
  await settle();
  assert.deepEqual(seen, [
    { uri: 'asset:logo', part: [] },
    { uri: 'asset:logo', part: ['kid'] },
  ]);
  await p.close();
});

