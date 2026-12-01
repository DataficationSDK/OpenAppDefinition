/**
 * Where a picture was taken: the location a camera or a phone writes into
 * the metadata of a picture. This module finds it and removes it, reading
 * only the containers of PNG, JPEG, WebP and GIF pictures and never decoding
 * a pixel.
 *
 * A location is
 *
 * - the GPS directory of EXIF data: a JPEG `APP1` segment that starts with
 *   `Exif`, a PNG `eXIf` chunk, a WebP `EXIF` chunk;
 * - a GPS property of XMP data (any property whose local name starts with
 *   `GPS`, such as `exif:GPSLatitude`, in any letter case): a JPEG `APP1`
 *   segment of XMP and the `APP1` segments of extended XMP, a PNG `iTXt`
 *   chunk with the keyword `XML:com.adobe.xmp`, a WebP `XMP ` chunk, the XMP
 *   application extension of a GIF.
 *
 * Everything else stays as it was: the pixel data, the orientation, the
 * color profile, notices of author and copyright, and every other property.
 * The edits keep every other byte where it was: in EXIF data the GPS
 * directory's entry is taken out of its directory (the entries after it move
 * up by one) and the bytes of the GPS directory and of its values are set to
 * zero; in XMP data each GPS property is overwritten with spaces, which XML
 * reads as the white space between attributes and elements. The length of
 * every segment and chunk is kept, so offsets that point into the file, such
 * as those of a JPEG's MPF data, still hold. A PNG chunk that changes gets
 * its new CRC.
 *
 * A metadata block whose structure cannot be read, so that nobody can say
 * whether it holds a location, is removed whole, and the result says how
 * many were: an EXIF block whose header or first directory lies outside it,
 * an XMP packet that is not well-formed XML and holds the letters "GPS"
 * somewhere, XMP in a PNG `iTXt` chunk that is compressed, a PNG text chunk
 * of the "Raw profile type" kind that holds EXIF or XMP data as text, the
 * parts of extended XMP that do not make up a whole, and a GIF application
 * extension of XMP without its closing bytes. Removing such a block costs
 * whatever else it held; for EXIF that includes the orientation.
 *
 * The functions never throw and never loop: every walk moves forward through
 * the bytes, a directory is read only within its block, offsets that point
 * backwards or at each other are not followed more than once, and the work
 * is bounded by a small multiple of the length of the bytes.
 */

import { checkAssetData } from './assets.ts';

/** What `removePictureLocation` did. */
export interface PictureLocationRemoval {
  /** The picture without its location: the very bytes given when nothing changed, a new array otherwise. */
  bytes: Uint8Array;
  /** True when the picture said where it was taken, and that was removed. */
  location: boolean;
  /** The number of metadata blocks that could not be read and were removed whole. */
  unreadable: number;
}

/** One block's finding: whether it held a location, or whether it could not be read. */
type Finding = 'none' | 'location' | 'unreadable';

/** A range of bytes, `[from, to)`. */
type Range = [number, number];

const SPACE = 0x20;

function u16be(b: Uint8Array, at: number): number {
  return (b[at]! << 8) | b[at + 1]!;
}

function u16le(b: Uint8Array, at: number): number {
  return b[at]! | (b[at + 1]! << 8);
}

