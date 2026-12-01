import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSET_MAX_SIDE,
  FLOOR_ASSET_BYTES,
  FLOOR_ASSET_COUNT,
  FLOOR_ASSET_DATA_CHARS,
  FLOOR_ASSETS_DATA_CHARS,
  FLOOR_DEFINITION_BYTES,
  assetByteLength,
  isAssetName,
  parseAssetRef,
  beyondFloor,
  canonicalize,
  canonicalizeDefinition,
  checkAssetData,
  decodeBase64,
  definitionDigest,
  definitionDigestSync,
  definitionSize,
  digest,
  digestBytesSync,
  digestSync,
  encodeBase64,
  joinAssets,
  makeAssetEntry,
  readPictureHeader,
  splitAssets,
  verifyDigest,
  withoutAssetData,
} from '../src/index.ts';
import type { AssetSource } from '../src/index.ts';
import { everyPicture, gif, jpeg, png, pngHeaderOnly, pngOfLength, webpExtended, webpLossless, webpLossy } from './pictures.ts';

const pictures = everyPicture();

function entry(bytes: Uint8Array, withData = true): Record<string, unknown> {
  const made = makeAssetEntry(bytes, { withData });
  assert.ok(made.ok, 'the picture makes an entry');
  return { ...made.entry };
}

function definition(assets: Record<string, unknown>): Record<string, unknown> {
  return { oad: '0.2', id: 'com.example.pictures', version: '1.0.0', meta: { name: 'Pictures', description: 'Shows pictures.' }, assets };
}

// Base64

test('base64 is written in the one canonical form and read back', () => {
  for (let n = 0; n < 40; n++) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
    const text = encodeBase64(bytes);
    assert.equal(text, Buffer.from(bytes).toString('base64'));
    assert.deepEqual(decodeBase64(text), bytes);
  }
});

test('base64 that is not canonical is not read', () => {
  const refused = [
    'QQ', // no padding
    'QQ=', // short padding
    'QR==', // bits left over by padding are not zero
    'QUJ=', // the same with one padding character
    'QU\nJD', // a line break
    'QUJD ', // white space
    'QU-_', // the URL alphabet
    'Q=JD', // padding in the middle
    'QUJDQ===', // three padding characters
    'QUJDé===',
    '====',
  ];
  for (const text of refused) assert.equal(decodeBase64(text), undefined, JSON.stringify(text));
  assert.equal(decodeBase64(42), undefined);
  assert.deepEqual(decodeBase64(''), new Uint8Array(0));
});

// The header reader

test('the header reader gives the type and size of a picture of each type and of each WebP form', () => {
  for (const p of pictures) assert.deepEqual(readPictureHeader(p.bytes), { type: p.type, width: p.width, height: p.height }, p.name);
});

test('a picture cut short at any offset is read without a throw, and never as another picture', () => {
  for (const p of pictures) {
    const whole = readPictureHeader(p.bytes);
    for (let n = 0; n <= p.bytes.length; n++) {
      const cut = p.bytes.slice(0, n);
      const read = readPictureHeader(cut);
      if (read !== undefined) assert.deepEqual(read, whole, `${p.name} cut to ${n} bytes`);
    }
    assert.equal(readPictureHeader(p.bytes.slice(0, 12)), undefined, `${p.name} cut to 12 bytes has no readable header`);
  }
});

test('the header reader reads only within the bytes it is given', () => {
  // A view onto a larger buffer: the bytes after the view hold a complete header that must not be read.
  const whole = png(4, 4);
  const buffer = new Uint8Array(64);
  buffer.set(whole.slice(0, 8), 0);
  buffer.set(whole.slice(8, 33), 8);
  assert.equal(readPictureHeader(buffer.subarray(0, 20)), undefined);
  assert.deepEqual(readPictureHeader(buffer.subarray(0, 33)), { type: 'image/png', width: 4, height: 4 });
});

function setU32be(bytes: Uint8Array, at: number, n: number): void {
  bytes[at] = (n >>> 24) & 255;
  bytes[at + 1] = (n >>> 16) & 255;
  bytes[at + 2] = (n >>> 8) & 255;
  bytes[at + 3] = n & 255;
}

