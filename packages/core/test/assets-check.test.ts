import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FLOOR_ASSET_BYTES,
  FLOOR_ASSET_COUNT,
  appendHistory,
  beyondFloor,
  check,
  checkAssetData,
  definitionDigest,
  digestBytesSync,
  digestSync,
  encodeBase64,
  link,
  makeAssetEntry,
  replayHistory,
  splitAssets,
  verifyDerivedFrom,
  withoutAssetData,
} from '../src/index.ts';
import type { Diagnostic, History, MemoryRegistry } from '../src/index.ts';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectories } from '../src/node.ts';
import { everyPicture, gif, jpeg, png, pngOfLength } from './pictures.ts';

type Def = Record<string, unknown>;

async function registryWith(...definitions: Def[]): Promise<MemoryRegistry> {
  const registry = await loadRegistryFromDirectories([CORE_CATALOG_DIRECTORY]);
  for (const d of definitions) registry.add(d as never);
  return registry;
}

function entry(bytes: Uint8Array, withData = true): Def {
  const made = makeAssetEntry(bytes, { withData });
  assert.ok(made.ok);
  return { ...made.entry };
}

const image = (source: unknown): Def => ({ control: 'core:image', props: { source, alt: 'A picture.' } });
const canvas = (scene: unknown): Def => ({ control: 'core:canvas', props: { label: 'Board', scene } });
const group = (...children: Def[]): Def => ({ control: 'core:stack', children });

function app(body: Def, assets?: Def, extra: Def = {}): Def {
  return {
    oad: '0.2',
    id: 'com.example.pictures',
    version: '1.0.0',
    meta: { name: 'Pictures', description: 'Shows pictures.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    ...(assets !== undefined ? { assets } : {}),
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body } } } },
    ...extra,
  };
}

async function diagnose(doc: Def, ...others: Def[]): Promise<string[]> {
  return check(doc, await registryWith(...others)).diagnostics.map((d) => `${d.code} ${d.pointer}`);
}

const logo = entry(png(4, 4));
const sprite = entry(gif(2, 2), false);

test('a definition that carries pictures, and one that names a picture it does not carry, is valid', async () => {
  const scene = [{ kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'asset:sprite' }];
  assert.deepEqual(await diagnose(app(group(image('asset:logo'), canvas(scene)), { logo, sprite })), []);
  // Every type and every WebP form, with and without data.
  const all = Object.fromEntries(everyPicture().flatMap((p, i) => [[`p${i}`, entry(p.bytes)], [`q${i}`, entry(p.bytes, false)]]));
  assert.deepEqual(await diagnose(app(group(...Object.keys(all).map((n) => image(`asset:${n}`))), all)), []);
});

test('each rule for the bytes an asset carries is reported at its member', async () => {
  const shown = image('asset:logo');
  const report = (e: Def): Promise<string[]> => diagnose(app(shown, { logo: e }));
  assert.deepEqual(await report({ ...logo, data: 'AAA' }), ['asset.dataInvalid /assets/logo/data', 'schema.invalid /assets/logo/data']);
  assert.deepEqual(await report({ ...logo, digest: digestBytesSync(png(5, 5)) }), ['asset.digestMismatch /assets/logo/digest']);
  const text = new TextEncoder().encode('plain text');
  assert.deepEqual(await report({ type: 'image/png', digest: digestBytesSync(text), data: encodeBase64(text) }), ['asset.unrecognized /assets/logo/data']);
  assert.deepEqual(await report({ ...logo, type: 'image/webp' }), ['asset.typeMismatch /assets/logo/type']);
  assert.deepEqual(await report({ ...logo, width: 3 }), ['asset.sizeMismatch /assets/logo/width']);
  assert.deepEqual(await report({ ...logo, height: 5 }), ['asset.sizeMismatch /assets/logo/height']);
  const huge = png(1, 1);
  huge.set([0, 0, 0x13, 0x88], 16); // 5,000 wide
  assert.deepEqual(await report({ type: 'image/png', digest: digestBytesSync(huge), data: encodeBase64(huge) }), ['asset.tooLarge /assets/logo/data']);
});