function u32be(b: Uint8Array, at: number): number {
  return b[at]! * 0x1000000 + ((b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!);
}

function u32le(b: Uint8Array, at: number): number {
  return b[at + 3]! * 0x1000000 + ((b[at + 2]! << 16) | (b[at + 1]! << 8) | b[at]!);
}

function put32be(b: Uint8Array, at: number, n: number): void {
  b[at] = (n >>> 24) & 255;
  b[at + 1] = (n >>> 16) & 255;
  b[at + 2] = (n >>> 8) & 255;
  b[at + 3] = n & 255;
}

function put32le(b: Uint8Array, at: number, n: number): void {
  b[at] = n & 255;
  b[at + 1] = (n >>> 8) & 255;
  b[at + 2] = (n >>> 16) & 255;
  b[at + 3] = (n >>> 24) & 255;
}

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

function startsWith(b: Uint8Array, at: number, expected: readonly number[], end = b.length): boolean {
  if (at < 0 || at + expected.length > end) return false;
  for (let i = 0; i < expected.length; i++) if (b[at + i] !== expected[i]) return false;
  return true;
}

/** Sets the bytes of the ranges to `value`, each byte at most once: the ranges are merged first, so overlapping ones cost no more than the bytes they cover. */
function fill(b: Uint8Array, ranges: Range[], value: number, start: number, end: number): void {
  const inside = ranges.map(([f, t]): Range => [Math.max(start, f), Math.min(end, t)]).filter(([f, t]) => f < t).sort((x, y) => x[0] - y[0]);
  let reached = start;
  for (const [f, t] of inside) {
    for (let i = Math.max(f, reached); i < t; i++) b[i] = value;
    reached = Math.max(reached, t);
  }
}

// EXIF: a TIFF structure.

const GPS_POINTER = 0x8825;
const GPS_VERSION = 0x0000;
const ORIENTATION = 0x0112;
/** The size in bytes of one value of each TIFF type, by type number. */
const TIFF_TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];

/**
 * The GPS directory of the TIFF structure in `b` from `start` to `end`.
 * With `edit`, the GPS pointer entries of the first two directories (the
 * picture's and its thumbnail's) are taken out and the GPS directory and its
 * values are set to zero, in place. 'location' when the GPS directory held
 * any entry beyond its version; 'unreadable' when the header or the first
 * directory does not lie within the block.
 */
function tiffLocation(b: Uint8Array, start: number, end: number, edit: boolean, plan?: Plan): Finding {
  const length = end - start;
  if (length < 8) return 'unreadable';
  let little: boolean;
  if (startsWith(b, start, [0x49, 0x49, 0x2a, 0x00], end)) little = true;
  else if (startsWith(b, start, [0x4d, 0x4d, 0x00, 0x2a], end)) little = false;
  else return 'unreadable';
  const r16 = (at: number): number => (little ? u16le(b, start + at) : u16be(b, start + at));
  const r32 = (at: number): number => (little ? u32le(b, start + at) : u32be(b, start + at));
  const w16 = (at: number, n: number): void => {
    b[start + at + (little ? 0 : 1)] = n & 255;
    b[start + at + (little ? 1 : 0)] = (n >>> 8) & 255;
  };

  // The entries of GPS directories read in all: directories that overlap cost no more than twice the entries the block could hold.
  let budget = 2 * Math.floor(length / 12) + 16;
  // The GPS directory at `at` and the values its entries point to, added to `regions`; true when it holds more than its version.
  const gpsDirectory = (at: number, regions: Range[]): boolean => {
    if (at < 8 || at + 2 > length) return false;
    const n = r16(at);
    const whole = Math.min(n, Math.floor((length - at - 2) / 12), budget);
    budget -= whole;
    let more = whole < Math.min(n, Math.floor((length - at - 2) / 12));
    for (let k = 0; k < whole; k++) {
      const e = at + 2 + k * 12;
      if (r16(e) !== GPS_VERSION) more = true;
      const size = (TIFF_TYPE_SIZE[r16(e + 2)] ?? 1) * r32(e + 4);
      if (size > 4) {
        const value = r32(e + 8);
        if (value < length) regions.push([start + value, start + Math.min(length, value + size)]);
      }
    }
    regions.push([start + at, start + Math.min(length, at + 2 + n * 12 + 4)]);
    return more;
  };

  let found: Finding = 'none';
  const visited = new Set<number>();
  let ifd = r32(4);
  // The picture's directory, then the thumbnail's: a GPS pointer belongs in the first, and some writers put one in the second.
  for (let step = 0; step < 2; step++) {
    if (ifd < 8 || ifd + 2 > length || visited.has(ifd)) {
      if (step === 0) return 'unreadable';
      break;
    }
    visited.add(ifd);
    const count = r16(ifd);
    const entriesEnd = ifd + 2 + count * 12;
    if (entriesEnd > length) {
      if (step === 0) return 'unreadable';
      break;
    }
    const hasNext = entriesEnd + 4 <= length;
    const next = hasNext ? r32(entriesEnd) : 0;
    const gps = new Set<number>();
    for (let i = 0; i < count; i++) {
      const tag = r16(ifd + 2 + i * 12);
      if (tag === GPS_POINTER) gps.add(i);
      // The orientation of the picture itself, a SHORT of 1 to 8, from its own directory.
      if (tag === ORIENTATION && step === 0 && plan !== undefined && plan.orientation === undefined && r16(ifd + 4 + i * 12) === 3) {
        const value = r16(ifd + 10 + i * 12);
        if (value >= 1 && value <= 8) plan.orientation = value;
      }
    }
    if (gps.size > 0) {
      const regions: Range[] = [];
      for (const i of gps) if (gpsDirectory(r32(ifd + 2 + i * 12 + 8), regions)) found = 'location';
      if (edit) {
        // The directory without the GPS entries is read before anything is set to zero, and written after.
        const kept: Uint8Array[] = [];
        for (let i = 0; i < count; i++) if (!gps.has(i)) kept.push(b.slice(start + ifd + 2 + i * 12, start + ifd + 14 + i * 12));
        const nextBytes = hasNext ? b.slice(start + entriesEnd, start + entriesEnd + 4) : undefined;
        fill(b, regions, 0, start, end);
        w16(ifd, kept.length);
        kept.forEach((entry, k) => b.set(entry, start + ifd + 2 + k * 12));
        let at = ifd + 2 + kept.length * 12;
        if (nextBytes !== undefined) {
          b.set(nextBytes, start + at);
          at += 4;
        }
        fill(b, [[start + at, start + entriesEnd + (hasNext ? 4 : 0)]], 0, start, end);
      }
    }
    if (next === 0) break;
    ifd = next;
  }
  return found;
}

