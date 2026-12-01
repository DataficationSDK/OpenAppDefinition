/**
 * Making a person's own picture fit in an app: a photo from a phone is
 * usually larger than one picture may be (786,432 bytes and 4096 pixels a
 * side), or a HEIC, a type an app does not carry. On a Mac the picture tool
 * every Mac has, `/usr/bin/sips`, makes it smaller; elsewhere nothing is done
 * and the picture is refused in words that say what to do.
 *
 * Only a picture given as a file on this computer comes here: bytes fetched
 * from the web or given as data are never handed to a decoder of the system.
 *
 * How it is done:
 *
 * - The bytes already read are written into a new temporary folder of this
 *   module's own (readable by its owner only), and the tool reads that copy:
 *   the person's file is never written, moved or deleted, and the tool sees
 *   exactly the bytes that were read. The folder is removed afterwards, also
 *   when the tool fails.
 * - The tool is run by its absolute path, without a shell, its arguments a
 *   list, each run within `FIT_RUN_MS` and all of them within
 *   `FIT_TOTAL_MS`; a file larger than `MAX_FIT_INPUT_BYTES`, or a picture of
 *   more pixels than `MAX_FIT_PIXELS`, is not given to it.
 * - A photo is saved as a JPEG of quality `FIT_JPEG_QUALITY`, its longer side
 *   at most 2048 pixels, and then at each smaller step of `FIT_SIDES` until it
 *   fits. A picture is never made larger than it was.
 * - A PNG stays a PNG while it fits at a longer side of at least
 *   `PNG_SMALLEST_SIDE`; one without an alpha channel that does not is saved
 *   as a JPEG; one with an alpha channel (it can have transparent parts) is
 *   refused, never flattened. A WebP or a HEIC with an alpha channel is
 *   treated as such a PNG, since the tool writes neither WebP nor
 *   transparency in a JPEG; one without, as a photo. An animated GIF is never
 *   changed: making it smaller would keep only its first picture.
 * - The tool keeps the picture's pixels as they are stored and its EXIF
 *   orientation, so a photo taken with the phone held upright still shows
 *   upright; the sizes a person is told are as the picture shows.
 *
 * What comes out goes through the same door as any picture: its type and
 * limits are checked, its location is removed, and then its digest is taken.
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASSET_MAX_SIDE, FLOOR_ASSET_BYTES, pictureOrientation, pictureShownSize, readPictureHeader } from '@openappdefinition/core';
import type { AssetType } from '@openappdefinition/core';
import { limitWords, sizeWords } from '@openappdefinition/host/text';

/** The picture tool every Mac has, run by this absolute path only. */
export const PICTURE_TOOL = '/usr/bin/sips';
/** The largest file handed to the picture tool, in bytes: 50 MB, above a 48-megapixel photo or a wide panorama. */
export const MAX_FIT_INPUT_BYTES = 50 * 1024 * 1024;
/**
 * The most pixels of a picture handed to the picture tool: 2 to the power of
 * 28, above a photo of 200 megapixels. The tool holds every pixel in memory,
 * about four bytes each, and a small file can name far more pixels than its
 * bytes suggest.
 */
export const MAX_FIT_PIXELS = 268_435_456;
/** The most time one run of the picture tool may take, in milliseconds. */
export const FIT_RUN_MS = 30_000;
/** The most time all the runs for one picture may take together, in milliseconds. */
export const FIT_TOTAL_MS = 90_000;
/** The longer sides a picture is tried at, in pixels, largest first. */
export const FIT_SIDES: readonly number[] = Object.freeze([2048, 1600, 1280, 1024, 800]);
/** The shortest longer side at which a PNG is still kept a PNG, in pixels. */
export const PNG_SMALLEST_SIDE = 1024;
/** The quality of a JPEG the tool writes, from 0 to 100. */
export const FIT_JPEG_QUALITY = 80;
/** The longer side a person is told to make a picture, in pixels: a photo of it fits. */
export const SUGGESTED_SIDE = 2048;

/** How a number of pixels or bytes is written in a sentence: digits alone, unless the caller writes them otherwise. */
export type NumberWords = (n: number) => string;

