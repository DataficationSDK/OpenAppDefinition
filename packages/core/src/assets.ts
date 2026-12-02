/**
 * Assets: the pictures a definition carries in its `assets` member (core.md,
 * section "Assets"). This module reads a picture's header, checks the bytes
 * an entry carries, makes an entry from bytes, takes a definition apart into
 * the definition without bytes and the bytes by digest, puts it together
 * again, and measures a definition against the sizes every host accepts.
 *
 * It uses nothing a browser lacks: base64 is coded here, and digests come
 * from the synchronous SHA-256 of `sha256.ts`.
 */
import { canonicalizeDefinition, sha256Base64url } from './canonical.ts';
import type { AssetEntry, AssetType } from './model.ts';
import { base64url, digestBytesSync as assetDigest, sha256 } from './sha256.ts';
import { escapePointerToken } from './pointer.ts';
import { pictureHasLocation, pictureOrientation } from './picture-location.ts';


/** The media types an asset may have, in the order the specification lists them. */
export const ASSET_TYPES: readonly AssetType[] = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** What a remote prop value starts with when it names an asset: `asset:logo`. */
export const ASSET_REFERENCE_PREFIX = 'asset:';

/** The longest asset name, in characters. */
export const ASSET_NAME_MAX_CHARS = 64;

/** The longest `credit`, in characters. */
export const ASSET_CREDIT_MAX_CHARS = 300;

/** The largest width and the largest height of a picture an asset carries, in pixels. */
export const ASSET_MAX_SIDE = 4096;

// The sizes every host accepts (core.md, section "Sizes").

/** The size of a definition, as JSON without insignificant white space, without the `data` of its assets and without its `included`, in UTF-8 bytes. */
export const FLOOR_DEFINITION_BYTES = 2_621_440;
/** The number of assets. */
export const FLOOR_ASSET_COUNT = 64;
/** The length of the `data` of one asset, in characters. */
export const FLOOR_ASSET_DATA_CHARS = 1_048_576;
/** The length of the `data` of all assets together, in characters. */
export const FLOOR_ASSETS_DATA_CHARS = 2_621_440;
/** The most bytes whose base64 fits in `FLOOR_ASSET_DATA_CHARS`: 786,432. */
export const FLOOR_ASSET_BYTES = (FLOOR_ASSET_DATA_CHARS / 4) * 3;

/** What a picture's header says. */
export interface PictureHeader {
  type: AssetType;
  /** Width in pixels, at least 1. */
  width: number;
  /** Height in pixels, at least 1. */
  height: number;
}

/** The codes of what can be wrong with the bytes an entry carries (validation.md, section "Assets"). */
export type AssetDataCode = 'asset.dataInvalid' | 'asset.digestMismatch' | 'asset.unrecognized' | 'asset.typeMismatch' | 'asset.tooLarge' | 'asset.sizeMismatch';

/** What is wrong with the bytes one entry carries. `member` is the member of the entry the problem is reported at. */
export interface AssetDataProblem {
  code: AssetDataCode;
  member: 'data' | 'digest' | 'type' | 'width' | 'height';
  message: string;
}

/** A problem of one named asset, as `splitAssets` lists it. */
export interface AssetProblem extends AssetDataProblem {
  name: string;
}

/** The bytes of an entry that carries good data, and their type and the size they show at (`pictureShownSize`). */
export interface AssetBytes {
  bytes: Uint8Array;
  picture: PictureHeader;
}

// Base64 (RFC 4648 section 4)

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_VALUE = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) table[B64.charCodeAt(i)] = i;
  return table;
})();

/** Base64 with the standard alphabet and padding, without line breaks: the one text `data` may hold for these bytes. */
export function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
    if (out.length >= 8192) {
      chunks.push(out);
      out = '';
    }
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += `${B64[(n >> 18) & 63]!}${B64[(n >> 12) & 63]!}==`;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += `${B64[(n >> 18) & 63]!}${B64[(n >> 12) & 63]!}${B64[(n >> 6) & 63]!}=`;
  }
  chunks.push(out);
  return chunks.join('');
}

