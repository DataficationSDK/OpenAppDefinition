/**
 * What the playground's Save writes, and the words said after it. A document
 * that includes other apps by reference is saved as the one file that opens
 * alone: with copies of what its references reach in `included`, written by
 * core's `withIncluded` from the registry the playground checks the document
 * against, as the host's Download and `oad pack` write it. Every other text
 * is saved as the editor holds it, character for character, with the data
 * of each picture kept beside the editor written back into its entry as the
 * entry's last member; a text with no picture kept is saved as it stands.
 * The text in the editor is never changed by a save.
 *
 * This module arrives with the engine (`engine.ts`), which offers it to the
 * rest of the playground, so that the core package comes with the engine.
 */
import { DEFAULT_MAX_INCLUDED, MemoryRegistry, carriedCopies, copyKind, decodeBase64, digestBytesSync, findDefinition, findDesign, isFormatId, withIncluded } from '@openappdefinition/core';
import type { CarriedCopies, CarryProblem, CarryResult, Registry } from '@openappdefinition/core';
import { carryReason, catalogWords, catalogsUsed, downloadNameOf, fileHolds, notAloneWords } from '../src/index.ts';
import { lineStarts, memberAfterLast, readJson } from './json.ts';
import type { AddedMember } from './json.ts';
import { withPictures } from './picture-bytes.ts';

type Entry = Record<string, unknown>;