/** Whether pictures are made to fit, how the sentences write their numbers, and, only for tests, a stand-in for the tool and the system. */
export interface FitSettings {
  /** Off: every picture that does not fit is refused. Default on. */
  enabled: boolean;
  /** How the sentences write a number of pixels or bytes, such as with commas between thousands; digits alone when not given. */
  count?: NumberWords;
  /** Only for tests. Nothing else sets it. */
  testOnly?: {
    /** The absolute path of a stand-in for the picture tool, run as the tool would be. */
    tool?: string;
    /** The system, in place of `process.platform`. */
    platform?: string;
    /** The time limit of one run, in place of `FIT_RUN_MS`. */
    runMs?: number;
    /** The folder the temporary folder is made in, in place of the system's. */
    tempRoot?: string;
  };
}

/** Why a picture that does not fit is not made to fit. */
export type FitWhyNot = 'off' | 'platform' | 'missing' | 'address' | 'data' | 'input-too-large' | 'too-many-pixels' | 'animated' | 'transparent' | 'failed' | 'timeout' | 'still-too-large';

/** A refusal in parts: what the picture is, why it was not made to fit, and what to do. */
export interface FitRefusal {
  kind: 'refused';
  code: 'too-large' | 'not-carried';
  /** What the picture is against what is allowed, as the start of a sentence: "The picture is 3.7 MB and 4032 by 3024 pixels, more than ...". */
  what: string;
  /** Why it was not made to fit, as a clause; empty when that needs no saying. */
  why: string;
  /** What to do, as a clause for whoever holds the picture: "make it smaller first, ...". */
  todo: string;
  /** True when it is the person who can do it (the picture is their file); false when the agent can (a picture from the web or data). */
  byPerson: boolean;
}

export type FitOutcome =
  | { kind: 'fits' }
  | { kind: 'fitted'; bytes: Uint8Array; sentence: string }
  | FitRefusal;

/** The sentence of a refusal for an agent: what, why, so nothing was added, and what to do or to ask the person to do. */
export function fitRefusalSentence(r: FitRefusal): string {
  return `${r.what}${r.why === '' ? '' : `; ${r.why}`}, so nothing was added: ${r.byPerson ? `ask the person to ${r.todo}` : r.todo}.`;
}

const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'msf1']);

/** True when the bytes are a HEIC or HEIF picture: an ISO file whose `ftyp` box names one of their brands. */
export function isHeif(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const text = (at: number): string => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  return text(4) === 'ftyp' && HEIF_BRANDS.has(text(8));
}

/** True when a GIF holds more than one picture: an animation. */
function isAnimatedGif(b: Uint8Array): boolean {
  if (b.length < 13) return false;
  let at = 13;
  if (b[10]! & 0x80) at += 3 * (1 << ((b[10]! & 7) + 1));
  let frames = 0;
  const skip = (from: number): number => {
    let q = from;
    while (q < b.length && b[q] !== 0) q += b[q]! + 1;
    return q + 1;
  };
  while (at < b.length) {
    if (b[at] === 0x21) at = skip(at + 2);
    else if (b[at] === 0x2c) {
      if (++frames > 1) return true;
      let q = at + 10;
      if (b[at + 9]! & 0x80) q += 3 * (1 << ((b[at + 9]! & 7) + 1));
      at = skip(q + 1);
    } else break;
  }
  return false;
}

/** Whether a picture's bytes fit as they are, and what they are: its type and the size it shows at. */
function measure(bytes: Uint8Array): { fits: boolean; type?: AssetType; width?: number; height?: number; heif: boolean } {
  const header = pictureShownSize(bytes);
  if (header === undefined) return { fits: !isHeif(bytes), heif: isHeif(bytes) };
  const fits = bytes.length <= FLOOR_ASSET_BYTES && header.width <= ASSET_MAX_SIDE && header.height <= ASSET_MAX_SIDE;
  return { fits, type: header.type, width: header.width, height: header.height, heif: false };
}

/** True when the bytes would not fit as they are: more bytes or pixels than one picture may have, or a HEIC. */
export function needsFitting(bytes: Uint8Array): boolean {
  return !measure(bytes).fits;
}

