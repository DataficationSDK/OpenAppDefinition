/**
 * Carried copies: the definitions and design systems a file brings along in
 * its top-level `included`, so that it opens alone (core.md, section 4). This
 * module finds a reference among the carried copies of a file, measures the
 * copies against the sizes every host accepts, and writes the carried form of
 * a definition: the definition with `included` set to exactly what its
 * references reach.
 *
 * A carried copy serves only the file that carries it. Nothing here puts one
 * into a registry, and a caller must not either: a registry answers the
 * references of every app a host runs.
 */
import { specVersion } from '@openappdefinition/schema';
import { canonicalizeDefinition, canonicalize } from './canonical.ts';
import { encodeBase64, FLOOR_DEFINITION_BYTES } from './assets.ts';
import type { FloorExcess } from './assets.ts';
import type { Definition, Design } from './model.ts';
import { escapePointerToken, joinPointer } from './pointer.ts';
import type { Registry } from './registry.ts';
import { compareVersions, maxSatisfying, parseVersion } from './semver.ts';
import { digestBytesSync, digestSync } from './sha256.ts';
import { asString, compareText, entriesOf, isObject, own } from './util.ts';
import type { Obj } from './util.ts';

// The sizes every host accepts (core.md, section "Sizes").

/** The most definitions `included` holds. */
export const FLOOR_INCLUDED_DEFINITIONS = 16;
/** The most design systems `included` holds. */
export const FLOOR_INCLUDED_DESIGNS = 17;
/** The size of the carried copies together, as JSON without insignificant white space and without the `data` of their assets, in UTF-8 bytes: the size of one definition. */
export const FLOOR_INCLUDED_BYTES = FLOOR_DEFINITION_BYTES;
/** The number of assets of the carried copies together. */
export const FLOOR_INCLUDED_ASSET_COUNT = 64;
/** The length of the `data` of one asset of a carried copy, in characters. */
export const FLOOR_INCLUDED_ASSET_DATA_CHARS = 1_048_576;
/** The length of the `data` of all assets of the carried copies together, in characters. */
export const FLOOR_INCLUDED_ASSETS_DATA_CHARS = 2_621_440;

/** The setting `maxIncluded` when none is given: the most definitions one app may include in all, counting the parts of its parts once each. */
export const DEFAULT_MAX_INCLUDED = 16;
/** The largest value the setting `maxIncluded` takes. */
export const MAX_INCLUDED_CEILING = 1024;

/**
 * The start of every `id` of a document of the format itself, such as the
 * core catalog and the default design system. Every host provides those, so
 * no file carries one: a carried copy with such an `id` is an error
 * (`included.reserved`), a lookup of such an `id` never consults the carried
 * copies, and `withIncluded` leaves such a document out.
 */
export const FORMAT_ID_PREFIX = 'org.openappdefinition.';

/** True when `id` is a string that names a document of the format itself (`FORMAT_ID_PREFIX`). */
export function isFormatId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(FORMAT_ID_PREFIX);
}

