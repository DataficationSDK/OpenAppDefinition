/**
 * Pictures with metadata, built byte by byte for the tests of locations: the
 * small pictures of `pictures.ts` with EXIF data (an orientation, a copyright
 * notice and, when asked, a GPS directory), XMP data (an orientation, a
 * rights notice and, when asked, GPS properties), and a color profile, put
 * where each format keeps them. Every byte here is made by this code.
 */
import { gif, jpeg, png, webpLossless } from './pictures.ts';

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

function u16(n: number, little: boolean): number[] {
  return little ? [n & 255, (n >> 8) & 255] : [(n >> 8) & 255, n & 255];
}

function u32(n: number, little: boolean): number[] {
  const be = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  return little ? be.reverse() : be;
}

/** The latitude 48 deg 51.5 min and the longitude 2 deg 17.4 min, as the EXIF rationals a phone writes. */
export const LATITUDE_RATIONALS = [48, 1, 515, 10, 0, 1];
export const LONGITUDE_RATIONALS = [2, 1, 174, 10, 0, 1];
export const COPYRIGHT = 'Copyright Ada Example';

export interface ExifOptions {
  little?: boolean;
  /** With a GPS directory: `full` holds a version, a latitude and a longitude; `version` only a version. */
  gps?: 'full' | 'version' | false;
  orientation?: number;
}

/**
 * A TIFF structure as EXIF data holds it: the picture's directory with an
 * orientation, a copyright notice and, when asked, a pointer to a GPS
 * directory whose latitude and longitude are rationals stored after it.
 */
export function exifTiff(options: ExifOptions = {}): number[] {
  const little = options.little ?? true;
  const gps = options.gps ?? 'full';
  const copyright = [...ascii(COPYRIGHT), 0];
  const entries = gps === false ? 2 : 3;
  const ifd0 = 8;
  const ifd0End = ifd0 + 2 + entries * 12 + 4;
  const copyrightAt = ifd0End;
  const gpsAt = copyrightAt + copyright.length + (copyright.length & 1);
  const gpsEntries = gps === 'full' ? 5 : 1;
  const gpsEnd = gpsAt + 2 + gpsEntries * 12 + 4;
  const latAt = gpsEnd;
  const lonAt = latAt + 24;
  const entry = (tag: number, type: number, count: number, value: number[]): number[] => [...u16(tag, little), ...u16(type, little), ...u32(count, little), ...value];
  const out: number[] = [...(little ? [0x49, 0x49, 0x2a, 0x00] : [0x4d, 0x4d, 0x00, 0x2a]), ...u32(ifd0, little)];
  out.push(...u16(entries, little));
  out.push(...entry(0x0112, 3, 1, [...u16(options.orientation ?? 6, little), 0, 0]));
  out.push(...entry(0x8298, 2, copyright.length, u32(copyrightAt, little)));
  if (gps !== false) out.push(...entry(0x8825, 4, 1, u32(gpsAt, little)));
  out.push(...u32(0, little));
  out.push(...copyright);
  if (copyright.length & 1) out.push(0);
  if (gps !== false) {
    out.push(...u16(gpsEntries, little));
    out.push(...entry(0x0000, 1, 4, [2, 3, 0, 0]));
    if (gps === 'full') {
      out.push(...entry(0x0001, 2, 2, [...ascii('N'), 0, 0, 0]));
      out.push(...entry(0x0002, 5, 3, u32(latAt, little)));
      out.push(...entry(0x0003, 2, 2, [...ascii('E'), 0, 0, 0]));
      out.push(...entry(0x0004, 5, 3, u32(lonAt, little)));
    }
    out.push(...u32(0, little));
    if (gps === 'full') {
      for (const n of LATITUDE_RATIONALS) out.push(...u32(n, little));
      for (const n of LONGITUDE_RATIONALS) out.push(...u32(n, little));
    }
  }
  return out;
}

/** The bytes of the latitude as `exifTiff` stores them, to look for after a location is removed. */
export function latitudeBytes(little = true): number[] {
  return LATITUDE_RATIONALS.flatMap((n) => u32(n, little));
}

