/**
 * The input of `add_asset`: which picture an agent adds, from a file on this
 * computer, an https address or base64 it made itself, and what the entry
 * records of it. The bytes are brought in under the bounds of one picture
 * every host accepts, and judged by what they are only afterwards, by the
 * drafts store. A path on this computer is never written into the app.
 */
import { FLOOR_ASSET_BYTES, FLOOR_ASSET_DATA_CHARS, decodeBase64, isAssetName, locationRemovalSentence, removePictureLocation } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';
import { fetchBytes, fetchHostEntry } from './fetch-bytes.ts';
import type { FetchBytesOptions } from './fetch-bytes.ts';
import { readFileBytes } from './read-bytes.ts';
import { MAX_FIT_INPUT_BYTES, SUGGESTED_SIDE, fitAvailable, fitPicture, fitRefusal, fitRefusalSentence, needsFitting, unfitRefusal } from './fit-picture.ts';
import type { FitSettings } from './fit-picture.ts';
import type { BytesRefusalCode, BytesResult } from './bytes-result.ts';
import { MAX_INTENT } from './drafts.ts';

/**
 * The hosts fetched from by default: libraries of pictures that are free to
 * reuse. Wikimedia Commons serves originals from `upload.wikimedia.org` and
 * smaller renditions from `thumb.wikimedia.org`.
 */
export const DEFAULT_FETCH_HOSTS: readonly string[] = Object.freeze(['upload.wikimedia.org', 'thumb.wikimedia.org', 'images.unsplash.com', 'images.pexels.com', 'cdn.pixabay.com']);
/** The endings of a picture file read by path: the four types an app carries, and HEIC and HEIF, which are made into a JPEG on a Mac. */
export const PICTURE_ENDINGS: readonly string[] = Object.freeze(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic', '.heif']);
/** The longest `source`, in characters. */
export const MAX_SOURCE_CHARS = 2000;
/** The longest `credit`, in characters. */
export const MAX_CREDIT_CHARS = 300;
/** The most hosts the list of hosts fetched from holds. */
export const MAX_FETCH_HOSTS = 1000;

/** What the tool server fetches from, as its settings give it. */
export interface PictureFetch {
  /** Whether fetching from the web is allowed at all. */
  allowed: boolean;
  /** The hosts fetched from, or `'any'`. */
  hosts: 'any' | readonly string[];
  /** The `User-Agent` of a fetch in place of the default. */
  userAgent?: string;
  /** Only for tests: see `FetchBytesOptions.testOnly`. */
  testOnly?: FetchBytesOptions['testOnly'];
}

/** Why a list of hosts cannot be the one fetched from, or undefined when it can. */
export function fetchHostsProblem(hosts: unknown): string | undefined {
  if (hosts === 'any') return undefined;
  if (!Array.isArray(hosts) || hosts.length > MAX_FETCH_HOSTS) return `The hosts fetched from must be "any" or a list of at most ${MAX_FETCH_HOSTS} host names.`;
  const bad = hosts.find((h) => fetchHostEntry(h) === undefined);
  if (bad !== undefined) return `The hosts fetched from must each be a host name, such as images.example.org, or a name that starts with a dot for every host under it; ${JSON.stringify(terminalText(String(bad), 100))} is not one.`;
  return undefined;
}

/** Why a text cannot be the `User-Agent` of a fetch, or undefined when it can. */
export function fetchUserAgentProblem(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\x20-\x7e]{1,200}$/.test(value) ? undefined : 'The User-Agent of a fetch must be 1 to 200 characters from space to tilde.';
}

/** The sentence that says what an asset name is. */
export const ASSET_NAME_RULE = 'an asset name is a lower-case letter followed by letters and digits, at most 64 characters, such as "headerPhoto", and not true, false, null or in';

