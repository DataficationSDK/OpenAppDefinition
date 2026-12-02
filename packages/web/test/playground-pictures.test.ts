/**
 * The pictures of a document in the playground, with no browser: their data
 * taken out of a text as it was written, the bytes kept by digest and held
 * to the sizes every host accepts, the line that says what a document
 * carries, the findings for a picture that could not be kept, and the file
 * written with its pictures back inside.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_DATA_CHARS, FLOOR_ASSETS_DATA_CHARS, definitionDigestSync, digestBytesSync, encodeBase64, makeAssetEntry } from '@openappdefinition/core';
import { carriesWords, hasPictureData, pastedWords, pictureFindings, pictureKey, sizeWords, withoutDataText } from '../playground/pictures.ts';
import { beyondHosts, locatedPictures, pictureSource, takePictures, withPictures } from '../playground/picture-bytes.ts';
import { iptcData, jpegWith, photoshopResource, photoshopSegment, placeXmpPacket, xmpSegment } from '../../core/test/located-pictures.ts';
import { png } from '../../core/test/pictures.ts';
import { repo } from './helpers.ts';

const SAMPLE_TEXT = readFileSync(join(repo, 'examples/table-for-two/table-for-two.oad.json'), 'utf8');
const SAMPLE = JSON.parse(SAMPLE_TEXT) as { assets: { hero: { data: string; digest: string } } };
const HERO = SAMPLE.assets.hero;

function entry(bytes: Uint8Array): Record<string, unknown> {
  const made = makeAssetEntry(bytes, { withData: true });
  if (!made.ok) throw new Error(made.message);
  return made.entry as unknown as Record<string, unknown>;
}

/** An entry for any bytes, also bytes longer than every host accepts, which the authoring tools refuse to make. */
function rawEntry(bytes: Uint8Array): Record<string, unknown> {
  return { type: 'image/png', digest: digestBytesSync(bytes), data: encodeBase64(bytes) };
}

/** A definition with these assets, written as the playground writes one. */
function doc(assets: Record<string, unknown>): Record<string, unknown> {
  return { oad: '0.2', id: 'com.example.pictures', version: '1.0.0', meta: { name: 'Pictures', description: 'Pictures.' }, assets };
}

test('the data of each picture leaves the text, with its comma, and every other line stays as it was written', () => {
  const red = entry(png(2, 2, [200, 0, 0]));
  // Written by hand: tabs, members in another order, the data in the middle of one entry and at the end of another.
  const text = `{\n\t"oad": "0.2",\n\t"assets": {\n\t\t"a": { "type": "image/png", "data": "${String(red['data'])}", "digest": "${String(red['digest'])}" },\n\t\t"b": {\n\t\t\t"digest": "${String(red['digest'])}",\n\t\t\t"type": "image/png",\n\t\t\t"data": "${String(red['data'])}"\n\t\t},\n\t\t"c": { "data": "${String(red['data'])}" }\n\t}\n}\n`;
  const parsed = JSON.parse(text) as unknown;
  assert.equal(hasPictureData(parsed), true);
  const out = withoutDataText(text, parsed);
  assert.equal(out, `{\n\t"oad": "0.2",\n\t"assets": {\n\t\t"a": { "type": "image/png", "digest": "${String(red['digest'])}" },\n\t\t"b": {\n\t\t\t"digest": "${String(red['digest'])}",\n\t\t\t"type": "image/png"\n\t\t},\n\t\t"c": {  }\n\t}\n}\n`);
  assert.equal(hasPictureData(JSON.parse(out as string)), false);
  // A text without data is given back as it is; one whose member cannot be placed (written twice) is left to be written anew.
  assert.equal(withoutDataText('{"oad":"0.2"}', { oad: '0.2' }), '{"oad":"0.2"}');
  assert.equal(withoutDataText('{"assets":{"a":{"data":"x","data":"y"}}}', { assets: { a: { data: 'y' } } }), undefined);
});

