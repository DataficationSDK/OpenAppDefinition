import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetLocationWarning, assetsWithLocation, digestBytesSync, encodeBase64, makeAssetEntry, pictureHasLocation, readPictureHeader, removePictureLocation } from '../src/index.ts';
import { gif, jpeg, png, webpLossless } from './pictures.ts';
import { COPYRIGHT, PROFILE, crc32, exifTiff, gifWith, gifXmpExtension, holds, jpegWith, latitudeBytes, pngChunk, pngWith, segment, webpWith, xmpPacket } from './located-pictures.ts';
import type { Metadata } from './located-pictures.ts';

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

/** What the picture's directory of a TIFF structure says: its orientation, its copyright, and whether it points to a GPS directory. */
function readTiff(b: Uint8Array, start: number): { orientation?: number; copyright?: string; gps: boolean } {
  const little = b[start] === 0x49;
  const r16 = (at: number): number => (little ? b[start + at]! | (b[start + at + 1]! << 8) : (b[start + at]! << 8) | b[start + at + 1]!);
  const r32 = (at: number): number => (little ? (b[start + at]! | (b[start + at + 1]! << 8) | (b[start + at + 2]! << 16)) + b[start + at + 3]! * 0x1000000 : b[start + at]! * 0x1000000 + ((b[start + at + 1]! << 16) | (b[start + at + 2]! << 8) | b[start + at + 3]!));
  const ifd = r32(4);
  const out: { orientation?: number; copyright?: string; gps: boolean } = { gps: false };
  for (let i = 0; i < r16(ifd); i++) {
    const e = ifd + 2 + i * 12;
    const tag = r16(e);
    if (tag === 0x0112) out.orientation = r16(e + 8);
    if (tag === 0x8298) {
      const at = r32(e + 8);
      out.copyright = String.fromCharCode(...b.subarray(start + at, start + at + r32(e + 4) - 1));
    }
    if (tag === 0x8825) out.gps = true;
  }
  return out;
}

function indexOf(b: Uint8Array, what: number[], from = 0): number {
  outer: for (let i = from; i + what.length <= b.length; i++) {
    for (let k = 0; k < what.length; k++) if (b[i + k] !== what[k]) continue outer;
    return i;
  }
  return -1;
}

function text(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}

const ALL: Metadata = { exif: { gps: 'full' }, xmp: true, profile: true };
const NONE: Metadata = { exif: { gps: false }, xmp: false, profile: true };

/** The formats, each with a way to build a picture with metadata and the bytes of its picture that must stay as they were. */
const FORMATS = [
  { name: 'JPEG', make: (m: Metadata) => jpegWith(m), pixels: () => jpeg(9, 7).subarray(2), tiff: (b: Uint8Array) => indexOf(b, [...ascii('Exif'), 0, 0]) + 6, exif: true },
  { name: 'PNG', make: (m: Metadata) => pngWith(m), pixels: () => png(3, 2).subarray(33), tiff: (b: Uint8Array) => indexOf(b, ascii('eXIf')) + 4, exif: true },
  { name: 'WebP', make: (m: Metadata) => webpWith(m), pixels: () => webpLossless(5, 4).subarray(12), tiff: (b: Uint8Array) => indexOf(b, ascii('EXIF')) + 8, exif: true },
  { name: 'GIF', make: (m: Metadata) => gifWith(m), pixels: () => gif(2, 3).subarray(19), tiff: () => -1, exif: false },
];