function isRecord(value: unknown): value is Entry {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The file Save writes. */
export interface FileToSave {
  /** The text of the file. */
  text: string;
  /** How many apps the file carries besides the app; 0 for a file that carries none. */
  included: number;
  /** How many design systems the file carries; absent for none. */
  designs?: number;
  /** The catalogs the app and its copies use, other than the format's own (`catalogsUsed`), for a file that carries copies; absent for none. */
  catalogs?: string[];
  /** Whether the file carries copies in `included` (an app, or only a design system): written by Save, or with the text already. */
  carried: boolean;
  /** When the document includes apps whose copies could not be written: why, in a visitor's words. The file is then saved as before, without them. */
  notCarried?: string;
}

/**
 * What a file that carries copies holds, read from the file: how many apps
 * and design systems it carries, and the catalogs it needs at hand. A file
 * that carries none gives `carried: false`.
 */
function holding(text: string, file: unknown): FileToSave {
  const copies = isRecord(file) && Array.isArray(file['included']) ? (file['included'] as unknown[]) : [];
  const apps = copies.filter((c) => copyKind(c) === 'definition').length;
  const designs = copies.filter((c) => copyKind(c) === 'design').length;
  if (apps + designs === 0) return { text, included: 0, carried: false };
  const catalogs = catalogsUsed(file);
  return { text, included: apps, ...(designs > 0 ? { designs } : {}), ...(catalogs.length > 0 ? { catalogs } : {}), carried: true };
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

/**
 * The text of a file that carries no copies Save writes: the text as it
 * stands, with each held picture's `data` written into its entry
 * (`picturesWritten`). Where that cannot be done, the definition with its
 * pictures joined (`withPictures`) is written anew, two spaces to a level.
 */
function asBefore(text: string, parsed: unknown, held: ReadonlyMap<string, Uint8Array>): string {
  if (held.size === 0 || parsed === undefined) return text;
  const joined = withPictures(parsed, held);
  if (joined.joined === 0) return text;
  return picturesWritten(text, parsed, joined.definition) ?? `${JSON.stringify(joined.definition, null, 2)}\n`;
}

/** The JSON Pointer of the `assets` entry `name` of the definition at `at`. */
function entryPointer(at: string, name: string): string {
  return `${at}/assets/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

/** The `data` that `after` gives an entry of `before`'s `assets` that had none, by the pointer of the entry (the definition is at `at`). */
function dataGiven(before: unknown, after: unknown, at: string, out: [string, string][]): void {
  if (!isRecord(before) || !isRecord(after) || !isRecord(before['assets']) || !isRecord(after['assets'])) return;
  const was = before['assets'];
  const now = after['assets'];
  for (const name of Object.keys(was)) {
    const entry = was[name];
    const next = now[name];
    if (!isRecord(entry) || Object.hasOwn(entry, 'data') || !isRecord(next) || typeof next['data'] !== 'string') continue;
    out.push([entryPointer(at, name), next['data']]);
  }
}

/**
 * The text with the `data` that `joined` (the definition `withPictures`
 * gave for `parsed`, which is `text` read as JSON) puts in an entry written
 * into that entry in the text, as its last member, the way the entry is
 * written (`memberAfterLast`): every other character stays as it is, the
 * order of the members, the indentation, the line endings and the final
 * line feed or its absence included. The entries of the copies the text
 * carries in `included` are written in place the same way. Undefined when a
 * member cannot be placed: the text names a member twice in one object, an
 * entry is not an object in the text, or the text read with the members
 * added is not `joined`.
 */
export function picturesWritten(text: string, parsed: unknown, joined: unknown): string | undefined {
  const given: [string, string][] = [];
  dataGiven(parsed, joined, '', given);
  if (isRecord(parsed) && isRecord(joined) && Array.isArray(parsed['included']) && Array.isArray(joined['included'])) {
    const was = parsed['included'] as unknown[];
    const now = joined['included'] as unknown[];
    was.forEach((copy, i) => {
      if (copy !== now[i]) dataGiven(copy, now[i], `/included/${i}`, given);
    });
  }
  if (given.length === 0) return undefined;
  const reading = readJson(text, true, true);
  if (reading.error !== undefined || reading.twice !== undefined) return undefined;
  const starts = lineStarts(text);
  const added: AddedMember[] = [];
  for (const [pointer, data] of given) {
    const member = memberAfterLast(text, reading, starts, pointer, 'data', JSON.stringify(data));
    if (member === undefined) return undefined;
    added.push(member);
  }
  added.sort((a, b) => a.at - b.at);
  const parts: string[] = [];
  let from = 0;
  for (const a of added) {
    parts.push(text.slice(from, a.at), a.insert);
    from = a.at;
  }
  parts.push(text.slice(from));
  const out = parts.join('');
  let read: unknown;
  try {
    read = JSON.parse(out);
  } catch {
    return undefined;
  }
  return sameJson(read, joined) ? out : undefined;
}

/** Whether two values read from JSON are the same value, the order of an object's members aside. Read with a stack of its own, so deep nesting cannot exhaust the call stack. */
function sameJson(a: unknown, b: unknown): boolean {
  const pairs: [unknown, unknown][] = [[a, b]];
  while (pairs.length > 0) {
    const [x, y] = pairs.pop() as [unknown, unknown];
    if (x === y) continue;
    if (typeof x !== 'object' || typeof y !== 'object' || x === null || y === null) return false;
    if (Array.isArray(x) !== Array.isArray(y)) return false;
    if (Array.isArray(x)) {
      const ys = y as unknown[];
      if (x.length !== ys.length) return false;
      x.forEach((v, i) => pairs.push([v, ys[i]]));
      continue;
    }
    const xo = x as Entry;
    const yo = y as Entry;
    const keys = Object.keys(xo);
    if (keys.length !== Object.keys(yo).length) return false;
    for (const k of keys) {
      if (!Object.hasOwn(yo, k)) return false;
      pairs.push([xo[k], yo[k]]);
    }
  }
  return true;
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
 *   before, and so is every text while there is no registry yet: the text
 *   as it stands, each held picture's `data` written into its entry in
 *   place (`picturesWritten`), and the definition written anew only where a
 *   member cannot be placed in the text.
 *
 * For a definition whose file carries copies, whether Save wrote them or
 * they came with the text, `carried` is true and the counts and catalogs
 * say what the file holds.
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
    return isRecord(parsed) && Object.hasOwn(parsed, 'oad') && !Object.hasOwn(parsed, 'oadCatalog') && !Object.hasOwn(parsed, 'oadDesign') ? holding(before(), parsed) : { text: before(), included: 0, carried: false };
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
  if (written.carried.length === 0) return holding(before(), parsed);
  return holding(`${JSON.stringify(written.definition, null, 2)}\n`, written.definition);
}

/**
 * The name Save gives a document of the visitor's own (one that is not a
 * listed sample): the name a host's Download gives the same app,
 * `<id>.oad.json`, when the text is a definition whose `id` is such a name
 * as it stands (`downloadNameOf`); otherwise `app.oad.json`.
 */
export function ownFileName(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'app.oad.json';
  }
  if (!isRecord(parsed) || !Object.hasOwn(parsed, 'oad') || Object.hasOwn(parsed, 'oadCatalog') || Object.hasOwn(parsed, 'oadDesign')) return 'app.oad.json';
  return downloadNameOf(parsed['id']) ?? 'app.oad.json';
}

/** The place a reference is looked up in, as the playground's words name it: a limit is the one every host accepts. */
const PLAYGROUND = { holder: 'the playground' } as const;

/**
 * Why the copies could not be written, in a visitor's words: the first
 * problem `withIncluded` gave, said for what it is (`carryReason`, with the
 * playground as the place that has the apps). Never a bare code.
 */
export function reasonWords(problems: readonly CarryProblem[], root: unknown, registry: Registry): string {
  return carryReason(problems, root, registry, PLAYGROUND);
}

/**
 * The words said after Save, in the voice of the host's line under
 * Download (`downloadWords`): `Saved` for a file without copies; for a file
 * that carries copies, whether Save wrote them or they came with the text,
 * what it holds (`Saved. The file holds the app, the app it includes and 1
 * design system.`) and the catalogs it needs at hand (`catalogWords`); and
 * for a document whose copies could not be written, that it does not hold
 * the apps it includes and will not open alone, and why. That last is a
 * warning (`savedWarns`).
 */
export function savedWords(file: Pick<FileToSave, 'included' | 'designs' | 'catalogs' | 'carried' | 'notCarried'>): string {
  if (file.notCarried !== undefined) return `Saved. ${notAloneWords('The file', file.notCarried)}`;
  if (!file.carried) return 'Saved';
  const catalogs = catalogWords(file.catalogs);
  return `Saved. The file holds ${fileHolds(file.included, file.designs)}.${catalogs === '' ? '' : ` ${catalogs}`}`;
}

/** Whether the words after Save are a warning rather than a success: the file will not open alone. */
export function savedWarns(file: Pick<FileToSave, 'notCarried'>): boolean {
  return file.notCarried !== undefined;
}
