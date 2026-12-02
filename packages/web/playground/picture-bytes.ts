/**
 * The bytes of the pictures of a document in the playground, with the core
 * package: taken out of a document that came in with them, held to the
 * sizes every host accepts (core section 18.1), handed to the host for the
 * app's assets that come without data, and put back when the document is
 * saved. The engine (`engine.ts`) offers these to the rest of the
 * playground, so that the core package arrives with the engine. The pictures
 * of the copies a document carries in `included` are taken out, held and
 * put back as its own are.
 */
import { beyondFloor, encodeBase64, includedBeyondFloor, pictureHasLocation, readPictureHeader, splitAssets } from '@openappdefinition/core';
import type { AssetSource } from '@openappdefinition/core';
import type { PictureProblem } from './pictures.ts';

// The engine's chunk holds this module and nothing of the editor's: the few lines it shares with `pictures.ts` are written again here.
type Entry = Record<string, unknown>;

function isRecord(value: unknown): value is Entry {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The entries of a definition's `assets` that are objects, by name. */
function assetEntries(doc: unknown): [string, Entry][] {
  if (!isRecord(doc) || !Object.hasOwn(doc, 'assets') || !isRecord(doc['assets'])) return [];
  const assets = doc['assets'];
  return Object.keys(assets).filter((name) => isRecord(assets[name])).map((name) => [name, assets[name] as Entry]);
}

/** The JSON Pointer of an asset's entry. */
function assetPointer(name: string): string {
  return `/assets/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

/** The index in `included` of each definition a document carries, with the copy. */
function carriedDefinitions(doc: unknown): [number, Entry][] {
  if (!isRecord(doc) || !Object.hasOwn(doc, 'included') || !Array.isArray(doc['included'])) return [];
  const out: [number, Entry][] = [];
  (doc['included'] as unknown[]).forEach((copy, i) => {
    if (isRecord(copy) && Object.hasOwn(copy, 'oad') && !Object.hasOwn(copy, 'oadDesign')) out.push([i, copy]);
  });
  return out;
}

/** A document's pictures taken out of it: the definition without `data`, the bytes kept by digest, and the pictures that were not kept. */
export interface TakenPictures {
  definition: unknown;
  bytes: Map<string, Uint8Array>;
  problems: PictureProblem[];
}

/**
 * Takes the pictures out of a document that came in with `data` in its
 * `assets` (a sample, a file, a paste): every entry loses its `data`; the
 * bytes of an entry whose `data` keeps the rules of core section 12.5 are
 * kept by digest; an entry whose `data` breaks a rule, is longer than one
 * picture every host accepts, or whose pictures together are longer than
 * all of them may be (section 18.1), is not kept, and is said, by name, in
 * words that never repeat its data.
 */
export function takePictures(doc: unknown): TakenPictures {
  const mine = beyondFloor(doc);
  const own = takeOwnPictures(doc, mine.find((e) => e.code === 'asset.totalBeyondFloor'), new Map(mine.filter((e) => e.code === 'asset.dataBeyondFloor').map((e) => [e.pointer, e])), '');
  const copies = carriedDefinitions(doc);
  if (copies.length === 0) return own;
  // The pictures of the copies, held to the sizes every host accepts for carried copies together, each at its copy's pointer.
  const over = includedBeyondFloor(doc);
  const total = over.find((e) => e.code === 'included.assetTotalBeyondFloor');
  const tooLong = new Map(over.filter((e) => e.code === 'included.assetDataBeyondFloor').map((e) => [e.pointer, e]));
  const included = [...((doc as Entry)['included'] as unknown[])];
  const bytes = new Map(own.bytes);
  const problems = [...own.problems];
  for (const [i, copy] of copies) {
    const at = `/included/${i}`;
    const taken = takeOwnPictures(copy, total, tooLong, at);
    for (const [digest, b] of taken.bytes) if (!bytes.has(digest)) bytes.set(digest, b);
    problems.push(...taken.problems);
    included[i] = taken.definition;
  }
  return { definition: { ...(own.definition as Entry), included }, bytes, problems };
}

type Excess = { code: string; message: string };

/**
 * The pictures of one definition taken out of it: `total`, when given, is
 * why none of its pictures is kept; `tooLong` names, by the pointer of its
 * `data` in the document (the definition is at `at` in it), each picture
 * longer than one may be.
 */
function takeOwnPictures(doc: unknown, total: Excess | undefined, tooLong: ReadonlyMap<string, Excess>, at: string): TakenPictures {
  const split = splitAssets(doc);
  const problems: PictureProblem[] = [];
  const bytes = total === undefined ? split.bytes : new Map<string, Uint8Array>();
  for (const [name, entry] of assetEntries(doc)) {
    if (!Object.hasOwn(entry, 'data')) continue;
    const digest = typeof entry['digest'] === 'string' ? entry['digest'] : undefined;
    const long = tooLong.get(`${at}${assetPointer(name)}/data`);
    const broken = split.problems.find((p) => p.name === name);
    const problem = total ?? long ?? broken;
    if (problem === undefined) continue;
    problems.push({ name, ...(at === '' ? {} : { at }), digest, code: problem.code, message: problem.message });
    if (long !== undefined && digest !== undefined) bytes.delete(digest);
  }
  return { definition: split.definition, bytes, problems };
}

/**
 * Why a definition without the data of its pictures is more than every host
 * accepts (core section 18.1): its size, or its number of assets, with the
 * size found and the size accepted. Undefined when it is within both.
 */
export function beyondHosts(definition: unknown): string | undefined {
  const own = beyondFloor(definition).filter((e) => e.code === 'document.beyondFloor' || e.code === 'asset.countBeyondFloor');
  const carried = includedBeyondFloor(definition).filter((e) => e.code === 'included.countBeyondFloor' || e.code === 'included.sizeBeyondFloor' || e.code === 'included.assetCountBeyondFloor');
  const over = [...own, ...carried];
  if (over.length === 0) return undefined;
  return over.map((e) => e.message.charAt(0).toUpperCase() + e.message.slice(1)).join('; ');
}

/** The pictures held beside the editor, as `mountLocalApp` takes bytes held elsewhere: by digest, with the type their header gives. */
/** Whether each picture read so far tells where it was taken, by digest: a picture is read once however often the document is checked. */
const locationByDigest = new Map<string, boolean>();

/**
 * The digests of the held pictures that tell where they were taken: their
 * EXIF, XMP or IPTC data holds a location, as coordinates or as a place named
 * in words. The pictures are the document's own and
 * are kept as they are; the playground warns about them.
 */
export function locatedPictures(held: ReadonlyMap<string, Uint8Array>): Set<string> {
  const out = new Set<string>();
  for (const [digest, bytes] of held) {
    let located = locationByDigest.get(digest);
    if (located === undefined) {
      located = pictureHasLocation(bytes);
      if (locationByDigest.size >= 256) locationByDigest.clear();
      locationByDigest.set(digest, located);
    }
    if (located) out.add(digest);
  }
  return out;
}

export function pictureSource(held: ReadonlyMap<string, Uint8Array>): AssetSource {
  return {
    get: (digest: string) => {
      const bytes = held.get(digest);
      if (bytes === undefined) return undefined;
      return { type: readPictureHeader(bytes)?.type ?? '', bytes };
    },
  };
}

/** The entries of `assets` with their `data` put back where the picture is held (by digest, of the type the entry says), and how many. */
function joinedAssets(assets: Entry, held: ReadonlyMap<string, Uint8Array>): { assets: Entry; joined: number } {
  let joined = 0;
  const next: Entry = {};
  for (const name of Object.keys(assets)) {
    const entry = assets[name];
    next[name] = entry;
    if (!isRecord(entry) || Object.hasOwn(entry, 'data')) continue;
    const bytes = typeof entry['digest'] === 'string' ? held.get(entry['digest']) : undefined;
    if (bytes === undefined || readPictureHeader(bytes)?.type !== entry['type']) continue;
    next[name] = { ...entry, data: encodeBase64(bytes) };
    joined++;
  }
  return { assets: next, joined };
}

/**
 * The definition as a file holds it: every entry of its `assets` whose
 * picture is held (by digest, of the type the entry says) with its `data`
 * put back, the others as their entry alone, and `assets` after the other
 * members, then `included` when there is one. The pictures of each
 * definition it carries in `included` are put back the same way, each copy
 * keeping the order of its members. `joined` counts the entries given their
 * data.
 */
export function withPictures(definition: unknown, held: ReadonlyMap<string, Uint8Array>): { definition: unknown; joined: number } {
  if (!isRecord(definition)) return { definition, joined: 0 };
  const doc = definition;
  let joined = 0;
  const own = isRecord(doc['assets']) && Object.hasOwn(doc, 'assets') ? joinedAssets(doc['assets'], held) : undefined;
  joined += own?.joined ?? 0;
  const copies = carriedDefinitions(doc);
  let included: unknown[] | undefined;
  if (copies.length > 0) {
    included = [...(doc['included'] as unknown[])];
    for (const [i, copy] of copies) {
      if (!Object.hasOwn(copy, 'assets') || !isRecord(copy['assets'])) continue;
      const put = joinedAssets(copy['assets'], held);
      if (put.joined === 0) continue;
      joined += put.joined;
      included[i] = { ...copy, assets: put.assets };
    }
  }
  if (own === undefined && included === undefined) return { definition, joined: 0 };
  const out: Entry = {};
  for (const key of Object.keys(doc)) if (key !== 'assets' && key !== 'included') out[key] = doc[key];
  if (own !== undefined) out['assets'] = own.assets;
  else if (Object.hasOwn(doc, 'assets')) out['assets'] = doc['assets'];
  if (Object.hasOwn(doc, 'included')) out['included'] = included ?? doc['included'];
  return { definition: out, joined };
}