/** An XMP packet with an orientation, a rights notice and, when asked, GPS properties as an attribute and as elements. */
export function xmpPacket(gps: boolean): string {
  return [
    '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '  <rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"',
    `    tiff:Orientation="6"${gps ? ' exif:GPSLatitude="48,51.5N"' : ''}>`,
    ...(gps ? ['   <exif:GPSLongitude>2,17.4E</exif:GPSLongitude>', '   <exif:GPSAltitude>35/1</exif:GPSAltitude>'] : []),
    `   <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${COPYRIGHT}</rdf:li></rdf:Alt></dc:rights>`,
    '   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">A walk with a GPS watch</rdf:li></rdf:Alt></dc:description>',
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    `${' '.repeat(200)}`,
    '<?xpacket end="w"?>',
  ].join('\n');
}

function utf8(text: string): number[] {
  return [...new TextEncoder().encode(text)];
}

/** A stand-in for a color profile: what matters is that its bytes stay as they are. */
export const PROFILE = Array.from({ length: 300 }, (_, i) => (i * 7 + 3) & 255);

export interface Metadata {
  exif?: ExifOptions | false;
  xmp?: boolean | 'none';
  profile?: boolean;
}

function jpegSegment(marker: number, payload: number[]): number[] {
  return [0xff, marker, ...u16(payload.length + 2, false), ...payload];
}

/** A JPEG of 9 by 7 pixels with metadata segments after its start. */
export function jpegWith(meta: Metadata, extra: number[][] = []): Uint8Array {
  const base = jpeg(9, 7);
  const segments: number[] = [];
  if (meta.exif !== false && meta.exif !== undefined) segments.push(...jpegSegment(0xe1, [...ascii('Exif'), 0, 0, ...exifTiff(meta.exif)]));
  if (meta.xmp !== undefined && meta.xmp !== 'none') segments.push(...jpegSegment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...utf8(xmpPacket(meta.xmp))]));
  if (meta.profile === true) segments.push(...jpegSegment(0xe2, [...ascii('ICC_PROFILE'), 0, 1, 1, ...PROFILE]));
  for (const s of extra) segments.push(...s);
  return Uint8Array.from([...base.subarray(0, 2), ...segments, ...base.subarray(2)]);
}

/** A JPEG segment of the given marker and payload. */
export function segment(marker: number, payload: number[]): number[] {
  return jpegSegment(marker, payload);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: ArrayLike<number>): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function pngChunk(type: string, data: number[]): number[] {
  const body = [...ascii(type), ...data];
  return [...u32(data.length, false), ...body, ...u32(crc32(body), false)];
}

/** A PNG of 3 by 2 pixels with metadata chunks after its header chunk. */
export function pngWith(meta: Metadata, extra: number[][] = []): Uint8Array {
  const base = png(3, 2);
  const chunks: number[] = [];
  if (meta.profile === true) chunks.push(...pngChunk('iCCP', [...ascii('profile'), 0, 0, ...PROFILE]));
  if (meta.exif !== false && meta.exif !== undefined) chunks.push(...pngChunk('eXIf', exifTiff(meta.exif)));
  if (meta.xmp !== undefined && meta.xmp !== 'none') chunks.push(...pngChunk('iTXt', [...ascii('XML:com.adobe.xmp'), 0, 0, 0, 0, 0, ...utf8(xmpPacket(meta.xmp))]));
  for (const c of extra) chunks.push(...c);
  return Uint8Array.from([...base.subarray(0, 33), ...chunks, ...base.subarray(33)]);
}

function riffChunk(type: string, payload: number[]): number[] {
  const out = [...ascii(type), ...u32(payload.length, true), ...payload];
  if (payload.length & 1) out.push(0);
  return out;
}

/** An extended WebP of 5 by 4 pixels: VP8X with its flags, a color profile, the picture, then EXIF and XMP chunks; the XMP text `xmpText` when given. */
export function webpWith(meta: Metadata, options: { exifPrefix?: boolean; xmpText?: string } = {}): Uint8Array {
  const simple = webpLossless(5, 4);
  const vp8l = [...simple.subarray(12)];
  const hasExif = meta.exif !== false && meta.exif !== undefined;
  const hasXmp = (meta.xmp !== undefined && meta.xmp !== 'none') || options.xmpText !== undefined;
  const flags = (meta.profile === true ? 0x20 : 0) | (hasExif ? 0x08 : 0) | (hasXmp ? 0x04 : 0);
  const chunks: number[] = [...riffChunk('VP8X', [flags, 0, 0, 0, 4, 0, 0, 3, 0, 0])];
  if (meta.profile === true) chunks.push(...riffChunk('ICCP', PROFILE));
  chunks.push(...vp8l);
  if (hasExif) chunks.push(...riffChunk('EXIF', [...(options.exifPrefix === true ? [...ascii('Exif'), 0, 0] : []), ...exifTiff(meta.exif as ExifOptions)]));
  if (hasXmp) chunks.push(...riffChunk('XMP ', utf8(options.xmpText ?? xmpPacket(meta.xmp as boolean))));
  return Uint8Array.from([...ascii('RIFF'), ...u32(4 + chunks.length, true), ...ascii('WEBP'), ...chunks]);
}