/** What `add_asset` asked for, its picture brought in; or why it was refused. */
export type PictureAsked =
  | {
    ok: true;
    asset: string;
    bytes: Uint8Array;
    source?: string;
    credit?: string;
    replace: boolean;
    intent?: string;
    from: 'path' | 'address' | 'data';
    /** The sentence that says what was removed from the picture's hidden data, when something was. */
    removed?: string;
    /** The sentence that says how the picture was made smaller to fit, when it was. */
    fitted?: string;
  }
  | { ok: false; code: 'bad-input' | 'asset' | BytesRefusalCode; message: string };

function refused(code: 'bad-input' | 'asset' | BytesRefusalCode, message: string): PictureAsked {
  return { ok: false, code, message };
}

/** A sentence that ends in a full stop, with `more` joined to it before the stop. */
function joined(sentence: string, more: string): string {
  return `${sentence.replace(/\.$/, '')}; ${more}.`;
}

const SAVE_INSTEAD = 'the person can instead save the picture on this computer and give its path';
const SMALLER_FETCHED = `a picture from the web is not made smaller, so choose a smaller version of it, such as one of ${SUGGESTED_SIDE} pixels on its longer side`;
const SMALLER_DATA = `a picture given as data is not made smaller, so make it smaller and give its data again, such as ${SUGGESTED_SIDE} pixels on its longer side as a JPEG`;

/** A refusal of `readFileBytes` or `fetchBytes`, with what to do instead where its own sentence does not say it. */
function bytesRefusal(result: Exclude<BytesResult, { ok: true }>): PictureAsked {
  const { code, message } = result;
  if (code === 'too-large') return refused(code, joined(message, SMALLER_FETCHED));
  if (code === 'not-listed' || code === 'off') return refused(code, joined(message, SAVE_INSTEAD));
  return refused(code, message);
}

/** Whether a text is one line: no line break and no other control character. */
function oneLine(text: string): boolean {
  return !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text);
}

/** An absolute http or https address of at most `MAX_SOURCE_CHARS` characters, as given; undefined when it is not one. */
function webAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_SOURCE_CHARS || !oneLine(value)) return undefined;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname !== '' && url.username === '' && url.password === '' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the input of `add_asset` and brings in the picture's bytes from the
 * one place it names, under the bounds of one picture every host accepts.
 * Everything but the bytes is checked first, so that nothing is read or
 * fetched for a call that would be refused.
 */
