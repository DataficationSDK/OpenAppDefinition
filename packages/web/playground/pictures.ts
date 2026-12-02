/**
 * The pictures of the document in the playground's editor. The editor holds
 * a definition without the bytes of its pictures: each asset is its entry
 * (type, digest, size, credit, source), and the bytes are kept beside the
 * editor, by digest, for as long as the document is open. These are the
 * parts of that which need no runtime: finding `data` in a document, taking
 * it out of the text as the text was written, the line that says what the
 * document carries, and the findings for pictures that came in and could
 * not be kept. Taking the bytes apart and putting them back is the engine's
 * (`engine.ts`), which holds the core package.
 *
 * The copies a document carries in `included` hold pictures of their own:
 * each carried definition's `assets` are treated as the document's own are,
 * at the pointer of that copy (`/included/<index>`).
 */
import { readJson } from './json.ts';
import type { Diagnostic } from '@openappdefinition/core';

type Entry = Record<string, unknown>;

function isRecord(value: unknown): value is Entry {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A picture that came in with a document and was not kept, and why, in words that never repeat its data. */
export interface PictureProblem {
  /** The asset's name. */
  name: string;
  /** For a picture of a copy the document carries, the pointer of that copy, such as `/included/0`; absent for the document's own. */
  at?: string;
  /** The entry's `digest` as it came, when it was a string. */
  digest: string | undefined;
  /** The code a host or a validator gives the problem, such as `asset.digestMismatch`. */
  code: string;
  message: string;
}

/** The entries of a definition's `assets` that are objects, by name, in the order of the document. */
export function assetEntries(doc: unknown): [string, Entry][] {
  if (!isRecord(doc) || !Object.hasOwn(doc, 'assets')) return [];
  const assets = doc['assets'];
  if (!isRecord(assets)) return [];
  const out: [string, Entry][] = [];
  for (const name of Object.keys(assets)) {
    const entry = assets[name];
    if (isRecord(entry)) out.push([name, entry]);
  }
  return out;
}

/** The definitions whose `assets` a document holds pictures in: the document itself (at `''`) and each definition it carries in `included` (at `/included/<index>`). */
export function pictureSites(doc: unknown): { at: string; doc: Entry }[] {
  if (!isRecord(doc)) return [];
  const out: { at: string; doc: Entry }[] = [{ at: '', doc }];
  const included = Object.hasOwn(doc, 'included') ? doc['included'] : undefined;
  if (Array.isArray(included)) {
    included.forEach((copy, i) => {
      if (isRecord(copy) && Object.hasOwn(copy, 'oad') && !Object.hasOwn(copy, 'oadDesign')) out.push({ at: `/included/${i}`, doc: copy });
    });
  }
  return out;
}

/** Every entry of `assets` of the document and of the definitions it carries, with the pointer of the definition it is in. */
export function allAssetEntries(doc: unknown): { at: string; name: string; entry: Entry; of: Entry }[] {
  return pictureSites(doc).flatMap((site) => assetEntries(site.doc).map(([name, entry]) => ({ at: site.at, name, entry, of: site.doc })));
}

/** The key a picture that was not kept is remembered by: its name for the document's own, the pointer of its entry for a copy's. */
export function pictureKey(p: { at?: string; name: string }): string {
  return p.at === undefined || p.at === '' ? p.name : `${p.at}${assetPointer(p.name)}`;
}

/** Whether an entry of a definition's `assets`, or of a definition it carries, holds `data`. */
export function hasPictureData(doc: unknown): boolean {
  return allAssetEntries(doc).some(({ entry }) => Object.hasOwn(entry, 'data'));
}

/** A name as a token of a JSON Pointer. */
function pointerToken(name: string): string {
  return name.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** The JSON Pointer of an asset's entry. */
export function assetPointer(name: string): string {
  return `/assets/${pointerToken(name)}`;
}

function space(c: string | undefined): boolean {
  return c === ' ' || c === '\n' || c === '\r' || c === '\t';
}

/**
 * The text with the `data` member of every asset entry taken out, with the
 * comma that went with it, and everything else as it was written: the same
 * indentation, the same order, the same lines. `doc` is the text read as
 * JSON. Undefined when a member cannot be placed in the text, or when the
 * text without them would still hold `data` (a name written twice, say):
 * the caller then writes the definition anew.
 */
export function withoutDataText(text: string, doc: unknown): string | undefined {
  const pointers = allAssetEntries(doc).filter(({ entry }) => Object.hasOwn(entry, 'data')).map(({ at, name }) => `${at}${assetPointer(name)}/data`);
  if (pointers.length === 0) return text;
  const reading = readJson(text);
  if (reading.error !== undefined) return undefined;
  const cuts: [number, number][] = [];
  for (const pointer of pointers) {
    const span = reading.spans.get(pointer);
    if (span?.name === undefined) return undefined;
    let from = span.name;
    let to = span.end;
    let after = to;
    while (space(text[after])) after++;
    if (text[after] === ',') {
      // A member follows: the comma after this one goes, and the space up to the next member.
      to = after + 1;
      while (space(text[to])) to++;
    } else {
      // The last member: the comma before it goes, with the space before it.
      let before = from - 1;
      while (before >= 0 && space(text[before])) before--;
      if (text[before] === ',') from = before;
    }
    cuts.push([from, to]);
  }
  cuts.sort((a, b) => b[0] - a[0]);
  let out = text;
  for (const [from, to] of cuts) out = out.slice(0, from) + out.slice(to);
  try {
    return hasPictureData(JSON.parse(out)) ? undefined : out;
  } catch {
    return undefined;
  }
}

/** A size in bytes as the line under the editor says it: 134 KB, 1.2 MB. */
export function sizeWords(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * What the document carries: the entries of its `assets` whose picture the
 * playground holds, which a saved file holds too, as "Carries 1 picture,
 * 134 KB". Empty when it carries none.
 */
export function carriesWords(doc: unknown, held: ReadonlyMap<string, Uint8Array>): string {
  let count = 0;
  let bytes = 0;
  for (const { entry } of allAssetEntries(doc)) {
    const digest = entry['digest'];
    const b = typeof digest === 'string' ? held.get(digest) : undefined;
    if (b === undefined) continue;
    count++;
    bytes += b.length;
  }
  if (count === 0) return '';
  return `Carries ${count} ${count === 1 ? 'picture' : 'pictures'}, ${sizeWords(bytes)}`;
}

/** A name as it appears in words: quoted, and cut short. */
function quoted(name: string): string {
  return JSON.stringify(name.length > 64 ? `${name.slice(0, 64)}…` : name);
}

/**
 * The findings for pictures that came in with the document and were not
 * kept: one error for each entry still in the text under the same name and
 * digest whose picture the playground does not hold. A host refuses a
 * document whose `data` breaks a rule, so the playground does not run it
 * either; taking the entry out, or bringing the document in again with a
 * picture that can be used, clears it. `refused` is keyed by `pictureKey`,
 * and the entries of the copies the document carries are read as its own.
 *
 * And a warning for each entry whose held picture tells where it was taken
 * (its digest is in `located`): the app runs and shows the picture as it is,
 * and the warning says what anyone who has the file can read.
 */
export function pictureFindings(doc: unknown, held: ReadonlyMap<string, Uint8Array>, refused: ReadonlyMap<string, PictureProblem>, located: ReadonlySet<string> = new Set()): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const { at, name, entry, of } of allAssetEntries(doc)) {
    const digest = entry['digest'];
    const id = of['id'];
    const shown = at === '' ? quoted(name) : `${quoted(name)} of the included app ${quoted(typeof id === 'string' ? id : '')}`;
    if (typeof digest === 'string' && held.has(digest) && located.has(digest)) {
      out.push({
        code: 'asset.location',
        severity: 'warning',
        pointer: `${at}${assetPointer(name)}`,
        message: `The picture ${shown} tells where it was taken: its hidden data holds the location, which anyone who has the app's file can read; oad asset clean removes it.`,
      });
    }
    const problem = refused.get(pictureKey({ at, name }));
    if (problem === undefined || problem.digest !== digest) continue;
    if (typeof digest === 'string' && held.has(digest)) continue;
    out.push({
      code: problem.code,
      severity: 'error',
      pointer: `${at}${assetPointer(name)}`,
      message: `The picture ${shown} was taken out of the text and not kept, as a host would not show it: ${problem.message}. Take the entry out, or bring the document in again with a picture that can be used.`,
    });
  }
  return out;
}

/** The line said when pictures were taken out of a text that was pasted. */
export function pastedWords(kept: number, refused: number): string {
  const all = kept + refused;
  if (all === 0) return '';
  const were = all === 1 ? 'was' : 'were';
  const what = all === 1 ? 'The picture in the pasted text' : `The ${all} pictures in the pasted text`;
  if (refused === 0) return `${what} ${were} taken out of the text and ${all === 1 ? 'is' : 'are'} kept beside it.`;
  if (kept === 0) return `${what} ${were} taken out of the text and could not be used: see the findings.`;
  return `${what} were taken out of the text: ${kept} ${kept === 1 ? 'is' : 'are'} kept beside it, and ${refused} could not be used: see the findings.`;
}
