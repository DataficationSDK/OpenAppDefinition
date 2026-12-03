/**
 * What the playground's Save writes, and the words said after it. A document
 * that includes other apps by reference is saved as the one file that opens
 * alone: with copies of what its references reach in `included`, written by
 * core's `withIncluded` from the registry the playground checks the document
 * against, as the host's Download and `oad pack` write it. Every other text
 * is saved as it was before: a picture kept beside the editor is put back in
 * its entry, and a text with no picture kept is saved as it stands. The text
 * in the editor is never changed by a save.
 *
 * This module arrives with the engine (`engine.ts`), which offers it to the
 * rest of the playground, so that the core package comes with the engine.
 */
import { DEFAULT_MAX_INCLUDED, MemoryRegistry, carriedCopies, decodeBase64, digestBytesSync, findDefinition, findDesign, isFormatId, withIncluded } from '@openappdefinition/core';
import type { CarriedCopies, CarryProblem, CarryResult, Registry } from '@openappdefinition/core';
import { fileHolds, notAloneWords } from '../src/index.ts';
import { withPictures } from './picture-bytes.ts';

type Entry = Record<string, unknown>;

function isRecord(value: unknown): value is Entry {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The file Save writes. */
export interface FileToSave {
  /** The text of the file. */
  text: string;
  /** How many apps the file carries besides the app, when Save wrote the copies; 0 otherwise. */
  included: number;
  /** Whether Save wrote copies into `included` (an app, or only a design system). */
  carried: boolean;
  /** When the document includes apps whose copies could not be written: why, in a visitor's words. The file is then saved as before, without them. */
  notCarried?: string;
}

/** A registry that holds nothing: a lookup in it finds only what a file carries. */
const NOTHING = new MemoryRegistry();

/**
 * Whether Save writes copies for this definition: it has a reference that
 * the copies it carries itself do not answer. That is a reference of
 * `uses.definitions` (of the definition, or of a copy it carries that a
 * reference reaches) that no carried copy answers, or a design system named
 * in `uses.design` that no carried copy answers and `registry` does. A
 * document of the format itself (the core catalog, the default design
 * system) is never carried, and its references never count.
 */
export function wantsCopies(definition: unknown, registry: Registry): boolean {
  if (!isRecord(definition)) return false;
  const seen = new Set<object>([definition]);
  const queue: { doc: Entry; scope: CarriedCopies }[] = [{ doc: definition, scope: carriedCopies(definition) }];
  for (let i = 0; i < queue.length; i++) {
    const { doc, scope } = queue[i] as { doc: Entry; scope: CarriedCopies };
    const uses = isRecord(doc['uses']) ? doc['uses'] : {};
    const design = uses['design'];
    if (isRecord(design) && !isFormatId(design['id'])) {
      if (findDesign(scope, NOTHING, design['id'], design['version']) === undefined && findDesign(scope, registry, design['id'], design['version']) !== undefined) return true;
    }
    const definitions = isRecord(uses['definitions']) ? uses['definitions'] : {};
    for (const ref of Object.values(definitions)) {
      if (!isRecord(ref) || isFormatId(ref['id'])) continue;
      const found = findDefinition(scope, NOTHING, ref['id'], ref['version']);
      if (found === undefined) return true;
      const target = found.document as unknown as Entry;
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push({ doc: target, scope: found.scope });
    }
  }
  return false;
}

/** The text Save wrote before copies were carried: the held pictures put back in their entries when any is, otherwise the text as it stands. */
function asBefore(text: string, parsed: unknown, held: ReadonlyMap<string, Uint8Array>): string {
  if (held.size === 0 || parsed === undefined) return text;
  const joined = withPictures(parsed, held);
  return joined.joined > 0 ? `${JSON.stringify(joined.definition, null, 2)}\n` : text;
}

/**
 * The bytes of pictures that `documents` hold in the `data` of their assets
 * (their own, and those of the copies they carry), for the digests asked
 * for, each checked against its digest.
 */
function picturesIn(documents: readonly unknown[], digests: ReadonlySet<string>): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const look = (doc: unknown): void => {
    if (!isRecord(doc) || !isRecord(doc['assets'])) return;
    for (const entry of Object.values(doc['assets'])) {
      if (!isRecord(entry) || typeof entry['digest'] !== 'string' || typeof entry['data'] !== 'string') continue;
      const digest = entry['digest'];
      if (!digests.has(digest) || out.has(digest)) continue;
      try {
        const bytes = decodeBase64(entry['data']);
        if (bytes !== undefined && digestBytesSync(bytes) === digest) out.set(digest, bytes);
      } catch {
        // Data that is not base64 gives no picture.
      }
    }
  };
  for (const doc of documents) {
    look(doc);
    if (isRecord(doc) && Array.isArray(doc['included'])) for (const copy of doc['included']) look(copy);
  }
  return out;
}

/**
 * The file Save writes for the text in the editor.
 *
 * - When the text is a definition that `wantsCopies`, the file is what
 *   core's `withIncluded` writes for it, its own pictures and those of the
 *   copies it carries put back from `held`, looked up in `registry` (the one
 *   the document is checked against) at the setting every host accepts
 *   (`DEFAULT_MAX_INCLUDED`): two-space indentation, `assets` after the
 *   other members, `included` last and a final line feed. A copy's picture
 *   without `data` is given its bytes from `held`, and else from any of
 *   `documents` (the registry's documents as the playground holds them),
 *   writing once more as the host's Download does.
 * - When those copies cannot be written, the file is written as before and
 *   `notCarried` says why in a visitor's words.
 * - Any other text (not JSON, not a definition, a definition that includes
 *   nothing or whose own copies answer its references) is written as
 *   before, and so is every text while there is no registry yet.
 */
