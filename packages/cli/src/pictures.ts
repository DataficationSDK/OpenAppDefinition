/**
 * The pictures a definition carries in its `assets` member, as the commands
 * that read and rewrite a file handle them.
 *
 * A file is taken apart as it is read: the definition without the `data` of
 * any asset, and the bytes of each picture by digest. A file in which an
 * asset's `data` breaks the rules is refused, never repaired. The work is
 * done on the definition without `data`, so no printed output, no patch and
 * no history entry holds picture data. The file is written with the bytes
 * put back for every asset whose digest they have, wherever in `assets` that
 * asset now is, and with `assets` as its last member, so the long text of the
 * pictures comes after everything a person reads.
 *
 * The digest of a definition leaves `data` out, so taking a file apart and
 * putting it together again never changes its digest, and a history recorded
 * on the definition without `data` still verifies against the file.
 *
 * The copies a file carries in its top-level `included` go the same way as
 * the `data` of its pictures: they are taken out as the file is read, no
 * patch, printed output or history entry holds them, and the file is written
 * with them put back unchanged as its very last member, after `assets`.
 */
import { applyPatch, assetByteLength, deepEqualJson, diff, joinAssets, pictureTypeName, splitAssets, withoutAssetData, withoutIncluded } from '@openappdefinition/core';
import type { AssetType, History, HistoryEntry, PatchOperation } from '@openappdefinition/core';
import { InputError } from './files.ts';
import { inline } from './text.ts';

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(value: unknown, key: string): unknown {
  return isObj(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

/** A file taken apart. */
export interface TakenApart {
  /** The definition without the `data` of any asset. */
  definition: unknown;
  /** The bytes of every picture the file carries, by digest. */
  bytes: Map<string, Uint8Array>;
  /** The names of the assets whose picture the file carries. */
  carried: Set<string>;
  /** The file's `included` member as it was read, when it has one: the copies it carries, put back unchanged when it is written. */
  included?: unknown;
}

/**
 * Takes a parsed file apart. A file in which the `data` of an asset breaks
 * the rules (not canonical base64, another digest, not a picture of its
 * type, too many pixels, another size than its entry says) is refused with
 * an input error that names the asset and says what is wrong, never the
 * data itself. The copies the file carries are kept apart as they are; the
 * pictures they carry are theirs, and stay in them.
 */
export function takeApart(doc: unknown, label: string): TakenApart {
  const split = splitAssets(withoutIncluded(doc));
  if (split.problems.length > 0) {
    const first = split.problems[0]!;
    const more = split.problems.length > 1 ? `, and ${split.problems.length - 1} more ${split.problems.length === 2 ? 'asset has' : 'assets have'} such a problem` : '';
    throw new InputError(first.code, `${label}: the picture data of the asset ${inline(first.name, 80)} cannot be used: ${inline(first.message, 400)} (${first.code})${more}; oad validate lists every problem`);
  }
  const out: TakenApart = { definition: split.definition, bytes: split.bytes, carried: new Set(namesWithData(doc)) };
  if (isObj(doc) && Object.hasOwn(doc, 'included')) out.included = doc['included'];
  return out;
}

/**
 * The document with its long cargo after everything a person reads: `assets`
 * moved to follow the other members, and `included` after `assets` as the
 * very last member. Other members keep their order. A new object when
 * anything moves.
 */
export function assetsLast<T>(doc: T): T {
  if (!isObj(doc)) return doc;
  const keys = Object.keys(doc);
  const cargo = ['assets', 'included'].filter((k) => Object.hasOwn(doc, k));
  if (cargo.length === 0 || keys.slice(keys.length - cargo.length).join('\u0000') === cargo.join('\u0000')) return doc;
  const out: Obj = {};
  for (const key of keys) if (!cargo.includes(key)) out[key] = doc[key];
  for (const key of cargo) out[key] = doc[key];
  return out as T;
}

/** The definition with `included` set to the copies a file carried, as its last member; the definition as it is when `included` is undefined. */
export function withCopies(definition: unknown, included: unknown): unknown {
  if (included === undefined || !isObj(definition)) return definition;
  const out: Obj = {};
  for (const key of Object.keys(definition)) if (key !== 'included') out[key] = definition[key];
  out['included'] = included;
  return out;
}

/**
 * The definition with the pictures put back: `data` for every asset whose
 * digest is among `bytes`, and `assets` last; then the copies the file
 * carried (`TakenApart.included`), unchanged, after it; without them, the
 * definition's own `included`, when it has one. `missing` names the assets
 * that stay without a picture, in the order of `assets`.
 */
export async function putTogether(definition: unknown, bytes: ReadonlyMap<string, Uint8Array>, included?: unknown): Promise<{ definition: unknown; missing: string[] }> {
  const copies = included ?? own(definition, 'included');
  const joined = await joinAssets(withoutIncluded(definition), bytes);
  return { definition: assetsLast(withCopies(joined.definition, copies)), missing: joined.missing };
}

/** A definition as the commands write it: JSON indented by two spaces, `assets` and then `included` last, and a final line feed. */
export function definitionFileText(doc: unknown): string {
  return `${JSON.stringify(assetsLast(doc), null, 2)}\n`;
}

/** The names of the assets that carry `data`, in the order of `assets`. */
export function namesWithData(doc: unknown): string[] {
  const assets = own(doc, 'assets');
  if (!isObj(assets)) return [];
  return Object.keys(assets).filter((name) => isObj(assets[name]) && Object.hasOwn(assets[name] as Obj, 'data'));
}

/** A count with thousands separated by commas. */
export function count(n: number): string {
  return n.toLocaleString('en-US');
}

/** One decimal at most, without a trailing zero. */
function decimal(n: number): string {
  return String(Number(n.toFixed(1)));
}

/** A number of bytes in KB or MB with one decimal at most, rounded up (a KB is 1024 bytes). */
export function sizeWords(bytes: number): string {
  if (bytes < 1024 * 1024) return `${decimal(Math.ceil((bytes / 1024) * 10) / 10)} KB`;
  return `${decimal(Math.ceil((bytes / (1024 * 1024)) * 10) / 10)} MB`;
}

/** A number of bytes exactly and in words: `780,000 bytes (761.8 KB)`. */
export function bytesWords(bytes: number): string {
  return bytes === 1 ? 'one byte' : `${count(bytes)} bytes (${sizeWords(bytes)})`;
}

const TYPES: ReadonlySet<unknown> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** The plain name of an entry's type, such as PNG, or "picture" for a type that is not one of the four. */
export function typeWord(entry: unknown): string {
  const type = own(entry, 'type');
  return TYPES.has(type) ? pictureTypeName(type as AssetType) : 'picture';
}

/** An entry in words: `a PNG picture of 40 by 30 pixels, 780,000 bytes (761.8 KB)`, the size of its bytes when they are given. */
export function pictureWords(entry: unknown, byteLength?: number): string {
  const kind = typeWord(entry);
  const width = own(entry, 'width');
  const height = own(entry, 'height');
  const pixels = typeof width === 'number' && typeof height === 'number' ? ` of ${count(width)} by ${count(height)} pixels` : '';
  const bytes = byteLength ?? assetByteLength(entry);
  return `a ${kind === 'picture' ? 'picture' : `${kind} picture`}${pixels}${bytes !== undefined ? `, ${bytesWords(bytes)}` : ''}`;
}

/** The ending of a file that holds a picture of an entry's type. */
export function fileEnding(entry: unknown): string {
  switch (own(entry, 'type')) {
    case 'image/png': return 'png';
    case 'image/jpeg': return 'jpg';
    case 'image/webp': return 'webp';
    case 'image/gif': return 'gif';
    default: return 'bin';
  }
}

const DATA_PATH = /^\/assets\/[^/]+\/data(?:\/|$)/;

/**
 * Where a patch carries or reaches picture data: the path of the first
 * operation that reads or writes the `data` of an asset, or the asset whose
 * entry carries `data` in the document the patch makes. Undefined when the
 * patch keeps clear of picture data.
 */
export function patchDataPointer(ops: unknown, after?: unknown): string | undefined {
  if (Array.isArray(ops)) {
    for (const op of ops) {
      for (const key of ['path', 'from']) {
        const value = own(op, key);
        if (typeof value === 'string' && DATA_PATH.test(value)) return value;
      }
    }
  }
  if (after !== undefined) {
    const name = namesWithData(after)[0];
    if (name !== undefined) return `/assets/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
  }
  return undefined;
}

const INCLUDED_PATH = /^\/included(?:\/|$)/;

/**
 * Where a patch addresses the copies a file carries: the path or `from` of
 * the first operation that lies in `/included`, or `/included` when the
 * document the patch makes has that member (a patch that replaces the whole
 * document with one that carries copies). Undefined when the patch keeps
 * clear of them. The copies are cargo: `oad pack` writes them and `oad
 * unpack` takes them out, and nothing else changes them.
 */
export function patchIncludedPointer(ops: unknown, after?: unknown): string | undefined {
  if (Array.isArray(ops)) {
    for (const op of ops) {
      for (const key of ['path', 'from']) {
        const value = own(op, key);
        if (typeof value === 'string' && INCLUDED_PATH.test(value)) return value;
      }
    }
  }
  if (isObj(after) && Object.hasOwn(after, 'included')) return '/included';
  return undefined;
}

/** A definition as a history holds it: without the data of its pictures and without the copies it carries. */
function bare(doc: unknown): unknown {
  return withoutIncluded(withoutAssetData(doc));
}

/** The value of an operation at `path` without picture data and carried copies, where it is a definition, an `assets` member or one entry. */
function stripValue(path: string, value: unknown): unknown {
  return path === '' ? bare(value) : stripData(path, value);
}

/** The value of an operation at `path` without picture data, where it is a definition, an `assets` member or one entry. */
function stripData(path: string, value: unknown): unknown {
  if (path === '') return withoutAssetData(value);
  if (path === '/assets') return isObj(value) ? (withoutAssetData({ assets: value }) as { assets: unknown }).assets : value;
  if (/^\/assets\/[^/]+$/.test(path) && isObj(value) && Object.hasOwn(value, 'data')) {
    const { data: _data, ...rest } = value;
    return rest;
  }
  return value;
}

/** The patch with picture data and carried copies taken out of its values and its operations on them dropped, or undefined when an operation copies or moves either elsewhere. */
function stripOps(ops: readonly PatchOperation[]): PatchOperation[] | undefined {
  const out: PatchOperation[] = [];
  for (const op of ops) {
    const from = own(op, 'from');
    if (typeof from === 'string' && (DATA_PATH.test(from) || INCLUDED_PATH.test(from))) return undefined;
    if (DATA_PATH.test(op.path) || INCLUDED_PATH.test(op.path)) continue;
    out.push(Object.hasOwn(op, 'value') ? ({ ...op, value: stripValue(op.path, (op as { value?: unknown }).value) } as PatchOperation) : op);
  }
  return out;
}

/** What a patch holds of what a history never holds: picture data, carried copies, or both. */
function patchHolds(ops: readonly PatchOperation[]): Cleaned {
  const holds: Cleaned = { pictureData: false, included: false };
  for (const op of ops) {
    for (const path of [op.path, own(op, 'from')]) {
      if (typeof path !== 'string') continue;
      if (DATA_PATH.test(path)) holds.pictureData = true;
      if (INCLUDED_PATH.test(path)) holds.included = true;
    }
    if (!Object.hasOwn(op, 'value')) continue;
    const value = (op as { value?: unknown }).value;
    if (op.path === '' && isObj(value) && Object.hasOwn(value, 'included')) holds.included = true;
    if (!deepEqualJson(stripData(op.path, value), value)) holds.pictureData = true;
  }
  return holds;
}

function applies(doc: unknown, ops: readonly PatchOperation[], expected: unknown): boolean {
  try {
    return deepEqualJson(applyPatch(doc, ops as PatchOperation[]), expected);
  } catch {
    return false;
  }
}

/**
 * A history without picture data or carried copies in any entry. Each entry
 * whose patch carries or touches the `data` of an asset, or the member
 * `included`, is rewritten so that it makes the same document without them:
 * its values lose them where that alone does it, and otherwise the patch
 * becomes the difference between the two documents without them. The digest
 * of every entry stays as it is, since a digest covers neither, so the
 * history still verifies. A history
 * that does not replay, or that starts from a base it does not hold, is
 * returned as it is, for its verification to report. `cleaned` counts the
 * entries rewritten, and `cleanedOf` says what they held between them
 * (empty when none was rewritten).
 */
export function historyWithoutData(history: History): { history: History; cleaned: number; cleanedOf: CleanedPart[] } {
  const held: Cleaned = { pictureData: false, included: false };
  if (!isObj(history) || !Array.isArray(history.entries) || history.base !== undefined) return { history, cleaned: 0, cleanedOf: [] };
  let doc: unknown = {};
  let before: unknown = {};
  let cleaned = 0;
  const entries: HistoryEntry[] = [];
  for (const entry of history.entries) {
    if (!isObj(entry) || !Array.isArray(entry.patch)) return { history, cleaned: 0, cleanedOf: [] };
    let next: unknown;
    try {
      next = applyPatch(doc, entry.patch);
    } catch {
      return { history, cleaned: 0, cleanedOf: [] };
    }
    const after = bare(next);
    let patch = entry.patch;
    if (!applies(before, patch, after)) {
      const holds = patchHolds(patch);
      // An entry that held neither in a way the patch shows is said to have held picture data, the common case.
      if (holds.pictureData || !holds.included) held.pictureData = true;
      if (holds.included) held.included = true;
      const stripped = stripOps(patch);
      patch = stripped !== undefined && applies(before, stripped, after) ? stripped : diff(before, after);
      cleaned++;
    }
    entries.push(patch === entry.patch ? entry : { ...entry, patch });
    doc = next;
    before = after;
  }
  if (cleaned === 0) return { history, cleaned, cleanedOf: [] };
  const cleanedOf: CleanedPart[] = [];
  if (held.pictureData) cleanedOf.push('pictureData');
  if (held.included) cleanedOf.push('included');
  return { history: { ...history, entries }, cleaned, cleanedOf };
}

/** What a history never holds: the `data` of pictures, and the copies a file carries. */
export type CleanedPart = 'pictureData' | 'included';

interface Cleaned {
  pictureData: boolean;
  included: boolean;
}

/**
 * The assets of a written definition that have no picture in the file and
 * had one before, or that came into the file without one, each with a line
 * that says how to put the picture in. `before` is the file as it was taken
 * apart; `missing` is what `putTogether` left without a picture. An asset
 * that was already in the file without its picture is not named.
 */
export function missingPictures(before: TakenApart, missing: readonly string[], file: string): { names: string[]; lines: string[] } {
  const assets = own(before.definition, 'assets');
  const names: string[] = [];
  const lines: string[] = [];
  for (const name of missing) {
    const had = isObj(assets) && Object.hasOwn(assets, name);
    if (had && !before.carried.has(name)) continue;
    const shownName = inline(name, 80);
    const what = had ? `the picture of the asset ${shownName} is no longer in ${file}` : `the asset ${shownName} is in ${file} without its picture`;
    names.push(name);
    lines.push(`note: ${what}; put it in with oad asset add ${file} ${shownName} <picture file> --replace, or from a folder of pictures with oad asset pack ${file} --from <folder>`);
  }
  return { names, lines };
}