for (const f of FORMATS) {
  const cases: { what: string; meta: Metadata; location: boolean }[] = [
    ...(f.exif ? [{ what: 'a location in EXIF', meta: { exif: { gps: 'full' }, xmp: false, profile: true } as Metadata, location: true }] : []),
    { what: 'a location in XMP', meta: { exif: f.exif ? { gps: false } : false, xmp: true, profile: f.exif }, location: true },
    ...(f.exif ? [{ what: 'a location in EXIF and in XMP', meta: ALL, location: true }] : []),
    { what: 'no location', meta: f.exif ? NONE : { xmp: false }, location: false },
  ];
  for (const c of cases) {
    test(`${f.name} with ${c.what}: found, removed, and everything else kept where it was`, () => {
      const before = f.make(c.meta);
      assert.equal(pictureHasLocation(before), c.location);
      const removed = removePictureLocation(before);
      assert.equal(removed.location, c.location);
      assert.equal(removed.unreadable, 0);
      if (!c.location) {
        assert.equal(removed.bytes, before, 'nothing changed, so the very bytes come back');
        return;
      }
      const after = removed.bytes;
      assert.notEqual(after, before);
      assert.equal(pictureHasLocation(after), false);
      // Every byte stays where it was: the length is the same, and the picture reads the same.
      assert.equal(after.length, before.length);
      assert.deepEqual(readPictureHeader(after), readPictureHeader(before));
      const pixels = f.pixels();
      const pixelsAt = indexOf(before, [...pixels]);
      assert.ok(pixelsAt > 0);
      assert.deepEqual(after.subarray(pixelsAt, pixelsAt + pixels.length), pixels, 'the pixel data, byte for byte, where it was');
      assert.equal(holds(after, latitudeBytes()), false, 'no latitude is left');
      assert.equal(holds(after, 'GPSLatitude'), false);
      assert.equal(holds(after, 'GPSLongitude'), false);
      assert.equal(holds(after, '48,51.5N'), false);
      assert.equal(holds(after, '2,17.4E'), false);
      if (c.meta.profile === true) assert.ok(holds(after, PROFILE), 'the color profile');
      if (c.meta.exif !== false && c.meta.exif !== undefined) {
        const exif = readTiff(after, f.tiff(after));
        assert.equal(exif.orientation, 6, 'the orientation');
        assert.equal(exif.copyright, COPYRIGHT, 'the copyright notice');
        assert.equal(exif.gps, false);
      }
      if (c.meta.xmp === true) {
        const packet = text(after);
        assert.ok(packet.includes('tiff:Orientation="6"'));
        assert.ok(packet.includes(`<rdf:li xml:lang="x-default">${COPYRIGHT}</rdf:li>`));
        assert.ok(packet.includes('A walk with a GPS watch'), 'words in a value are not a property');
        assert.ok(packet.includes('<?xpacket end="w"?>'));
      }
      // Removing again changes nothing more.
      assert.equal(removePictureLocation(after).bytes, after);
    });
  }
}

test('EXIF in big-endian order, with a GPS directory that holds only its version', () => {
  const big = jpegWith({ exif: { little: false, gps: 'full' } });
  assert.equal(pictureHasLocation(big), true);
  const removed = removePictureLocation(big);
  assert.equal(removed.location, true);
  const exif = readTiff(removed.bytes, indexOf(removed.bytes, [...ascii('Exif'), 0, 0]) + 6);
  assert.deepEqual(exif, { orientation: 6, copyright: COPYRIGHT, gps: false });
  assert.equal(holds(removed.bytes, latitudeBytes(false)), false);

  // A camera without a fix writes the version alone: that is no location, though the empty directory is taken out too.
  const versionOnly = jpegWith({ exif: { gps: 'version' } });
  assert.equal(pictureHasLocation(versionOnly), false);
  const cleaned = removePictureLocation(versionOnly);
  assert.equal(cleaned.location, false);
  assert.equal(readTiff(cleaned.bytes, indexOf(cleaned.bytes, [...ascii('Exif'), 0, 0]) + 6).gps, false);
});

test('a PNG chunk that changes gets its new CRC', () => {
  const after = removePictureLocation(pngWith(ALL)).bytes;
  let at = 8;
  while (at < after.length) {
    const length = (after[at]! << 24 >>> 0) + ((after[at + 1]! << 16) | (after[at + 2]! << 8) | after[at + 3]!);
    const crc = ((after[at + 8 + length]! << 24) >>> 0) + ((after[at + 9 + length]! << 16) | (after[at + 10 + length]! << 8) | after[at + 11 + length]!);
    assert.equal(crc, crc32(after.subarray(at + 4, at + 8 + length)), `the CRC of the chunk at ${at}`);
    at += 12 + length;
  }
  assert.equal(at, after.length);
});

test('WebP EXIF that starts with the JPEG identifier is read as well', () => {
  const before = webpWith({ exif: { gps: 'full' } }, { exifPrefix: true });
  assert.equal(pictureHasLocation(before), true);
  assert.equal(pictureHasLocation(removePictureLocation(before).bytes), false);
});

test('the digest of an entry is taken of the bytes without the location', () => {
  const before = jpegWith(ALL);
  const after = removePictureLocation(before).bytes;
  const made = makeAssetEntry(after);
  assert.ok(made.ok);
  assert.equal(made.entry.digest, digestBytesSync(after));
  assert.notEqual(made.entry.digest, digestBytesSync(before));
});

test('a JPEG that carries a second picture after the first (as MPF adds them) has the location of both removed', () => {
  const second = jpegWith({ exif: { gps: 'full' } });
  const first = jpegWith(NONE);
  const both = Uint8Array.from([...first, ...second]);
  assert.equal(pictureHasLocation(both), true);
  const after = removePictureLocation(both);
  assert.equal(after.location, true);
  assert.equal(after.bytes.length, both.length);
  assert.deepEqual(after.bytes.subarray(0, first.length), first, 'the first picture is untouched');
  assert.equal(holds(after.bytes, latitudeBytes()), false);
});