// XMP: XML text.

/** True when the bytes from `start` to `end` hold the letters GPS in any case. */
function mentionsGps(b: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i + 2 < end; i++) {
    if ((b[i]! | 0x20) === 0x67 && (b[i + 1]! | 0x20) === 0x70 && (b[i + 2]! | 0x20) === 0x73) return true;
  }
  return false;
}

/** True when a qualified name, such as `exif:GPSLatitude`, names a GPS property other than the version. */
function isGpsName(name: string): boolean {
  const local = name.slice(name.indexOf(':') + 1).toLowerCase();
  return local.startsWith('gps') && local !== 'gpsversionid' && !name.toLowerCase().startsWith('xmlns');
}

/** True when a qualified name is a GPS property at all, the version included. */
function isAnyGpsName(name: string): boolean {
  return name.slice(name.indexOf(':') + 1).toLowerCase().startsWith('gps') && !name.toLowerCase().startsWith('xmlns');
}

function isSpace(c: number | undefined): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
}

function isNameEnd(c: number | undefined): boolean {
  return c === undefined || isSpace(c) || c === 0x2f || c === 0x3e || c === 0x3d;
}

/** The first `at` from `from` where the bytes `what` start, before `end`; -1 when there is none. */
function indexOf(b: Uint8Array, what: readonly number[], from: number, end: number): number {
  outer: for (let i = from; i + what.length <= end; i++) {
    for (let k = 0; k < what.length; k++) if (b[i + k] !== what[k]) continue outer;
    return i;
  }
  return -1;
}

const COMMENT_END = ascii('-->');
const PI_END = ascii('?>');
const CDATA_START = ascii('<![CDATA[');
const CDATA_END = ascii(']]>');

/**
 * The GPS properties of the XMP text from `start` to `end`, as ranges to
 * overwrite with spaces: each attribute and each element whose name is a GPS
 * property. `location` is true when one of them is more than the version;
 * `unreadable` when the text holds the letters GPS and is not well-formed
 * enough to find them.
 */