test('a literal asset: value that names no entry is an error, wherever it is in a remote prop', async () => {
  assert.deepEqual(await diagnose(app(image('asset:logos'), { logo })), ['asset.unused /assets/logo', 'asset.unknown /surfaces/visual/views/home/body/props/source']);
  assert.deepEqual(await diagnose(app(image('asset:logo'))), ['asset.unknown /surfaces/visual/views/home/body/props/source']);
  assert.deepEqual(await diagnose(app(image('asset:Not-a-name'), { logo })), ['asset.unused /assets/logo', 'asset.unknown /surfaces/visual/views/home/body/props/source']);
  const scene = [{ kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'asset:missing' }];
  assert.deepEqual(await diagnose(app(canvas(scene), { logo })), ['asset.unused /assets/logo', 'asset.unknown /surfaces/visual/views/home/body/props/scene/0/source']);
  // Outside a remote prop, and escaped with ==, the text is just text.
  assert.deepEqual(await diagnose(app(group(image('asset:logo'), { control: 'core:text', props: { value: 'asset:nothing' } }, image('==asset:nothing')), { logo })), []);
  // An entry whose name is also a name on Object.prototype is still an entry, and one without it is not found through the prototype.
  assert.deepEqual(await diagnose(app(image('asset:constructor'), { constructor: logo })), []);
  assert.deepEqual(await diagnose(app(image('asset:constructor'), { logo })), ['asset.unused /assets/logo', 'asset.unknown /surfaces/visual/views/home/body/props/source']);
});

test('an asset no literal names is a warning, unless an expression in a remote prop could name it', async () => {
  assert.deepEqual(await diagnose(app(image('asset:logo'), { logo, sprite })), ['asset.unused /assets/sprite']);
  const computed = app(group(image('asset:logo'), canvas('=state.scene')), { logo, sprite }, { state: { scene: { type: 'core:Shape[]', initial: [] } } });
  assert.deepEqual(await diagnose(computed), []);
  const inside = [{ kind: 'image', x: 0, y: 0, width: 1, height: 1, source: "=state.lit ? 'asset:logo' : 'asset:sprite'" }];
  assert.deepEqual(await diagnose(app(canvas(inside), { logo, sprite }, { state: { lit: { type: 'boolean', initial: true } } })), []);
  // A definition with no screen at all shows none of its assets.
  const headless = { ...app(image('asset:logo'), { logo }) };
  delete headless['surfaces'];
  assert.deepEqual(await diagnose(headless), ['asset.unused /assets/logo']);
});

test('the sizes every host accepts are warnings, each at what passed them', async () => {
  const many = Object.fromEntries(Array.from({ length: FLOOR_ASSET_COUNT + 1 }, (_, i) => [`p${i}`, { ...sprite }]));
  assert.deepEqual(await diagnose(app(canvas('=[]'), many)), ['asset.countBeyondFloor /assets']);
  const bigBytes = pngOfLength(FLOOR_ASSET_BYTES + 1);
  const big = { type: 'image/png', digest: digestBytesSync(bigBytes), width: 2, height: 2, data: encodeBase64(bigBytes) };
  const result = check(app(image('asset:big'), { big }), await registryWith());
  assert.deepEqual(result.diagnostics.map((d) => [d.code, d.pointer, d.severity]), [['asset.dataBeyondFloor', '/assets/big/data', 'warning']]);
  assert.equal(result.ok, true);
  const partBytes = pngOfLength(FLOOR_ASSET_BYTES - 1);
  const part = { type: 'image/png', digest: digestBytesSync(partBytes), data: encodeBase64(partBytes) };
  assert.deepEqual(await diagnose(app(group(image('asset:a'), image('asset:b'), image('asset:c'), image('asset:d')), { a: { ...part }, b: { ...part }, c: { ...part }, d: { ...part } })), ['asset.totalBeyondFloor /assets']);
  const long = app(image('asset:logo'), { logo });
  long['meta'] = { name: 'Long', description: 'x'.repeat(2_621_440) };
  assert.deepEqual(await diagnose(long), ['document.beyondFloor ']);
});

