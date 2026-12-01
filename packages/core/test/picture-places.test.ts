/**
 * Places named in words: the XMP properties and the IPTC datasets of a place
 * leave a picture with its coordinates, in every container that holds them,
 * and the title, caption, keywords, credit, author and copyright stay. Every
 * picture here is built by the tests, byte by byte.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pictureHasLocation, readPictureHeader, removePictureLocation } from '../src/index.ts';
import { gif, jpeg, png, webpLossless } from './pictures.ts';
import {
  COPYRIGHT,
  IPTC_PLACES,
  KEPT_WORDS,
  XMP_PLACES,
  exifTiff,
  gifXmpExtension,
  holds,
  iptcData,
  iptcDataset,
  jpegWith,
  latitudeBytes,
  photoshopResource,
  photoshopSegment,
  placeXmpPacket,
  pngChunk,
  pngWith,
  segment,
  webpWith,
  xmpPngChunk,
  xmpSegment,
} from './located-pictures.ts';

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

function utf8(text: string): number[] {
  return [...new TextEncoder().encode(text)];
}

function indexOf(b: Uint8Array, what: readonly number[], from = 0): number {
  outer: for (let i = from; i + what.length <= b.length; i++) {
    for (let k = 0; k < what.length; k++) if (b[i + k] !== what[k]) continue outer;
    return i;
  }
  return -1;
}

const GIF_HEAD = 13 + 6;

/** The containers of XMP, each with a way to build a picture around an XMP text (and, beside it, GPS data where the format has EXIF) and the bytes of its picture. */
const XMP_CONTAINERS = [
  { name: 'a JPEG APP1 segment', make: (text: string, gps: boolean) => jpegWith({ exif: gps ? { gps: 'full' } : false }, [xmpSegment(text)]), pixels: () => jpeg(9, 7).subarray(2) },
  { name: 'the XMP resource of a JPEG APP13 segment', make: (text: string, gps: boolean) => jpegWith({ exif: gps ? { gps: 'full' } : false }, [photoshopSegment([photoshopResource(0x0424, utf8(text))])]), pixels: () => jpeg(9, 7).subarray(2) },
  { name: 'a PNG iTXt chunk', make: (text: string, gps: boolean) => pngWith({ exif: gps ? { gps: 'full' } : false }, [xmpPngChunk(text)]), pixels: () => png(3, 2).subarray(33) },
  { name: 'a WebP XMP chunk', make: (text: string, gps: boolean) => webpWith({ exif: gps ? { gps: 'full' } : false }, { xmpText: text }), pixels: () => webpLossless(5, 4).subarray(12) },
  { name: 'a GIF application extension', make: (text: string) => Uint8Array.from([...gif(2, 3).subarray(0, GIF_HEAD), ...gifXmpExtension(text), ...gif(2, 3).subarray(GIF_HEAD)]), pixels: () => gif(2, 3).subarray(GIF_HEAD) },
];

/** What stays in every picture built here, whatever was removed; the city of the author's address is written in XMP only. */
function assertKept(after: Uint8Array, what: string, xmp = true): void {
  for (const [field, words] of Object.entries(KEPT_WORDS)) if (xmp || field !== 'authorCity') assert.ok(holds(after, words), `${what}: the ${field} stays`);
  assert.ok(holds(after, COPYRIGHT), `${what}: the copyright stays`);
}

/** A picture whose location is removed: found first, removed with every other byte where it was, and not found afterwards. */
function assertRemoved(before: Uint8Array, pixels: Uint8Array, what: string): Uint8Array {
  assert.equal(pictureHasLocation(before), true, `${what}: found`);
  const removed = removePictureLocation(before);
  assert.equal(removed.location, true, what);
  assert.equal(removed.unreadable, 0, what);
  const after = removed.bytes;
  assert.equal(after.length, before.length, `${what}: the length is kept`);
  assert.deepEqual(readPictureHeader(after), readPictureHeader(before));
  const at = indexOf(before, [...pixels]);
  assert.ok(at > 0);
  assert.deepEqual(after.subarray(at, at + pixels.length), pixels, `${what}: every pixel byte where it was`);
  assert.equal(pictureHasLocation(after), false, `${what}: nothing is found afterwards`);
  assert.equal(removePictureLocation(after).bytes, after, `${what}: removing again changes nothing`);
  return after;
}