/** What a picture is against what is allowed, as the start of a sentence. */
function whatWords(bytes: number, m: { width?: number; height?: number; heif: boolean }, count: NumberWords): { code: FitRefusal['code']; what: string } {
  if (m.heif) return { code: 'not-carried', what: `The picture is a HEIC picture of ${sizeWords(bytes)}, a type an app does not carry (it carries PNG, JPEG, WebP and GIF)` };
  const over: string[] = [];
  if (bytes > FLOOR_ASSET_BYTES) over.push(`${limitWords(FLOOR_ASSET_BYTES)} (${count(FLOOR_ASSET_BYTES)} bytes)`);
  if ((m.width ?? 0) > ASSET_MAX_SIDE || (m.height ?? 0) > ASSET_MAX_SIDE) over.push(`${count(ASSET_MAX_SIDE)} pixels a side`);
  const pixels = m.width !== undefined && m.height !== undefined ? ` and ${count(m.width)} by ${count(m.height)} pixels` : '';
  return { code: 'too-large', what: `The picture is ${sizeWords(bytes)}${pixels}, more than the ${over.join(' and ')} one picture may have` };
}

/** Why a picture was not made to fit, as a clause. */
const whyWords = (count: NumberWords): Record<FitWhyNot, string> => ({
  off: 'making pictures smaller is turned off for these tools',
  platform: 'these tools make a picture smaller only on a Mac',
  missing: `the picture tool of this Mac (${PICTURE_TOOL}) is not there`,
  address: 'a picture from the web is not made smaller',
  data: 'a picture given as data is not made smaller',
  'input-too-large': `it is larger than the ${limitWords(MAX_FIT_INPUT_BYTES)} these tools make smaller`,
  'too-many-pixels': `it has more than the ${Math.floor(MAX_FIT_PIXELS / 1_000_000)} million pixels these tools make smaller`,
  animated: 'it is an animated GIF, and making it smaller would keep only its first picture',
  transparent: `it has an alpha channel, so it can have transparent parts, which a JPEG cannot keep, and as a PNG it does not fit even at ${count(PNG_SMALLEST_SIDE)} pixels on its longer side`,
  failed: 'the picture tool of this Mac could not make it smaller',
  timeout: `the picture tool of this Mac did not finish within ${FIT_RUN_MS / 1000} seconds`,
  'still-too-large': `even at ${count(FIT_SIDES[FIT_SIDES.length - 1]!)} pixels on its longer side it is more than one picture may have`,
});

/** A refusal of a picture that does not fit, with what to do for where it came from. */
export function fitRefusal(bytes: number, m: { width?: number; height?: number; heif: boolean }, why: FitWhyNot, count: NumberWords = String): FitRefusal {
  const { code, what } = whatWords(bytes, m, count);
  let todo: string;
  if (why === 'address') todo = `choose a smaller version of it, such as one of ${count(SUGGESTED_SIDE)} pixels on its longer side`;
  else if (why === 'data') todo = `make the picture smaller and give its data again, such as ${count(SUGGESTED_SIDE)} pixels on its longer side as a JPEG`;
  else if (why === 'animated') todo = 'give an animated GIF of fewer or smaller pictures';
  else if (why === 'transparent') todo = `make it smaller first, such as ${count(PNG_SMALLEST_SIDE)} pixels on its longer side, or give a version without transparent parts`;
  else if (m.heif) todo = `save it as a JPEG first, such as one of ${count(SUGGESTED_SIDE)} pixels on its longer side, which fits`;
  else todo = `make it smaller first, such as ${count(SUGGESTED_SIDE)} pixels on its longer side as a JPEG, which fits`;
  return { kind: 'refused', code, what, why: whyWords(count)[why], todo, byPerson: why !== 'address' && why !== 'data' };
}

/** The refusal of bytes that do not fit as they are and are not made to fit, for the reason given. */
export function unfitRefusal(bytes: Uint8Array, why: FitWhyNot, count: NumberWords = String): FitRefusal {
  return fitRefusal(bytes.length, measure(bytes), why, count);
}

