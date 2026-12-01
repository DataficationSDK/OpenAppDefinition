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

/** An extended WebP of 5 by 4 pixels: VP8X with its flags, a color profile, the picture, then EXIF and XMP chunks. */
export function webpWith(meta: Metadata, options: { exifPrefix?: boolean } = {}): Uint8Array {
  const simple = webpLossless(5, 4);
  const vp8l = [...simple.subarray(12)];
  const hasExif = meta.exif !== false && meta.exif !== undefined;
  const hasXmp = meta.xmp !== undefined && meta.xmp !== 'none';
  const flags = (meta.profile === true ? 0x20 : 0) | (hasExif ? 0x08 : 0) | (hasXmp ? 0x04 : 0);
  const chunks: number[] = [...riffChunk('VP8X', [flags, 0, 0, 0, 4, 0, 0, 3, 0, 0])];
  if (meta.profile === true) chunks.push(...riffChunk('ICCP', PROFILE));
  chunks.push(...vp8l);
  if (hasExif) chunks.push(...riffChunk('EXIF', [...(options.exifPrefix === true ? [...ascii('Exif'), 0, 0] : []), ...exifTiff(meta.exif as ExifOptions)]));
  if (hasXmp) chunks.push(...riffChunk('XMP ', utf8(xmpPacket(meta.xmp as boolean))));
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
