/**
 * The pictures an app carries in its own file (`asset:<name>`), as the page
 * reads them through `app_file`: by reference, with the path of part names
 * of the node that draws it, for the page that paints the app running on
 * this computer; or by digest, for the preview and for Download, which hold
 * the definition.
 *
 * The tool gives a picture in parts. The first says the media type, the
 * digest and the length of the whole; the others are asked for side by
 * side, at most `CALLS_AT_ONCE` calls of this module at a time across the
 * page, so that the page's other calls (the view and what the person does)
 * always have room among the requests the bridge lets wait at once
 * (`MAX_PENDING`). A call that fails on its way (a chat product that runs
 * one call of a page at a time, or ends a call it finds too long) is made
 * again after a pause, up to `PART_TRIES` times, and from then on the page
 * asks for one part at a time. The parts are put together and the whole is checked
 * before anything is shown: its digest must be the one the tool gave (and
 * the one asked for), its header a picture of the media type the tool gave
 * of at most 4096 pixels a side. Never half a picture: a part that is
 * missing or does not fit gives nothing. When the digest changes between
 * parts, the draft changed meanwhile, and the picture is read once more from
 * the start.
 *
 * The bytes read are kept by digest, within the bounds every host accepts
 * for the pictures of one app: `MAX_KEPT` pictures and `MAX_KEPT_CHARS`
 * characters of base64 in all, the least recently used given up first.
 */
import { ASSET_MAX_SIDE, FLOOR_ASSET_BYTES, FLOOR_ASSET_COUNT, FLOOR_ASSETS_DATA_CHARS, decodeBase64, digestBytesSync, readPictureHeader } from '@openappdefinition/core';
import type { Answer } from './bridge.ts';

/** Calls of `app_file` for carried pictures under way at once, at most, across the page: three of the bridge's eight places. */
export const CALLS_AT_ONCE = 3;
/** Pictures kept, at most: as many as one app carries. */
export const MAX_KEPT = FLOOR_ASSET_COUNT;
/** Characters of base64 the kept pictures come to, at most: all the pictures of one app at their largest. */
export const MAX_KEPT_CHARS = FLOOR_ASSETS_DATA_CHARS;
/** Times one part is asked for, at most, when its calls fail on their way; and the pause before the next try grows by this much each time, in milliseconds. */
export const PART_TRIES = 4;
export const RETRY_PAUSE_MS = 300;
/** Most parts of one picture the page asks for: the largest picture in the smallest parts the tool may give. */
export const MAX_PARTS = 64;
/** Media types of pictures an app carries. */
export const CARRIED_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
/** A digest of a picture, as an asset entry names it. */
export const DIGEST = /^sha256-[A-Za-z0-9_-]{43}$/;
/** The longest part name in a part path the page sends. */
export const MAX_PART_NAME = 128;
/** The deepest part path the page sends. */
export const MAX_PART_PATH = 8;

/** A picture put together and checked. */
export interface Carried {
  type: string;
  digest: string;
  bytes: Uint8Array;
}

/** How a picture is named to the tool: an asset reference and the part of the node that draws it, or its digest. */
export type Wanted = { uri: string; part: readonly string[] } | { digest: string };

export interface CarriedPictures {
  /** The picture an asset reference names in the part `part`, or undefined when it cannot be had. */
  byReference(uri: string, part: readonly string[]): Promise<Carried | undefined>;
  /** The picture with this digest, of the app or one of its parts, or undefined when it cannot be had. */
  byDigest(digest: string): Promise<Carried | undefined>;
  /** The bytes kept for a digest, without asking. */
  held(digest: string): Carried | undefined;
}

