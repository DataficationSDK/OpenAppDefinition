/**
 * The drafts an app includes as parts. An app names each definition it
 * includes under `uses.definitions`, by its id and a range of versions; in
 * a drafts folder, the definition it names is another draft of the same
 * folder: the draft whose definition has that id and whose version fits the
 * range, the highest such version when several fit. The draft's name and
 * its file's name do not matter, and a `source` hint is not needed: the
 * drafts are searched by id, and nothing is read outside the drafts folder,
 * from a hint or otherwise. A `digest`, where given, must be the digest of
 * the draft found.
 *
 * The search follows the parts of parts, to the depth the standard allows,
 * and refuses a cycle, a depth beyond it, two drafts with the same id and
 * version, and more drafts or bytes than an app may include in all. Each
 * refusal is one sentence for a model that says what to do next.
 *
 * What is found is used as it is now: there is no copy. Each use of a
 * draft (a look, a start, the screen's data) finds its parts again, so a
 * change of an included draft is seen the next time the app that includes
 * it is shown.
 *
 * A reference is looked up as the format says (core.md, section 4): first
 * among the copies the file it is written in carries, by core's own lookup,
 * then among the drafts. A copy that answers it is used as it came, and its
 * own references are looked up among the same copies first; a draft found
 * brings its own copies and nothing of the app that includes it. A copy is
 * never a draft: it answers only the references of the file that carries
 * it, and no other draft's.
 *
 * Nothing here checks a definition: a draft found is checked with the app
 * that includes it, by the look that opens it.
 */
import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_MAX_INCLUDED, MAX_PART_DEPTH, MemoryRegistry, ScopeCache, compareVersions, digest, findDefinition, isValidRange, satisfies, withoutAssetData, withoutIncluded } from '@openappdefinition/core';
import type { CarriedCopies } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';
import { DraftFileError, measureJson, readJsonBounded } from './drafts-files.ts';
import { copyWords, includedKey, splitCarried } from './drafts-carried.ts';
import { DEFAULT_SIZES, limitWords, sizeWords } from './sizes.ts';
import type { SizeBounds } from './sizes.ts';

/** The setting `maxIncluded` when none is given: the most apps one app includes, counting the parts of its parts once each, whether they are drafts or copies its file carries. */
export const MAX_INCLUDED_DRAFTS = DEFAULT_MAX_INCLUDED;
/** The bytes of the drafts one app includes, as compact JSON, at most in all, at the default limit of a definition: one definition (see `SizeBounds.includedBytes`). */
export const MAX_INCLUDED_BYTES = DEFAULT_SIZES.includedBytes;
/** How deep parts may nest: an app's own parts are at level 1. */
export const MAX_PART_LEVELS = MAX_PART_DEPTH;

/** The file of a draft's definition, as the drafts folder keeps it. */
const DEFINITION = 'app.oad.json';
const MAX_DEPTH = 256;
/** Drafts looked at in one search, at most: the most a drafts folder holds, and some room. */
const MAX_LISTED = 400;
const NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** A draft an app includes, as it is now. */
export interface IncludedDraft {
  /** The draft's name in the drafts folder. */
  name: string;
  id: string;
  version: string;
  /** The digest of its definition, as the standard computes it. */
  digest: string;
  definition: Record<string, unknown>;
  /** Its size as compact JSON. */
  bytes: number;
}

/** A copy a file carries that answers a reference of the app, at any depth. */
export interface CarriedPart {
  /** The draft whose file carries it: undefined for the app itself. */
  holder: string | undefined;
  kind: 'definition';
  id: string;
  version: string;
  definition: Record<string, unknown>;
}

/** The drafts an app includes, at every depth, each once; the copies of a file that answer its references; and a key that changes whenever any of them changes. */
export interface Parts {
  drafts: IncludedDraft[];
  /** The carried copies that answer a reference, each once, in the order they were reached. */
  carried: CarriedPart[];
  /** For each definition met, by object, the definition each alias of its `uses.definitions` resolved to. */
  resolved: WeakMap<object, Map<string, Record<string, unknown>>>;
  /**
   * Empty when the app includes nothing and its file carries nothing;
   * otherwise `parts-` and a hash of the name and digest of each draft
   * included and of the `included` of the app and of each of those drafts.
   * A definition's digest leaves `included` out, so this key is what tells
   * a file with another copy inside from the one before.
   */
  key: string;
}

/** The drafts found, or why they cannot be: what is wrong, and what to do next, to be joined by what was not done because of it (see `partsWords`). */
export type PartsFound = { ok: true; parts: Parts } | { ok: false; problem: string; todo: string };

