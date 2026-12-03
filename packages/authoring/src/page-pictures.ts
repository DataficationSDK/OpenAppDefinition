/**
 * The pictures an app carries, as the page in the chat finds them through
 * `app_file`: by an asset reference and the path of part names of the node
 * that draws it, or by digest. Only a picture that the draft's present
 * definition, or the definition of one of the drafts it includes, names is
 * found: by reference, the entry of that part's own definition, never a
 * parent's or a child's; by digest, any entry of the draft or of its parts
 * with that digest.
 *
 * A part is found as the host links it: the node's part name is a member of
 * the definition's `parts`, whose `definition` names an alias of
 * `uses.definitions`, which resolved, as the search of drafts-parts.ts
 * found it, to a copy the file carries or to one of the drafts included.
 * By digest, the copies the app's file and its drafts' files carry are
 * searched too, for Download, which writes them with their pictures.
 */
import { carriedCopies, compareVersions, parseAssetRef, satisfies } from '@openappdefinition/core';
import type { Parts } from './drafts-parts.ts';

/** An entry of `assets` the page may be given the picture of: its name, media type and digest. */
export interface CarriedEntry {
  name: string;
  type: string;
  digest: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function own(o: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(o, key) ? o[key] : undefined;
}

/** The included draft a definition's part names, or undefined when it names none of `parts`. */
function partOf(definition: Record<string, unknown>, parts: Parts, partName: string): Record<string, unknown> | undefined {
  const declared = own(definition, 'parts');
  const part = isObj(declared) ? own(declared, partName) : undefined;
  const alias = isObj(part) ? own(part, 'definition') : undefined;
  // What the search found for that alias: a copy the file carries, or a draft.
  const found = typeof alias === 'string' ? parts.resolved.get(definition)?.get(alias) : undefined;
  if (found !== undefined) return found;
  const uses = own(definition, 'uses');
  const defs = isObj(uses) ? own(uses, 'definitions') : undefined;
  const ref = typeof alias === 'string' && isObj(defs) ? own(defs, alias) : undefined;
  if (!isObj(ref) || typeof ref['id'] !== 'string' || typeof ref['version'] !== 'string') return undefined;
  const id = ref['id'];
  const range = ref['version'];
  const fitting = parts.drafts.filter((d) => {
    if (d.id !== id) return false;
    try {
      return satisfies(d.version, range);
    } catch {
      return false;
    }
  });
  fitting.sort((a, b) => compareVersions(b.version, a.version) || (a.name < b.name ? -1 : 1));
  return fitting[0]?.definition;
}

/** The definition of the part at `path` (`[]` for the app itself), or undefined when there is no such part. */
export function partDefinition(root: Record<string, unknown>, parts: Parts, path: readonly string[]): Record<string, unknown> | undefined {
  let at: Record<string, unknown> | undefined = root;
  for (const name of path) {
    if (at === undefined) return undefined;
    at = partOf(at, parts, name);
  }
  return at;
}

/** The entry of `assets` named `name` in a definition, when it has a digest and a type. */
function entryOf(definition: Record<string, unknown>, name: string): CarriedEntry | undefined {
  const assets = own(definition, 'assets');
  const entry = isObj(assets) ? own(assets, name) : undefined;
  if (!isObj(entry) || typeof entry['digest'] !== 'string' || typeof entry['type'] !== 'string') return undefined;
  return { name, type: entry['type'], digest: entry['digest'] };
}

/** The entry an asset reference names in the definition of the part at `path`, or undefined. */
export function entryAtPart(root: Record<string, unknown>, parts: Parts, path: readonly string[], uri: string): CarriedEntry | undefined {
  const name = parseAssetRef(uri);
  if (name === undefined) return undefined;
  const definition = partDefinition(root, parts, path);
  return definition === undefined ? undefined : entryOf(definition, name);
}

/** The first entry, of the app itself, of each draft it includes, then of each copy their files carry, with this digest; undefined when none has it. */
export function entryWithDigest(root: Record<string, unknown>, parts: Parts, digest: string): CarriedEntry | undefined {
  const files = [root, ...parts.drafts.map((d) => d.definition)];
  const copies = files.flatMap((f) => carriedCopies(f).copies.filter((c) => c.kind === 'definition').map((c) => c.document as unknown as Record<string, unknown>));
  for (const definition of [...files, ...copies]) {
    const assets = own(definition, 'assets');
    if (!isObj(assets)) continue;
    for (const name of Object.keys(assets)) {
      const e = entryOf(definition, name);
      if (e !== undefined && e.digest === digest) return e;
    }
  }
  return undefined;
}