function xmpGps(b: Uint8Array, start: number, end: number): { ranges: Range[]; location: boolean; unreadable: boolean } {
  const none = { ranges: [], location: false, unreadable: false };
  // A property's name holds the letters GPS; text without them holds no such property.
  if (!mentionsGps(b, start, end)) return none;
  const ranges: Range[] = [];
  let location = false;
  const bad = { ranges: [], location: false, unreadable: true };
  // Open elements: their name and, for a GPS property, where it starts.
  const stack: { name: string; from: number }[] = [];
  let gpsOpen = 0;
  const nameAt = (at: number): number => {
    let i = at;
    while (i < end && !isNameEnd(b[i])) i++;
    return i;
  };
  const text = (from: number, to: number): string => String.fromCharCode(...b.subarray(from, Math.min(to, from + 256)));
  let i = start;
  while (i < end) {
    if (b[i] !== 0x3c) {
      i++;
      continue;
    }
    if (startsWith(b, i, [0x3c, 0x21, 0x2d, 0x2d], end)) {
      const close = indexOf(b, COMMENT_END, i + 4, end);
      if (close < 0) return bad;
      i = close + 3;
      continue;
    }
    if (startsWith(b, i, CDATA_START, end)) {
      const close = indexOf(b, CDATA_END, i + 9, end);
      if (close < 0) return bad;
      i = close + 3;
      continue;
    }
    if (b[i + 1] === 0x3f) {
      const close = indexOf(b, PI_END, i + 2, end);
      if (close < 0) return bad;
      i = close + 2;
      continue;
    }
    if (b[i + 1] === 0x21) {
      const close = indexOf(b, [0x3e], i + 2, end);
      if (close < 0) return bad;
      i = close + 1;
      continue;
    }
    if (b[i + 1] === 0x2f) {
      // An end tag closes the innermost open element of its name, and every element opened inside it.
      const nameEnd = nameAt(i + 2);
      const name = text(i + 2, nameEnd);
      const close = indexOf(b, [0x3e], nameEnd, end);
      if (close < 0) return bad;
      let k = stack.length - 1;
      while (k >= 0 && stack[k]!.name !== name) k--;
      if (k < 0) return bad;
      const open = stack[k]!;
      stack.length = k;
      if (open.from >= 0) {
        ranges.push([open.from, close + 1]);
        gpsOpen--;
      }
      i = close + 1;
      continue;
    }
    // A start tag: its name, its attributes, and whether it closes itself.
    const tagStart = i;
    const nameEnd = nameAt(i + 1);
    if (nameEnd === i + 1) return bad;
    const name = text(i + 1, nameEnd);
    let at = nameEnd;
    let selfClosing = false;
    for (;;) {
      while (at < end && isSpace(b[at])) at++;
      if (at >= end) return bad;
      if (b[at] === 0x3e) {
        at++;
        break;
      }
      if (b[at] === 0x2f && b[at + 1] === 0x3e) {
        selfClosing = true;
        at += 2;
        break;
      }
      const attrStart = at;
      const attrEnd = nameAt(at);
      if (attrEnd === at) return bad;
      let q = attrEnd;
      while (q < end && isSpace(b[q])) q++;
      if (b[q] !== 0x3d) return bad;
      q++;
      while (q < end && isSpace(b[q])) q++;
      const quote = b[q];
      if (quote !== 0x22 && quote !== 0x27) return bad;
      const valueEnd = indexOf(b, [quote], q + 1, end);
      if (valueEnd < 0) return bad;
      const attr = text(attrStart, attrEnd);
      if (isAnyGpsName(attr)) {
        ranges.push([attrStart, valueEnd + 1]);
        if (isGpsName(attr)) location = true;
      }
      at = valueEnd + 1;
    }
    const gps = gpsOpen === 0 && isAnyGpsName(name);
    if (gps && isGpsName(name)) location = true;
    if (selfClosing) {
      if (gps) ranges.push([tagStart, at]);
    } else {
      stack.push({ name, from: gps ? tagStart : -1 });
      if (gps) gpsOpen++;
    }
    i = at;
  }
  if (gpsOpen > 0) return bad;
  return { ranges, location, unreadable: false };
}