for (const c of XMP_CONTAINERS) {
  for (const place of XMP_PLACES) {
    test(`XMP in ${c.name}: ${place.name} alone and beside GPS data, as an attribute and as an element, leaves; the rest stays`, () => {
      for (const form of ['attribute', 'element'] as const) {
        for (const gps of [false, true]) {
          const what = `${place.name} as an ${form}${gps ? ' beside GPS data' : ''}`;
          const text = placeXmpPacket({ places: [place.name], form, gps });
          const before = c.make(text, gps);
          assert.ok(holds(before, place.value));
          const after = assertRemoved(before, c.pixels(), what);
          assert.equal(holds(after, place.value), false, `${what}: the value is gone`);
          assert.equal(holds(after, `<${place.name}`), false, `${what}: the element is gone`);
          assert.equal(holds(after, `${place.name}=`), false, `${what}: the attribute is gone`);
          assert.equal(holds(after, 'GPSLatitude'), false);
          assert.equal(holds(after, latitudeBytes()), false);
          assertKept(after, what);
          assert.ok(holds(after, 'tiff:Orientation="6"'), `${what}: the orientation stays`);
          assert.ok(holds(after, '<?xpacket end="w"?>'));
        }
      }
    });
  }
}

test('XMP: every place at once, under other prefixes bound to the same namespaces, leaves; the credit in the same namespace and the city of the author stay', () => {
  const text = placeXmpPacket({ places: XMP_PLACES.map((p) => p.name), prefixes: { photoshop: 'ps', Iptc4xmpCore: 'ic', Iptc4xmpExt: 'ie' } });
  const after = assertRemoved(jpegWith({ exif: false }, [xmpSegment(text)]), jpeg(9, 7).subarray(2), 'other prefixes');
  for (const place of XMP_PLACES) assert.equal(holds(after, place.value), false, place.name);
  assert.ok(holds(after, `ps:Credit="${KEPT_WORDS.credit}"`));
  assert.ok(holds(after, `ic:CiAdrCity="${KEPT_WORDS.authorCity}"`));
  assertKept(after, 'other prefixes');
});

test('XMP: the usual prefix is enough, a name in the default namespace is found, and a city in another namespace or outside its binding stays', () => {
  const describe = (body: string): string => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">${body}<dc:rights>${COPYRIGHT}</dc:rights></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const make = (body: string) => jpegWith({ exif: false }, [xmpSegment(describe(body))]);
  // The usual prefix, bound to some other namespace: still removed.
  let after = assertRemoved(make('<photoshop:City xmlns:photoshop="http://example.com/other/">Placeville</photoshop:City>'), jpeg(9, 7).subarray(2), 'usual prefix');
  assert.equal(holds(after, 'Placeville'), false);
  // The default namespace.
  after = assertRemoved(make('<City xmlns="http://ns.adobe.com/photoshop/1.0/">Placeville</City>'), jpeg(9, 7).subarray(2), 'default namespace');
  assert.equal(holds(after, 'Placeville'), false);
  // A prefix bound to the namespace only inside one element: found there, and not in a sibling that binds it elsewhere.
  after = assertRemoved(make('<dc:a xmlns:loc="http://ns.adobe.com/photoshop/1.0/"><loc:City>Placeville</loc:City></dc:a><dc:b xmlns:loc="http://example.com/mine/"><loc:City>Keepville</loc:City></dc:b>'), jpeg(9, 7).subarray(2), 'scoped binding');
  assert.equal(holds(after, 'Placeville'), false);
  assert.ok(holds(after, '<loc:City>Keepville</loc:City>'));
  // A structure whose fields are attributes of an element that has an end tag of its own, as a writer that never shortens an empty element writes it.
  for (const tail of ['', '\n  ']) {
    after = assertRemoved(make(`<Iptc4xmpExt:LocationCreated xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" Iptc4xmpExt:City="Placeville" Iptc4xmpExt:CountryName="Countryland">${tail}</Iptc4xmpExt:LocationCreated>`), jpeg(9, 7).subarray(2), 'fields as attributes, with an end tag');
    assert.equal(holds(after, 'Placeville'), false);
    assert.equal(holds(after, 'Countryland'), false);
  }
  // Cities that are not places of the picture: another namespace, words in a caption, and place properties with nothing in them.
  const bodies = [
    '<my:City xmlns:my="http://example.com/ns/">Keepville</my:City>',
    '<dc:description>Evening in Placeville</dc:description>',
    '<photoshop:City xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">  </photoshop:City>',
    '<dc:x xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:State=""/>',
    '<Iptc4xmpExt:LocationShown xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" rdf:parseType="Resource"/>',
  ];
  for (const body of bodies) {
    const bytes = make(body);
    assert.equal(pictureHasLocation(bytes), false, body);
    assert.equal(removePictureLocation(bytes).bytes, bytes, `${body}: nothing to remove, so the very bytes come back`);
  }
});