function safeLookup<T>(fn: () => T | undefined): T | undefined {
  try {
    const value = fn();
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

// Finding a reference among the carried copies

/** One readable entry of `included`. */
export interface CarriedCopy {
  kind: 'definition' | 'design';
  /** Its position in `included`. */
  index: number;
  id: string;
  version: string;
  document: Definition | Design;
}

/**
 * The carried copies of one file, ready to be looked up: every entry of its
 * `included` that is a definition or a design system of this version of the
 * format with a string `id` and a semantic `version`. Of two entries of one
 * kind, `id` and `version`, the first is kept. An entry whose `id` names a
 * document of the format itself (`isFormatId`) is never looked up: a reference
 * to such an `id` goes where the host looks otherwise. Anything else in
 * `included` is passed over here; the checks report it (`included.kind`,
 * `included.duplicate`, `included.reserved`).
 */
export class CarriedCopies {
  /** The readable entries, in the order of `included`. */
  readonly copies: readonly CarriedCopy[];
  private readonly byId = new Map<string, CarriedCopy[]>();

  constructor(included: unknown) {
    const copies: CarriedCopy[] = [];
    if (Array.isArray(included)) {
      const seen = new Set<string>();
      for (let index = 0; index < included.length; index++) {
        const copy = readableCopy(included[index], index);
        if (copy === undefined || isFormatId(copy.id)) continue;
        const key = `${copy.kind}\u0000${copy.id}\u0000${copy.version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        copies.push(copy);
        const idKey = `${copy.kind}\u0000${copy.id}`;
        const list = this.byId.get(idKey);
        if (list === undefined) this.byId.set(idKey, [copy]);
        else list.push(copy);
      }
    }
    this.copies = copies;
  }

  private find(kind: CarriedCopy['kind'], id: unknown, range: unknown): CarriedCopy | undefined {
    if (typeof id !== 'string' || typeof range !== 'string' || isFormatId(id)) return undefined;
    const list = this.byId.get(`${kind}\u0000${id}`);
    if (list === undefined) return undefined;
    const best = maxSatisfying(list.map((c) => c.version), range);
    return best === undefined ? undefined : list.find((c) => c.version === best);
  }

  /** The carried definition `id` of the highest version that satisfies `range`, or undefined. */
  definition(id: string, range: string): CarriedCopy | undefined {
    return this.find('definition', id, range);
  }

  /** The carried design system `id` of the highest version that satisfies `range`, or undefined. */
  design(id: string, range: string): CarriedCopy | undefined {
    return this.find('design', id, range);
  }
}

function readableCopy(entry: unknown, index: number): CarriedCopy | undefined {
  if (!isObject(entry)) return undefined;
  const kind = copyKind(entry);
  if (kind === undefined) return undefined;
  const marker = kind === 'definition' ? 'oad' : 'oadDesign';
  const id = entry['id'];
  const version = entry['version'];
  if (entry[marker] !== specVersion || typeof id !== 'string' || typeof version !== 'string' || parseVersion(version) === undefined) return undefined;
  return { kind, index, id, version, document: entry as unknown as Definition };
}

/** `definition` or `design` by the version marker an entry has, or undefined for anything else, a catalog among them. */
export function copyKind(entry: unknown): CarriedCopy['kind'] | undefined {
  if (!isObject(entry)) return undefined;
  const has = (k: string): boolean => Object.hasOwn(entry, k);
  if (has('oadCatalog') || has('oadHistory') || has('oadSignature')) return undefined;
  if (has('oadDesign') && !has('oad')) return 'design';
  if (has('oad') && !has('oadDesign')) return 'definition';
  return undefined;
}

/**
 * The carried copies of the file a definition came in, when it is the file
 * itself: its own `included`, read as it is now. Empty for a definition
 * without `included` and for any value that is not an object.
 */
export function carriedCopies(definition: unknown): CarriedCopies {
  return new CarriedCopies(isObject(definition) ? own(definition, 'included') : undefined);
}

/** The carried copies of each document met in one piece of work, read once per document. */
export class ScopeCache {
  private readonly scopes = new WeakMap<object, CarriedCopies>();

  of(definition: unknown): CarriedCopies {
    if (!isObject(definition)) return carriedCopies(undefined);
    let found = this.scopes.get(definition);
    if (found === undefined) {
      found = carriedCopies(definition);
      this.scopes.set(definition, found);
    }
    return found;
  }
}

/** Where a reference was found: among the carried copies of the file, or where the host looks otherwise. */
export interface Found<T> {
  document: T;
  /** The carried copy, when it came from the file. */
  carried?: CarriedCopy;
  /** The carried copies its own references are looked up in. */
  scope: CarriedCopies;
}

/**
 * A reference of `uses.definitions`, looked up as core.md section 4 says:
 * first among `scope`, the carried copies of the file the referring document
 * came in, then in `registry`. A copy found in `scope` looks its own
 * references up in `scope`; a definition found in the registry looks them up
 * in its own `included`. `cache`, when given, reads the `included` of each
 * definition the registry gives once.
 */
export function findDefinition(scope: CarriedCopies, registry: Registry, id: unknown, range: unknown, cache?: ScopeCache): Found<Definition> | undefined {
  if (typeof id !== 'string' || typeof range !== 'string') return undefined;
  const carried = scope.definition(id, range);
  if (carried !== undefined) return { document: carried.document as Definition, carried, scope };
  const found = safeLookup(() => registry.definition(id, range));
  return found === undefined ? undefined : { document: found, scope: cache === undefined ? carriedCopies(found) : cache.of(found) };
}

/** A reference of `uses.design`, looked up first among `scope`, then in `registry`. */
export function findDesign(scope: CarriedCopies, registry: Registry, id: unknown, range: unknown): Found<Design> | undefined {
  if (typeof id !== 'string' || typeof range !== 'string') return undefined;
  const carried = scope.design(id, range);
  if (carried !== undefined) return { document: carried.document as Design, carried, scope };
  const found = safeLookup(() => registry.design(id, range));
  return found === undefined ? undefined : { document: found, scope: carriedCopies(undefined) };
}

// Sizes

/** How large the carried copies of a definition are, as every tool reports it. */
export interface IncludedSize {
  /** Entries that are definitions. */
  definitions: number;
  /** Entries that are design systems. */
  designs: number;
  /** The UTF-8 bytes of every entry as JSON without insignificant white space and without the `data` of its assets, summed. */
  bytes: number;
  /** The assets of every entry, summed. */
  assets: number;
  /** The characters of the `data` of every asset of every entry, summed. */
  assetData: number;
  /** The characters of the longest `data` of one asset. */
  largestAssetData: number;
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

/** The size of one entry as `IncludedSize.bytes` counts it, or 0 when it is not JSON. */
function entryBytes(entry: unknown): number {
  try {
    return utf8Length(isObject(entry) && copyKind(entry) === 'design' ? canonicalize(entry) : canonicalizeDefinition(entry));
  } catch {
    return 0;
  }
}

/**
 * How large the carried copies of a definition are together: how many
 * definitions and design systems `included` holds, their bytes as JSON without
 * insignificant white space and without the `data` of their assets, their
 * assets and the characters of that `data`. The size of the definition itself
 * (`definitionSize`) leaves `included` out, so the two add up to the whole
 * file. All zero when there is no `included` array. Never throws.
 */
export function includedSize(definition: unknown): IncludedSize {
  const out: IncludedSize = { definitions: 0, designs: 0, bytes: 0, assets: 0, assetData: 0, largestAssetData: 0 };
  const included = own(definition, 'included');
  if (!Array.isArray(included)) return out;
  for (const entry of included) {
    const kind = copyKind(entry);
    if (kind === 'definition') out.definitions++;
    else if (kind === 'design') out.designs++;
    if (!isObject(entry)) continue;
    out.bytes += entryBytes(entry);
    const assets = own(entry, 'assets');
    if (!isObject(assets)) continue;
    for (const name of Object.keys(assets)) {
      out.assets++;
      const data = own(assets[name], 'data');
      if (typeof data !== 'string') continue;
      out.assetData += data.length;
      if (data.length > out.largestAssetData) out.largestAssetData = data.length;
    }
  }
  return out;
}

/**
 * Every size of the carried copies beyond what every host accepts (core.md,
 * section "Sizes"): more than `FLOOR_INCLUDED_DEFINITIONS` definitions or
 * `FLOOR_INCLUDED_DESIGNS` design systems, more than `FLOOR_INCLUDED_BYTES`
 * bytes together, more than `FLOOR_INCLUDED_ASSET_COUNT` assets together, one
 * asset's `data` over `FLOOR_INCLUDED_ASSET_DATA_CHARS` characters, and all of
 * that `data` over `FLOOR_INCLUDED_ASSETS_DATA_CHARS`. A definition beyond
 * these is valid; a host that refuses it says which size it passed and by how
 * much. Never throws.
 */
export function includedBeyondFloor(definition: unknown): FloorExcess[] {
  const out: FloorExcess[] = [];
  const included = own(definition, 'included');
  if (!Array.isArray(included)) return out;
  const size = includedSize(definition);
  const by = (n: number, floor: number, unit: string): string => `${n} ${unit}, ${n - floor} more than the ${floor} every host accepts`;
  if (size.definitions > FLOOR_INCLUDED_DEFINITIONS) {
    out.push({ code: 'included.countBeyondFloor', pointer: '/included', size: size.definitions, floor: FLOOR_INCLUDED_DEFINITIONS, message: `included holds ${by(size.definitions, FLOOR_INCLUDED_DEFINITIONS, 'definitions')}` });
  }
  if (size.designs > FLOOR_INCLUDED_DESIGNS) {
    out.push({ code: 'included.countBeyondFloor', pointer: '/included', size: size.designs, floor: FLOOR_INCLUDED_DESIGNS, message: `included holds ${by(size.designs, FLOOR_INCLUDED_DESIGNS, 'design systems')}` });
  }
  if (size.bytes > FLOOR_INCLUDED_BYTES) {
    out.push({ code: 'included.sizeBeyondFloor', pointer: '/included', size: size.bytes, floor: FLOOR_INCLUDED_BYTES, message: `without the data of their assets the carried copies are ${by(size.bytes, FLOOR_INCLUDED_BYTES, 'bytes')} together` });
  }
  if (size.assets > FLOOR_INCLUDED_ASSET_COUNT) {
    out.push({ code: 'included.assetCountBeyondFloor', pointer: '/included', size: size.assets, floor: FLOOR_INCLUDED_ASSET_COUNT, message: `the carried copies have ${by(size.assets, FLOOR_INCLUDED_ASSET_COUNT, 'assets')} together` });
  }
  if (size.largestAssetData > FLOOR_INCLUDED_ASSET_DATA_CHARS) {
    included.forEach((entry, i) => {
      for (const [name, asset] of entriesOf(own(entry, 'assets'))) {
        const data = own(asset, 'data');
        if (typeof data !== 'string' || data.length <= FLOOR_INCLUDED_ASSET_DATA_CHARS) continue;
        out.push({ code: 'included.assetDataBeyondFloor', pointer: `/included/${i}/assets/${escapePointerToken(name)}/data`, size: data.length, floor: FLOOR_INCLUDED_ASSET_DATA_CHARS, message: `the data of asset ${name} of the carried copy at ${i} is ${by(data.length, FLOOR_INCLUDED_ASSET_DATA_CHARS, 'characters')}` });
      }
    });
  }
  if (size.assetData > FLOOR_INCLUDED_ASSETS_DATA_CHARS) {
    out.push({ code: 'included.assetTotalBeyondFloor', pointer: '/included', size: size.assetData, floor: FLOOR_INCLUDED_ASSETS_DATA_CHARS, message: `the data of all assets of the carried copies together is ${by(size.assetData, FLOOR_INCLUDED_ASSETS_DATA_CHARS, 'characters')}` });
  }
  return out;
}

// Writing the carried form

/** The definition without `included`: a new object with every other member as it was, in the same order. The input is untouched; any other value is returned as it is. */
export function withoutIncluded<T>(definition: T): T {
  if (!isObject(definition) || !Object.hasOwn(definition, 'included')) return definition;
  const out: Obj = {};
  for (const key of Object.keys(definition)) if (key !== 'included') out[key] = definition[key];
  return out as T;
}

/** What a caller has for `withIncluded` besides the definition and a registry. */
export interface CarryOptions {
  /**
   * The bytes of pictures by digest. An asset of a carried copy that has no
   * `data` and whose `digest` this holds bytes of that digest for is written
   * with them. A caller whose bytes come from a source it must wait for
   * writes once, gathers the digests `missingPictures` names, and writes again.
   */
  pictures?: ReadonlyMap<string, Uint8Array>;
  /** The most definitions the app may include in all, counting the parts of its parts once each (the setting `maxIncluded`): a whole number from 0 to `MAX_INCLUDED_CEILING`. Default `DEFAULT_MAX_INCLUDED`. */
  maxIncluded?: number;
  /** The most bytes of the carried copies together, as `includedSize` counts them (the setting `maxDefinitionBytes`). Default `FLOOR_INCLUDED_BYTES`. */
  maxDefinitionBytes?: number;
}

/** Why `withIncluded` wrote nothing. */
export interface CarryProblem {
  /**
   * `carry.notFound`: a reference of `uses.definitions` did not resolve.
   * `carry.digestMismatch`: it resolved to a definition whose digest is not the one pinned.
   * `carry.beyondLimit`: the carried copies would be beyond a size in force; `measure` says which size, and `size` and `limit` say by how much.
   * `carry.unsettled`: what the references reach did not settle (see `withIncluded`).
   * `carry.invalid`: the value is not a definition object.
   * `carry.conflict`: two different documents (their digests differ) claim one kind, `id` and `version`; `conflict` names both.
   */
  code: 'carry.notFound' | 'carry.digestMismatch' | 'carry.beyondLimit' | 'carry.unsettled' | 'carry.invalid' | 'carry.conflict';
  message: string;
  /** For `carry.notFound` and `carry.digestMismatch`: the document that holds the reference (`id` and `version`), and the pointer of the reference in it. */
  reference?: { id: string; version: string; pointer: string };
  /**
   * For `carry.beyondLimit`: the size found and the size in force. When the
   * app reaches more definitions than `maxIncluded`, the count stops there:
   * `size` is `maxIncluded + 1`, and the app includes at least that many.
   */
  size?: number;
  limit?: number;
  /**
   * For `carry.beyondLimit`: which size it is, named as the member of
   * `IncludedSize` that counts it: `definitions` (the setting `maxIncluded`),
   * `designs` (the setting `maxIncluded` plus one), `bytes` (the setting
   * `maxDefinitionBytes`), `assets`, `largestAssetData` and `assetData` (the
   * sizes every host accepts). A caller tells the sizes apart by this member,
   * never by the words of `message`.
   */
  measure?: CarryMeasure;
  /** For `carry.conflict`: the kind, `id` and `version` both documents claim, and for each its digest and the reference it was first reached through. */
  conflict?: CarryConflict;
}

/** A size of the carried copies a `carry.beyondLimit` is about: the member of `IncludedSize` that counts it. */
export type CarryMeasure = keyof IncludedSize;

/** Two different documents that claim one kind, `id` and `version`, as `carry.conflict` names them. */
export interface CarryConflict {
  kind: 'definition' | 'design';
  id: string;
  version: string;
  /** The document reached first, then the other. */
  reached: { digest: string; reference: { id: string; version: string; pointer: string } }[];
}

/** One carried copy as written. */
export interface CarriedEntry {
  kind: 'definition' | 'design';
  id: string;
  version: string;
  /** Its digest: for a definition without the `data` of its assets, as pins take it. */
  digest: string;
}

/** An asset of a carried copy left without `data`, because the caller held no bytes for its digest. */
export interface MissingPicture {
  id: string;
  version: string;
  name: string;
  digest: string;
}

export type CarryResult<T> =
  | { ok: true; definition: T; carried: CarriedEntry[]; size: IncludedSize; missingPictures: MissingPicture[] }
  | { ok: false; problems: CarryProblem[] };

interface Reached {
  definitions: Map<string, Obj>;
  designs: Map<string, Obj>;
  problems: CarryProblem[];
}

function label(doc: unknown): { id: string; version: string } {
  return { id: asString(own(doc, 'id')) ?? '?', version: asString(own(doc, 'version')) ?? '?' };
}

/** The digest of a copy as `digest` takes it: for a definition without the `data` of its assets and without `included`. Empty when it is not JSON. */
function digestOf(doc: Obj): string {
  try {
    return digestSync(doc);
  } catch {
    return '';
  }
}

/** Where a reference is written, as the messages of `withIncluded` say it. */
function placeOf(reference: { id: string; version: string; pointer: string }): string {
  return reference.id === '?' ? `at ${reference.pointer}` : `at ${reference.pointer} of ${reference.id} ${reference.version}`;
}

/** The first document reached for one kind, `id` and `version`, so that a different one that claims them too is caught. */
interface FirstReached {
  doc: Obj;
  reference: { id: string; version: string; pointer: string };
  digest?: string;
  /** The digests of other documents already named in a conflict with this one. */
  named: Set<string>;
}

/**
 * Everything the references of `root` reach when its own references are
 * looked up in `rootScope`: every definition, once by `id` and `version`, and
 * every design system that resolves, the format's own documents left out.
 * Two different documents of one kind, `id` and `version` are a
 * `carry.conflict`. Stops early once more than `most` definitions are reached.
 */
function reach(root: Obj, rootScope: CarriedCopies, registry: Registry, most: number): Reached {
  const cache = new ScopeCache();
  const definitions = new Map<string, Obj>();
  const designs = new Map<string, Obj>();
  const problems: CarryProblem[] = [];
  const first = new Map<string, FirstReached>();
  /** Keeps `target` under its `id` and `version` unless a document is kept there already; true when it was kept now. */
  const keep = (kind: CarriedCopy['kind'], map: Map<string, Obj>, target: Obj, reference: FirstReached['reference']): boolean => {
    const { id, version } = label(target);
    const key = `${id}@${version}`;
    const before = first.get(`${kind} ${key}`);
    if (before === undefined) {
      map.set(key, target);
      first.set(`${kind} ${key}`, { doc: target, reference, named: new Set() });
      return true;
    }
    if (before.doc === target) return false;
    before.digest ??= digestOf(before.doc);
    const digest = digestOf(target);
    if (digest === before.digest || before.named.has(digest)) return false;
    before.named.add(digest);
    const what = kind === 'design' ? 'design system' : 'definition';
    const shown = (d: string): string => (d === '' ? '(not computable)' : d);
    problems.push({
      code: 'carry.conflict',
      message: `two different documents claim to be the ${what} ${id} ${version}: one, with digest ${shown(before.digest)}, is reached ${placeOf(before.reference)}, the other, with digest ${shown(digest)}, ${placeOf(reference)}; one file carries only one document of an id and version, so give one of them another version`,
      conflict: { kind, id, version, reached: [{ digest: before.digest, reference: before.reference }, { digest, reference }] },
    });
    return false;
  };
  const seen = new Set<object>([root]);
  const queue: { doc: Obj; scope: CarriedCopies }[] = [{ doc: root, scope: rootScope }];
  for (let i = 0; i < queue.length; i++) {
    const { doc, scope } = queue[i]!;
    const by = label(doc);
    const uses = own(doc, 'uses');
    const designRef = own(uses, 'design');
    if (isObject(designRef)) {
      const found = findDesign(scope, registry, designRef['id'], designRef['version']);
      if (found !== undefined && !isFormatId(own(found.document, 'id'))) {
        keep('design', designs, found.document as unknown as Obj, { ...by, pointer: '/uses/design' });
      }
    }
    for (const [alias, ref] of entriesOf(own(uses, 'definitions'))) {
      const pointer = joinPointer('/uses/definitions', alias);
      const id = own(ref, 'id');
      const range = own(ref, 'version');
      const found = findDefinition(scope, registry, id, range, cache);
      const where = placeOf({ ...by, pointer });
      if (found === undefined) {
        problems.push({ code: 'carry.notFound', message: `definition ${typeof id === 'string' ? id : '?'} ${typeof range === 'string' ? range : '?'}, named ${where}, was not found`, reference: { ...by, pointer } });
        continue;
      }
      const target = found.document as unknown as Obj;
      const pinned = asString(own(ref, 'digest'));
      if (pinned !== undefined) {
        const actual = digestOf(target);
        if (actual !== pinned) {
          problems.push({ code: 'carry.digestMismatch', message: `definition ${String(id)} ${String(own(target, 'version'))}, named ${where}, has digest ${actual === '' ? '(not computable)' : actual}, not the pinned ${pinned}`, reference: { ...by, pointer } });
          continue;
        }
      }
      // A document of the format itself is provided by every host: it is not carried, and what it uses is the host's.
      if (isFormatId(own(target, 'id'))) continue;
      keep('definition', definitions, target, { ...by, pointer });
      if (definitions.size > most) return { definitions, designs, problems };
      if (!seen.has(target)) {
        seen.add(target);
        queue.push({ doc: target, scope: found.scope });
      }
    }
  }
  return { definitions, designs, problems };
}

function byIdThenVersion(a: Obj, b: Obj): number {
  const ia = String(own(a, 'id'));
  const ib = String(own(b, 'id'));
  if (ia !== ib) return compareText(ia, ib);
  try {
    return compareVersions(String(own(a, 'version')), String(own(b, 'version')));
  } catch {
    return compareText(String(own(a, 'version')), String(own(b, 'version')));
  }
}

/** A fresh copy of a JSON value, so the written document shares no object with a registry or with another copy. */
function fresh<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The list a round of `reach` gives, in the fixed order, each copy without `included`. */
function listOf(reached: Reached): Obj[] {
  const defs = [...reached.definitions.values()].sort(byIdThenVersion);
  const designs = [...reached.designs.values()].sort(byIdThenVersion);
  return [...defs, ...designs].map((doc) => withoutIncluded(doc));
}

function signature(list: readonly Obj[]): string {
  return list.map((doc) => {
    const kind = copyKind(doc) ?? 'definition';
    return `${kind} ${String(own(doc, 'id'))}@${String(own(doc, 'version'))} ${digestOf(doc)}`;
  }).join('\n');
}

/** The most rounds `withIncluded` takes for what the references reach to settle. */
const MOST_ROUNDS = 8;

/**
 * The carried form of a definition: the definition with `included` set to
 * exactly what its references reach now, so that the file opens alone.
 *
 * - Every definition a reference of `uses.definitions` of the definition, or
 *   of a definition it reaches, resolves to, once by `id` and `version`, and
 *   every design system the definition or one of those names that resolves.
 *   References are looked up as a host looks them up (core.md, section 4):
 *   first among the copies the definition already carries, then in
 *   `registry`; a definition the registry gives brings its own `included`.
 *   A copy nothing reaches any more is dropped. A document of the format
 *   itself (`isFormatId`), such as the default design system, is left out:
 *   every host provides it, and a copy would pin the look to one version.
 * - The order is fixed: definitions, then design systems, each by `id` and
 *   then by version in ascending order of precedence. Each copy is a fresh
 *   object without `included` (copies of copies are lifted to the one list),
 *   and an asset of a copy without `data` gets it from `options.pictures`
 *   when that holds bytes of its digest.
 * - Every member of the definition but `included` is kept as it was, in its
 *   order, so its digest does not change; `included` is the last member, and
 *   is absent when nothing is reached. Writing the result again gives the
 *   same document.
 *
 * In the one list a reference may fit a higher version than it reached
 * before, when two documents carried or found different versions of one
 * definition. The list is therefore worked out again from itself until it no
 * longer changes, and written as it then resolves; when it has not settled
 * after a few rounds nothing is written (`carry.unsettled`).
 *
 * Nothing is written, and the problems say why, when a reference of
 * `uses.definitions` does not resolve or resolves against its pinned digest,
 * when two different documents (their digests differ) claim one kind, `id`
 * and `version` (`carry.conflict`, which names both and how each was
 * reached), and when the copies would be beyond a size in force: more
 * definitions than `maxIncluded`, more design systems than `maxIncluded`
 * plus one, more bytes than `maxDefinitionBytes`, or more assets or asset
 * `data` than every host accepts. A design system that does not resolve is
 * left out.
 *
 * Pure and synchronous: it reads no file and no network, and computes digests
 * with the synchronous SHA-256. Never throws for any document or registry;
 * throws a RangeError for a `maxIncluded` or `maxDefinitionBytes` that is not
 * a whole number in its range.
 */
export function withIncluded<T>(definition: T, registry: Registry, options: CarryOptions = {}): CarryResult<T> {
  const maxIncluded = options.maxIncluded ?? DEFAULT_MAX_INCLUDED;
  if (!Number.isInteger(maxIncluded) || maxIncluded < 0 || maxIncluded > MAX_INCLUDED_CEILING) {
    throw new RangeError(`maxIncluded must be a whole number from 0 to ${MAX_INCLUDED_CEILING}`);
  }
  const maxBytes = options.maxDefinitionBytes ?? FLOOR_INCLUDED_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 0) throw new RangeError('maxDefinitionBytes must be a whole number of bytes');
  if (!isObject(definition)) return { ok: false, problems: [{ code: 'carry.invalid', message: 'a definition must be a JSON object' }] };
  const root = definition as Obj;
  // The count stops at the first definition past the setting, so the message says "more than", not how many in all.
  const beyond = (size: number): CarryProblem => ({
    code: 'carry.beyondLimit',
    message: `the app includes more than ${maxIncluded} definitions in all, counting the parts of its parts once each, and ${maxIncluded} is the most in force (the setting maxIncluded); raise the setting to include more`,
    size,
    limit: maxIncluded,
    measure: 'definitions',
  });

  let scope = carriedCopies(root);
  let list: Obj[] | undefined;
  let last = '';
  for (let round = 0; round < MOST_ROUNDS; round++) {
    const reached = reach(root, scope, registry, maxIncluded);
    if (reached.problems.length > 0) return { ok: false, problems: reached.problems };
    if (reached.definitions.size > maxIncluded) return { ok: false, problems: [beyond(reached.definitions.size)] };
    const next = listOf(reached);
    const sig = signature(next);
    if (list !== undefined && sig === last) break;
    list = next;
    last = sig;
    scope = new CarriedCopies(next);
    if (round === MOST_ROUNDS - 1) {
      return { ok: false, problems: [{ code: 'carry.unsettled', message: `what the references reach did not settle in ${MOST_ROUNDS} rounds: two documents carry or find versions of one definition that keep displacing each other` }] };
    }
  }

  const pictures = options.pictures;
  const missingPictures: MissingPicture[] = [];
  const carried: CarriedEntry[] = [];
  const copies = (list ?? []).map((doc) => {
    const kind = copyKind(doc) ?? 'definition';
    const copy = fresh(doc);
    const { id, version } = label(copy);
    carried.push({ kind, id, version, digest: digestOf(copy) });
    const assets = own(copy, 'assets');
    if (kind === 'definition' && isObject(assets)) {
      for (const [name, entry] of entriesOf(assets)) {
        if (!isObject(entry) || Object.hasOwn(entry, 'data')) continue;
        const want = asString(entry['digest']);
        if (want === undefined) continue;
        const bytes = pictures?.get(want);
        if (bytes instanceof Uint8Array && digestBytesSync(bytes) === want) entry['data'] = encodeBase64(bytes);
        else missingPictures.push({ id, version, name, digest: want });
      }
    }
    return copy;
  });

  const out = withoutIncluded(root);
  const written = (out === root ? { ...root } : out) as Obj;
  if (copies.length > 0) written['included'] = copies;
  const size = includedSize(written);
  const problems: CarryProblem[] = [];
  const over = (measure: CarryMeasure, limit: number, what: string, unit: string, setting?: string): void => {
    const n = size[measure];
    if (n > limit) problems.push({ code: 'carry.beyondLimit', message: `${what} ${n} ${unit}, ${n - limit} more than the ${limit} in force${setting === undefined ? ', which every host accepts' : ` (the setting ${setting})`}`, size: n, limit, measure });
  };
  // One design system for the app and one for each definition it may include: the setting plus one. FLOOR_INCLUDED_DESIGNS is what every host accepts, which the checks warn beyond.
  if (size.designs > maxIncluded + 1) {
    problems.push({ code: 'carry.beyondLimit', message: `the app and the definitions it includes name ${size.designs} design systems, ${size.designs - maxIncluded - 1} more than the ${maxIncluded + 1} in force (one for the app and one for each of the ${maxIncluded} definitions the setting maxIncluded allows)`, size: size.designs, limit: maxIncluded + 1, measure: 'designs' });
  }
  over('bytes', maxBytes, 'without the data of their assets the carried copies are', 'bytes together', 'maxDefinitionBytes');
  over('assets', FLOOR_INCLUDED_ASSET_COUNT, 'the carried copies have', 'assets together');
  over('largestAssetData', FLOOR_INCLUDED_ASSET_DATA_CHARS, 'the longest data of an asset of a carried copy is', 'characters');
  over('assetData', FLOOR_INCLUDED_ASSETS_DATA_CHARS, 'the data of all assets of the carried copies is', 'characters together');
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, definition: written as T, carried, size, missingPictures };
}
