/**
 * The copies a draft's file carries in its top-level `included`: the
 * definitions and design systems it brought along so that it opens alone.
 *
 * A draft that carries copies is a file like any other: a reference of the
 * draft that a copy answers is answered by the copy, and never by another
 * draft (see drafts-parts.ts). The copies are cargo, not text to edit: the
 * tools pass the definition around without the `data` of their pictures, as
 * they do with the app's own pictures, never print a copy whole to a model,
 * and never let a change address `included`. A copy is never a draft, and
 * never answers another draft's reference.
 *
 * The digest of a definition leaves `included` out, so it does not tell
 * two files with other copies apart. `includedKey` does, for every place
 * where the tools mean "the same app as before".
 */
import { createHash } from 'node:crypto';
import { carriedCopies, copyKind, includedBeyondFloor, includedSize, joinAssets, splitAssets, withoutAssetData, withoutIncluded } from '@openappdefinition/core';
import type { CarriedCopy } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';
import type { CarriedPart, Parts, Shadowed } from './drafts-parts.ts';

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Whether a definition has an `included` member of its own. */
export function hasIncluded(definition: unknown): boolean {
  return isObj(definition) && Object.hasOwn(definition, 'included');
}

/** A picture of a carried copy that breaks the rules of an asset. */
export interface CarriedPictureProblem {
  id: string;
  version: string;
  name: string;
  code: string;
  message: string;
}

/**
 * The definition with the `data` of the pictures of its carried copies
 * taken apart, as `splitAssets` takes the app's own apart: each carried
 * definition without `data`, the bytes by digest, and the first picture
 * that breaks the rules of an asset. Every member keeps its place. The
 * input is untouched; a definition without an `included` array is given
 * back as it is.
 */
export function splitCarried<T>(definition: T): { definition: T; bytes: Map<string, Uint8Array>; problem?: CarriedPictureProblem } {
  const bytes = new Map<string, Uint8Array>();
  if (!isObj(definition) || !Array.isArray(definition['included'])) return { definition, bytes };
  let problem: CarriedPictureProblem | undefined;
  const entries = (definition['included'] as unknown[]).map((entry) => {
    if (copyKind(entry) !== 'definition') return entry;
    const split = splitAssets(entry);
    for (const [d, b] of split.bytes) bytes.set(d, b);
    const bad = split.problems[0];
    if (bad !== undefined && problem === undefined) {
      const e = entry as Record<string, unknown>;
      problem = { id: String(e['id']), version: String(e['version']), name: bad.name, code: bad.code, message: bad.message };
    }
    return split.definition;
  });
  return { definition: { ...definition, included: entries } as T, bytes, ...(problem === undefined ? {} : { problem }) };
}

/**
 * The definition with the pictures of its carried copies put back, each
 * from the first of `sources` that holds bytes of its digest. `missing`
 * counts the entries left without them.
 */
export async function joinCarried<T>(definition: T, sources: readonly ((digest: string) => Uint8Array | undefined | Promise<Uint8Array | undefined>)[]): Promise<{ definition: T; missing: number }> {
  if (!isObj(definition) || !Array.isArray(definition['included'])) return { definition, missing: 0 };
  let missing = 0;
  const source = {
    get: async (digest: string) => {
      for (const s of sources) {
        const b = await s(digest);
        if (b !== undefined) return { type: '', bytes: b };
      }
      return undefined;
    },
  };
  const entries: unknown[] = [];
  for (const entry of definition['included'] as unknown[]) {
    if (copyKind(entry) !== 'definition') {
      entries.push(entry);
      continue;
    }
    const joined = await joinAssets(entry, source);
    missing += joined.missing.length;
    entries.push(joined.definition);
  }
  return { definition: { ...definition, included: entries } as T, missing };
}

/**
 * `definition` without its own `included`, with the `included` of `from`
 * as its last member when `from` has one: how a rewrite of a draft puts the
 * copies back unchanged. Every other member keeps its place.
 */
export function withIncludedOf<T extends Record<string, unknown>>(definition: T, from: unknown): T {
  const out = withoutIncluded(definition);
  if (!hasIncluded(from)) return out;
  return { ...out, included: (from as Record<string, unknown>)['included'] } as T;
}