test('XMP that is not well-formed and names a city is removed whole, and counted', () => {
  const before = jpegWith({ exif: false }, [xmpSegment('<x:xmpmeta><rdf:Description photoshop:City="Placeville><dc:title>Evening walk</dc:title>')]);
  const removed = removePictureLocation(before);
  assert.equal(removed.unreadable, 1);
  assert.equal(holds(removed.bytes, 'Placeville'), false);
  assert.ok(holds(removed.bytes, [...jpeg(9, 7).subarray(2)]));
});

/** A JPEG with IPTC data in its APP13 segment, beside EXIF data with GPS when asked, and with the IPTC digest when given. */
function jpegWithIptc(iptc: number[], options: { gps?: boolean; digest?: number[]; header?: string } = {}): Uint8Array {
  const resources = [photoshopResource(0x03ed, [0, 72, 0, 0, 0, 1, 0, 1, 0, 72, 0, 0, 0, 1, 0, 1]), photoshopResource(0x0404, iptc)];
  if (options.digest !== undefined) resources.push(photoshopResource(0x0425, options.digest));
  const app13 = options.header === undefined ? photoshopSegment(resources) : segment(0xed, [...ascii(options.header), ...resources.flat()]);
  return jpegWith({ exif: options.gps === true ? { gps: 'full' } : false }, [app13]);
}

function md5(bytes: ArrayLike<number>): number[] {
  return [...createHash('md5').update(Uint8Array.from(bytes)).digest()];
}

for (const place of IPTC_PLACES) {
  test(`IPTC dataset 2:${place.dataset} alone and beside GPS data, of the short and the extended kind, is overwritten with spaces of its length; the rest stays`, () => {
    for (const extended of [false, true]) {
      for (const gps of [false, true]) {
        const what = `2:${place.dataset}${extended ? ' extended' : ''}${gps ? ' beside GPS data' : ''}`;
        const before = jpegWithIptc(iptcData([place.dataset], { extended }), { gps });
        const after = assertRemoved(before, jpeg(9, 7).subarray(2), what);
        assert.equal(holds(after, place.value), false, `${what}: the value is gone`);
        const value = utf8(place.value);
        const tag = iptcDataset(2, place.dataset, value, extended).slice(0, -value.length);
        assert.ok(holds(after, [...tag, ...new Array<number>(value.length).fill(0x20)]), `${what}: the dataset stays, its value spaces of the same length`);
        assert.equal(holds(after, latitudeBytes()), false);
        assertKept(after, what, false);
      }
    }
  });
}

test('IPTC: every place at once leaves, and so does the place in the XMP beside it', () => {
  const xmp = placeXmpPacket({ places: XMP_PLACES.map((p) => p.name) });
  const before = jpegWith({ exif: { gps: 'full' } }, [xmpSegment(xmp), photoshopSegment([photoshopResource(0x0404, iptcData(IPTC_PLACES.map((p) => p.dataset)))])]);
  const after = assertRemoved(before, jpeg(9, 7).subarray(2), 'every place');
  for (const p of [...IPTC_PLACES, ...XMP_PLACES]) assert.equal(holds(after, p.value), false, p.value);
  assertKept(after, 'every place');
});

