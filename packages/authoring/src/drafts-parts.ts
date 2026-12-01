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
 * Nothing here checks a definition: a draft found is checked with the app
 * that includes it, by the look that opens it.
 */
import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_PART_DEPTH, compareVersions, digest, isValidRange, satisfies, withoutAssetData } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';
import { DraftFileError, measureJson, readJsonBounded } from './drafts-files.ts';
import { DEFAULT_SIZES, limitWords, sizeWords } from './sizes.ts';
import type { SizeBounds } from './sizes.ts';

/** Drafts one app includes at most, counting the parts of its parts once each. */
export const MAX_INCLUDED_DRAFTS = 16;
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

/** The drafts an app includes, at every depth, each once; and a key that changes whenever any of them changes. */
export interface Parts {
  drafts: IncludedDraft[];
  /** Empty when the app includes nothing; otherwise `parts-` and a hash of the name and digest of each draft included. */
  key: string;
}

/** The drafts found, or why they cannot be: what is wrong, and what to do next, to be joined by what was not done because of it (see `partsWords`). */
export type PartsFound = { ok: true; parts: Parts } | { ok: false; problem: string; todo: string };

/** The sentence for parts that cannot be found: the problem, what was not done because of it (`outcome`, such as "nothing was written"), and what to do. */
export function partsWords(found: { problem: string; todo: string }, outcome: string): string {
  return `${found.problem}, so ${outcome}: ${found.todo}.`;
}

/** No parts. */
export const NO_PARTS: Parts = Object.freeze({ drafts: Object.freeze([]) as unknown as IncludedDraft[], key: '' });

/** The digest by which a look, a timing and a start know an app with its parts: the definition's own when it has none. */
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

  constructor(folder: string, sizes: Readonly<SizeBounds> = DEFAULT_SIZES) {
    this.folder = folder;
    this.sizes = sizes;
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
      const read = await readJsonBounded(file, this.sizes.fileBytes, DEFINITION);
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
type Read = { ok: true; draft: IncludedDraft } | { ok: false };

/** Where an include is written, for the words of a refusal. */
function whereOf(alias: string, holder: string | undefined): string {
  const at = `uses.definitions.${shown(alias, 64)}`;
  return holder === undefined ? at : `${at} of the draft "${holder}"`;
}

/**
 * The drafts `definition` includes, found in the drafts folder of `index`,
 * or why they cannot be. `owner` is the name of the draft the definition is
 * of, left out of the search: its own file is an earlier version of it.
 */
export async function findParts(index: DraftIndex, definition: unknown, owner?: string): Promise<PartsFound> {
  if (!isObj(definition) || !isObj(definition['uses']) || !isObj((definition['uses'] as Record<string, unknown>)['definitions'])) return { ok: true, parts: NO_PARTS };
  const reads = new Map<string, Read>();
  const read = async (name: string): Promise<Read> => {
    const known = reads.get(name);
    if (known !== undefined) return known;
    let out: Read = { ok: false };
    try {
      const r = await readJsonBounded(join(index.folder, name, DEFINITION), index.sizes.fileBytes, DEFINITION);
      // A part is measured, compared and passed on without the data of its assets, as every definition the tools pass around is.
      const value = r === undefined ? undefined : withoutAssetData(r.value);
      if (isObj(value) && typeof value['id'] === 'string' && typeof value['version'] === 'string') {
        const m = measureJson(value, index.sizes.definitionBytes, MAX_DEPTH);
        if (m.fit === 'ok') out = { ok: true, draft: { name, id: value['id'], version: value['version'], digest: await digest(value), definition: value, bytes: m.text.length } };
      }
    } catch (e) {
      if (!(e instanceof DraftFileError)) throw e;
    }
    reads.set(name, out);
    return out;
  };

  const found = new Map<string, IncludedDraft>();
  let bytes = 0;
  const visited = new Set<string>();
  const rootId = typeof definition['id'] === 'string' ? definition['id'] : '?';

  const visit = async (doc: Record<string, unknown>, stack: readonly string[], holder: string | undefined): Promise<{ problem: string; todo: string } | undefined> => {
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
      const names = await index.named(id, owner);
      const drafts: IncludedDraft[] = [];
      for (const name of names) {
        const r = await read(name);
        if (r.ok && r.draft.id === id) drafts.push(r.draft);
      }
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
      if (!found.has(chosen.name)) {
        if (found.size >= MAX_INCLUDED_DRAFTS) {
          return { problem: `This app includes more than ${MAX_INCLUDED_DRAFTS} drafts in all, counting the parts of its parts, the most an app may include`, todo: 'use fewer parts, or put what several of them do into one app' };
        }
        bytes += chosen.bytes;
        if (bytes > index.sizes.includedBytes) {
          return { problem: `The drafts this app includes come to at least ${sizeWords(bytes)} of JSON in all, more than the ${limitWords(index.sizes.includedBytes)} an app may include`, todo: 'make them smaller, or use fewer parts' };
        }
        found.set(chosen.name, chosen);
      }
      const seen = `${chosen.name}#${stack.length}`;
      if (visited.has(seen)) continue;
      visited.add(seen);
      const below = await visit(chosen.definition, [...stack, id], chosen.name);
      if (below !== undefined) return below;
    }
    return undefined;
  };

  const problem = await visit(definition, [rootId], undefined);
  if (problem !== undefined) return { ok: false, ...problem };
  if (found.size === 0) return { ok: true, parts: NO_PARTS };
  const drafts = [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const hash = createHash('sha256').update(JSON.stringify(drafts.map((d) => [d.name, d.digest])), 'utf8').digest('base64url');
  return { ok: true, parts: { drafts, key: `parts-${hash}` } };
}

/**
 * The sentence for an included draft that does not pass its checks, from
 * the `part.invalid` diagnostic of the app that includes it; undefined when
 * there is none, or the draft it names is not among `parts`.
 */
export function invalidPartWords(diagnostics: readonly unknown[], parts: Parts, outcome: string): string | undefined {
  for (const d of diagnostics) {
    if (!isObj(d) || d['code'] !== 'part.invalid' || typeof d['message'] !== 'string') continue;
    // "included definition <id>@<version> has <n> error(s): <code> at <pointer>; ..."
    const m = /^included definition (\S+)@(\S+) has \d+ error\(s\): ([^;]+)/.exec(d['message']);
    if (m === null) continue;
    const draft = parts.drafts.find((p) => p.id === m[1] && p.version === m[2]);
    if (draft === undefined) continue;
    return `The draft "${draft.name}" (${shown(draft.id)} ${shown(draft.version, 40)}), which this app includes, does not pass its checks, so ${outcome}: fix "${draft.name}" with change_app first, then try again; its first problem is ${shown(m[3]!, 300)}, and look_at_app on "${draft.name}" lists every one.`;
  }
  return undefined;
}