test('extended XMP: a GPS property that spans two parts is removed from both; parts that make no whole are removed', () => {
  const guid = ascii('0123456789ABCDEF0123456789ABCDEF');
  const full = [...new TextEncoder().encode(xmpPacket(true))];
  const split = full.indexOf('G'.charCodeAt(0)) + 2;
  const part = (offset: number, data: number[]): number[] => segment(0xe1, [...ascii('http://ns.adobe.com/xmp/extension/'), 0, ...guid, ...u32be(full.length), ...u32be(offset), ...data]);
  const whole = jpegWith(NONE, [part(split, full.slice(split)), part(0, full.slice(0, split))]);
  assert.equal(pictureHasLocation(whole), true);
  const removed = removePictureLocation(whole);
  assert.equal(removed.location, true);
  assert.equal(removed.unreadable, 0);
  assert.equal(removed.bytes.length, whole.length);
  assert.equal(holds(removed.bytes, '48,51.5N'), false);
  assert.equal(holds(removed.bytes, 'PSLatitude'), false);
  assert.ok(holds(removed.bytes, COPYRIGHT));

  const missing = jpegWith(NONE, [part(split, full.slice(split))]);
  const cut = removePictureLocation(missing);
  assert.equal(cut.unreadable, 1);
  assert.equal(cut.bytes.length, missing.length - (full.length - split) - 2 - 2 - 35 - 40);
  assert.deepEqual(cut.bytes, jpegWith(NONE));
});

function u32be(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

test('a metadata block that cannot be read is removed whole, and counted', () => {
  // EXIF whose header is not a TIFF header.
  const badExif = jpegWith(NONE, [segment(0xe1, [...ascii('Exif'), 0, 0, ...ascii('not a tiff header at all')])]);
  const a = removePictureLocation(badExif);
  assert.equal(a.unreadable, 1);
  assert.deepEqual(a.bytes, jpegWith(NONE));
  // EXIF whose first directory lies outside its block.
  const tiff = exifTiff({ gps: 'full' });
  tiff[4] = 0xff;
  tiff[5] = 0xff;
  const b = removePictureLocation(pngWith({}, [pngChunk('eXIf', tiff)]));
  assert.equal(b.unreadable, 1);
  assert.deepEqual(b.bytes, pngWith({}));
  // XMP in a compressed iTXt chunk, and EXIF written out as text.
  const compressed = pngWith({}, [pngChunk('iTXt', [...ascii('XML:com.adobe.xmp'), 0, 1, 0, 0, 0, 0x78, 0x9c, 1, 2, 3])]);
  assert.equal(removePictureLocation(compressed).unreadable, 1);
  const raw = pngWith({}, [pngChunk('zTXt', [...ascii('Raw profile type exif'), 0, 0, 0x78, 0x9c, 1, 2, 3])]);
  const r = removePictureLocation(raw);
  assert.equal(r.unreadable, 1);
  assert.deepEqual(r.bytes, pngWith({}));
  // XMP that is not well-formed and holds the letters GPS.
  const broken = jpegWith(NONE, [segment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...ascii('<x:xmpmeta><rdf:Description exif:GPSLatitude="48,51.5N"')])]);
  assert.equal(removePictureLocation(broken).unreadable, 1);
  assert.equal(holds(removePictureLocation(broken).bytes, '48,51.5N'), false);
  // XMP that is not well-formed but holds no GPS property stays: nobody can find a location in it.
  const harmless = jpegWith(NONE, [segment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...ascii('<x:xmpmeta><dc:title>unfinished')])]);
  assert.equal(removePictureLocation(harmless).bytes, harmless);
  // A WebP whose EXIF chunk cannot be read loses it, with its flag and the RIFF size made right.
  const webp = webpWith({ exif: { gps: 'full' }, profile: true });
  const at = indexOf(webp, ascii('EXIF')) + 8;
  webp[at] = 0x58;
  const w = removePictureLocation(webp);
  assert.equal(w.unreadable, 1);
  assert.equal(holds(w.bytes, 'EXIF'), false);
  assert.equal(w.bytes[20]! & 0x08, 0, 'the EXIF flag of VP8X is cleared');
  assert.equal(w.bytes[20]! & 0x20, 0x20, 'the profile flag stays');
  assert.equal(w.bytes[4]! | (w.bytes[5]! << 8) | (w.bytes[6]! << 16), w.bytes.length - 8);
  assert.deepEqual(readPictureHeader(w.bytes), { type: 'image/webp', width: 5, height: 4 });
  // A GIF whose XMP extension lacks its closing bytes loses it.
  const g = gifWith({ xmp: true });
  const ext = indexOf(g, ascii('XMP DataXMP'));
  const noTrailer = Uint8Array.from([...g.subarray(0, ext - 3), 0x21, 0xff, 0x0b, ...ascii('XMP DataXMP'), 4, 1, 2, 3, 4, 0, ...g.subarray(ext - 3 + gifXmpExtension(xmpPacket(true)).length)]);
  const gr = removePictureLocation(noTrailer);
  assert.equal(gr.unreadable, 1);
  assert.deepEqual(gr.bytes, gif(2, 3));
});