/** The sentence for parts that cannot be found: the problem, what was not done because of it (`outcome`, such as "nothing was written"), and what to do. */
export function partsWords(found: { problem: string; todo: string }, outcome: string): string {
  return `${found.problem}, so ${outcome}: ${found.todo}.`;
}

/** No parts. */
export const NO_PARTS: Parts = Object.freeze({ drafts: Object.freeze([]) as unknown as IncludedDraft[], carried: Object.freeze([]) as unknown as CarriedPart[], resolved: new WeakMap(), key: '' });

/** The digest by which a look, a timing and a start know an app with its parts and the copies its file carries: the definition's own when it has neither. */
export function appDigest(definitionDigest: string, parts: Parts): string {
  return parts.key === '' ? definitionDigest : `${definitionDigest}+${parts.key}`;
}

/** The definitions of the parts, as the host takes them. */
export function includedDefinitions(parts: Parts): Record<string, unknown>[] {
  return parts.drafts.map((d) => d.definition);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Text a definition gave, made safe to quote in a sentence. */
function shown(text: string, max = 120): string {
  return terminalText(text, max);
}

/** A list of names in words: `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
function andList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

interface Stamp {
  mtimeMs: number;
  size: number;
  ino: number;
}

interface Indexed {
  stamp: Stamp;
  id: string | undefined;
}

/**
 * The id of each draft's definition, kept between searches and read again
 * only when the file's size, time or inode changed, so that a search reads
 * only the definitions whose id it needs.
 */
export class DraftIndex {
  private readonly ids = new Map<string, Indexed>();
  readonly folder: string;
  /** The bounds of the folder's drafts: the largest definition file read and definition kept follow from its limit of a definition. */
  readonly sizes: Readonly<SizeBounds>;
  /** The most apps one app includes in all (the setting `maxIncluded`). */
  readonly maxIncluded: number;

  constructor(folder: string, sizes: Readonly<SizeBounds> = DEFAULT_SIZES, maxIncluded: number = MAX_INCLUDED_DRAFTS) {
    this.folder = folder;
    this.sizes = sizes;
    this.maxIncluded = maxIncluded;
  }

  /** The names of the drafts whose definition has `id`, in name order, `except` left out. */
  async named(id: string, except: string | undefined): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(this.folder, { withFileTypes: true });
    } catch {
      return [];
    }
    const names = entries
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && NAME.test(e.name) && e.name !== 'catalogs' && e.name !== except)
      .map((e) => e.name)
      .sort()
      .slice(0, MAX_LISTED);
    const seen = new Set(names);
    for (const name of this.ids.keys()) if (!seen.has(name)) this.ids.delete(name);
    const out: string[] = [];
    for (const name of names) if ((await this.idOf(name)) === id) out.push(name);
    return out;
  }

  private async idOf(name: string): Promise<string | undefined> {
    const file = join(this.folder, name, DEFINITION);
    let stamp: Stamp;
    try {
      const s = await lstat(file);
      if (!s.isFile()) {
        this.ids.delete(name);
        return undefined;
      }
      stamp = { mtimeMs: s.mtimeMs, size: s.size, ino: s.ino };
    } catch {
      this.ids.delete(name);
      return undefined;
    }
    const kept = this.ids.get(name);
    if (kept !== undefined && kept.stamp.mtimeMs === stamp.mtimeMs && kept.stamp.size === stamp.size && kept.stamp.ino === stamp.ino) return kept.id;
    let id: string | undefined;
    try {
      const read = await readJsonBounded(file, this.sizes.definitionFileBytes, DEFINITION);
      const value = read?.value;
      id = isObj(value) && typeof value['id'] === 'string' ? value['id'] : undefined;
    } catch {
      id = undefined;
    }
    this.ids.set(name, { stamp, id });
    return id;
  }
}

/** A draft's definition as one search read it. */
export type Read = { ok: true; draft: IncludedDraft } | { ok: false };

/** Where an include is written, for the words of a refusal: `holder` says in words which document holds it, undefined for the app itself. */
function whereOf(alias: string, holder: string | undefined): string {
  const at = `uses.definitions.${shown(alias, 64)}`;
  return holder === undefined ? at : `${at} of ${holder}`;
}

/** An empty registry: core's lookup is asked only for the copies of the file, and the drafts are searched here. */
const NO_REGISTRY = new MemoryRegistry();

/** The words for the refusal of the setting: the number in force and how to raise it. */
export function maxIncludedWords(maxIncluded: number): string {
  return `the setting maxIncluded is ${maxIncluded}, and oad author --max-included raises it`;
}