/** Whether pictures can be made to fit here, or why not. */
export async function fitAvailable(settings: FitSettings): Promise<'ok' | 'off' | 'platform' | 'missing'> {
  if (!settings.enabled) return 'off';
  if ((settings.testOnly?.platform ?? process.platform) !== 'darwin') return 'platform';
  try {
    await access(settings.testOnly?.tool ?? PICTURE_TOOL, constants.X_OK);
    return 'ok';
  } catch {
    return 'missing';
  }
}

type Run = { ok: true; stdout: string } | { ok: false; timedOut: boolean };

/**
 * One run of the tool: no shell, the arguments a list, ended at its time
 * limit. Only a run this module ended at its time limit ran out of time; one
 * ended for printing more than it may, or ended by the system, failed.
 */
function runTool(tool: string, args: readonly string[], ms: number): Promise<Run> {
  return new Promise((resolve) => {
    try {
      execFile(tool, [...args], { timeout: ms, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, windowsHide: true, env: { PATH: '/usr/bin:/bin' } }, (error, stdout) => {
        if (error === null) resolve({ ok: true, stdout: String(stdout) });
        else {
          const e = error as { code?: unknown; killed?: boolean };
          resolve({ ok: false, timedOut: e.killed === true && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
        }
      });
    } catch {
      resolve({ ok: false, timedOut: false });
    }
  });
}

function ending(m: { type?: AssetType; heif: boolean }): string {
  if (m.heif) return 'heic';
  return m.type === 'image/png' ? 'png' : m.type === 'image/jpeg' ? 'jpg' : m.type === 'image/webp' ? 'webp' : 'gif';
}

/** A try: the format written and the longer side, or none to keep the picture's own size. */
interface Try {
  format: 'jpeg' | 'png';
  side?: number;
}

/**
 * The picture made to fit, when it is a file of the person's own that does
 * not fit as it is; `fits` when it fits already or is not a picture this
 * module reads (the door refuses that); a refusal in parts otherwise. Never
 * throws.
 */
export async function fitPicture(bytes: Uint8Array, settings: FitSettings): Promise<FitOutcome> {
  const m = measure(bytes);
  if (m.fits) return { kind: 'fits' };
  const count = settings.count ?? String;
  const refuse = (why: FitWhyNot): FitRefusal => fitRefusal(bytes.length, m, why, count);
  if (m.type === 'image/gif' && isAnimatedGif(bytes)) return refuse('animated');
  const available = await fitAvailable(settings);
  if (available !== 'ok') return refuse(available);
  if (bytes.length > MAX_FIT_INPUT_BYTES) return refuse('input-too-large');
  // What the picture itself says of its size is checked before the tool is given it, and again below against what the tool says.
  if ((m.width ?? 0) * (m.height ?? 0) > MAX_FIT_PIXELS) return refuse('too-many-pixels');
  const tool = settings.testOnly?.tool ?? PICTURE_TOOL;
  const runMs = settings.testOnly?.runMs ?? FIT_RUN_MS;
  const deadline = Date.now() + FIT_TOTAL_MS;
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(settings.testOnly?.tempRoot ?? tmpdir(), 'oad-fit-'));
    const input = join(folder, `picture.${ending(m)}`);
    await writeFile(input, bytes, { mode: 0o600, flag: 'wx' });
    const run = async (args: readonly string[]): Promise<Run> => {
      const left = deadline - Date.now();
      if (left <= 0) return { ok: false, timedOut: true };
      return runTool(tool, args, Math.min(runMs, left));
    };
    const probed = await run(['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', input]);
    if (!probed.ok) return refuse(probed.timedOut ? 'timeout' : 'failed');
    const said = (key: string): string | undefined => new RegExp(`^\\s*${key}:\\s*(\\S+)\\s*$`, 'm').exec(probed.stdout)?.[1];
    const width = Number(said('pixelWidth'));
    const height = Number(said('pixelHeight'));
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return refuse('failed');
    if (width * height > MAX_FIT_PIXELS) return refuse('too-many-pixels');
    const alpha = said('hasAlpha') === 'yes';
    const longest = Math.max(width, height);
    const below = (min: number): number[] => FIT_SIDES.filter((s) => s < longest && s >= min);
    const own = longest <= FIT_SIDES[0]! ? [undefined] : [];
    const jpeg: Try[] = [...own, ...below(0)].map((side) => ({ format: 'jpeg', ...(side === undefined ? {} : { side }) }));
    const keepsPng = m.type === 'image/png' || m.type === 'image/gif' || alpha;
    const png: Try[] = [...(m.type === 'image/png' ? [] : own), ...below(PNG_SMALLEST_SIDE)].map((side) => ({ format: 'png', ...(side === undefined ? {} : { side }) }));
    const tries = keepsPng ? (alpha ? png : [...png, ...jpeg]) : jpeg;
    let n = 0;
    for (const t of tries) {
      const out = join(folder, `fitted-${++n}.${t.format === 'jpeg' ? 'jpg' : 'png'}`);
      const args = ['-s', 'format', t.format, ...(t.format === 'jpeg' ? ['-s', 'formatOptions', String(FIT_JPEG_QUALITY)] : []), ...(t.side === undefined ? [] : ['-Z', String(t.side)]), input, '--out', out];
      const done = await run(args);
      if (!done.ok) return refuse(done.timedOut ? 'timeout' : 'failed');
      let made: Uint8Array;
      try {
        made = new Uint8Array(await readFile(out));
      } catch {
        return refuse('failed');
      }
      const header = readPictureHeader(made);
      if (header === undefined || header.type !== (t.format === 'jpeg' ? 'image/jpeg' : 'image/png')) return refuse('failed');
      if (made.length > FLOOR_ASSET_BYTES || header.width > ASSET_MAX_SIDE || header.height > ASSET_MAX_SIDE) continue;
      return { kind: 'fitted', bytes: made, sentence: fittedSentence(bytes.length, width, height, made, header.width, header.height, m, t.format, alpha, count) };
    }
    return refuse(alpha ? 'transparent' : 'still-too-large');
  } catch {
    return refuse('failed');
  } finally {
    if (folder !== undefined) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** What was done, with the numbers, as the picture shows: its sides swapped when its orientation turns it a quarter. */
function fittedSentence(inBytes: number, inWidth: number, inHeight: number, out: Uint8Array, outWidth: number, outHeight: number, m: { type?: AssetType; heif: boolean }, format: 'jpeg' | 'png', alpha: boolean, count: NumberWords): string {
  // The tool writes JPEG and PNG, which turn by their orientation as they show.
  const turned = pictureOrientation(out) >= 5;
  const [w0, h0] = turned ? [inHeight, inWidth] : [inWidth, inHeight];
  const [w1, h1] = turned ? [outHeight, outWidth] : [outWidth, outHeight];
  const noun = format === 'jpeg' ? 'photo' : 'picture';
  const how = w1 === w0 && h1 === h0 ? 'saved anew' : 'made smaller';
  let sentence = `The ${noun} was ${how} to fit in the app: from ${count(w0)} by ${count(h0)} pixels (${sizeWords(inBytes)}) to ${count(w1)} by ${count(h1)} (${sizeWords(out.length)}).`;
  if (m.heif) sentence += ` It was saved as a ${format === 'jpeg' ? 'JPEG' : 'PNG'}, since an app carries PNG, JPEG, WebP and GIF pictures and not HEIC.`;
  else if (m.type === 'image/webp') sentence += ` It was saved as a ${format === 'jpeg' ? 'JPEG' : 'PNG'}, since the picture tool of this Mac does not write WebP.`;
  else if (m.type === 'image/gif') sentence += ` It was saved as a ${format === 'jpeg' ? 'JPEG' : 'PNG'}, since the picture tool of this Mac makes a GIF smaller by saving it anew in another type.`;
  else if (m.type === 'image/png' && format === 'jpeg' && !alpha) sentence += ` It was saved as a JPEG, since as a PNG it did not fit at ${count(PNG_SMALLEST_SIDE)} pixels on its longer side, and it has no transparent parts.`;
  return sentence;
}