// The containers.

interface Plan {
  /** The bytes, changed in place. */
  out: Uint8Array;
  /** Ranges of `out` to cut out at the end: blocks that could not be read. */
  cuts: Range[];
  location: boolean;
  unreadable: number;
  edit: boolean;
  /** The EXIF orientation of the first picture that gives one. */
  orientation?: number;
}

/** Notes what a block's finding means for the whole picture: a block that cannot be read is cut out. */
function noteFinding(plan: Plan, finding: Finding, block: Range): void {
  if (finding === 'location') plan.location = true;
  if (finding === 'unreadable') {
    plan.unreadable++;
    plan.cuts.push(block);
  }
}

/** An XMP text in place: its GPS properties overwritten with spaces. */
function xmpInPlace(plan: Plan, start: number, end: number, block: Range): boolean {
  const found = xmpGps(plan.out, start, end);
  if (found.unreadable) {
    noteFinding(plan, 'unreadable', block);
    return false;
  }
  if (found.location) plan.location = true;
  if (plan.edit && found.ranges.length > 0) {
    fill(plan.out, found.ranges, SPACE, start, end);
    return true;
  }
  return false;
}

const EXIF_ID = [...ascii('Exif'), 0, 0];
const XMP_ID = [...ascii('http://ns.adobe.com/xap/1.0/'), 0];
const XMP_EXTENSION_ID = [...ascii('http://ns.adobe.com/xmp/extension/'), 0];

interface ExtensionPart {
  segment: Range;
  data: Range;
  offset: number;
  full: number;
}

function jpeg(plan: Plan): void {
  const b = plan.out;
  const extensions = new Map<string, ExtensionPart[]>();
  let at = 2;
  // Segments, scans and the pictures that follow the first (as MPF adds them), each walk step forward.
  while (at < b.length) {
    if (b[at] !== 0xff) break;
    while (at < b.length && b[at] === 0xff) at++;
    if (at >= b.length) break;
    const marker = b[at]!;
    const segmentStart = at - 1;
    at++;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) {
      // The end of a picture: another may follow it.
      if (b[at] === 0xff && b[at + 1] === 0xd8) at += 2;
      else break;
      continue;
    }
    if (at + 2 > b.length) break;
    const length = u16be(b, at);
    if (length < 2 || at + length > b.length) break;
    const dataStart = at + 2;
    const segmentEnd = at + length;
    if (marker === 0xe1) {
      const block: Range = [segmentStart, segmentEnd];
      if (startsWith(b, dataStart, EXIF_ID, segmentEnd)) {
        noteFinding(plan, tiffLocation(b, dataStart + 6, segmentEnd, plan.edit, plan), block);
      } else if (startsWith(b, dataStart, XMP_ID, segmentEnd)) {
        xmpInPlace(plan, dataStart + XMP_ID.length, segmentEnd, block);
      } else if (startsWith(b, dataStart, XMP_EXTENSION_ID, segmentEnd)) {
        const head = dataStart + XMP_EXTENSION_ID.length;
        const guid = head + 40 <= segmentEnd ? String.fromCharCode(...b.subarray(head, head + 32)) : '';
        const part: ExtensionPart = { segment: block, data: [head + 40, segmentEnd], offset: head + 40 <= segmentEnd ? u32be(b, head + 36) : -1, full: head + 40 <= segmentEnd ? u32be(b, head + 32) : -1 };
        const known = extensions.get(guid);
        if (known === undefined) extensions.set(guid, [part]);
        else known.push(part);
      }
    }
    at = segmentEnd;
    if (marker === 0xda) {
      // The scan's coded data runs up to the next marker other than a stuffed byte or a restart.
      while (at + 1 < b.length && !(b[at] === 0xff && b[at + 1] !== 0x00 && !(b[at + 1]! >= 0xd0 && b[at + 1]! <= 0xd7) && b[at + 1] !== 0xff)) at++;
      if (at + 1 >= b.length) break;
    }
  }
  for (const parts of extensions.values()) extendedXmp(plan, parts);
}