test('a header that claims 60,000 by 60,000 pixels is read as such and refused as too large', () => {
  const huge = [pngHeaderOnly(60000, 60000), gif(1, 1), jpeg(8, 8), webpExtended(1, 1)];
  huge[1]![6] = 0x60;
  huge[1]![7] = 0xea;
  huge[1]![8] = 0x60;
  huge[1]![9] = 0xea;
  // The JPEG's frame header: height and width after the length and the sample precision.
  const sof = huge[2]!.findIndex((b, i) => b === 0xff && huge[2]![i + 1] === 0xc0);
  huge[2]!.set([0xea, 0x60, 0xea, 0x60], sof + 5);
  huge[3]!.set([0x5f, 0xea, 0x00, 0x5f, 0xea, 0x00], 24);
  for (const bytes of huge) {
    const read = readPictureHeader(bytes);
    assert.equal(read?.width, 60000);
    assert.equal(read?.height, 60000);
    const made = makeAssetEntry(bytes);
    assert.equal(made.ok, false);
    assert.equal(!made.ok && made.code, 'asset.tooLarge');
    const checked = checkAssetData({ type: read!.type, digest: digestBytesSync(bytes), data: encodeBase64(bytes) });
    assert.equal(checked !== undefined && !checked.ok && checked.problem.code, 'asset.tooLarge');
  }
  // VP8 keeps 14 bits of each side, VP8L 14 bits less one: their largest pictures are still over 4096.
  assert.deepEqual(readPictureHeader(webpLossy(16383, 16383)), { type: 'image/webp', width: 16383, height: 16383 });
  assert.deepEqual(readPictureHeader(webpLossless(16384, 16384)), { type: 'image/webp', width: 16384, height: 16384 });
  // The largest side every host accepts is accepted.
  assert.equal(makeAssetEntry(webpLossless(ASSET_MAX_SIDE, 1)).ok, true);
  assert.equal(makeAssetEntry(webpLossless(ASSET_MAX_SIDE + 1, 1)).ok, false);
});

test('a JPEG whose segment lengths point past the end, or would loop, is not read', () => {
  const start = [0xff, 0xd8];
  const cases: [string, number[]][] = [
    ['a length past the end', [...start, 0xff, 0xe0, 0x40, 0x00, 1, 2, 3]],
    ['a length of zero, which would never move on', [...start, 0xff, 0xe0, 0x00, 0x00, 0xff, 0xe0, 0x00, 0x00]],
    ['a length of one', [...start, 0xff, 0xe1, 0x00, 0x01, 0xff, 0xc0]],
    ['a frame header cut short', [...start, 0xff, 0xc0, 0x00, 0x11, 8, 0, 8]],
    ['a scan before any frame header', [...start, 0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 63, 0]],
    ['the end of the image before any frame header', [...start, 0xff, 0xd9]],
    ['a byte that is not a marker', [...start, 0x12, 0x34]],
    ['a second start of image', [...start, 0xff, 0xd8, 0xff, 0xc0]],
    ['only fill bytes', [...start, 0xff, 0xff, 0xff, 0xff]],
    ['a frame of no height', [...start, 0xff, 0xc0, 0x00, 0x0b, 8, 0x00, 0x00, 0x00, 0x08, 1, 1, 0x11, 0]],
  ];
  for (const [name, bytes] of cases) assert.equal(readPictureHeader(Uint8Array.from(bytes)), undefined, name);
  // Many segments of the smallest length, and long runs of fill bytes, are walked in time linear in the bytes.
  const many = new Uint8Array(2 + 4 * 250_000 + 13);
  many.set(start, 0);
  for (let at = 2; at < 2 + 4 * 250_000; at += 4) many.set([0xff, 0xfe, 0x00, 0x02], at);
  many.set([0xff, 0xc0, 0x00, 0x0b, 8, 0x00, 0x03, 0x00, 0x05, 1, 1, 0x11, 0], 2 + 4 * 250_000);
  const fill = new Uint8Array(1_000_000).fill(0xff);
  fill.set(start, 0);
  const began = performance.now();
  assert.deepEqual(readPictureHeader(many), { type: 'image/jpeg', width: 5, height: 3 });
  assert.equal(readPictureHeader(fill), undefined);
  assert.ok(performance.now() - began < 1000, 'a million bytes of segments are read within a second');
});