test('the IPTC digest is written anew when it was the digest of the IPTC data, and left as it was when it was not', () => {
  const iptc = iptcData([90, 101]);
  const before = jpegWithIptc(iptc, { digest: md5(iptc) });
  const after = assertRemoved(before, jpeg(9, 7).subarray(2), 'with its digest');
  const at = indexOf(before, iptc);
  const iptcAfter = after.subarray(at, at + iptc.length);
  assert.equal(holds(iptcAfter, 'Placeville'), false);
  assert.ok(holds(after, md5(iptcAfter)), 'the digest of the IPTC data as it is now');
  assert.equal(holds(after, md5(iptc)), false);
  // A digest that was already not the IPTC data's says the data was changed elsewhere, and stays saying so.
  const stale = new Array<number>(16).fill(7);
  const old = jpegWithIptc(iptc, { digest: stale });
  const kept = assertRemoved(old, jpeg(9, 7).subarray(2), 'with a stale digest');
  assert.ok(holds(kept, stale));
});

test('Photoshop resources: the older identifier is read, EXIF data in a resource loses its GPS directory, and an APP13 segment of another kind is not touched', () => {
  const old = jpegWithIptc(iptcData([90]), { header: 'Adobe_Photoshop2.5:' });
  assert.equal(holds(assertRemoved(old, jpeg(9, 7).subarray(2), 'older identifier'), 'Placeville'), false);
  const exif = jpegWith({ exif: false }, [photoshopSegment([photoshopResource(0x0422, exifTiff({ gps: 'full' }))])]);
  assert.equal(holds(assertRemoved(exif, jpeg(9, 7).subarray(2), 'EXIF resource'), latitudeBytes()), false);
  const other = jpegWith({ exif: false }, [segment(0xed, [...ascii('Some Other Tool'), 0, ...iptcData([90])])]);
  assert.equal(pictureHasLocation(other), false);
  assert.equal(removePictureLocation(other).bytes, other);
  // Zero bytes after the last resource and after the last dataset are padding.
  const padded = jpegWith({ exif: false }, [photoshopSegment([photoshopResource(0x0404, [...iptcData([90]), 0, 0, 0]), [0, 0, 0, 0]])]);
  assert.equal(holds(assertRemoved(padded, jpeg(9, 7).subarray(2), 'padding'), 'Placeville'), false);
});

test('a PNG text chunk of raw IPTC or Photoshop data is removed whole, as the other raw profiles are', () => {
  for (const keyword of ['Raw profile type iptc', 'Raw profile type 8bim']) {
    const before = pngWith({ exif: false }, [pngChunk('tEXt', [...ascii(keyword), 0, ...ascii('\niptc\n      20\n1c025a000a506c61636576696c6c65\n')])]);
    const removed = removePictureLocation(before);
    assert.equal(removed.unreadable, 1, keyword);
    assert.equal(holds(removed.bytes, keyword), false);
    assert.ok(holds(removed.bytes, [...png(3, 2).subarray(33)]));
  }
});