/**
 * The bytes of canonical base64 text, or undefined when the text is not
 * canonical: its length is not a multiple of four, it holds a character
 * outside the standard alphabet other than one or two `=` at the end, or the
 * bits padding leaves unused are not zero. Exactly one text decodes to given
 * bytes, the text `encodeBase64` writes.
 */
export function decodeBase64(text: unknown): Uint8Array | undefined {
  if (typeof text !== 'string' || text.length % 4 !== 0) return undefined;
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const chars = text.length - pad;
  const values = new Uint8Array(chars);
  for (let i = 0; i < chars; i++) {
    const c = text.charCodeAt(i);
    const v = c < 128 ? B64_VALUE[c]! : -1;
    if (v < 0) return undefined;
    values[i] = v;
  }
  if (pad === 2 && (values[chars - 1]! & 0x0f) !== 0) return undefined;
  if (pad === 1 && (values[chars - 1]! & 0x03) !== 0) return undefined;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  let i = 0;
  for (; i + 3 < chars; i += 4) {
    const n = (values[i]! << 18) | (values[i + 1]! << 12) | (values[i + 2]! << 6) | values[i + 3]!;
    out[o++] = (n >> 16) & 255;
    out[o++] = (n >> 8) & 255;
    out[o++] = n & 255;
  }
  if (pad === 2) {
    out[o++] = ((values[i]! << 2) | (values[i + 1]! >> 4)) & 255;
  } else if (pad === 1) {
    const n = (values[i]! << 10) | (values[i + 1]! << 4) | (values[i + 2]! >> 2);
    out[o++] = (n >> 8) & 255;
    out[o++] = n & 255;
  }
  return out;
}

/** The number of bytes base64 text of this length and padding holds. */
function decodedLength(text: string): number {
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(text.length / 4) * 3 - pad);
}

// Digests

/**
 * The digest of a definition (core.md, section "Versioning, identity and
 * history"): taken of its canonical form without the `data` member of each
 * of its assets and without its `included`. `digest` gives the same for any value it takes for a
 * definition; this function reads `value` as a definition whatever its
 * members say. Rejects with `CanonicalizationError` when it is not JSON.
 */
export async function definitionDigest(value: unknown): Promise<string> {
  return `sha256-${await sha256Base64url(new TextEncoder().encode(canonicalizeDefinition(value)))}`;
}

/** `definitionDigest`, computed synchronously. Throws `CanonicalizationError` when the value is not JSON. */
export function definitionDigestSync(value: unknown): string {
  return `sha256-${base64url(sha256(new TextEncoder().encode(canonicalizeDefinition(value))))}`;
}

// Picture headers

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(bytes: Uint8Array, at: number, expected: readonly number[]): boolean {
  if (at + expected.length > bytes.length) return false;
  for (let i = 0; i < expected.length; i++) if (bytes[at + i] !== expected[i]) return false;
  return true;
}

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

const IHDR = ascii('IHDR');
const RIFF = ascii('RIFF');
const WEBP = ascii('WEBP');
const VP8 = ascii('VP8 ');
const VP8L = ascii('VP8L');
const VP8X = ascii('VP8X');
const GIF87A = ascii('GIF87a');
const GIF89A = ascii('GIF89a');

function u16be(b: Uint8Array, at: number): number {
  return (b[at]! << 8) | b[at + 1]!;
}

function u16le(b: Uint8Array, at: number): number {
  return b[at]! | (b[at + 1]! << 8);
}

function u24le(b: Uint8Array, at: number): number {
  return b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
}