test('bytes that are not a picture, or not a Uint8Array, come back as they are', () => {
  for (const value of [new Uint8Array(0), Uint8Array.from([1, 2, 3]), Uint8Array.from(ascii('RIFF')), Uint8Array.from([0xff, 0xd8])]) {
    assert.equal(removePictureLocation(value).bytes, value);
    assert.equal(pictureHasLocation(value), false);
  }
  assert.equal(pictureHasLocation('nope' as unknown as Uint8Array), false);
  assert.equal(removePictureLocation(null as unknown as Uint8Array).location, false);
});

/** A small generator of numbers, the same on every run. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('cut-off and damaged pictures: never a throw, and every result reads', () => {
  const next = random(7);
  for (const f of FORMATS) {
    const whole = f.make(f.exif ? ALL : { xmp: true });
    // Cut off at every length.
    for (let n = 0; n <= whole.length; n++) {
      const part = whole.slice(0, n);
      pictureHasLocation(part);
      const r = removePictureLocation(part);
      assert.ok(r.bytes instanceof Uint8Array);
      assert.ok(r.bytes.length <= part.length);
    }
    // A thousand pictures with bytes changed at random.
    for (let k = 0; k < 1000; k++) {
      const damaged = whole.slice();
      const changes = 1 + Math.floor(next() * 8);
      for (let c = 0; c < changes; c++) damaged[Math.floor(next() * damaged.length)] = Math.floor(next() * 256);
      pictureHasLocation(damaged);
      const r = removePictureLocation(damaged);
      assert.ok(r.bytes.length <= damaged.length);
      assert.equal(typeof r.location, 'boolean');
    }
  }
});

test('hostile structures: directories that point backwards, at themselves or beyond, and counts beyond the bytes, in bounded time', () => {
  const started = performance.now();
  // A directory whose next directory is itself, and a GPS pointer to the picture's own directory.
  const cycle = exifTiff({ gps: 'full' });
  const ifdEnd = 8 + 2 + 3 * 12;
  cycle.splice(ifdEnd, 4, 8, 0, 0, 0);
  cycle.splice(8 + 2 + 2 * 12 + 8, 4, 8, 0, 0, 0);
  const r1 = removePictureLocation(jpegWith({}, [segment(0xe1, [...ascii('Exif'), 0, 0, ...cycle])]));
  assert.equal(r1.unreadable, 0);
  // A GPS directory of 5,000 entries, each a value of four billion rationals at the same place: the bytes it covers are set to zero once.
  const entries = 5000;
  const many: number[] = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x25, 0x88, 4, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0];
  many.push(entries & 255, entries >> 8);
  for (let i = 0; i < entries; i++) many.push(2, 0, 5, 0, 0xff, 0xff, 0xff, 0xff, 8, 0, 0, 0);
  many.push(0, 0, 0, 0);
  const big: number[][] = [];
  for (let i = 0; i < 16; i++) big.push(segment(0xe1, [...ascii('Exif'), 0, 0, ...many]));
  const hostile = jpegWith({}, big);
  assert.ok(hostile.length > 900_000);
  const r2 = removePictureLocation(hostile);
  assert.equal(r2.location, true);
  assert.equal(r2.bytes.length, hostile.length);
  // An entry count beyond the block.
  const counted = exifTiff({ gps: 'full' });
  counted[8] = 0xff;
  counted[9] = 0xff;
  assert.equal(removePictureLocation(jpegWith({}, [segment(0xe1, [...ascii('Exif'), 0, 0, ...counted])])).unreadable, 1);
  // XMP of 200,000 nested elements around a GPS property, closed and not closed.
  const depth = 200_000;
  const nested = `<x:a>${'<b:c>'.repeat(depth)}<exif:GPSLatitude>1</exif:GPSLatitude>${'</b:c>'.repeat(depth)}</x:a>`;
  const deep = removePictureLocation(Uint8Array.from([...pngWith({}).subarray(0, 33), ...pngChunk('iTXt', [...ascii('XML:com.adobe.xmp'), 0, 0, 0, 0, 0, ...ascii(nested)]), ...pngWith({}).subarray(33)]));
  assert.equal(deep.location, true);
  const open = `<x:a>${'<b:c>'.repeat(depth)}<exif:GPSLatitude>1`;
  const unclosed = removePictureLocation(Uint8Array.from([...webpWith({}).subarray(0, 30), ...ascii('XMP '), ...u32le(open.length), ...ascii(open), ...(open.length & 1 ? [0] : []), ...webpWith({}).subarray(30)]));
  assert.ok(unclosed.unreadable <= 1);
  // A PNG chunk whose length runs far beyond the file, and a RIFF size beyond it.
  const longChunk = Uint8Array.from([...png(3, 2).subarray(0, 33), 0x7f, 0xff, 0xff, 0xff, ...ascii('eXIf'), 1, 2, 3]);
  assert.equal(removePictureLocation(longChunk).bytes, longChunk);
  const riff = webpWith({ exif: { gps: 'full' } });
  riff[4] = 0xff;
  riff[5] = 0xff;
  riff[6] = 0xff;
  riff[7] = 0x7f;
  assert.equal(removePictureLocation(riff).location, true);
  // A JPEG of nothing but empty segments, and a GIF of nothing but empty extensions.
  const segments: number[] = [0xff, 0xd8];
  for (let i = 0; i < 200_000; i++) segments.push(0xff, 0xfe, 0, 2);
  assert.equal(removePictureLocation(Uint8Array.from(segments)).location, false);
  const gifs: number[] = [...gif(2, 3).subarray(0, 19)];
  for (let i = 0; i < 200_000; i++) gifs.push(0x21, 0xfe, 1, 0x20, 0);
  assert.equal(removePictureLocation(Uint8Array.from(gifs)).location, false);
  assert.ok(performance.now() - started < 20_000, `took ${Math.round(performance.now() - started)} ms`);
});

function u32le(n: number): number[] {
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}

test('assetsWithLocation names the carried pictures that tell where they were taken; the warning names the command that removes it', () => {
  const entry = (bytes: Uint8Array): Record<string, unknown> => {
    const made = makeAssetEntry(bytes, { withData: true });
    assert.ok(made.ok);
    return made.entry as unknown as Record<string, unknown>;
  };
  const definition = {
    assets: {
      photo: entry(jpegWith(ALL)),
      plain: entry(jpegWith(NONE)),
      logo: entry(pngWith({ xmp: true })),
      bare: { ...entry(jpegWith(ALL)), data: undefined },
      broken: { ...entry(jpegWith(ALL)), digest: digestBytesSync(png(1, 1)) },
      noData: { type: 'image/png', digest: digestBytesSync(png(1, 1)) },
    },
  };
  assert.deepEqual(assetsWithLocation(definition), ['photo', 'logo']);
  assert.deepEqual(assetsWithLocation({}), []);
  assert.deepEqual(assetsWithLocation(null), []);
  assert.deepEqual(assetsWithLocation({ assets: { a: { data: encodeBase64(jpegWith(ALL)) } } }), [], 'an entry whose digest is not given is not read');
  const words = assetLocationWarning('photo');
  assert.match(words, /photo/);
  assert.match(words, /where it was taken/);
  assert.match(words, /oad asset clean/);
});

test('pictureOrientation reads the orientation of the picture itself, and is 1 when none is given', async () => {
  const { pictureOrientation } = await import('../src/index.ts');
  assert.equal(pictureOrientation(jpegWith({ exif: { gps: false, orientation: 6 } })), 6);
  assert.equal(pictureOrientation(jpegWith({ exif: { gps: 'full', orientation: 8, little: false } })), 8);
  assert.equal(pictureOrientation(pngWith({ exif: { gps: false, orientation: 3 } })), 3);
  assert.equal(pictureOrientation(webpWith({ exif: { gps: false, orientation: 5 } })), 5);
  assert.equal(pictureOrientation(jpeg(9, 7)), 1);
  assert.equal(pictureOrientation(removePictureLocation(jpegWith({ exif: { gps: 'full', orientation: 6 } })).bytes), 6, 'kept when the location goes');
  assert.equal(pictureOrientation(Uint8Array.from([...jpegWith({ exif: { gps: false, orientation: 6 } }), ...jpegWith({ exif: { gps: false, orientation: 3 } })])), 6, 'of the first picture of several');
  assert.equal(pictureOrientation(null as unknown as Uint8Array), 1);
});