/** The application extension of XMP in a GIF: the identifier, the packet, and the closing bytes that let a reader of sub-blocks pass over it. */
export function gifXmpExtension(text: string): number[] {
  const ramp = Array.from({ length: 256 }, (_, k) => 255 - k);
  return [0x21, 0xff, 0x0b, ...ascii('XMP DataXMP'), ...utf8(text), 0x01, ...ramp, 0x00];
}

/** A GIF of 2 by 3 pixels with an XMP application extension before its picture. */
export function gifWith(meta: Metadata): Uint8Array {
  const base = gif(2, 3);
  // The header, the screen descriptor and a color table of two colors.
  const head = 13 + 6;
  const ext = meta.xmp !== undefined && meta.xmp !== 'none' ? gifXmpExtension(xmpPacket(meta.xmp)) : [];
  return Uint8Array.from([...base.subarray(0, head), ...ext, ...base.subarray(head)]);
}

/** True when `bytes` hold `what` somewhere. */
export function holds(bytes: Uint8Array, what: number[] | string): boolean {
  const needle = typeof what === 'string' ? utf8(what) : what;
  outer: for (let i = 0; i + needle.length <= bytes.length; i++) {
    for (let k = 0; k < needle.length; k++) if (bytes[i + k] !== needle[k]) continue outer;
    return true;
  }
  return false;
}

// Places named in words, as photo managers write them.

/** The properties of XMP that name a place, each with a value found nowhere else in the pictures built here. */
export const XMP_PLACES = [
  { name: 'photoshop:City', value: 'Placeville' },
  { name: 'photoshop:State', value: 'Statehood' },
  { name: 'photoshop:Country', value: 'Countryland' },
  { name: 'Iptc4xmpCore:Location', value: 'Elm Corner' },
  { name: 'Iptc4xmpCore:CountryCode', value: 'PLC' },
  { name: 'Iptc4xmpExt:LocationCreated', value: 'Createdtown' },
  { name: 'Iptc4xmpExt:LocationShown', value: 'Showntown' },
] as const;

/** What a photo manager writes beside a place, which stays: title, caption, keywords, credit, author and copyright. */
export const KEPT_WORDS = { title: 'Evening walk', caption: 'Evening by the river in Old Town', keyword: 'Old Town', credit: 'Ada Example Studio', author: 'Ada Example', authorCity: 'Authortown' };

const NS = {
  photoshop: 'http://ns.adobe.com/photoshop/1.0/',
  Iptc4xmpCore: 'http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/',
  Iptc4xmpExt: 'http://iptc.org/std/Iptc4xmpExt/2008-02-29/',
};

export interface PlaceXmpOptions {
  /** The place properties to write, by their names in `XMP_PLACES`. */
  places?: readonly string[];
  /** A text property as an attribute of the description, or as an element of its own; a structure's fields as attributes or as elements. */
  form?: 'attribute' | 'element';
  /** Beside the places, GPS properties as `xmpPacket` writes them. */
  gps?: boolean;
  /** The prefix each of the three namespaces is bound to, in place of its usual one. */
  prefixes?: Partial<Record<keyof typeof NS, string>>;
}

/**
 * An XMP packet as a photo manager writes it: the places asked for, the
 * title, caption, keywords, credit, author (with the city of the author's
 * address) and copyright, and the orientation.
 */