test('the egress walk takes an asset: value for neither an address nor a value that cannot be loaded', async () => {
  const web = {
    capabilities: { img: { contract: 'core:http', description: 'Pictures from the web.', config: { origin: 'https://img.example' } } },
    grants: { pics: { capability: 'img', scopes: ['http.read'], reason: 'Show pictures.' } },
  };
  assert.deepEqual(await diagnose(app(image('asset:logo'), { logo })), []);
  assert.deepEqual(await diagnose(app(group(image('asset:logo'), image('https://img.example/a.png')), { logo }, web)), []);
  // The walk still reports a web address the app may not load, beside an asset.
  assert.deepEqual(await diagnose(app(group(image('asset:logo'), image('https://other.example/a.png')), { logo }, web)), ['egress.originMismatch /surfaces/visual/views/home/body/children/1/props/source']);
  assert.deepEqual(await diagnose(app(group(image('asset:logo'), image('https://img.example/a.png')), { logo })), ['egress.ungranted /surfaces/visual/views/home/body/children/1/props/source']);
});

function part(assets: Def, view: Def, version = '1.0.0'): Def {
  return {
    oad: '0.2',
    id: 'com.example.gallery',
    version,
    meta: { name: 'Gallery', description: 'Shows a picture.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    assets,
    exports: { views: ['show'] },
    surfaces: { visual: { start: 'show', views: { show: { title: 'Show', body: view } } } },
  };
}

function parent(extra: Def = {}, body: Def = { part: 'gallery', view: 'show' }, pin?: string): Def {
  return {
    ...app(body),
    uses: {
      catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } },
      definitions: { gallery: { id: 'com.example.gallery', version: '^1.0.0', ...(pin !== undefined ? { digest: pin } : {}) } },
    },
    parts: { gallery: { definition: 'gallery' } },
    ...extra,
  };
}

test('a part\'s view refers to the part\'s own assets', async () => {
  const included = part({ photo: entry(jpeg(8, 8)) }, image('asset:photo'));
  assert.deepEqual(await diagnose(parent(), included), []);
  assert.deepEqual(await diagnose(included), []);
  // The parent cannot name the part's asset as its own.
  assert.deepEqual(await diagnose(parent({}, group({ part: 'gallery', view: 'show' }, image('asset:photo'))), included), ['asset.unknown /surfaces/visual/views/home/body/children/1/props/source']);
  // A part whose asset breaks a rule is an invalid part of its parent.
  const broken = part({ photo: { ...entry(jpeg(8, 8)), type: 'image/png' } }, image('asset:photo'));
  assert.deepEqual(await diagnose(parent(), broken), ['part.invalid /uses/definitions/gallery']);
});

test('a pinned part satisfies its pin whether or not it carries the data of its pictures', async () => {
  const carrying = part({ photo: entry(jpeg(8, 8)) }, image('asset:photo'));
  const bare = withoutAssetData(carrying);
  const pin = await definitionDigest(bare);
  assert.equal(digestSync(carrying), pin);
  assert.deepEqual(await diagnose(parent({}, undefined, pin), carrying), []);
  assert.deepEqual(await diagnose(parent({}, undefined, pin), bare), []);
  // A part whose picture is another one has another digest, and breaks the pin.
  const other = part({ photo: entry(jpeg(16, 8)) }, image('asset:photo'));
  assert.deepEqual(await diagnose(parent({}, undefined, pin), other), ['uses.digestMismatch /uses/definitions/gallery/digest']);
  // meta.derivedFrom is the same kind of pin.
  const derived = { ...parent(), meta: { name: 'Pictures', description: 'Shows pictures.', derivedFrom: { id: 'com.example.gallery', version: '1.0.0', digest: pin } } };
  assert.equal(verifyDerivedFrom(derived as never, await registryWith(carrying)).status, 'verified');
  assert.equal(verifyDerivedFrom(derived as never, await registryWith(bare)).status, 'verified');
  assert.ok(link(parent({}, undefined, pin) as never, await registryWith(carrying)).linked !== undefined);
});