/** Reads the drafts of a folder for one search, each once. */
export function draftReader(index: DraftIndex): (name: string) => Promise<Read> {
  const reads = new Map<string, Read>();
  return async (name: string): Promise<Read> => {
    const known = reads.get(name);
    if (known !== undefined) return known;
    let out: Read = { ok: false };
    try {
      const r = await readJsonBounded(join(index.folder, name, DEFINITION), index.sizes.definitionFileBytes, DEFINITION);
      // A part is measured, compared and passed on without the data of its assets and of the assets of the copies it carries, as every definition the tools pass around is.
      const value = r === undefined ? undefined : splitCarried(withoutAssetData(r.value)).definition;
      if (isObj(value) && typeof value['id'] === 'string' && typeof value['version'] === 'string') {
        // Its size is the definition's own: the copies it carries are counted when a reference reaches them.
        const m = measureJson(withoutIncluded(value), index.sizes.definitionBytes, MAX_DEPTH);
        if (m.fit === 'ok') out = { ok: true, draft: { name, id: value['id'], version: value['version'], digest: await digest(value), definition: value, bytes: m.text.length } };
      }
    } catch (e) {
      if (!(e instanceof DraftFileError)) throw e;
    }
    reads.set(name, out);
    return out;
  };
}

/**
 * The drafts `definition` includes, found in the drafts folder of `index`,
 * or why they cannot be. `owner` is the name of the draft the definition is
 * of, left out of the search: its own file is an earlier version of it.
 * `besides` are drafts about to be added to the folder, searched with the
 * folder's own, for a step that checks them before it writes them.
 */