export function placeXmpPacket(options: PlaceXmpOptions = {}): string {
  const p = { photoshop: 'photoshop', Iptc4xmpCore: 'Iptc4xmpCore', Iptc4xmpExt: 'Iptc4xmpExt', ...options.prefixes };
  const named = (name: string): string => {
    const [prefix, local] = name.split(':') as [keyof typeof NS, string];
    return `${p[prefix]}:${local}`;
  };
  const attributes: string[] = [];
  const elements: string[] = [];
  for (const place of XMP_PLACES) {
    if (!(options.places ?? []).includes(place.name)) continue;
    const name = named(place.name);
    if (place.name.startsWith('Iptc4xmpExt:')) {
      // A structure: a bag of locations, each with its fields.
      if (options.form === 'attribute') elements.push(`   <${name}><rdf:Bag><rdf:li ${p.Iptc4xmpExt}:City="${place.value}" ${p.Iptc4xmpExt}:CountryName="Countryland"/></rdf:Bag></${name}>`);
      else elements.push(`   <${name}>`, '    <rdf:Bag>', '     <rdf:li rdf:parseType="Resource">', `      <${p.Iptc4xmpExt}:City>${place.value}</${p.Iptc4xmpExt}:City>`, `      <${p.Iptc4xmpExt}:Sublocation>Elm Square</${p.Iptc4xmpExt}:Sublocation>`, '     </rdf:li>', '    </rdf:Bag>', `   </${name}>`);
    } else if (options.form === 'attribute') attributes.push(` ${name}="${place.value}"`);
    else elements.push(`   <${name}>${place.value}</${name}>`);
  }
  if (options.gps === true) {
    attributes.push(' exif:GPSLatitude="48,51.5N"');
    elements.push('   <exif:GPSLongitude>2,17.4E</exif:GPSLongitude>');
  }
  const namespaces = Object.entries(NS).map(([k, uri]) => `xmlns:${p[k as keyof typeof NS]}="${uri}"`).join(' ');
  return [
    '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    `  <rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" ${namespaces}`,
    `    tiff:Orientation="6" ${p.photoshop}:Credit="${KEPT_WORDS.credit}"${attributes.join('')}>`,
    ...elements,
    `   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${KEPT_WORDS.title}</rdf:li></rdf:Alt></dc:title>`,
    `   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${KEPT_WORDS.caption}</rdf:li></rdf:Alt></dc:description>`,
    `   <dc:subject><rdf:Bag><rdf:li>${KEPT_WORDS.keyword}</rdf:li><rdf:li>river</rdf:li></rdf:Bag></dc:subject>`,
    `   <dc:creator><rdf:Seq><rdf:li>${KEPT_WORDS.author}</rdf:li></rdf:Seq></dc:creator>`,
    `   <${p.Iptc4xmpCore}:CreatorContactInfo ${p.Iptc4xmpCore}:CiAdrCity="${KEPT_WORDS.authorCity}"/>`,
    `   <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${COPYRIGHT}</rdf:li></rdf:Alt></dc:rights>`,
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    `${' '.repeat(200)}`,
    '<?xpacket end="w"?>',
  ].join('\n');
}

/** The XMP text as a JPEG `APP1` segment carries it. */
export function xmpSegment(text: string): number[] {
  return jpegSegment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...utf8(text)]);
}

/** The XMP text as a PNG `iTXt` chunk carries it. */
export function xmpPngChunk(text: string): number[] {
  return pngChunk('iTXt', [...ascii('XML:com.adobe.xmp'), 0, 0, 0, 0, 0, ...utf8(text)]);
}

/** The datasets of IPTC record 2 that name a place, each with a value found nowhere else in the pictures built here. */
export const IPTC_PLACES = [
  { dataset: 26, value: 'PLC-01-AB' },
  { dataset: 27, value: 'Elm Square' },
  { dataset: 90, value: 'Placeville' },
  { dataset: 92, value: 'Elm Corner' },
  { dataset: 95, value: 'Statehood' },
  { dataset: 100, value: 'PLC' },
  { dataset: 101, value: 'Countryland' },
] as const;

/** One IPTC dataset: the tag marker, record, number and length, then the value; the extended kind, with a length of four bytes, when asked or when the value needs it. */
export function iptcDataset(record: number, dataset: number, value: number[] | string, extended = false): number[] {
  const bytes = typeof value === 'string' ? utf8(value) : value;
  if (extended || bytes.length > 0x7fff) return [0x1c, record, dataset, 0x80, 4, ...u32(bytes.length, false), ...bytes];
  return [0x1c, record, dataset, ...u16(bytes.length, false), ...bytes];
}