export async function askedPicture(args: Record<string, unknown>, fetching: PictureFetch, fitting: FitSettings = { enabled: true }): Promise<PictureAsked> {
  const asset = args['asset'];
  if (typeof asset !== 'string' || !isAssetName(asset)) return refused('asset', `The asset name cannot be used, so nothing was added: ${ASSET_NAME_RULE}.`);
  const given = (['path', 'address', 'data'] as const).filter((k) => args[k] !== undefined);
  if (given.length === 0) return refused('bad-input', 'add_asset takes the picture from one of path (a file on this computer), address (an https address) or data (base64 of the picture), and this call gave none, so nothing was added.');
  if (given.length > 1) return refused('bad-input', `add_asset takes the picture from exactly one of path, address or data, and this call gave ${given.join(' and ')}, so nothing was added: give one.`);
  const credit = args['credit'];
  if (credit !== undefined && (typeof credit !== 'string' || credit.trim() === '' || credit.length > MAX_CREDIT_CHARS || !oneLine(credit))) {
    return refused('bad-input', `credit is one line of at most ${MAX_CREDIT_CHARS} characters that credits the author and the license, such as "Photo by Ada Example, CC BY 4.0", and this one is not, so nothing was added.`);
  }
  const sourceGiven = args['source'];
  if (sourceGiven !== undefined && webAddress(sourceGiven) === undefined) {
    return refused('bad-input', `source is the absolute http or https address the picture came from, for people, at most ${MAX_SOURCE_CHARS} characters, and this one is not, so nothing was added.`);
  }
  const replace = args['replace'];
  if (replace !== undefined && typeof replace !== 'boolean') return refused('bad-input', 'replace is true or false, so nothing was added.');
  const intent = args['intent'];
  if (intent !== undefined && (typeof intent !== 'string' || intent.trim() === '' || intent.length > MAX_INTENT)) {
    return refused('bad-input', `intent is what the person asked for, in a sentence of at most ${MAX_INTENT} characters, so nothing was added.`);
  }
  const kind = given[0]!;
  let bytes: Uint8Array;
  let source = sourceGiven as string | undefined;
  let fitted: string | undefined;
  if (kind === 'path') {
    const path = args['path'];
    if (typeof path !== 'string') return refused('bad-input', 'path is the full place of the picture file on this computer, as text, so nothing was added.');
    // A person's own picture that does not fit is made to fit on a Mac, so a larger file is read there.
    const available = await fitAvailable(fitting);
    const read = await readFileBytes(path, available === 'ok' ? MAX_FIT_INPUT_BYTES : FLOOR_ASSET_BYTES, PICTURE_ENDINGS);
    if (!read.ok) {
      if (read.code === 'too-large' && read.size !== undefined) return refused('too-large', fitRefusalSentence(fitRefusal(read.size, { heif: false }, available === 'ok' ? 'input-too-large' : available)));
      return bytesRefusal(read);
    }
    const fit = await fitPicture(read.bytes, fitting);
    if (fit.kind === 'refused') return refused(fit.code === 'not-carried' ? 'asset' : 'too-large', fitRefusalSentence(fit));
    // A path on this computer is never written into the app.
    bytes = fit.kind === 'fitted' ? fit.bytes : read.bytes;
    if (fit.kind === 'fitted') fitted = fit.sentence;
  } else if (kind === 'address') {
    const address = args['address'];
    if (typeof address !== 'string') return refused('bad-input', 'address is the https address of the picture, as text, so nothing was added.');
    const fetched = await fetchBytes(address, {
      allowed: fetching.allowed,
      hosts: fetching.hosts,
      maxBytes: FLOOR_ASSET_BYTES,
      ...(fetching.userAgent === undefined ? {} : { userAgent: fetching.userAgent }),
      ...(fetching.testOnly === undefined ? {} : { testOnly: fetching.testOnly }),
    });
    if (!fetched.ok) return bytesRefusal(fetched);
    // Bytes from the web are never handed to a decoder of the system.
    if (needsFitting(fetched.bytes)) return refused('too-large', fitRefusalSentence(unfitRefusal(fetched.bytes, 'address')));
    bytes = fetched.bytes;
    // Where the bytes finally came from, for people, unless the caller named the page they belong to.
    source ??= webAddress(fetched.from);
  } else {
    const data = args['data'];
    if (typeof data !== 'string') return refused('bad-input', 'data is the base64 of the picture, as text, so nothing was added.');
    if (/^data:/i.test(data)) return refused('bad-input', 'data is the base64 of the picture alone, and this one starts with "data:", so nothing was added: give only the text after the comma.');
    if (data.length > FLOOR_ASSET_DATA_CHARS) {
      return refused('too-large', `data is ${data.length} characters, more than the ${FLOOR_ASSET_DATA_CHARS} characters (${FLOOR_ASSET_BYTES} bytes) one picture may have, so nothing was added: ${SMALLER_DATA}.`);
    }
    const decoded = decodeBase64(data);
    if (decoded === undefined) return refused('bad-input', 'data is not base64 in its one form (the standard alphabet with padding, no line breaks or other characters), so nothing was added: encode the bytes of the picture again.');
    if (needsFitting(decoded)) return refused('too-large', fitRefusalSentence(unfitRefusal(decoded, 'data')));
    bytes = decoded;
  }
  // The place where the picture was taken does not go into the app: it is removed before the digest is taken, whichever way the picture came.
  const cleaned = removePictureLocation(bytes);
  const removed = locationRemovalSentence(cleaned);
  return {
    ok: true,
    asset,
    bytes: cleaned.bytes,
    ...(removed === undefined ? {} : { removed }),
    ...(fitted === undefined ? {} : { fitted }),
    ...(source === undefined ? {} : { source }),
    ...(credit === undefined ? {} : { credit: credit as string }),
    replace: replace === true,
    ...(intent === undefined ? {} : { intent: intent as string }),
    from: kind,
  };
}