/** The parts of one extended XMP: read as one text when they make up a whole, and removed when they do not. */
function extendedXmp(plan: Plan, parts: ExtensionPart[]): void {
  const sorted = [...parts].sort((x, y) => x.offset - y.offset);
  const full = sorted[0]!.full;
  let covered = 0;
  for (const p of sorted) {
    if (p.full !== full || p.offset !== covered) break;
    covered += p.data[1] - p.data[0];
  }
  if (covered !== full || full <= 0) {
    plan.unreadable++;
    for (const p of parts) plan.cuts.push(p.segment);
    return;
  }
  const whole = new Uint8Array(full);
  for (const p of sorted) whole.set(plan.out.subarray(p.data[0], p.data[1]), p.offset);
  const found = xmpGps(whole, 0, full);
  if (found.unreadable) {
    plan.unreadable++;
    for (const p of parts) plan.cuts.push(p.segment);
    return;
  }
  if (found.location) plan.location = true;
  if (!plan.edit || found.ranges.length === 0) return;
  fill(whole, found.ranges, SPACE, 0, full);
  for (const p of sorted) plan.out.set(whole.subarray(p.offset, p.offset + (p.data[1] - p.data[0])), p.data[0]);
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

function crc32(b: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const XMP_KEYWORD = ascii('XML:com.adobe.xmp');
/** The keywords, in lower case, of the PNG text chunks that hold EXIF or XMP data written out as hexadecimal text. */
const RAW_PROFILES = new Set(['raw profile type exif', 'raw profile type app1', 'raw profile type xmp']);

function png(plan: Plan): void {
  const b = plan.out;
  let at = 8;
  while (at + 12 <= b.length) {
    const length = u32be(b, at);
    const type = String.fromCharCode(b[at + 4]!, b[at + 5]!, b[at + 6]!, b[at + 7]!);
    const dataStart = at + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > b.length) break;
    const block: Range = [at, dataEnd + 4];
    let changed = false;
    if (type === 'eXIf') {
      const before = plan.edit ? b.slice(dataStart, dataEnd) : undefined;
      const finding = tiffLocation(b, dataStart, dataEnd, plan.edit, plan);
      noteFinding(plan, finding, block);
      changed = before !== undefined && finding !== 'unreadable' && before.some((v, k) => v !== b[dataStart + k]);
    } else if (type === 'iTXt' && startsWith(b, dataStart, [...XMP_KEYWORD, 0], dataEnd)) {
      // Keyword and NUL, the compression flag and method, a language tag and a translated keyword each ending in NUL, then the text.
      const flag = dataStart + XMP_KEYWORD.length + 1;
      const language = flag + 2;
      const languageEnd = indexOf(b, [0], language, dataEnd);
      const translatedEnd = languageEnd < 0 ? -1 : indexOf(b, [0], languageEnd + 1, dataEnd);
      if (b[flag] !== 0 || translatedEnd < 0) noteFinding(plan, 'unreadable', block);
      else changed = xmpInPlace(plan, translatedEnd + 1, dataEnd, block);
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const keywordEnd = indexOf(b, [0], dataStart, Math.min(dataEnd, dataStart + 80));
      const keyword = keywordEnd < 0 ? '' : String.fromCharCode(...b.subarray(dataStart, keywordEnd)).toLowerCase();
      if (RAW_PROFILES.has(keyword)) noteFinding(plan, 'unreadable', block);
    }
    if (changed && plan.edit) put32be(b, dataEnd, crc32(b, at + 4, dataEnd));
    if (type === 'IEND') break;
    at = dataEnd + 4;
  }
}

function webp(plan: Plan): void {
  const b = plan.out;
  if (b.length < 12 || !startsWith(b, 8, ascii('WEBP'))) return;
  const riffEnd = Math.min(b.length, 8 + u32le(b, 4));
  let at = 12;
  while (at + 8 <= riffEnd) {
    const type = String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);
    const length = u32le(b, at + 4);
    const dataStart = at + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > riffEnd) break;
    const block: Range = [at, Math.min(riffEnd, dataEnd + (length & 1))];
    if (type === 'EXIF') {
      // Some writers put the JPEG identifier before the TIFF structure.
      const tiff = startsWith(b, dataStart, EXIF_ID, dataEnd) ? dataStart + 6 : dataStart;
      noteFinding(plan, tiffLocation(b, tiff, dataEnd, plan.edit, plan), block);
    } else if (type === 'XMP ') {
      xmpInPlace(plan, dataStart, dataEnd, block);
    }
    at = dataEnd + (length & 1);
  }
}