/**
 * IPTC data as a photo manager writes it: the coded character set, the
 * record version, the title, keywords, the author, the place datasets asked
 * for, the credit, the copyright and the caption.
 */
export function iptcData(places: readonly number[] = [], options: { extended?: boolean } = {}): number[] {
  const out = [
    ...iptcDataset(1, 90, [0x1b, 0x25, 0x47]),
    ...iptcDataset(2, 0, [0, 4]),
    ...iptcDataset(2, 5, KEPT_WORDS.title),
    ...iptcDataset(2, 25, KEPT_WORDS.keyword),
    ...iptcDataset(2, 25, 'river'),
    ...iptcDataset(2, 80, KEPT_WORDS.author),
  ];
  for (const p of IPTC_PLACES) if (places.includes(p.dataset)) out.push(...iptcDataset(2, p.dataset, p.value, options.extended));
  out.push(...iptcDataset(2, 110, KEPT_WORDS.credit), ...iptcDataset(2, 116, COPYRIGHT), ...iptcDataset(2, 120, KEPT_WORDS.caption));
  return out;
}

/** One Photoshop resource: its signature, number, name as a Pascal string padded to an even length, size, and data padded to an even length. */
export function photoshopResource(id: number, data: number[], name = '', signature = '8BIM'): number[] {
  const pascal = [name.length, ...ascii(name)];
  if (pascal.length & 1) pascal.push(0);
  return [...ascii(signature), ...u16(id, false), ...pascal, ...u32(data.length, false), ...data, ...(data.length & 1 ? [0] : [])];
}

/** A JPEG `APP13` segment of Photoshop resources. */
export function photoshopSegment(resources: number[][]): number[] {
  return jpegSegment(0xed, [...ascii('Photoshop 3.0'), 0, ...resources.flat()]);
}

// Pictures turned by their orientation.

/**
 * A baseline grayscale JPEG of `width` by `height` pixels (multiples of 8,
 * the width of 16), its left half light (228) and its right half dark (28),
 * with EXIF data that gives `orientation`. Each 8 by 8 block is coded by its
 * DC value alone.
 */
export function jpegHalves(width: number, height: number, orientation: number): Uint8Array {
  const across = width / 8;
  const bits: number[] = [];
  const put = (value: number, count: number): void => {
    for (let k = count - 1; k >= 0; k--) bits.push((value >> k) & 1);
  };
  // DC codes of two bits: 00 no difference, 01 a difference of 10 bits, 10 one of 11 bits; the AC code 0 ends a block.
  let previous = 0;
  for (let row = 0; row < height / 8; row++) {
    for (let col = 0; col < across; col++) {
      const dc = col < across / 2 ? 800 : -800;
      const diff = dc - previous;
      previous = dc;
      if (diff === 0) put(0b00, 2);
      else if (Math.abs(diff) < 1024) {
        put(0b01, 2);
        put(diff > 0 ? diff : diff + 1023, 10);
      } else {
        put(0b10, 2);
        put(diff > 0 ? diff : diff + 2047, 11);
      }
      put(0, 1);
    }
  }
  while (bits.length % 8 !== 0) bits.push(1);
  const scan: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    const byte = bits.slice(i, i + 8).reduce((a, bit) => (a << 1) | bit, 0);
    scan.push(byte);
    if (byte === 0xff) scan.push(0);
  }
  const counts = (lengths: number[]): number[] => [...lengths, ...new Array<number>(16 - lengths.length).fill(0)];
  return Uint8Array.from([
    0xff, 0xd8,
    ...jpegSegment(0xe1, [...ascii('Exif'), 0, 0, ...exifTiff({ gps: false, orientation })]),
    0xff, 0xdb, ...u16(67, false), 0x00, ...new Array<number>(64).fill(1),
    0xff, 0xc0, ...u16(11, false), 8, ...u16(height, false), ...u16(width, false), 1, 1, 0x11, 0,
    0xff, 0xc4, ...u16(22, false), 0x00, ...counts([0, 3]), 0, 10, 11,
    0xff, 0xc4, ...u16(20, false), 0x10, ...counts([1]), 0x00,
    0xff, 0xda, ...u16(8, false), 1, 1, 0x00, 0, 63, 0,
    ...scan,
    0xff, 0xd9,
  ]);
}