test('a GIF or a PNG with the wrong magic is not read', () => {
  const badGif = gif(2, 2);
  badGif[4] = 0x38; // GIF88a
  const badPng = png(2, 2);
  badPng[1] = 0x51;
  const badPngChunk = png(2, 2);
  badPngChunk[12] = 0x69; // iHDR
  const badLength = png(2, 2);
  setU32be(badLength, 8, 12);
  for (const bytes of [badGif, badPng, badPngChunk, badLength]) assert.equal(readPictureHeader(bytes), undefined);
  const badWebp = webpLossless(2, 2);
  badWebp[20] = 0x2e;
  assert.equal(readPictureHeader(badWebp), undefined, 'a VP8L chunk without its signature');
  const interFrame = webpLossy(4, 4);
  interFrame[20] = interFrame[20]! | 1;
  assert.equal(readPictureHeader(interFrame), undefined, 'a VP8 frame that is not a key frame');
  const zero = gif(1, 1);
  zero[6] = 0;
  assert.equal(readPictureHeader(zero), undefined, 'a picture of no width');
});

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('2,000 random byte strings and 2,000 random changes of valid pictures are read without a throw', (t) => {
  const next = random(20261201);
  const magic = [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0xff, 0xd8], [0x52, 0x49, 0x46, 0x46], [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], []];
  let began = performance.now();
  let read = 0;
  for (let i = 0; i < 2000; i++) {
    const head = magic[i % magic.length]!;
    const length = Math.floor(next() * 200);
    const bytes = Uint8Array.from({ length: head.length + length }, (_, k) => (k < head.length ? head[k]! : Math.floor(next() * 256)));
    // A WebP needs its form at offset 8 to be read further.
    if (head.length === 4 && bytes.length >= 16 && next() < 0.5) bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, [0x20, 0x4c, 0x58][i % 3]!], 8);
    if (readPictureHeader(bytes) !== undefined) read++;
  }
  const randomMs = performance.now() - began;
  began = performance.now();
  for (let i = 0; i < 2000; i++) {
    const p = pictures[i % pictures.length]!;
    const bytes = p.bytes.slice();
    const changes = 1 + Math.floor(next() * 4);
    for (let c = 0; c < changes; c++) bytes[Math.floor(next() * bytes.length)] = Math.floor(next() * 256);
    const cut = next() < 0.3 ? bytes.slice(0, Math.floor(next() * bytes.length)) : bytes;
    const header = readPictureHeader(cut);
    if (header !== undefined) {
      read++;
      assert.ok(header.width >= 1 && header.height >= 1);
    }
  }
  const changedMs = performance.now() - began;
  t.diagnostic(`random byte strings: ${randomMs.toFixed(1)} ms; changed pictures: ${changedMs.toFixed(1)} ms; headers read: ${read}`);
  assert.ok(randomMs < 2000 && changedMs < 2000, 'each run of 2,000 takes under two seconds');
});

test('the header reader takes anything without a throw', () => {
  for (const value of [undefined, null, 'GIF89a', [0x47, 0x49, 0x46], new ArrayBuffer(16), {}]) {
    assert.equal(readPictureHeader(value as unknown as Uint8Array), undefined);
  }
});

// The rules for the bytes an entry carries

test('an entry that carries good data gives its bytes, and one without data is not checked', () => {
  for (const p of pictures) {
    const e = entry(p.bytes);
    const checked = checkAssetData(e);
    assert.ok(checked?.ok, p.name);
    assert.deepEqual(checked.asset.bytes, p.bytes);
    assert.equal(e['width'], p.width);
    assert.equal(e['height'], p.height);
  }
  assert.equal(checkAssetData({ type: 'image/png', digest: digestBytesSync(png(1, 1)) }), undefined);
  assert.equal(checkAssetData('nothing'), undefined);
});