test('the sample taken apart: its photo kept by digest, the text without a run of its base64, and the digest of the definition unchanged', () => {
  const taken = takePictures(SAMPLE);
  assert.deepEqual(taken.problems, []);
  assert.deepEqual([...taken.bytes.keys()], [HERO.digest]);
  assert.equal(taken.bytes.get(HERO.digest)?.length, 133_557);
  const text = withoutDataText(SAMPLE_TEXT, SAMPLE) as string;
  assert.equal(text, `${JSON.stringify(taken.definition, null, 2)}\n`, 'the sample is written as the playground writes it');
  assert.ok(!text.includes(HERO.data.slice(1000, 1064)), 'no run of the photo’s base64 is in the text');
  assert.equal(definitionDigestSync(JSON.parse(text)), definitionDigestSync(SAMPLE));
  assert.equal(carriesWords(JSON.parse(text), taken.bytes), 'Carries 1 picture, 134 KB');
  assert.equal(carriesWords(JSON.parse(text), new Map()), '', 'a document whose pictures are not held carries none');
  assert.equal(pictureSource(taken.bytes).get(HERO.digest) !== undefined, true);
});

test('saving puts each held picture back in its entry, assets last, and gives the sample’s own file back', () => {
  const taken = takePictures(SAMPLE);
  const moved = { assets: (taken.definition as { assets: unknown }).assets, ...(taken.definition as Record<string, unknown>) };
  const saved = withPictures(moved, taken.bytes);
  assert.equal(saved.joined, 1);
  assert.equal(Object.keys(saved.definition as object).at(-1), 'assets');
  assert.equal(`${JSON.stringify(withPictures(taken.definition, taken.bytes).definition, null, 2)}\n`, SAMPLE_TEXT, 'the same file, byte for byte');
  // A picture not held, or held for an entry that now says another type, is saved as its entry alone.
  const other = structuredClone(taken.definition) as { assets: { hero: Record<string, unknown> } };
  other.assets.hero['type'] = 'image/png';
  assert.equal(withPictures(other, taken.bytes).joined, 0);
  assert.equal(withPictures(taken.definition, new Map()).joined, 0);
});

test('a picture whose data breaks a rule is not kept, and is said by name in words that never repeat its data', () => {
  const good = entry(png(3, 2, [0, 120, 0]));
  const bad = { ...good, digest: HERO.digest };
  const taken = takePictures(doc({ good, bad }));
  assert.equal(taken.bytes.size, 1);
  assert.deepEqual(taken.problems.map((p) => [p.name, p.code, p.digest]), [['bad', 'asset.digestMismatch', HERO.digest]]);
  const refused = new Map(taken.problems.map((p) => [p.name, p]));
  const findings = pictureFindings(taken.definition, taken.bytes, refused);
  assert.deepEqual(findings.map((f) => [f.code, f.severity, f.pointer]), [['asset.digestMismatch', 'error', '/assets/bad']]);
  assert.match(findings[0]!.message, /^The picture "bad" was taken out of the text and not kept/);
  assert.ok(!findings[0]!.message.includes(String(good['data']).slice(0, 12)), 'the words hold none of the data');
  // The entry taken out, or given another digest, clears the finding.
  const without = structuredClone(taken.definition) as { assets: Record<string, unknown> };
  delete without.assets['bad'];
  assert.deepEqual(pictureFindings(without, taken.bytes, refused), []);
  assert.equal(pastedWords(1, 1), 'The 2 pictures in the pasted text were taken out of the text: 1 is kept beside it, and 1 could not be used: see the findings.');
  assert.equal(pastedWords(1, 0), 'The picture in the pasted text was taken out of the text and is kept beside it.');
});