/** After chunks were cut from a WebP: its RIFF size, and the VP8X flags that say an EXIF or XMP chunk is there. */
function webpAfterCuts(b: Uint8Array): void {
  if (b.length < 12) return;
  put32le(b, 4, b.length - 8);
  if (!startsWith(b, 12, ascii('VP8X')) || b.length < 21) return;
  let exif = false;
  let xmp = false;
  let at = 12;
  while (at + 8 <= b.length) {
    const type = String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);
    const length = u32le(b, at + 4);
    if (type === 'EXIF') exif = true;
    if (type === 'XMP ') xmp = true;
    at += 8 + length + (length & 1);
  }
  if (!exif) b[20] = b[20]! & ~0x08;
  if (!xmp) b[20] = b[20]! & ~0x04;
}

const XMP_APPLICATION = [0x21, 0xff, 0x0b, ...ascii('XMP DataXMP')];

function gif(plan: Plan): void {
  const b = plan.out;
  if (b.length < 13) return;
  let at = 13;
  if (b[10]! & 0x80) at += 3 * (1 << ((b[10]! & 7) + 1));
  /** The end of the data sub-blocks from `from`: the position after their terminator, or -1 when they run past the end. */
  const subBlocks = (from: number): number => {
    let q = from;
    while (q < b.length) {
      const size = b[q]!;
      if (size === 0) return q + 1;
      q += size + 1;
    }
    return -1;
  };
  while (at < b.length) {
    const introducer = b[at];
    if (introducer === 0x3b) break;
    if (introducer === 0x21) {
      const end = subBlocks(at + 2);
      if (end < 0) break;
      if (startsWith(b, at, XMP_APPLICATION)) {
        // The XMP text, then the closing bytes that let a reader of sub-blocks pass over it: 01, FF down to 00, and the terminator.
        const textStart = at + XMP_APPLICATION.length;
        const trailer = end - 258;
        let whole = trailer >= textStart && b[trailer] === 0x01;
        for (let k = 0; whole && k < 256; k++) if (b[trailer + 1 + k] !== 255 - k) whole = false;
        if (!whole) noteFinding(plan, 'unreadable', [at, end]);
        else xmpInPlace(plan, textStart, trailer, [at, end]);
      }
      at = end;
      continue;
    }
    if (introducer === 0x2c) {
      if (at + 10 > b.length) break;
      let q = at + 10;
      if (b[at + 9]! & 0x80) q += 3 * (1 << ((b[at + 9]! & 7) + 1));
      const end = subBlocks(q + 1);
      if (end < 0) break;
      at = end;
      continue;
    }
    break;
  }
}