test('each rule for the bytes an entry carries has its code', () => {
  const bytes = png(3, 3);
  const good = entry(bytes);
  const code = (e: Record<string, unknown>): string | undefined => {
    const checked = checkAssetData(e);
    return checked !== undefined && !checked.ok ? `${checked.problem.code} ${checked.problem.member}` : undefined;
  };
  assert.equal(code(good), undefined);
  assert.equal(code({ ...good, data: `${good['data'] as string}\n` }), 'asset.dataInvalid data');
  assert.equal(code({ ...good, data: 12 }), 'asset.dataInvalid data');
  assert.equal(code({ ...good, digest: digestBytesSync(png(3, 4)) }), 'asset.digestMismatch digest');
  const text = new TextEncoder().encode('not a picture');
  assert.equal(code({ type: 'image/png', digest: digestBytesSync(text), data: encodeBase64(text) }), 'asset.unrecognized data');
  assert.equal(code({ ...good, type: 'image/jpeg' }), 'asset.typeMismatch type');
  for (const p of pictures) {
    const other = p.type === 'image/gif' ? 'image/png' : 'image/gif';
    assert.equal(code({ ...entry(p.bytes), type: other }), 'asset.typeMismatch type', `${p.name} declared as ${other}`);
  }
  const wide = webpLossless(ASSET_MAX_SIDE + 1, 2);
  assert.equal(code({ type: 'image/webp', digest: digestBytesSync(wide), data: encodeBase64(wide) }), 'asset.tooLarge data');
  assert.equal(code({ ...good, width: 4 }), 'asset.sizeMismatch width');
  assert.equal(code({ ...good, height: 2 }), 'asset.sizeMismatch height');
  assert.equal(code({ ...good, width: 3, height: 3 }), undefined);
});

test('an entry is made from bytes, or refused with what is wrong', () => {
  for (const p of pictures) {
    const made = makeAssetEntry(p.bytes);
    assert.deepEqual(made, { ok: true, entry: { type: p.type, digest: digestBytesSync(p.bytes), width: p.width, height: p.height } });
  }
  const withData = makeAssetEntry(gif(1, 1), { withData: true });
  assert.ok(withData.ok && withData.entry.data === encodeBase64(gif(1, 1)));
  const refused = (bytes: Uint8Array): string | undefined => {
    const made = makeAssetEntry(bytes);
    return made.ok ? undefined : made.code;
  };
  assert.equal(refused(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), 'asset.unrecognized');
  assert.equal(refused(pngHeaderOnly(ASSET_MAX_SIDE, ASSET_MAX_SIDE + 1)), 'asset.tooLarge');
  assert.equal(refused(pngOfLength(FLOOR_ASSET_BYTES + 1)), 'asset.dataBeyondFloor');
  const largest = pngOfLength(FLOOR_ASSET_BYTES);
  assert.equal(refused(largest), undefined);
  assert.equal(encodeBase64(largest).length, FLOOR_ASSET_DATA_CHARS);
  assert.equal(assetByteLength({ data: encodeBase64(largest) }), FLOOR_ASSET_BYTES);
});

test('an asset reference is the string asset: followed by an asset name', () => {
  assert.equal(parseAssetRef('asset:logo'), 'logo');
  assert.equal(parseAssetRef('asset:heroPhoto2'), 'heroPhoto2');
  assert.equal(parseAssetRef(`asset:a${'b'.repeat(63)}`), `a${'b'.repeat(63)}`);
  for (const value of ['asset:', 'asset:Logo', 'asset:hero-photo', 'asset:null', 'asset: logo', `asset:a${'b'.repeat(64)}`, 'Asset:logo', '=asset:logo', '==asset:logo', 'https://example.com/asset:logo', ['asset:logo'], 42, null]) {
    assert.equal(parseAssetRef(value), undefined, JSON.stringify(value));
  }
  assert.equal(isAssetName('logo'), true);
  assert.equal(isAssetName('in'), false);
});

// Taking a definition apart and putting it together