test('pictures are held to the sizes every host accepts: one picture’s data, and all of them together, each at its edge', () => {
  // A picture of 786,432 bytes is 1,048,576 characters of base64, as long as one picture every host accepts may be.
  const at = (n: number, seed: number): Uint8Array => {
    const bytes = new Uint8Array(n);
    bytes.set(png(4, 4, [10, 20, 30]).slice(0, 33));
    bytes[40] = seed;
    return bytes;
  };
  const edge = at(786_432, 1);
  assert.equal(encodeBase64(edge).length, FLOOR_ASSET_DATA_CHARS);
  const kept = takePictures(doc({ edge: rawEntry(edge) }));
  assert.deepEqual(kept.problems, []);
  assert.equal(kept.bytes.size, 1);
  const over = takePictures(doc({ over: rawEntry(at(786_433, 1)) }));
  assert.equal(over.bytes.size, 0);
  assert.deepEqual(over.problems.map((p) => [p.name, p.code]), [['over', 'asset.dataBeyondFloor']]);
  assert.match(over.problems[0]!.message, /1048580 characters, 4 more than the 1048576 every host accepts/);
  // Two pictures at the edge and one of a quarter: 2,621,440 characters together, as many as every host accepts.
  const pictures = { one: rawEntry(edge), two: rawEntry(at(786_432, 2)), three: rawEntry(at(393_216, 3)) };
  const total = Object.values(pictures).reduce((n, e) => n + String(e['data']).length, 0);
  assert.equal(total, FLOOR_ASSETS_DATA_CHARS);
  const within = takePictures(doc(pictures));
  assert.deepEqual(within.problems, []);
  assert.equal(within.bytes.size, 3);
  const beyond = takePictures(doc({ ...pictures, four: rawEntry(at(48, 4)) }));
  assert.equal(beyond.bytes.size, 0, 'none is kept');
  assert.deepEqual(beyond.problems.map((p) => p.code), ['asset.totalBeyondFloor', 'asset.totalBeyondFloor', 'asset.totalBeyondFloor', 'asset.totalBeyondFloor']);
  assert.match(beyond.problems[0]!.message, /^the data of all assets together is 2621504 characters, 64 more than the 2621440 every host accepts$/);
});

test('a definition with more assets than every host accepts, or larger than every host accepts, is said with its sizes', () => {
  const entries = (n: number): Record<string, unknown> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, { type: 'image/png', digest: HERO.digest }]));
  assert.equal(beyondHosts(doc(entries(64))), undefined);
  assert.equal(beyondHosts(doc(entries(65))), 'The definition has 65 assets, 1 more than the 64 every host accepts');
  const small = doc({});
  const size = JSON.stringify(small).length;
  const padded = (n: number): Record<string, unknown> => ({ ...small, meta: { name: 'Pictures', description: 'x'.repeat(n) } });
  const base = JSON.stringify(padded(0)).length;
  assert.ok(base > size - 20);
  assert.equal(beyondHosts(padded(2_621_440 - base)), undefined);
  assert.match(String(beyondHosts(padded(2_621_440 - base + 1))), /^Without the data of its assets the definition is 2621441 bytes, 1 more than the 2621440 every host accepts$/);
  assert.equal(sizeWords(133_557), '134 KB');
  assert.equal(sizeWords(2_400_000), '2.4 MB');
});

test('a held picture that tells where it was taken is a warning among the findings, never an error; the sample has none', () => {
  const photo = jpegWith({ exif: { gps: 'full' }, xmp: true });
  const taken = takePictures(doc({ trip: entry(photo), logo: entry(png(4, 4)) }));
  assert.deepEqual(taken.problems, []);
  const located = locatedPictures(taken.bytes);
  assert.deepEqual([...located], [digestBytesSync(photo)]);
  const findings = pictureFindings(taken.definition, taken.bytes, new Map(), located);
  assert.deepEqual(findings.map((f) => [f.code, f.severity, f.pointer]), [['asset.location', 'warning', '/assets/trip']]);
  assert.match(findings[0]!.message, /^The picture "trip" tells where it was taken: .*oad asset clean removes it\.$/);
  assert.deepEqual(pictureFindings(taken.definition, new Map(), new Map(), located), [], 'a picture that is not held is not read');
  const sample = takePictures(SAMPLE);
  assert.deepEqual([...locatedPictures(sample.bytes)], [], 'the sample photo tells nothing of where it was taken');
});