test('hostile and cut-off Photoshop and IPTC blocks: removed whole and counted, never a throw, in bounded time', () => {
  const started = performance.now();
  const pixels = jpeg(9, 7).subarray(2);
  const unreadable = (resources: number[], what: string): void => {
    const before = jpegWith({ exif: false }, [photoshopSegment([resources])]);
    const removed = removePictureLocation(before);
    assert.equal(removed.unreadable, 1, what);
    assert.equal(holds(removed.bytes, ascii('Photoshop 3.0')), false, `${what}: the segment is gone`);
    assert.ok(holds(removed.bytes, [...pixels]), `${what}: the picture stays`);
    assert.equal(pictureHasLocation(removed.bytes), false);
  };
  const iptc = iptcData([90]);
  // A dataset whose length runs past the end of its resource.
  unreadable(photoshopResource(0x0404, [...iptc, 0x1c, 2, 90, 0x7f, 0xff, ...ascii('Placeville')]), 'a dataset past its end');
  // A dataset cut off in its tag.
  unreadable(photoshopResource(0x0404, [...iptc, 0x1c, 2]), 'a dataset cut off');
  // The extended kind with a length of no bytes, of five, and longer than the data.
  unreadable(photoshopResource(0x0404, [0x1c, 2, 90, 0x80, 0x00, ...ascii('Placeville')]), 'an extended length of no bytes');
  unreadable(photoshopResource(0x0404, [0x1c, 2, 90, 0x80, 0x05, 0, 0, 0, 0, 10, ...ascii('Placeville')]), 'an extended length of five bytes');
  unreadable(photoshopResource(0x0404, [0x1c, 2, 90, 0x80, 0x04, 0xff, 0xff, 0xff, 0xff, ...ascii('Placeville')]), 'an extended length past the end');
  // A resource that is not IPTC data at all.
  unreadable(photoshopResource(0x0404, ascii('City: Placeville')), 'not IPTC data');
  // A resource whose size or name runs past the end of the segment.
  const big = photoshopResource(0x0404, iptc);
  big.splice(8, 4, 0x00, 0x01, 0x00, 0x00);
  unreadable(big, 'a resource past its end');
  unreadable([...ascii('8BIM'), 0x04, 0x04, 200, ...ascii('name')], 'a name past its end');
  unreadable([...photoshopResource(0x03ed, [1, 2]), ...ascii('XXXX'), 1, 2, 3], 'a signature that is not one');

  // Many datasets and resources of nothing, and deep XMP that binds a prefix at every level: linear work.
  const empties = new Array<number>(6000).fill(0).flatMap(() => [0x1c, 2, 5, 0, 0]);
  const many = jpegWith({ exif: false }, [photoshopSegment([photoshopResource(0x0404, empties.slice(0, 30_000))])]);
  assert.equal(removePictureLocation(many).bytes, many);
  const resources = new Array<number>(2500).fill(0).flatMap(() => photoshopResource(0x0400, []));
  const lots = jpegWith({ exif: false }, [photoshopSegment([resources.slice(0, 30_000)])]);
  assert.equal(removePictureLocation(lots).bytes, lots);
  const depth = 4000;
  const deep = `${'<a:x xmlns:a="http://ns.adobe.com/photoshop/1.0/">'.repeat(depth)}<a:City>Placeville</a:City>${'</a:x>'.repeat(depth)}`;
  const chunk = Uint8Array.from(xmpPngChunk(deep));
  const plain = png(3, 2);
  const nested = new Uint8Array(plain.length + chunk.length);
  nested.set(plain.subarray(0, 33));
  nested.set(chunk, 33);
  nested.set(plain.subarray(33), 33 + chunk.length);
  const removed = removePictureLocation(nested);
  assert.equal(removed.location, true);
  assert.equal(holds(removed.bytes, 'Placeville'), false);

  // Random damage to a segment of IPTC and XMP: every result reads, nothing throws.
  let seed = 7;
  const next = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
  const base = jpegWithIptc(iptcData(IPTC_PLACES.map((p) => p.dataset)), { digest: md5(iptcData()) });
  const app13 = indexOf(base, [0xff, 0xed]);
  for (let round = 0; round < 3000; round++) {
    const bytes = base.slice();
    for (let k = 0; k < 1 + (next() % 4); k++) bytes[app13 + 4 + (next() % 300)] = next() & 255;
    const r = removePictureLocation(bytes);
    assert.ok(r.bytes instanceof Uint8Array);
    assert.equal(typeof pictureHasLocation(r.bytes), 'boolean');
    assert.equal(pictureHasLocation(r.bytes), false, `round ${round}: nothing is left to find`);
  }
  assert.ok(performance.now() - started < 20_000, `took ${Math.round(performance.now() - started)} ms`);
});