function u32be(b: Uint8Array, at: number): number {
  return b[at]! * 0x1000000 + ((b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!);
}

function u32le(b: Uint8Array, at: number): number {
  return b[at + 3]! * 0x1000000 + ((b[at + 2]! << 16) | (b[at + 1]! << 8) | b[at]!);
}

function sized(type: AssetType, width: number, height: number): PictureHeader | undefined {
  return width >= 1 && height >= 1 ? { type, width, height } : undefined;
}

function pngHeader(b: Uint8Array): PictureHeader | undefined {
  // The signature, then the IHDR chunk: length 13, type, width, height, five one-byte fields, CRC.
  if (b.length < 33 || u32be(b, 8) !== 13 || !startsWith(b, 12, IHDR)) return undefined;
  return sized('image/png', u32be(b, 16), u32be(b, 20));
}

// The start-of-frame markers: every SOFn but DHT (C4), JPG (C8) and DAC (CC).
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function jpegHeader(b: Uint8Array): PictureHeader | undefined {
  // Segments after SOI (FF D8). Every step moves forward by at least two bytes, so the walk ends within the bytes.
  let at = 2;
  while (at < b.length) {
    if (b[at] !== 0xff) return undefined;
    // Fill bytes: any number of FF before a marker.
    while (at < b.length && b[at] === 0xff) at++;
    if (at >= b.length) return undefined;
    const marker = b[at]!;
    at++;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0x00 || marker === 0xd8 || marker === 0xd9 || marker === 0xda) return undefined;
    if (at + 2 > b.length) return undefined;
    const length = u16be(b, at);
    if (length < 2 || at + length > b.length) return undefined;
    if (SOF.has(marker)) {
      // Length, sample precision, height, width, component count.
      if (length < 8) return undefined;
      return sized('image/jpeg', u16be(b, at + 5), u16be(b, at + 3));
    }
    at += length;
  }
  return undefined;
}