test('a held picture that names its place only in words, in XMP or in IPTC data, is the same warning', () => {
  const inXmp = jpegWith({ exif: { gps: false } }, [xmpSegment(placeXmpPacket({ places: ['photoshop:City'] }))]);
  const inIptc = jpegWith({ exif: { gps: false } }, [photoshopSegment([photoshopResource(0x0404, iptcData([90]))])]);
  const taken = takePictures(doc({ xmp: entry(inXmp), iptc: entry(inIptc) }));
  assert.deepEqual(taken.problems, []);
  const located = locatedPictures(taken.bytes);
  assert.deepEqual([...located].sort(), [digestBytesSync(inXmp), digestBytesSync(inIptc)].sort());
  const findings = pictureFindings(taken.definition, taken.bytes, new Map(), located);
  assert.deepEqual(findings.map((f) => [f.code, f.severity, f.pointer]), [['asset.location', 'warning', '/assets/xmp'], ['asset.location', 'warning', '/assets/iptc']]);
  assert.match(findings[1]!.message, /^The picture "iptc" tells where it was taken: .*oad asset clean removes it\.$/);
});

test('the pictures of the copies a document carries leave the text, are held beside it and come back on save, as its own do', () => {
  const entryOf = (rgb: [number, number, number]) => {
    const made = makeAssetEntry(png(3, 2, rgb), { withData: true });
    if (!made.ok) throw new Error(made.message);
    return made.entry;
  };
  const red = entryOf([200, 10, 10]);
  const blue = entryOf([10, 10, 200]);
  const copy = { oad: '0.2', id: 'com.example.carriedpart', version: '1.0.0', assets: { photo: blue } };
  const design = { oadDesign: '0.2', id: 'com.example.look', version: '1.0.0', tokens: {} };
  const doc = { oad: '0.2', id: 'com.example.carrier', version: '1.0.0', assets: { logo: red }, included: [copy, design] };
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  assert.equal(hasPictureData({ ...doc, assets: {} }), true, 'data in a copy counts');
  const taken = takePictures(doc);
  assert.deepEqual(taken.problems, []);
  assert.ok(taken.bytes.has(red.digest) && taken.bytes.has(blue.digest));
  const kept = taken.definition as { included: [{ assets: { photo: object } }, unknown] };
  assert.equal(Object.hasOwn(kept.included[0]!.assets!.photo, 'data'), false);
  assert.equal(kept.included[1], design);
  // The text loses every data member, and nothing else.
  const cut = withoutDataText(text, doc)!;
  assert.deepEqual(JSON.parse(cut), kept);
  assert.equal(carriesWords(kept, taken.bytes), 'Carries 2 pictures, 1 KB');
  // Saved, both come back, each where it was; the copy keeps its members' order.
  const saved = withPictures(kept, taken.bytes);
  assert.equal(saved.joined, 2);
  assert.deepEqual(saved.definition, doc);
  assert.deepEqual(Object.keys(saved.definition as object), ['oad', 'id', 'version', 'assets', 'included']);
  // A copy's picture that breaks a rule is not kept, and is said at the copy's pointer.
  const broken = { ...doc, included: [{ ...copy, assets: { photo: { ...blue, type: 'image/gif' } } }] };
  const refusedTaken = takePictures(broken);
  assert.equal(refusedTaken.problems.length, 1);
  assert.equal(refusedTaken.problems[0]!.at, '/included/0');
  const refused = new Map(refusedTaken.problems.map((p) => [pictureKey(p), p]));
  const findings = pictureFindings(refusedTaken.definition, refusedTaken.bytes, refused);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.pointer, '/included/0/assets/photo');
  assert.match(findings[0]!.message, /^The picture "photo" of the included app "com\.example\.carriedpart" was taken out of the text and not kept/);
});