test('a definition taken apart and put together again is the same document, byte for byte as canonical JSON', async () => {
  const doc = definition({
    logo: { ...entry(png(2, 2)), credit: 'Drawn for the tests, CC0.' },
    sprite: entry(gif(3, 1)),
    photo: entry(jpeg(16, 8)),
    tile: entry(webpLossless(2, 2)),
    elsewhere: entry(webpExtended(3, 3), false),
  });
  const before = canonicalize(doc);
  const apart = splitAssets(doc);
  assert.equal(canonicalize(doc), before, 'the input is untouched');
  assert.notEqual(apart.definition, doc);
  assert.deepEqual(apart.problems, []);
  assert.equal(apart.bytes.size, 4);
  assert.ok(!canonicalize(apart.definition).includes('"data"'), 'no data is left anywhere');
  const together = await joinAssets(apart.definition, apart.bytes);
  assert.equal(canonicalize(together.definition), before);
  assert.deepEqual(together.missing, ['elsewhere']);
  assert.ok(!canonicalize(apart.definition).includes('"data"'), 'putting together leaves its input untouched');
  // A source that answers asynchronously, with each picture's type, gives the same.
  const asked: string[] = [];
  const source: AssetSource = { get: async (d) => (asked.push(d), apart.bytes.has(d) ? { type: 'image/png', bytes: apart.bytes.get(d)! } : undefined) };
  const fromSource = await joinAssets(apart.definition, source);
  assert.equal(canonicalize(fromSource.definition), before);
  assert.equal(asked.length, 5);
  // Bytes whose digest is not the entry's are not put in, nor are answers that fail.
  const wrong = await joinAssets(apart.definition, { get: () => ({ type: 'image/png', bytes: png(9, 9) }) });
  assert.deepEqual(wrong.missing, ['logo', 'sprite', 'photo', 'tile', 'elsewhere']);
  assert.equal(canonicalize(wrong.definition), canonicalize(apart.definition));
  // Entries that already carry data are kept as they are.
  const failing = await joinAssets(apart.definition, { get: () => Promise.reject(new Error('gone')) });
  assert.equal(failing.missing.length, 5);
  const kept = await joinAssets(doc, { get: () => undefined });
  assert.equal(canonicalize(kept.definition), before);
  assert.deepEqual(kept.missing, ['elsewhere']);
  assert.equal(canonicalize(withoutAssetData(doc)), canonicalize(apart.definition));
  assert.equal(canonicalize(doc), before);
});

test('taking a definition apart lists what was wrong with each entry whose data broke a rule', () => {
  const bytes = png(2, 2);
  const doc = definition({
    good: entry(bytes),
    garbled: { ...entry(bytes), data: 'not base64!' },
    swapped: { ...entry(bytes), type: 'image/gif' },
  });
  const apart = splitAssets(doc);
  assert.deepEqual(apart.problems.map((p) => [p.name, p.code]), [['garbled', 'asset.dataInvalid'], ['swapped', 'asset.typeMismatch']]);
  assert.deepEqual([...apart.bytes.keys()], [digestBytesSync(bytes)]);
  assert.ok(!canonicalize(apart.definition).includes('"data"'));
  assert.deepEqual(splitAssets('not a definition'), { definition: 'not a definition', bytes: new Map(), problems: [] });
});

// Digests

test('a definition with its pictures inside and the same definition without them have one digest', async () => {
  const withData = definition({ logo: entry(png(2, 2)), sprite: entry(gif(2, 2)) });
  const without = withoutAssetData(withData);
  const d = await digest(without);
  assert.equal(await digest(withData), d);
  assert.equal(digestSync(withData), d);
  assert.equal(await definitionDigest(withData), d);
  assert.equal(definitionDigestSync(withData), d);
  assert.equal(await verifyDigest(withData, d), true);
  assert.equal(canonicalizeDefinition(withData), canonicalize(without));
  // One byte of one picture changed: its digest member changes, and so does the definition's digest.
  const changed = png(2, 2, [200, 40, 41]);
  assert.notEqual(digestSync({ ...withData, assets: { ...(withData['assets'] as object), logo: entry(changed) } }), d);
  assert.notEqual(digestSync({ ...without, assets: { ...(without['assets'] as object), logo: entry(changed, false) } }), d);
});