function webpHeader(b: Uint8Array): PictureHeader | undefined {
  if (b.length < 20 || !startsWith(b, 8, WEBP)) return undefined;
  const chunk = u32le(b, 16);
  if (startsWith(b, 12, VP8)) {
    // Frame tag (3 bytes, a key frame has bit 0 clear), start code 9D 01 2A, then 14-bit width and height.
    if (chunk < 10 || b.length < 30 || (b[20]! & 1) !== 0 || !startsWith(b, 23, [0x9d, 0x01, 0x2a])) return undefined;
    return sized('image/webp', u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
  }
  if (startsWith(b, 12, VP8L)) {
    // Signature 2F, then width - 1 and height - 1 in 14 bits each and a 3-bit version that is 0.
    if (chunk < 5 || b.length < 25 || b[20] !== 0x2f) return undefined;
    const bits = u32le(b, 21);
    if (bits >>> 29 !== 0) return undefined;
    return sized('image/webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (startsWith(b, 12, VP8X)) {
    // Flags and three reserved bytes, then canvas width - 1 and height - 1 in 24 bits each.
    if (chunk < 10 || b.length < 30) return undefined;
    return sized('image/webp', u24le(b, 24) + 1, u24le(b, 27) + 1);
  }
  return undefined;
}

function gifHeader(b: Uint8Array): PictureHeader | undefined {
  // Signature and version, then the logical screen descriptor (7 bytes).
  if (b.length < 13) return undefined;
  return sized('image/gif', u16le(b, 6), u16le(b, 8));
}

/**
 * The type and pixel size of a picture, read from its header without
 * decoding it, or undefined when the bytes are not the start of a PNG, JPEG,
 * WebP or GIF picture whose header can be read. How each type is recognized
 * is set out in core.md, section "Assets". Reads only within `bytes`, never
 * throws, and takes time at most linear in the length of `bytes`.
 */
export function readPictureHeader(bytes: Uint8Array): PictureHeader | undefined {
  try {
    if (!(bytes instanceof Uint8Array)) return undefined;
    if (startsWith(bytes, 0, PNG_SIGNATURE)) return pngHeader(bytes);
    if (startsWith(bytes, 0, [0xff, 0xd8])) return jpegHeader(bytes);
    if (startsWith(bytes, 0, RIFF)) return webpHeader(bytes);
    if (startsWith(bytes, 0, GIF87A) || startsWith(bytes, 0, GIF89A)) return gifHeader(bytes);
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * The type of a picture and the size it shows at: the size its header gives,
 * with the width and the height swapped for a JPEG or a PNG whose EXIF
 * orientation (`pictureOrientation`) is 5 to 8, which turns it a quarter as
 * browsers show it. A WebP shows as it is stored whatever its EXIF says, and
 * a GIF has no orientation. Undefined when `readPictureHeader` is. Never
 * throws.
 */
export function pictureShownSize(bytes: Uint8Array): PictureHeader | undefined {
  const header = readPictureHeader(bytes);
  if (header === undefined || (header.type !== 'image/jpeg' && header.type !== 'image/png')) return header;
  return pictureOrientation(bytes) >= 5 ? { type: header.type, width: header.height, height: header.width } : header;
}

/** The plain name of a type, for messages: PNG, JPEG, WebP, GIF. */
export function pictureTypeName(type: AssetType): string {
  return type === 'image/png' ? 'PNG' : type === 'image/jpeg' ? 'JPEG' : type === 'image/webp' ? 'WebP' : 'GIF';
}

// Checking an entry

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ownMember(value: unknown, key: string): unknown {
  return isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

/**
 * Checks the `data` of one entry against the rules every carried picture
 * keeps (core.md, section "Assets"): canonical base64, the digest of its bytes
 * equal to `digest`, a picture of the type `type` says recognized from the
 * bytes, at most `ASSET_MAX_SIDE` pixels on each side, and `width` and
 * `height`, where given, the size the picture shows at (`pictureShownSize`).
 * Gives the first problem found, the bytes when there is none, and undefined
 * when the entry carries no `data`.
 */
export function checkAssetData(entry: unknown): { ok: true; asset: AssetBytes } | { ok: false; problem: AssetDataProblem } | undefined {
  if (!isRecord(entry) || !Object.hasOwn(entry, 'data')) return undefined;
  const fail = (code: AssetDataCode, member: AssetDataProblem['member'], message: string): { ok: false; problem: AssetDataProblem } => ({ ok: false, problem: { code, member, message } });
  const data = entry['data'];
  const bytes = decodeBase64(data);
  if (bytes === undefined) return fail('asset.dataInvalid', 'data', 'data is not canonical base64: the standard alphabet with padding, no line breaks and no other characters, and zero bits where padding leaves bits unused');
  const actual = assetDigest(bytes);
  if (ownMember(entry, 'digest') !== actual) return fail('asset.digestMismatch', 'digest', `the bytes of data have the digest ${actual}, not the one digest gives`);
  const picture = pictureShownSize(bytes);
  const declared = ownMember(entry, 'type');
  if (picture === undefined) return fail('asset.unrecognized', 'data', 'data is not a PNG, JPEG, WebP or GIF picture whose header can be read');
  if (declared !== picture.type) return fail('asset.typeMismatch', 'type', `data is a ${pictureTypeName(picture.type)} picture, so type is ${picture.type}`);
  if (picture.width > ASSET_MAX_SIDE || picture.height > ASSET_MAX_SIDE) {
    return fail('asset.tooLarge', 'data', `the picture is ${picture.width} by ${picture.height} pixels; neither side may be more than ${ASSET_MAX_SIDE}`);
  }
  for (const side of ['width', 'height'] as const) {
    const given = ownMember(entry, side);
    if (given === undefined || given === picture[side]) continue;
    const turned = readPictureHeader(bytes)?.[side] !== picture[side];
    const shown = `${picture[side]} pixels ${side === 'width' ? 'wide' : 'high'}`;
    return fail('asset.sizeMismatch', side, turned ? `the picture shows ${shown} (its EXIF orientation turns it a quarter), which ${side} does not say` : `the picture is ${shown}, which ${side} does not say`);
  }
  return { ok: true, asset: { bytes, picture } };
}

/** What `makeAssetEntry` refuses: not one of the four types, a side over `ASSET_MAX_SIDE`, or more bytes than `FLOOR_ASSET_BYTES`. */
export type AssetEntryProblemCode = 'asset.unrecognized' | 'asset.tooLarge' | 'asset.dataBeyondFloor';

/**
 * An entry for a picture: its `type`, `digest`, and the `width` and `height`
 * it shows at (`pictureShownSize`), read from the bytes, and `data` too when
 * `withData` is true. Refuses bytes that are not a PNG, JPEG, WebP or GIF
 * picture whose header can be read, a picture wider or higher than
 * `ASSET_MAX_SIDE`, and more bytes than `FLOOR_ASSET_BYTES`, whose `data`
 * would be longer than every host accepts.
 */
export function makeAssetEntry(bytes: Uint8Array, options: { withData?: boolean } = {}): { ok: true; entry: AssetEntry } | { ok: false; code: AssetEntryProblemCode; message: string } {
  const picture = pictureShownSize(bytes);
  if (picture === undefined) return { ok: false, code: 'asset.unrecognized', message: 'the bytes are not a PNG, JPEG, WebP or GIF picture whose header can be read' };
  if (picture.width > ASSET_MAX_SIDE || picture.height > ASSET_MAX_SIDE) {
    return { ok: false, code: 'asset.tooLarge', message: `the picture is ${picture.width} by ${picture.height} pixels; neither side may be more than ${ASSET_MAX_SIDE}` };
  }
  if (bytes.length > FLOOR_ASSET_BYTES) {
    return { ok: false, code: 'asset.dataBeyondFloor', message: `the picture is ${bytes.length} bytes; every host accepts at most ${FLOOR_ASSET_BYTES} bytes (${FLOOR_ASSET_DATA_CHARS} characters of base64) for one asset` };
  }
  const entry: AssetEntry = { type: picture.type, digest: assetDigest(bytes), width: picture.width, height: picture.height };
  if (options.withData === true) entry.data = encodeBase64(bytes);
  return { ok: true, entry };
}

// References

const ASSET_NAME = /^(?!(?:true|false|null|in)$)[a-z][a-zA-Z0-9]*$/;

/** True when `name` is an asset name: a name (a lowercase ASCII letter, then ASCII letters and digits, not a reserved word) of at most `ASSET_NAME_MAX_CHARS` characters. */
export function isAssetName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= ASSET_NAME_MAX_CHARS && ASSET_NAME.test(name);
}

/**
 * The asset name a value refers to: `logo` for the string `asset:logo`, when
 * what follows `asset:` is an asset name (`isAssetName`); undefined for any
 * other value. This is the one grammar of the reference. A string that starts
 * with `=` is an expression or an escaped literal and refers to none.
 */
export function parseAssetRef(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith(ASSET_REFERENCE_PREFIX)) return undefined;
  const name = value.slice(ASSET_REFERENCE_PREFIX.length);
  return isAssetName(name) ? name : undefined;
}

/** True when `value` is a string that starts with `asset:`, whether or not a valid name follows: it is meant as an asset reference, and is never a web address. */
export function looksLikeAssetRef(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(ASSET_REFERENCE_PREFIX);
}

// Taking a definition apart and putting it together

function copyWithout(entry: Record<string, unknown>, member: string): Record<string, unknown> {
  return Object.fromEntries(Object.keys(entry).filter((k) => k !== member).map((k) => [k, entry[k]]));
}

/**
 * A definition taken apart: `definition` is a new object, the input with no
 * `data` in any entry of its `assets` (its other members are shared with the
 * input, which is left untouched); `bytes` holds the bytes of every entry
 * whose `data` kept the rules, keyed by digest; `problems` lists the entries
 * whose `data` did not, by name, with the code `checkAssetData` gives.
 */
export interface SplitAssets<T> {
  definition: T;
  bytes: Map<string, Uint8Array>;
  problems: AssetProblem[];
}

export function splitAssets<T>(definition: T): SplitAssets<T> {
  const bytes = new Map<string, Uint8Array>();
  const problems: AssetProblem[] = [];
  if (!isRecord(definition)) return { definition, bytes, problems };
  const out: Record<string, unknown> = { ...definition };
  const assets = ownMember(definition, 'assets');
  if (isRecord(assets)) {
    const next: Record<string, unknown> = {};
    for (const name of Object.keys(assets)) {
      const entry = assets[name];
      const checked = checkAssetData(entry);
      if (checked === undefined || !isRecord(entry)) {
        next[name] = entry;
        continue;
      }
      if (checked.ok) bytes.set(assetDigest(checked.asset.bytes), checked.asset.bytes);
      else problems.push({ name, ...checked.problem });
      next[name] = copyWithout(entry, 'data');
    }
    out['assets'] = next;
  }
  return { definition: out as T, bytes, problems };
}

/**
 * A source of asset bytes by digest, as hosts and tools hand them to each
 * other: `get` gives the bytes it holds for a digest, with their media type,
 * or undefined. Whoever takes an answer checks its digest before using it.
 */
export interface AssetSource {
  get(digest: string): { type: string; bytes: Uint8Array } | undefined | Promise<{ type: string; bytes: Uint8Array } | undefined>;
}

/** The bytes an answer of a source carries, or undefined. */
async function answerOf(source: AssetSource | ReadonlyMap<string, Uint8Array>, digest: string): Promise<Uint8Array | undefined> {
  try {
    if (source instanceof Map) {
      const bytes: unknown = source.get(digest);
      return bytes instanceof Uint8Array ? bytes : undefined;
    }
    const answer: unknown = await (source as AssetSource).get(digest);
    const bytes = ownMember(answer, 'bytes');
    return bytes instanceof Uint8Array ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A definition put together: a new object, the input with `data` filled in
 * for every entry of its `assets` that has none and whose `digest` the source
 * gives bytes for, when the digest of those bytes is that digest. The source
 * is an `AssetSource` or a map from digest to bytes, such as the `bytes` of
 * `splitAssets`; an answer that fails, or whose bytes have another digest, is
 * not used. Entries that already carry `data` are left as they are.
 * `missing` names the entries that stay without `data`, in the order of
 * `assets`. The input is left untouched.
 */
export async function joinAssets<T>(definition: T, source: AssetSource | ReadonlyMap<string, Uint8Array>): Promise<{ definition: T; missing: string[] }> {
  const missing: string[] = [];
  if (!isRecord(definition)) return { definition, missing };
  const out: Record<string, unknown> = { ...definition };
  const assets = ownMember(definition, 'assets');
  if (isRecord(assets)) {
    const next: Record<string, unknown> = {};
    for (const name of Object.keys(assets)) {
      const entry = assets[name];
      next[name] = entry;
      if (!isRecord(entry) || Object.hasOwn(entry, 'data')) continue;
      const want = ownMember(entry, 'digest');
      const bytes = typeof want === 'string' ? await answerOf(source, want) : undefined;
      if (bytes !== undefined && assetDigest(bytes) === want) next[name] = { ...entry, data: encodeBase64(bytes) };
      else missing.push(name);
    }
    out['assets'] = next;
  }
  return { definition: out as T, missing };
}

/** The definition with no `data` in any entry of its `assets`: `splitAssets(definition).definition` without checking the bytes. A new object; the input is untouched. */
export function withoutAssetData<T>(definition: T): T {
  if (!isRecord(definition)) return definition;
  const out: Record<string, unknown> = { ...definition };
  const assets = ownMember(definition, 'assets');
  if (isRecord(assets)) {
    out['assets'] = Object.fromEntries(Object.keys(assets).map((name) => {
      const entry = assets[name];
      return [name, isRecord(entry) && Object.hasOwn(entry, 'data') ? copyWithout(entry, 'data') : entry];
    }));
  }
  return out as T;
}

// Sizes every host accepts

/** A size beyond what every host accepts, with the code a validator warns with. */
export interface FloorExcess {
  code:
    | 'document.beyondFloor' | 'asset.countBeyondFloor' | 'asset.dataBeyondFloor' | 'asset.totalBeyondFloor'
    | 'included.countBeyondFloor' | 'included.sizeBeyondFloor' | 'included.assetCountBeyondFloor' | 'included.assetDataBeyondFloor' | 'included.assetTotalBeyondFloor';
  /** JSON Pointer of what is too large: the document, `/assets`, `/included`, or one asset's `data`. */
  pointer: string;
  /** The size found: bytes for the document, a count for assets, characters for `data`. */
  size: number;
  /** The size every host accepts. */
  floor: number;
  message: string;
}

function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/**
 * The size of a definition as every host measures it: the UTF-8 bytes of its
 * JSON without insignificant white space, without the `data` of its assets and
 * without its `included`, whose carried copies `includedSize` measures.
 * Throws `CanonicalizationError` when it is not JSON.
 */
export function definitionSize(definition: unknown): number {
  return utf8Length(canonicalizeDefinition(definition));
}

/**
 * Every size of the definition beyond what every host accepts (core.md,
 * section "Sizes"): the definition without its assets' `data` and without its
 * `included` over `FLOOR_DEFINITION_BYTES`, more than `FLOOR_ASSET_COUNT` assets, one asset's
 * `data` over `FLOOR_ASSET_DATA_CHARS` characters, and all of them together
 * over `FLOOR_ASSETS_DATA_CHARS`. A definition beyond a floor is valid; a host
 * that refuses it for its size says which of these it passed and by how much.
 * Empty when the value is not JSON.
 */
export function beyondFloor(definition: unknown): FloorExcess[] {
  const out: FloorExcess[] = [];
  let size: number;
  try {
    size = definitionSize(definition);
  } catch {
    return out;
  }
  const by = (n: number, floor: number, unit: string): string => `${n} ${unit}, ${n - floor} more than the ${floor} every host accepts`;
  if (size > FLOOR_DEFINITION_BYTES) {
    out.push({ code: 'document.beyondFloor', pointer: '', size, floor: FLOOR_DEFINITION_BYTES, message: `without the data of its assets the definition is ${by(size, FLOOR_DEFINITION_BYTES, 'bytes')}` });
  }
  const assets = ownMember(definition, 'assets');
  if (!isRecord(assets)) return out;
  const names = Object.keys(assets);
  if (names.length > FLOOR_ASSET_COUNT) {
    out.push({ code: 'asset.countBeyondFloor', pointer: '/assets', size: names.length, floor: FLOOR_ASSET_COUNT, message: `the definition has ${by(names.length, FLOOR_ASSET_COUNT, 'assets')}` });
  }
  let total = 0;
  for (const name of names) {
    const data = ownMember(assets[name], 'data');
    if (typeof data !== 'string') continue;
    total += data.length;
    if (data.length > FLOOR_ASSET_DATA_CHARS) {
      out.push({ code: 'asset.dataBeyondFloor', pointer: `/assets/${escapePointerToken(name)}/data`, size: data.length, floor: FLOOR_ASSET_DATA_CHARS, message: `the data of ${name} is ${by(data.length, FLOOR_ASSET_DATA_CHARS, 'characters')}` });
    }
  }
  if (total > FLOOR_ASSETS_DATA_CHARS) {
    out.push({ code: 'asset.totalBeyondFloor', pointer: '/assets', size: total, floor: FLOOR_ASSETS_DATA_CHARS, message: `the data of all assets together is ${by(total, FLOOR_ASSETS_DATA_CHARS, 'characters')}` });
  }
  return out;
}

/** The number of bytes an entry's `data` holds, read from its length, or undefined when it carries no `data` text. */
export function assetByteLength(entry: unknown): number | undefined {
  const data = ownMember(entry, 'data');
  return typeof data === 'string' ? decodedLength(data) : undefined;
}

/**
 * The names of the assets of a definition whose carried picture says where it
 * was taken (`pictureHasLocation`), in the order of `assets`. Only an entry
 * whose `data` keeps the rules of a carried picture (`checkAssetData`) is
 * read. Empty for any other value.
 */
export function assetsWithLocation(definition: unknown): string[] {
  const assets = ownMember(definition, 'assets');
  if (!isRecord(assets)) return [];
  const out: string[] = [];
  for (const name of Object.keys(assets)) {
    const checked = checkAssetData(assets[name]);
    if (checked?.ok === true && pictureHasLocation(checked.asset.bytes)) out.push(name);
  }
  return out;
}
