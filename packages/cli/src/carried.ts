/**
 * The copies a file carries in its top-level `included`, as the commands see
 * them: the setting `--max-included`, how a file's copies are named in
 * output, whether they still match the references of the file after a
 * rewrite, and the file names `oad unpack` gives them.
 *
 * A carried copy is cargo. No command prints one whole, apart from `oad pack`,
 * whose job is to write the file that holds them.
 */
import { MAX_INCLUDED_CEILING, carriedCopies, copyKind } from '@openappdefinition/core';
import type { CarriedCopy } from '@openappdefinition/core';
import { UsageError, one } from './args.ts';
import type { Parsed } from './args.ts';
import { inline } from './text.ts';

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(value: unknown, key: string): unknown {
  return isObj(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

/**
 * The start of every `id` of a document of the format itself (the core
 * catalog, the default design system). Every host provides those, so a
 * reference to one is never answered by a carried copy and no file carries one.
 */
export const FORMAT_ID_PREFIX = 'org.openappdefinition.';

/** True when `id` names a document of the format itself. */
export function isFormatId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(FORMAT_ID_PREFIX);
}

/**
 * `--max-included <n>`: the most definitions one app may include in all,
 * counting the parts of its parts once each, carried or found. Undefined
 * when the flag is not given, so the setting's default applies.
 */
export function maxIncludedOf(parsed: Parsed): number | undefined {
  const value = one(parsed, 'max-included');
  if (value === undefined) return undefined;
  if (!/^[0-9]{1,4}$/.test(value) || Number(value) > MAX_INCLUDED_CEILING) throw new UsageError(`--max-included must be a whole number from 0 to ${MAX_INCLUDED_CEILING}`);
  return Number(value);
}

/** One carried copy, as output names it. */
export interface CopyName {
  kind: 'definition' | 'design';
  id: string;
  version: string;
  /** Its place in the file, such as `/included/0`. */
  pointer: string;
}

/** The readable copies a document carries, in the order of `included`; empty when it carries none. */
export function copiesOf(doc: unknown): CopyName[] {
  return carriedCopies(doc).copies.map((c) => ({ kind: c.kind, id: c.id, version: c.version, pointer: `/included/${c.index}` }));
}

/** True when the document has an `included` member that holds anything. */
export function carriesCopies(doc: unknown): boolean {
  const included = own(doc, 'included');
  return Array.isArray(included) ? included.length > 0 : included !== undefined;
}

/** A copy in words: `com.example.part 1.0.0`, with `designWord` in front for a design system (`design ` gives `design com.example.look 2.0.0`). */
export function copyWords(copy: { kind?: string; id: string; version: string }, designWord = ''): string {
  return `${copy.kind === 'design' ? designWord : ''}${inline(copy.id, 200)} ${inline(copy.version, 80)}`;
}

/**
 * The line `oad validate` prints for a file that carries copies, naming each
 * with its place in the file, so a finding inside a copy can be found.
 */
export function carriedLine(label: string, doc: unknown): string | undefined {
  const copies = copiesOf(doc);
  if (copies.length === 0) return undefined;
  const list = copies.map((c) => `${copyWords(c, 'design ')} at ${c.pointer}`).join(', ');
  return `${label}: carried in the file: ${list}`;
}

/** A reference that no carried copy answers. */
export interface Unanswered {
  kind: 'definition' | 'design';
  id: string;
  range: string;
  pointer: string;
  /** The carried copy that holds the reference; absent for the file's own definition. */
  in?: { id: string; version: string };
}

/** Where the carried copies of a file no longer match its references. */
export interface StaleCopies {
  /** Copies that no reference of the file, or of a copy it reaches, resolves to. */
  unreached: CopyName[];
  /** References of the file, or of a copy it reaches, that no carried copy answers. */
  unanswered: Unanswered[];
}

/**
 * Whether the copies a file carries still match its references, looked up
 * among the copies alone as a host looks them up first: undefined when the
 * file carries none or every copy is reached and every reference answered.
 * A reference to a document of the format itself is answered by every host
 * and never by a copy, so it is passed over.
 */
export function staleCopies(doc: unknown): StaleCopies | undefined {
  if (!carriesCopies(doc)) return undefined;
  const scope = carriedCopies(doc);
  const reached = new Set<number>();
  const unanswered: Unanswered[] = [];
  const queue: { doc: unknown; copy?: CarriedCopy }[] = [{ doc }];
  const seen = new Set<unknown>([doc]);
  for (let i = 0; i < queue.length; i++) {
    const { doc: at, copy } = queue[i]!;
    const where = copy === undefined ? {} : { in: { id: copy.id, version: copy.version } };
    const uses = own(at, 'uses');
    const design = own(uses, 'design');
    const designId = own(design, 'id');
    const designRange = own(design, 'version');
    if (typeof designId === 'string' && typeof designRange === 'string' && !isFormatId(designId)) {
      const found = scope.design(designId, designRange);
      if (found !== undefined) reached.add(found.index);
      else unanswered.push({ kind: 'design', id: designId, range: designRange, pointer: '/uses/design', ...where });
    }
    const definitions = own(uses, 'definitions');
    if (!isObj(definitions)) continue;
    for (const [alias, ref] of Object.entries(definitions)) {
      const id = own(ref, 'id');
      const range = own(ref, 'version');
      if (typeof id !== 'string' || typeof range !== 'string' || isFormatId(id)) continue;
      const found = scope.definition(id, range);
      if (found === undefined) {
        unanswered.push({ kind: 'definition', id, range, pointer: `/uses/definitions/${alias.replace(/~/g, '~0').replace(/\//g, '~1')}`, ...where });
        continue;
      }
      reached.add(found.index);
      if (!seen.has(found.document)) {
        seen.add(found.document);
        queue.push({ doc: found.document, copy: found });
      }
    }
  }
  const unreached = scope.copies.filter((c) => !reached.has(c.index)).map((c) => ({ kind: c.kind, id: c.id, version: c.version, pointer: `/included/${c.index}` }));
  return unreached.length === 0 && unanswered.length === 0 ? undefined : { unreached, unanswered };
}

/**
 * The one line a rewriting command prints when the copies of the file it
 * wrote no longer match its references, naming the step that writes them
 * again. The list itself is not repaired.
 */
export function staleLine(file: string, stale: StaleCopies): string {
  const parts: string[] = [];
  const shownList = <T>(items: T[], say: (item: T) => string): string => {
    const words = items.slice(0, 4).map(say);
    if (items.length > 4) words.push(`${items.length - 4} more`);
    return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]!}`;
  };
  if (stale.unreached.length > 0) {
    parts.push(`no reference reaches the carried ${stale.unreached.length === 1 ? 'copy' : 'copies'} ${shownList(stale.unreached, (c) => copyWords(c, 'design '))}`);
  }
  if (stale.unanswered.length > 0) {
    parts.push(`no carried copy answers ${stale.unanswered.length === 1 ? 'the reference' : 'the references'} ${shownList(stale.unanswered, (u) => `${u.kind === 'design' ? 'design ' : ''}${inline(u.id, 200)} ${inline(u.range, 80)} at ${inline(u.pointer, 200)}${u.in === undefined ? '' : ` of the copy ${inline(u.in.id, 200)} ${inline(u.in.version, 80)}`}`)}`);
  }
  return `note: the copies ${file} carries do not match its references now: ${parts.join(', and ')}; oad pack ${file} --in-place writes them again from what the references reach`;
}

/** The note printed with a definition whose carried copies are left out of standard output. */
export function copiesLeftOutNote(n: number): string | undefined {
  if (n === 0) return undefined;
  return `note: the printed definition leaves out the ${n === 1 ? 'copy' : `${n} copies`} the file carries in "included", which output never shows; write the result with --out or --in-place to keep ${n === 1 ? 'it' : 'them'}`;
}

/** Names of the system that a file may not take on some systems, whatever its ending. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** The longest stem `copyFileStem` gives, before the ending. */
export const MAX_COPY_STEM = 100;

/**
 * The stem of the file `oad unpack` writes a carried copy to: `<id>-<version>`
 * with every character other than an ASCII letter, a digit, `.`, `-` or `_`
 * written as `_` (so no `/`, `\`, control character or space), every run of
 * two or more dots written as as many `_`, a `_` put in front of a stem that
 * would begin with `.` or `-` (a hidden file or an option) or whose first
 * piece before a dot is a name of the system (con, nul, com1 and the like),
 * and a stem longer than 100 characters cut to 87 and ended with `-` and the
 * first 12 characters of the copy's digest. The `id` is a claim of the file,
 * so nothing in it chooses where the file goes.
 */
export function copyFileStem(id: string, version: string, digest: string): string {
  let stem = `${id}-${version}`.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.{2,}/g, (dots) => '_'.repeat(dots.length));
  if (/^[.-]/.test(stem) || RESERVED_NAMES.test(stem.split('.')[0] ?? '')) stem = `_${stem}`;
  if (stem.length > MAX_COPY_STEM) {
    const tail = digest.replace(/^sha256-/, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 12);
    stem = `${stem.slice(0, MAX_COPY_STEM - 13)}-${tail}`;
  }
  return stem;
}

/** The ending of the file a carried copy is written to: `.oad.json` for a definition, `.oaddesign.json` for a design system. */
export function copyFileEnding(entry: unknown): string {
  return copyKind(entry) === 'design' ? '.oaddesign.json' : '.oad.json';
}