test('only a definition is digested without its assets\' data', async () => {
  const assets = { logo: { data: 'QUJD' } };
  // Not a definition: every member counts.
  assert.notEqual(await digest({ assets }), await digest({ assets: { logo: {} } }));
  assert.notEqual(digestSync({ oadCatalog: '0.2', oad: '0.2', assets }), digestSync({ oadCatalog: '0.2', oad: '0.2', assets: { logo: {} } }));
  assert.notEqual(digestSync({ oadHistory: '0.2', oad: '0.2', assets }), digestSync({ oadHistory: '0.2', oad: '0.2', assets: { logo: {} } }));
  // Only data of an entry directly under assets is left out.
  assert.notEqual(digestSync({ oad: '0.2', meta: { assets } }), digestSync({ oad: '0.2', meta: { assets: { logo: {} } } }));
  assert.notEqual(digestSync({ oad: '0.2', assets: [{ data: 'QUJD' }] }), digestSync({ oad: '0.2', assets: [{}] }));
  assert.notEqual(digestSync({ oad: '0.2', assets: { logo: { inner: { data: 'QUJD' } } } }), digestSync({ oad: '0.2', assets: { logo: { inner: {} } } }));
  assert.equal(digestSync({ oad: '0.2', assets }), digestSync({ oad: '0.2', assets: { logo: {} } }));
  // definitionDigest reads any value as a definition.
  assert.equal(definitionDigestSync({ assets }), digestSync({ assets: { logo: {} } }));
  // Values outside JSON are still refused, also inside data.
  assert.throws(() => digestSync({ oad: '0.2', assets: { logo: { type: Number.NaN, data: 'QUJD' } } }));
});

// Sizes every host accepts

test('the sizes beyond what every host accepts are each found, with how far beyond', () => {
  assert.deepEqual(beyondFloor(definition({ logo: entry(png(1, 1)) })), []);
  const many = definition(Object.fromEntries(Array.from({ length: FLOOR_ASSET_COUNT + 1 }, (_, i) => [`p${i}`, entry(png(1, 1), false)])));
  assert.deepEqual(beyondFloor(many).map((e) => [e.code, e.pointer, e.size - e.floor]), [['asset.countBeyondFloor', '/assets', 1]]);
  assert.deepEqual(beyondFloor(definition(Object.fromEntries(Array.from({ length: FLOOR_ASSET_COUNT }, (_, i) => [`p${i}`, entry(png(1, 1), false)])))), []);
  // An entry beyond the floor is valid, but makeAssetEntry does not make one: it is written out here.
  const bigBytes = pngOfLength(FLOOR_ASSET_BYTES + 3);
  const big = { type: 'image/png', digest: digestBytesSync(bigBytes), width: 2, height: 2, data: encodeBase64(bigBytes) };
  assert.ok(checkAssetData(big)?.ok);
  assert.equal((big['data'] as string).length, FLOOR_ASSET_DATA_CHARS + 4);
  assert.deepEqual(beyondFloor(definition({ big })).map((e) => [e.code, e.pointer, e.size - e.floor]), [['asset.dataBeyondFloor', '/assets/big/data', 4]]);
  const part = entry(pngOfLength(FLOOR_ASSET_BYTES - 3));
  const three = definition({ a: part, b: part, c: part, d: part });
  const total = 4 * (part['data'] as string).length;
  assert.ok(total > FLOOR_ASSETS_DATA_CHARS);
  assert.deepEqual(beyondFloor(three).map((e) => [e.code, e.pointer, e.size - e.floor]), [['asset.totalBeyondFloor', '/assets', total - FLOOR_ASSETS_DATA_CHARS]]);
  // The data of assets does not count toward the size of the definition.
  assert.ok(definitionSize(three) < 2000);
  const long = { ...definition({}), meta: { name: 'Long', description: 'é'.repeat(FLOOR_DEFINITION_BYTES / 2) } };
  const size = definitionSize(long);
  assert.equal(size, Buffer.byteLength(JSON.stringify(long), 'utf8'));
  assert.deepEqual(beyondFloor(long).map((e) => [e.code, e.pointer, e.size - e.floor]), [['document.beyondFloor', '', size - FLOOR_DEFINITION_BYTES]]);
  assert.deepEqual(beyondFloor({ oad: '0.2', bad: Number.NaN }), []);
});