test('a history whose entries add and remove an asset verifies whether or not its documents carry data', async () => {
  const by = { kind: 'agent' as const, id: 'test' };
  const at = '2026-12-01T00:00:00Z';
  const v1 = app(image('asset:logo'), {});
  const v2 = { ...app(image('asset:logo'), { logo }), version: '1.1.0' };
  const v3 = { ...app(image('asset:logo'), {}), version: '1.2.0' };
  for (const carry of [true, false]) {
    const shape = (d: Def): Def => (carry ? d : withoutAssetData(d));
    let history: History = { oadHistory: '0.2', id: 'com.example.pictures', entries: [] };
    history = await appendHistory(history, {}, shape(v1), { by, intent: 'Start.', at });
    history = await appendHistory(history, shape(v1), shape(v2), { by, intent: 'Add the logo.', at });
    history = await appendHistory(history, shape(v2), shape(v3), { by, intent: 'Remove the logo.', at });
    const replay = await replayHistory(history);
    assert.deepEqual(replay.errors, [], `documents ${carry ? 'with' : 'without'} data`);
    // The digest recorded after the logo was added is the same either way.
    assert.equal(history.entries[1]!.digest, digestSync(withoutAssetData(v2)));
    // A history written with the data replays against the document without it, and the other way round.
    const swapped = (await appendHistory(history, carry ? withoutAssetData(v3) : v3, shape(v2), { by, intent: 'Add it again.', at })).entries.length;
    assert.equal(swapped, 4);
  }
});

test('nothing reported about assets quotes a value of the document', async () => {
  // Distinctive bytes: no run of six characters of their base64 appears in any English sentence.
  const bytes = pngOfLength(601, 3, 3);
  bytes.set(Array.from({ length: 200 }, (_, i) => (i * 97 + 13) & 255), 50);
  const good = { type: 'image/png', digest: digestBytesSync(bytes), data: encodeBase64(bytes) };
  const data = good.data;
  const windows = new Set<string>();
  for (let i = 0; i + 6 <= data.length; i++) windows.add(data.slice(i, i + 6));
  const quotes = (text: string): boolean => {
    for (let i = 0; i + 6 <= text.length; i++) if (windows.has(text.slice(i, i + 6))) return true;
    return false;
  };
  const broken: Def[] = [
    { ...good, data: `${data}x` },
    { ...good, data: data.replace(/=+$/, '') },
    { ...good, digest: digestBytesSync(png(1, 1)) },
    { ...good, type: 'image/gif' },
    { ...good, width: 9 },
    { ...good, height: 9 },
    { type: 'image/png', digest: digestBytesSync(bytes.slice(0, 7)), data: encodeBase64(bytes.slice(0, 7)) },
  ];
  const texts: string[] = [];
  for (const e of broken) {
    const checked = checkAssetData(e);
    assert.ok(checked !== undefined && !checked.ok);
    texts.push(checked.problem.message, checked.problem.code);
    const apart = splitAssets(app(image('asset:x'), { x: e }));
    for (const p of apart.problems) texts.push(p.message, p.code, p.name);
    texts.push(...check(app(image(`asset:${data.slice(0, 20)}`), { x: e }), await registryWith()).diagnostics.filter((d: Diagnostic) => d.code.startsWith('asset.')).map((d) => d.message));
  }
  const tooBig = { ...good, data: encodeBase64(pngOfLength(FLOOR_ASSET_BYTES + 1)) };
  for (const f of beyondFloor(app(image('asset:x'), { x: tooBig }))) texts.push(f.message);
  const refusedEntry = makeAssetEntry(bytes.slice(0, 20));
  assert.ok(!refusedEntry.ok);
  texts.push(refusedEntry.message);
  // A reference that is not a name: its text is not repeated either.
  texts.push(...check(app(image('asset:QUOTEDtext'), {}), await registryWith()).diagnostics.map((d) => d.message));
  assert.ok(texts.length > 20);
  for (const text of texts) {
    assert.ok(!quotes(text), `a report quotes the data: ${text.slice(0, 200)}`);
    assert.ok(!text.includes('QUOTEDtext'), `a report quotes the reference: ${text}`);
  }
});