export function fileToSave(text: string, registry: Registry | undefined, held: ReadonlyMap<string, Uint8Array>, documents: readonly unknown[] = []): FileToSave {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const before = (): string => asBefore(text, parsed, held);
  if (!isRecord(parsed) || !Object.hasOwn(parsed, 'oad') || Object.hasOwn(parsed, 'oadCatalog') || Object.hasOwn(parsed, 'oadDesign') || registry === undefined || !wantsCopies(parsed, registry)) {
    return { text: before(), included: 0, carried: false };
  }
  // The definition as a file holds it, as Save wrote it before: pictures back in, `assets` after the other members, `included` last.
  const base = withPictures(parsed, held).definition;
  const options = { maxIncluded: DEFAULT_MAX_INCLUDED };
  let written: CarryResult<unknown>;
  try {
    written = withIncluded(base, registry, { ...options, pictures: held });
    if (written.ok && written.missingPictures.length > 0) {
      // Pictures of the copies that only another document the playground holds has: gathered by digest, then written again.
      const found = picturesIn(documents, new Set(written.missingPictures.map((m) => m.digest)));
      if (found.size > 0) written = withIncluded(base, registry, { ...options, pictures: new Map([...held, ...found]) });
    }
  } catch {
    written = { ok: false, problems: [] };
  }
  if (!written.ok) return { text: before(), included: 0, carried: false, notCarried: reasonWords(written.problems, base, registry) };
  if (written.carried.length === 0) return { text: before(), included: 0, carried: false };
  return { text: `${JSON.stringify(written.definition, null, 2)}\n`, included: written.carried.filter((c) => c.kind === 'definition').length, carried: true };
}

/** The value at a JSON Pointer of a document, or undefined. */
function at(doc: unknown, pointer: string): unknown {
  let here: unknown = doc;
  for (const token of pointer.split('/').slice(1)) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isRecord(here) || !Object.hasOwn(here, key)) return undefined;
    here = here[key];
  }
  return here;
}

/** The `id` and range of the reference a problem of `withIncluded` names, read where it is written: in the definition, a copy it carries, or a definition of the registry. */
function referenceOf(problem: CarryProblem, root: unknown, registry: Registry): { id: string; range: string } | undefined {
  const by = problem.reference;
  if (by === undefined || !isRecord(root)) return undefined;
  const same = (doc: unknown): boolean => isRecord(doc) && doc['id'] === by.id && doc['version'] === by.version && Object.hasOwn(doc, 'oad');
  const copies = Array.isArray(root['included']) ? (root['included'] as unknown[]) : [];
  let holder: unknown = same(root) ? root : copies.find(same);
  if (holder === undefined) {
    try {
      holder = registry.definition(by.id, by.version);
    } catch {
      holder = undefined;
    }
  }
  const ref = at(holder, by.pointer);
  if (!isRecord(ref) || typeof ref['id'] !== 'string' || typeof ref['version'] !== 'string') return undefined;
  return { id: ref['id'], range: ref['version'] };
}

/**
 * Why the copies could not be written, in a visitor's words: the first
 * problem `withIncluded` gave, said for what it is. Never a bare code.
 */
export function reasonWords(problems: readonly CarryProblem[], root: unknown, registry: Registry): string {
  const p = problems[0];
  const shown = (s: string): string => (s.length > 80 ? `${s.slice(0, 79)}…` : s);
  switch (p?.code) {
    case 'carry.notFound': {
      const ref = referenceOf(p, root, registry);
      return ref === undefined ? 'an app it includes is not one the playground has' : `the playground has no app ${shown(ref.id)} that fits ${shown(ref.range)}`;
    }
    case 'carry.digestMismatch': {
      const ref = referenceOf(p, root, registry);
      return ref === undefined ? 'an app it includes is not the one its digest pins' : `the app ${shown(ref.id)} the playground has is not the one its digest pins`;
    }
    case 'carry.beyondLimit':
      return p.limit === DEFAULT_MAX_INCLUDED && /definitions in all/.test(p.message)
        ? `it includes more than ${DEFAULT_MAX_INCLUDED} apps, the most every host accepts`
        : 'the apps it includes are larger than every host accepts';
    case 'carry.conflict': {
      const c = p.conflict;
      if (c === undefined) return 'two different apps it includes have one name and version';
      return `two different ${c.kind === 'design' ? 'design systems' : 'apps'} call themselves ${shown(c.id)} ${shown(c.version)}`;
    }
    case 'carry.unsettled':
      return 'the versions of the apps it includes do not settle on one';
    default:
      return 'the apps it includes could not be put in the file';
  }
}

/**
 * The words said after Save, in the voice of the host's line under
 * Download (`downloadWords`): `Saved` for a file without copies, `Saved. The
 * file holds the app and the app it includes.` for one with them, and for a
 * document whose copies could not be written, that it does not hold the
 * apps it includes and will not open alone, and why.
 */
export function savedWords(file: Pick<FileToSave, 'included' | 'carried' | 'notCarried'>): string {
  if (file.notCarried !== undefined) return `Saved. ${notAloneWords('The file', file.notCarried)}`;
  return file.carried ? `Saved. The file holds ${fileHolds(file.included)}.` : 'Saved';
}