/** The characters of base64 that `bytes` bytes take. */
export function base64Chars(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

type Plain = Record<string, unknown>;

function isPlain(v: unknown): v is Plain {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A part as the tool gave it, checked for its shape. */
interface Part {
  type: string;
  digest: string;
  size: number;
  from: number;
  bytes: Uint8Array;
  more: boolean;
}

/** The part an answer of `app_file` holds, or undefined for a refusal, a failure or anything of another shape. */
export function partOf(answer: Answer): Part | undefined {
  if (!answer.ok || answer.result['isError'] === true) return undefined;
  const sc = answer.result['structuredContent'];
  if (!isPlain(sc) || sc['oadApp'] !== 1) return undefined;
  const { mediaType: type, digest, size, from, partBase64, more } = sc;
  if (typeof type !== 'string' || !CARRIED_TYPES.includes(type) || typeof digest !== 'string' || !DIGEST.test(digest)) return undefined;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > FLOOR_ASSET_BYTES) return undefined;
  if (typeof from !== 'number' || !Number.isSafeInteger(from) || from < 0 || from > size || typeof more !== 'boolean') return undefined;
  if (typeof partBase64 !== 'string' || partBase64.length > base64Chars(FLOOR_ASSET_BYTES)) return undefined;
  const bytes = decodeBase64(partBase64);
  if (bytes === undefined || from + bytes.length > size || more !== from + bytes.length < size || (more && bytes.length === 0)) return undefined;
  return { type, digest, size, from, bytes, more };
}

/** Whether the bytes put together are the picture the first part named: its digest, and a header of its type within the sides every host accepts. */
export function wholePicture(type: string, digest: string, bytes: Uint8Array): boolean {
  if (digestBytesSync(bytes) !== digest) return false;
  const header = readPictureHeader(bytes);
  return header !== undefined && header.type === type && header.width <= ASSET_MAX_SIDE && header.height <= ASSET_MAX_SIDE;
}

/**
 * The carried pictures of one page. `call` calls `app_file` with these
 * arguments beside the handle and the key; it resolves with the answer, as
 * the bridge's own calls do.
 */
export function createCarried(call: (args: Plain) => Promise<Answer>, pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): CarriedPictures {
  const kept = new Map<string, Carried>();
  let keptChars = 0;
  const reading = new Map<string, Promise<Carried | undefined>>();
  let running = 0;
  let atOnce = CALLS_AT_ONCE;
  const waiting: (() => void)[] = [];

  /** Runs one call of the tool in its turn, at most `atOnce` at a time. */
  const turn = async (args: Plain): Promise<Answer> => {
    while (running >= atOnce) await new Promise<void>((r) => waiting.push(r));
    running++;
    try {
      return await call(args);
    } catch {
      return { ok: false };
    } finally {
      running--;
      waiting.shift()?.();
    }
  };

  /** One part, asked for again after a pause when the call failed on its way (not when the tool refused it): from then on one part at a time. */
  const partAt = async (want: Wanted, from: number): Promise<Part | undefined> => {
    for (let attempt = 1; attempt <= PART_TRIES; attempt++) {
      const answer = await turn({ ...want, from });
      if (answer.ok || answer.unsent === true) return partOf(answer);
      atOnce = 1;
      if (attempt < PART_TRIES) await pause(RETRY_PAUSE_MS * attempt);
    }
    return undefined;
  };

  const keep = (c: Carried): void => {
    const old = kept.get(c.digest);
    if (old !== undefined) {
      kept.delete(c.digest);
      keptChars -= base64Chars(old.bytes.length);
    }
    kept.set(c.digest, c);
    keptChars += base64Chars(c.bytes.length);
    while (kept.size > MAX_KEPT || keptChars > MAX_KEPT_CHARS) {
      const oldest = kept.keys().next().value as string;
      keptChars -= base64Chars(kept.get(oldest)!.bytes.length);
      kept.delete(oldest);
    }
  };

  /** Reads a picture in parts and puts it together; once more from the start when the draft changed between parts. */
  const read = async (want: Wanted): Promise<Carried | undefined> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const first = await partAt(want, 0);
      if (first === undefined || first.from !== 0) return undefined;
      if ('digest' in want && first.digest !== want.digest) return undefined;
      const known = kept.get(first.digest);
      if (known !== undefined && known.type === first.type) {
        keep(known);
        return known;
      }
      const whole = new Uint8Array(first.size);
      whole.set(first.bytes, 0);
      const step = first.bytes.length;
      if (first.more && (step === 0 || Math.ceil(first.size / step) > MAX_PARTS)) return undefined;
      const starts: number[] = [];
      for (let at = step; first.more && at < first.size; at += step) starts.push(at);
      let changed = false;
      const parts = await Promise.all(starts.map((at) => partAt(want, at)));
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (p === undefined) return undefined;
        if (p.digest !== first.digest || p.size !== first.size || p.type !== first.type) {
          changed = true;
          break;
        }
        const at = starts[i]!;
        if (p.from !== at || p.bytes.length !== Math.min(step, first.size - at)) return undefined;
        whole.set(p.bytes, at);
      }
      if (changed) continue;
      if (!wholePicture(first.type, first.digest, whole)) return undefined;
      const c: Carried = { type: first.type, digest: first.digest, bytes: whole };
      keep(c);
      return c;
    }
    return undefined;
  };

  /** One reading for each picture at a time, shared by everyone who asks for it meanwhile. */
  const once = (key: string, want: Wanted): Promise<Carried | undefined> => {
    const under = reading.get(key);
    if (under !== undefined) return under;
    const p = read(want).catch(() => undefined);
    reading.set(key, p);
    void p.finally(() => reading.delete(key));
    return p;
  };

  return {
    byReference(uri, part) {
      if (typeof uri !== 'string' || !Array.isArray(part) || part.length > MAX_PART_PATH || !part.every((n) => typeof n === 'string' && n.length > 0 && n.length <= MAX_PART_NAME)) return Promise.resolve(undefined);
      return once(JSON.stringify(['ref', part, uri]), { uri, part: [...part] });
    },
    byDigest(digest) {
      if (typeof digest !== 'string' || !DIGEST.test(digest)) return Promise.resolve(undefined);
      const known = kept.get(digest);
      if (known !== undefined) {
        keep(known);
        return Promise.resolve(known);
      }
      return once(JSON.stringify(['digest', digest]), { digest });
    },
    held(digest) {
      return kept.get(digest);
    },
  };
}