/** The digests of the pictures the carried copies of a definition name. */
export function carriedPictureDigests(definition: unknown): string[] {
  const out = new Set<string>();
  for (const copy of carriedCopies(definition).copies) {
    const assets = (copy.document as unknown as Record<string, unknown>)['assets'];
    if (!isObj(assets)) continue;
    for (const entry of Object.values(assets)) if (isObj(entry) && typeof entry['digest'] === 'string') out.add(entry['digest']);
  }
  return [...out];
}

/**
 * A key of what a definition carries: empty when it has no `included`
 * member, otherwise a hash of the member as it stands, each copy without the
 * `data` of its pictures (an asset's entry names their digest), so that the
 * file and the definition the tools pass around have one key. Two files of
 * one definition with other copies have other keys, which their digest does
 * not say.
 */
export function includedKey(definition: unknown): string {
  if (!hasIncluded(definition)) return '';
  const member = (definition as Record<string, unknown>)['included'];
  let text: string;
  try {
    text = JSON.stringify(Array.isArray(member) ? member.map((e) => (copyKind(e) === 'definition' ? withoutAssetData(e) : e)) : member) ?? 'undefined';
  } catch {
    text = 'not-json';
  }
  return createHash('sha256').update(text, 'utf8').digest('base64url');
}

/** The name a document gives itself under `meta`, made safe to quote, or undefined. */
function nameOf(document: unknown): string | undefined {
  const meta = isObj(document) ? document['meta'] : undefined;
  const name = isObj(meta) ? meta['name'] : undefined;
  if (typeof name !== 'string' || name.trim() === '') return undefined;
  return terminalText(name, 60);
}

/** One carried copy in words: its name when it gives one, then its id and version, as the file claims them. */
export function copyWords(copy: Pick<CarriedCopy, 'id' | 'version' | 'document'>): string {
  const label = `${terminalText(copy.id, 120)} ${terminalText(copy.version, 40)}`;
  const name = nameOf(copy.document);
  return name === undefined ? label : `${name} (${label})`;
}