/** The picture's container walked, with or without its changes. */
function walk(bytes: Uint8Array, edit: boolean): Plan {
  const plan: Plan = { out: edit ? bytes.slice() : bytes, cuts: [], location: false, unreadable: 0, edit };
  const b = bytes;
  if (startsWith(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) png(plan);
  else if (startsWith(b, 0, [0xff, 0xd8])) jpeg(plan);
  else if (startsWith(b, 0, ascii('RIFF'))) webp(plan);
  else if (startsWith(b, 0, ascii('GIF87a')) || startsWith(b, 0, ascii('GIF89a'))) gif(plan);
  return plan;
}

/**
 * True when the picture says where it was taken: its EXIF data has a GPS
 * directory with more than a version in it, or its XMP data has a GPS
 * property other than the version. Reads PNG, JPEG, WebP and GIF; any other
 * bytes carry none. Never throws.
 */
export function pictureHasLocation(bytes: Uint8Array): boolean {
  try {
    if (!(bytes instanceof Uint8Array)) return false;
    return walk(bytes, false).location;
  } catch {
    return false;
  }
}

/**
 * The EXIF orientation of a picture, 1 to 8, from the directory of the
 * picture itself in its EXIF data: 1 is the plain one, and 5 to 8 turn it a
 * quarter, so that it shows with its width and height swapped. 1 when the
 * picture gives none. Never throws.
 */
export function pictureOrientation(bytes: Uint8Array): number {
  try {
    if (!(bytes instanceof Uint8Array)) return 1;
    return walk(bytes, false).orientation ?? 1;
  } catch {
    return 1;
  }
}

/**
 * The picture without the place where it was taken: the GPS directory of its
 * EXIF data and the GPS properties of its XMP data removed, and every other
 * byte where it was, as this module's description sets out. A metadata block
 * that cannot be read is removed whole and counted in `unreadable`. When
 * nothing is removed, `bytes` is the array given. Never throws: bytes that
 * are not a picture it reads come back as they are.
 */
export function removePictureLocation(bytes: Uint8Array): PictureLocationRemoval {
  try {
    if (!(bytes instanceof Uint8Array)) return { bytes, location: false, unreadable: 0 };
    const plan = walk(bytes, true);
    let out = plan.out;
    if (plan.cuts.length > 0) {
      const cuts = plan.cuts.sort((x, y) => x[0] - y[0]);
      const pieces: Uint8Array[] = [];
      let from = 0;
      for (const [f, t] of cuts) {
        if (f > from) pieces.push(out.subarray(from, f));
        from = Math.max(from, t);
      }
      pieces.push(out.subarray(from));
      const joined = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of pieces) {
        joined.set(p, at);
        at += p.length;
      }
      out = joined;
      if (startsWith(out, 0, ascii('RIFF'))) webpAfterCuts(out);
    }
    if (out.length === bytes.length && out.every((v, i) => v === bytes[i])) return { bytes, location: false, unreadable: 0 };
    return { bytes: out, location: plan.location, unreadable: plan.unreadable };
  } catch {
    return { bytes, location: false, unreadable: 0 };
  }
}

/**
 * The names of the assets of a definition whose carried picture says where it
 * was taken (`pictureHasLocation`), in the order of `assets`. Only an entry
 * whose `data` keeps the rules of a carried picture (`checkAssetData`) is
 * read. Empty for any other value.
 */
export function assetsWithLocation(definition: unknown): string[] {
  const assets = isRecord(definition) && Object.hasOwn(definition, 'assets') ? definition['assets'] : undefined;
  if (!isRecord(assets)) return [];
  const out: string[] = [];
  for (const name of Object.keys(assets)) {
    const checked = checkAssetData(assets[name]);
    if (checked?.ok === true && pictureHasLocation(checked.asset.bytes)) out.push(name);
  }
  return out;
}

/**
 * The warning about a carried picture that says where it was taken, for one
 * asset: `name` as the caller shows it, already made safe to print. Hosts
 * show the picture as it is; the warning says what anyone who has the file
 * can read, and what removes it.
 */
export function assetLocationWarning(name: string): string {
  return `the picture of the asset ${name} tells where it was taken: its hidden data holds the location, which anyone who has the app's file can read; oad asset clean removes it`;
}

/**
 * What was removed from a picture, in one sentence a person understands;
 * undefined when nothing was. A block that could not be read is named apart,
 * since it may have held more than a location, such as the orientation.
 */
export function locationRemovalSentence(removal: Pick<PictureLocationRemoval, 'location' | 'unreadable'>): string | undefined {
  const unread = removal.unreadable > 0;
  if (removal.location && !unread) return 'The place where the picture was taken was removed from it.';
  if (removal.location) return 'The place where the picture was taken was removed from it, and so was hidden data in it that could not be read, since that might have said the same.';
  if (unread) return 'Hidden data in the picture that could not be read was removed from it, since it might have said where the picture was taken.';
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