export async function findParts(index: DraftIndex, definition: unknown, owner?: string, besides: readonly IncludedDraft[] = []): Promise<PartsFound> {
  if (!isObj(definition)) return { ok: true, parts: NO_PARTS };
  const rootKey = includedKey(definition);
  const hasDefinitions = isObj(definition['uses']) && isObj((definition['uses'] as Record<string, unknown>)['definitions']);
  if (!hasDefinitions && rootKey === '') return { ok: true, parts: NO_PARTS };
  const read = draftReader(index);

  const found = new Map<string, IncludedDraft>();
  const carried = new Map<string, CarriedPart>();
  const resolved = new WeakMap<object, Map<string, Record<string, unknown>>>();
  const scopes = new ScopeCache();
  // The draft whose file each set of copies came in: '' for the app itself.
  const holders = new WeakMap<CarriedCopies, string>();
  const rootScope = scopes.of(definition);
  holders.set(rootScope, '');
  let bytes = 0;
  const visited = new Set<string>();
  const rootId = typeof definition['id'] === 'string' ? definition['id'] : '?';
  const most = index.maxIncluded;
  const tooMany = { problem: `This app includes more than ${most} apps in all, counting the parts of its parts and the copies its files carry (${maxIncludedWords(most)})`, todo: 'use fewer parts, or put what several of them do into one app' };
  const add = (size: number): { problem: string; todo: string } | undefined => {
    bytes += size;
    if (bytes > index.sizes.includedBytes) {
      return { problem: `The apps this app includes come to at least ${sizeWords(bytes)} of JSON in all, more than the ${limitWords(index.sizes.includedBytes)} an app may include`, todo: 'make them smaller, or use fewer parts' };
    }
    return undefined;
  };
  const resolve = (doc: Record<string, unknown>, alias: string, to: Record<string, unknown>): void => {
    let m = resolved.get(doc);
    if (m === undefined) {
      m = new Map();
      resolved.set(doc, m);
    }
    m.set(alias, to);
  };

  const visit = async (doc: Record<string, unknown>, scope: CarriedCopies, stack: readonly string[], holder: string | undefined): Promise<{ problem: string; todo: string } | undefined> => {
    const defs = isObj(doc['uses']) ? (doc['uses'] as Record<string, unknown>)['definitions'] : undefined;
    if (!isObj(defs)) return undefined;
    for (const [alias, ref] of Object.entries(defs)) {
      // An include that is not written as one is for the checks to report.
      if (!isObj(ref) || typeof ref['id'] !== 'string' || typeof ref['version'] !== 'string' || !isValidRange(ref['version'])) continue;
      const id = ref['id'];
      const range = ref['version'];
      const where = whereOf(alias, holder);
      const chain = [...stack, id].map((i) => shown(i, 80));
      if (stack.includes(id)) {
        return { problem: `The apps include each other in a cycle (${chain.join(' -> ')}), at ${where}`, todo: 'take one of these includes out, since an app cannot include itself or an app that includes it' };
      }
      // The app itself is level 0; this include is at level stack.length.
      if (stack.length > MAX_PART_LEVELS) {
        return { problem: `Parts nest more than ${MAX_PART_LEVELS} levels deep (${chain.join(' -> ')}), at ${where}`, todo: `include the deepest of them in an app higher up instead, so that no chain of parts is longer than ${MAX_PART_LEVELS}` };
      }
      // First among the copies of the file the reference is written in, by core's own lookup.
      const copy = findDefinition(scope, NO_REGISTRY, id, range)?.carried;
      if (copy !== undefined) {
        const from = holders.get(scope) ?? '';
        const key = `${from}\u0000${copy.id}\u0000${copy.version}`;
        const document = copy.document as unknown as Record<string, unknown>;
        resolve(doc, alias, document);
        if (!carried.has(key)) {
          if (found.size + carried.size >= most) return tooMany;
          const m = measureJson(withoutIncluded(document), index.sizes.definitionBytes, MAX_DEPTH);
          const over = add(m.fit === 'ok' ? m.text.length : index.sizes.definitionBytes + 1);
          if (over !== undefined) return over;
          carried.set(key, { holder: from === '' ? undefined : from, kind: 'definition', id: copy.id, version: copy.version, definition: document });
        }
        const seen = `${key}#${stack.length}`;
        if (visited.has(seen)) continue;
        visited.add(seen);
        const carrier = from === '' ? 'this app\'s file' : `the file of the draft "${from}"`;
        const below = await visit(document, scope, [...stack, id], `the copy of ${copyWords(copy)} that ${carrier} carries`);
        if (below !== undefined) return below;
        continue;
      }
      const names = await index.named(id, owner);
      const drafts: IncludedDraft[] = [];
      for (const name of names) {
        const r = await read(name);
        if (r.ok && r.draft.id === id) drafts.push(r.draft);
      }
      for (const b of besides) if (b.id === id && b.name !== owner && !names.includes(b.name)) drafts.push(b);
      if (drafts.length === 0) {
        return { problem: `No app in the drafts has the id ${shown(id)} that ${where} names`, todo: 'save that app as a draft first with create_app, or correct the id' };
      }
      const fitting = drafts.filter((d) => satisfies(d.version, range));
      if (fitting.length === 0) {
        const versions = [...new Set(drafts.map((d) => d.version))].sort((a, b) => compareVersions(a, b)).map((v) => shown(v, 40));
        return { problem: `The drafts hold ${shown(id)} only at version ${andList(versions)}, and none fits the range ${shown(range, 60)} that ${where} gives`, todo: `write a range that one of them fits, such as "^${versions[versions.length - 1]}", or change that app's version` };
      }
      fitting.sort((a, b) => compareVersions(b.version, a.version) || (a.name < b.name ? -1 : 1));
      const chosen = fitting[0]!;
      const twin = fitting.find((d) => d !== chosen && d.version === chosen.version);
      if (twin !== undefined) {
        return { problem: `Two drafts, "${chosen.name}" and "${twin.name}", are both ${shown(id)} at version ${shown(chosen.version, 40)}, and which one ${where} means is not known`, todo: 'give one of them a higher version with change_app' };
      }
      if (typeof ref['digest'] === 'string' && ref['digest'] !== chosen.digest) {
        return { problem: `The draft "${chosen.name}" (${shown(id)} ${shown(chosen.version, 40)}) does not have the digest that ${where} pins`, todo: 'leave digest out while both apps are drafts, since a digest is for a finished app that no longer changes' };
      }
      resolve(doc, alias, chosen.definition);
      if (!found.has(chosen.name)) {
        if (found.size + carried.size >= most) return tooMany;
        const over = add(chosen.bytes);
        if (over !== undefined) return over;
        found.set(chosen.name, chosen);
      }
      const seen = `${chosen.name}#${stack.length}`;
      if (visited.has(seen)) continue;
      visited.add(seen);
      // A draft found brings its own copies, and nothing of the file that includes it.
      const own = scopes.of(chosen.definition);
      if (!holders.has(own)) holders.set(own, chosen.name);
      const below = await visit(chosen.definition, own, [...stack, id], `the draft "${chosen.name}"`);
      if (below !== undefined) return below;
    }
    return undefined;
  };

  const problem = await visit(definition, rootScope, [rootId], undefined);
  if (problem !== undefined) return { ok: false, ...problem };
  if (found.size === 0 && rootKey === '') return { ok: true, parts: NO_PARTS };
  const drafts = [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // The copies are named by what each file carries, since a definition's digest leaves them out.
  const files = [['', rootKey], ...drafts.map((d) => [d.name, includedKey(d.definition)])];
  const hash = createHash('sha256').update(JSON.stringify({ drafts: drafts.map((d) => [d.name, d.digest]), files }), 'utf8').digest('base64url');
  return { ok: true, parts: { drafts, carried: [...carried.values()], resolved, key: `parts-${hash}` } };
}

/**
 * The sentence for an included draft that does not pass its checks, from
 * the `part.invalid` diagnostic of the app that includes it; undefined when
 * there is none, or the draft it names is not among `parts`.
 */
export function invalidPartWords(diagnostics: readonly unknown[], parts: Parts, outcome: string): string | undefined {
  for (const d of diagnostics) {
    if (!isObj(d) || d['code'] !== 'part.invalid' || typeof d['message'] !== 'string') continue;
    const m = partInvalid(d['message']);
    if (m === undefined) continue;
    if (m.carried) {
      const copy = parts.carried.find((c) => c.id === m.id && c.version === m.version);
      if (copy === undefined) continue;
      const carrier = copy.holder === undefined ? "this app's file" : `the file of the draft "${copy.holder}"`;
      const draft = copy.holder ?? 'this app';
      return `The copy of ${shown(copy.id)} ${shown(copy.version, 40)} that ${carrier} carries does not pass its checks, so ${outcome}: it came with the file and is used as it came, so to change it take ${copy.holder === undefined ? 'the draft' : `"${draft}"`} apart first with unpack_app, then fix the draft it becomes; its first problem is ${shown(m.first, 300)}.`;
    }
    const draft = parts.drafts.find((p) => p.id === m.id && p.version === m.version);
    if (draft === undefined) continue;
    return `The draft "${draft.name}" (${shown(draft.id)} ${shown(draft.version, 40)}), which this app includes, does not pass its checks, so ${outcome}: fix "${draft.name}" with change_app first, then try again; its first problem is ${shown(m.first, 300)}, and look_at_app on "${draft.name}" lists every one.`;
  }
  return undefined;
}

/**
 * The definition a `part.invalid` diagnostic names, and whether it is a copy
 * the file carries. Core gives no structure for it, so its two wordings are
 * read: "included definition <id>@<version> has <n> error(s): <first>; ..."
 * and "included carried copy of the definition <id>@<version> has <n>
 * error(s): <first>; ...".
 */
export function partInvalid(message: string): { carried: boolean; id: string; version: string; first: string } | undefined {
  const m = /^included (carried copy of the definition|definition) (\S+)@(\S+) has \d+ error\(s\): ([^;]+)/.exec(message);
  if (m === null) return undefined;
  return { carried: m[1] !== 'definition', id: m[2]!, version: m[3]!, first: m[4]! };
}

/** A draft of the folder that a copy the file carries stands in front of. */
export interface Shadowed {
  /** The copy in use. */
  copy: CarriedPart;
  /** The draft that has the copy's id, in a version that fits the reference, with other content. */
  draft: string;
  version: string;
}

/**
 * The drafts of the folder that copies the app's file carries stand in
 * front of: for each reference of the app or of a copy it carries that a
 * copy answers, each other draft with that id whose version fits the
 * reference and whose content is not the copy's. The copy is the one in use.
 */
export async function shadowedDrafts(index: DraftIndex, definition: Record<string, unknown>, parts: Parts, owner: string): Promise<Shadowed[]> {
  const own = parts.carried.filter((c) => c.holder === undefined);
  if (own.length === 0) return [];
  const byDocument = new Map<object, CarriedPart>(own.map((c) => [c.definition, c]));
  const read = draftReader(index);
  const out: Shadowed[] = [];
  const seen = new Set<string>();
  for (const doc of [definition, ...own.map((c) => c.definition)]) {
    const defs = isObj(doc['uses']) ? (doc['uses'] as Record<string, unknown>)['definitions'] : undefined;
    if (!isObj(defs)) continue;
    for (const [alias, to] of parts.resolved.get(doc) ?? []) {
      const copy = byDocument.get(to);
      const ref = defs[alias];
      if (copy === undefined || !isObj(ref) || typeof ref['version'] !== 'string') continue;
      const copyDigest = await digest(copy.definition);
      for (const name of await index.named(copy.id, owner)) {
        const r = await read(name);
        if (!r.ok || r.draft.id !== copy.id || r.draft.digest === copyDigest || !satisfies(r.draft.version, ref['version'])) continue;
        const key = `${copy.id}\u0000${copy.version}\u0000${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ copy, draft: name, version: r.draft.version });
      }
    }
  }
  return out;
}