/** A list in words: `a`, `a and b`, `a, b and c`. */
export function andWords(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Copies named in one line, at most. */
const MAX_NAMED = 8;

function listed(copies: readonly CarriedCopy[]): string {
  const named = copies.slice(0, MAX_NAMED).map(copyWords);
  if (copies.length > MAX_NAMED) named.push(`${copies.length - MAX_NAMED} more`);
  return andWords(named);
}

/** How many carried copies of each kind a definition holds, as they can be looked up. */
export function carriedCounts(definition: unknown): { definitions: CarriedCopy[]; designs: CarriedCopy[] } {
  const copies = carriedCopies(definition).copies;
  return { definitions: copies.filter((c) => c.kind === 'definition'), designs: copies.filter((c) => c.kind === 'design') };
}

/**
 * The line that says what a draft's file carries, for a model: each copy's
 * name, id and version, that they came with the file and are used as they
 * came, and the step that takes the draft apart. Undefined when it carries
 * nothing.
 */
export function carriedLine(definition: unknown, draft: string): string | undefined {
  const { definitions, designs } = carriedCounts(definition);
  if (definitions.length === 0 && designs.length === 0) return undefined;
  const parts: string[] = [];
  if (definitions.length > 0) parts.push(`${definitions.length === 1 ? '1 app it includes' : `${definitions.length} apps it includes`} (${listed(definitions)})`);
  if (designs.length > 0) parts.push(`${designs.length === 1 ? '1 design system' : `${designs.length} design systems`} (${listed(designs)})`);
  return `The file of "${draft}" carries ${andWords(parts)}. They came with the file, whatever their ids claim, and are used as they came. To change one of them, take the draft apart first with unpack_app.`;
}

/** How large the copies a definition carries are, as core counts them. */
export { includedSize };

/**
 * The line after a change of a draft whose file carries copies, when the
 * change left a copy that nothing reaches now (it reached it before), or a
 * reference of the app that a copy answered before and no copy answers
 * now; undefined when neither. It names the step that writes the list
 * again, and repairs nothing.
 */
export function carriedChangeLine(before: Record<string, unknown>, beforeParts: Parts | undefined, after: Record<string, unknown>, afterParts: Parts): string | undefined {
  if (beforeParts === undefined) return undefined;
  const own = (parts: Parts): CarriedPart[] => parts.carried.filter((c) => c.holder === undefined);
  const reachedAfter = new Set(own(afterParts).map((c) => `${c.id}\u0000${c.version}`));
  const lost = own(beforeParts).filter((c) => !reachedAfter.has(`${c.id}\u0000${c.version}`));
  const copiesBefore = new Set<object>(own(beforeParts).map((c) => c.definition));
  const copiesAfter = new Set<object>(own(afterParts).map((c) => c.definition));
  const was = beforeParts.resolved.get(before);
  const now = afterParts.resolved.get(after);
  const unanswered: string[] = [];
  for (const [alias, to] of was ?? []) {
    if (!copiesBefore.has(to)) continue;
    const next = now?.get(alias);
    if (next === undefined || !copiesAfter.has(next)) unanswered.push(`uses.definitions.${terminalText(alias, 64)}`);
  }
  if (lost.length === 0 && unanswered.length === 0) return undefined;
  const said: string[] = [];
  if (lost.length > 0) said.push(`nothing reaches the copy of ${andWords(lost.slice(0, MAX_NAMED).map((c) => copyWords({ id: c.id, version: c.version, document: c.definition as never })))} now`);
  if (unanswered.length > 0) said.push(`${andWords(unanswered.slice(0, MAX_NAMED))} ${unanswered.length === 1 ? 'is' : 'are'} no longer answered by a copy the file carries`);
  return `After this change ${andWords(said)}. The copies stay in the file as they came; Download writes the list again from what the app reaches.`;
}

/** The words that end a refusal for the setting `maxIncluded`: the number in force and how to raise it. */
function settingWords(maxIncluded: number): string {
  return `the setting maxIncluded is ${maxIncluded}, and oad author --max-included raises it`;
}

/**
 * Why the copies a file carries are more than a draft takes, or undefined:
 * more definitions than `maxIncluded`, more design systems than one more,
 * more bytes together than `maxBytes` (the bytes of one definition), or
 * pictures beyond the sizes every host accepts for the copies together.
 * Measured on the file as it came, with the `data` of the pictures.
 */
export function carriedBoundsProblem(definition: unknown, maxBytes: number, maxIncluded: number, outcome: string): string | undefined {
  if (!hasIncluded(definition)) return undefined;
  const size = includedSize(definition);
  if (size.definitions > maxIncluded) return `The file carries ${size.definitions} apps in included, more than the ${maxIncluded} an app may include here (${settingWords(maxIncluded)}), so ${outcome}.`;
  if (size.designs > maxIncluded + 1) return `The file carries ${size.designs} design systems in included, more than the ${maxIncluded + 1} an app may carry here (${settingWords(maxIncluded)}), so ${outcome}.`;
  if (size.bytes > maxBytes) return `The copies the file carries come to ${size.bytes} bytes of JSON without their pictures, more than the ${maxBytes} bytes of one definition they may take together, so ${outcome}.`;
  const pictures = includedBeyondFloor(definition).find((e) => e.code.startsWith('included.asset'));
  if (pictures !== undefined) return `The pictures of the copies the file carries are beyond what every host accepts (${pictures.message}), so ${outcome}.`;
  return undefined;
}

/**
 * The sentence for copies a draft's file carries that stand in front of
 * other drafts of the folder with their id: the copy is the one in use, and
 * how to use the draft instead. Undefined when there are none.
 */
export function shadowLine(shadowed: readonly Shadowed[], draft: string): string | undefined {
  if (shadowed.length === 0) return undefined;
  const pairs = shadowed.slice(0, MAX_NAMED).map((s) => `the copy of ${copyWords({ id: s.copy.id, version: s.copy.version, document: s.copy.definition as never })} is used, not the draft "${s.draft}" (${terminalText(s.version, 40)})`);
  if (shadowed.length > MAX_NAMED) pairs.push(`${shadowed.length - MAX_NAMED} more`);
  const same = shadowed.some((s) => s.version === s.copy.version);
  return `In "${draft}" ${andWords(pairs)}: a copy the file carries answers before any draft. To use the draft instead, take "${draft}" apart with unpack_app${same ? ', with keepExisting so that the drafts of the same version are kept' : ''}.`;
}

/** The definition without the `data` of any picture: the app's own and those of the copies it carries. The input is untouched. */
export function withoutPictureData<T>(definition: T): T {
  const own = withoutAssetData(definition);
  if (!isObj(own) || !Array.isArray(own['included'])) return own;
  return { ...own, included: (own['included'] as unknown[]).map((e) => (copyKind(e) === 'definition' ? withoutAssetData(e) : e)) } as T;
}
