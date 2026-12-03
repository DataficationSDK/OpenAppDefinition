/**
 * Taking a draft apart: the step for someone who wants to go on building
 * with separate drafts. The draft is kept without the copies its file
 * carries, and each carried definition becomes a draft of its own, as
 * `oad unpack` does for a file.
 *
 * Everything is worked out before anything is written (`planUnpack`), so
 * that a refusal changes nothing. It never writes over other content: a
 * draft that already has a copy's id and version is reused only when it is
 * the same content, and one with other content refuses the step unless the
 * caller keeps the folder's (`keepExisting`). Before it adds a draft it says
 * which other drafts would then resolve to it, and goes on only when told to
 * (`confirm`). A draft's name is made from the copy's id by the rules of a
 * draft name, so it never names a place outside the drafts folder.
 *
 * "The same content" is more than an equal digest, since a digest covers
 * neither the `data` of pictures nor `included`: the draft must also carry
 * no copies of its own, which it would answer its references from, and hold
 * the bytes of every picture the copy holds. A picture is the one thing the
 * copy may give a draft: a picture the draft names and does not hold, whose
 * bytes the file holds and match the digest the draft's own entry names, is
 * kept by the tools as every picture that comes in is, and the draft then
 * holds it. That changes no definition and loses nothing, so the draft is
 * reused, and the answer says so.
 *
 * The drafts folder has no place of its own for design systems, so a
 * carried design system stays carried: in the app's file when the app names
 * it, and in the file of each new draft that names it.
 */
import { carriedCopies, digest, digestBytesSync, maxSatisfying, satisfies, withoutIncluded } from '@openappdefinition/core';
import type { CarriedCopy } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';
import { assetEntries, assetWords, entryDigest } from './drafts-assets.ts';
import { andWords, copyWords, includedSize } from './drafts-carried.ts';
import type { IncludedDraft } from './drafts-parts.ts';

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Whether a definition carries copies of its own: an `included` that holds anything. */
function carriesOwnCopies(definition: Record<string, unknown>): boolean {
  const included = definition['included'];
  return Array.isArray(included) ? included.length > 0 : included !== undefined;
}

/** `the picture of the asset "a"`, `the pictures of the assets "a" and "b"`. */
export function picturesWords(names: readonly string[]): string {
  const s = names.length === 1 ? '' : 's';
  return `the picture${s} of the asset${s} ${andWords(names.map(assetWords))}`;
}

/** How a draft with a copy's id, version and digest differs from the copy: what keeps it from being the same content. */
export interface SameDigest {
  /** The assets whose picture the copy holds and the draft does not, and that the tools cannot give it. */
  without: string[];
  /** The draft's file carries copies of its own, which it answers its references from. */
  ownCopies: boolean;
}

/** What the step knows of pictures: the bytes the file of the draft taken apart holds, and whether a draft holds a picture. */
export interface PicturesHeld {
  /** The bytes of the pictures of the file, by digest: the app's own and those of its copies. */
  bytes: ReadonlyMap<string, Uint8Array>;
  /** Whether the draft `draft` holds the bytes of the picture with `digest`: in its own file, or kept by the tools. */
  holds(draft: string, digest: string): Promise<boolean>;
}

/** What the caller allows the step. */
export interface UnpackChoices {
  /** Keep a draft of the folder that has a copy's id and version with other content, and drop the copy. */
  keepExisting?: boolean;
  /** Go on although other drafts would then resolve to a copy added as a draft. */
  confirm?: boolean;
}

/** A copy that becomes a draft. */
export interface Made {
  name: string;
  copy: CarriedCopy;
  /** Its definition as the new draft holds it: with the design systems it names that came with the file, carried. */
  definition: Record<string, unknown>;
}

/** The step worked out: what becomes a draft, what is reused or dropped, and the app as it is kept. */
export interface UnpackPlan {
  made: Made[];
  /** Drafts that are the same content as a copy; `added` names the assets whose picture the draft holds from the copy now. */
  reused: { copy: CarriedCopy; draft: string; added: string[] }[];
  /** Copies dropped for a draft with other content (`keepExisting`); `same` says how a draft with the copy's digest differs. */
  dropped: { copy: CarriedCopy; draft: string; same?: SameDigest }[];
  /** The design systems that stay carried, and in whose files. */
  designs: { copy: CarriedCopy; in: string[] }[];
  /** The app's definition as it is kept: without `included`, or with the design systems it names. */
  app: Record<string, unknown>;
  /** For each reference of the app a copy answered: what answers it now, when that is not the same document. */
  now: string[];
}

export type PlanResult = { ok: true; plan: UnpackPlan } | { ok: false; code: 'no-change' | 'too-large' | 'unreadable' | 'exists' | 'unconfirmed' | 'full'; message: string };

/** The setting's words in a refusal. */
function settingWords(maxIncluded: number): string {
  return `the setting maxIncluded is ${maxIncluded}, and oad author --max-included raises it`;
}

/** The draft name made from an id: its last part, in the letters, digits and hyphens of a draft name, never empty, at most `max` characters. */
export function draftNameOf(id: string, max: number): string {
  const last = id.split('.').filter((p) => p !== '').pop() ?? '';
  const words = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .slice(0, max)
      .replace(/-+$/, '');
  return words(last) || words(id) || 'app';
}

/** A name not in `taken`: `base`, or `base-2`, `base-3` and so on, within `max` characters. */
function freeName(base: string, taken: ReadonlySet<string>, max: number): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const tail = `-${n}`;
    const name = `${base.slice(0, max - tail.length).replace(/-+$/, '')}${tail}`;
    if (!taken.has(name)) return name;
  }
}

/** The design systems of `copies` a document names under `uses.design`, by core's lookup among them. */
function designsNamed(doc: Record<string, unknown>, copies: ReturnType<typeof carriedCopies>): CarriedCopy[] {
  const uses = isObj(doc['uses']) ? doc['uses'] : undefined;
  const ref = uses !== undefined && isObj(uses['design']) ? uses['design'] : undefined;
  if (ref === undefined || typeof ref['id'] !== 'string' || typeof ref['version'] !== 'string') return [];
  const found = copies.design(ref['id'], ref['version']);
  return found === undefined ? [] : [found];
}

/** The references of a document under `uses.definitions`, as alias, id and range. */
function referencesOf(doc: Record<string, unknown>): { alias: string; id: string; range: string }[] {
  const uses = isObj(doc['uses']) ? doc['uses'] : undefined;
  const defs = uses !== undefined && isObj(uses['definitions']) ? uses['definitions'] : undefined;
  if (defs === undefined) return [];
  const out: { alias: string; id: string; range: string }[] = [];
  for (const [alias, ref] of Object.entries(defs)) if (isObj(ref) && typeof ref['id'] === 'string' && typeof ref['version'] === 'string') out.push({ alias, id: ref['id'], range: ref['version'] });
  return out;
}

/** The draft of `drafts` with `id` of the highest version that fits `range`, the first by name of two of one version; undefined when none fits. */
function chosen<T extends { id: string; version: string; name: string }>(drafts: readonly T[], id: string, range: string): T | undefined {
  const fitting = drafts.filter((d) => {
    if (d.id !== id) return false;
    try {
      return satisfies(d.version, range);
    } catch {
      return false;
    }
  });
  const best = maxSatisfying(fitting.map((d) => d.version), range);
  return best === undefined ? undefined : fitting.filter((d) => d.version === best).sort((a, b) => (a.name < b.name ? -1 : 1))[0];
}

/**
 * How a draft with a copy's id, version and digest differs from the copy,
 * or undefined when it is the same content. `added` gets the assets whose
 * picture the draft does not hold and the file does, with bytes that match
 * the digest the draft's own entry names: the step gives the draft those.
 */
async function sameDigestDifference(copy: CarriedCopy, draft: IncludedDraft, held: PicturesHeld, added: string[]): Promise<SameDigest | undefined> {
  const without: string[] = [];
  const own = assetEntries(draft.definition);
  for (const [asset, entry] of Object.entries(assetEntries(copy.document))) {
    const d = entryDigest(entry);
    const bytes = d === undefined ? undefined : held.bytes.get(d);
    // A picture the file holds no bytes of is one the copy does not hold either.
    if (d === undefined || bytes === undefined || (await held.holds(draft.name, d))) continue;
    if (entryDigest(own[asset]) === d && digestBytesSync(bytes) === d) added.push(asset);
    else without.push(asset);
  }
  const ownCopies = carriesOwnCopies(draft.definition);
  return without.length === 0 && !ownCopies ? undefined : { without, ownCopies };
}

/** Why a draft with the copy's id, version and digest is not taken for it, after "the draft X is that id and version too". */
function sameDigestWords(name: string, same: SameDigest): string {
  const but: string[] = [];
  if (same.without.length > 0) but.push(`it is without ${picturesWords(same.without)}, which the copy holds`);
  if (same.ownCopies) but.push(`its file carries copies of its own and it answers its references from them, not from the copies the file of "${name}" carries`);
  return `with the same digest as the copy, but ${but.join(', and ')}`;
}

/** The end of the line for a copy dropped for a draft with its digest that differs (`keepExisting`), after "now runs with the draft X that was there". */
export function keptSameDigestWords(same: SameDigest): string {
  const which: string[] = [];
  if (same.without.length > 0) which.push(`is without ${picturesWords(same.without)}`);
  if (same.ownCopies) which.push('answers its references from the copies its own file carries');
  return `, which has the copy's digest and ${which.join(' and ')}`;
}

/**
 * Works out taking the draft `name` apart, whose definition is `value`
 * (its pictures taken apart), among `others`, every other draft of the
 * folder as it is now. `held` says which pictures the file and the drafts
 * hold. Nothing is written here.
 */
export async function planUnpack(name: string, value: Record<string, unknown>, others: readonly IncludedDraft[], choices: UnpackChoices, limits: { maxIncluded: number; maxDrafts: number; maxName: number; reserved: ReadonlySet<string>; count: number }, held: PicturesHeld): Promise<PlanResult> {
  const raw = Array.isArray(value['included']) ? (value['included'] as unknown[]) : undefined;
  if (raw === undefined || raw.length === 0) return { ok: false, code: 'no-change', message: `"${name}" carries no copies of other apps in its file, so there is nothing to take apart, and nothing was changed.` };
  // The bound first, so that a file with very many copies is refused before any of them is looked at.
  const size = includedSize(value);
  if (size.definitions > limits.maxIncluded || size.designs > limits.maxIncluded + 1) {
    return { ok: false, code: 'too-large', message: `The file of "${name}" carries ${size.definitions} apps and ${size.designs} design systems, more than the ${limits.maxIncluded} apps and ${limits.maxIncluded + 1} design systems a draft takes (${settingWords(limits.maxIncluded)}), so nothing was changed.` };
  }
  const scope = carriedCopies(value);
  if (scope.copies.length !== raw.length) {
    return { ok: false, code: 'unreadable', message: `included of "${name}" holds ${raw.length - scope.copies.length} ${raw.length - scope.copies.length === 1 ? 'entry' : 'entries'} that cannot become a draft (each must be a definition or a design system of this version of the format with an id and a version, once, and never one of the format's own), so nothing was changed. The person can fix the file by hand.` };
  }
  const definitions = scope.copies.filter((c) => c.kind === 'definition');
  if (definitions.length === 0) {
    return { ok: false, code: 'no-change', message: `"${name}" carries only design systems (${scope.copies.map(copyWords).join(', ')}), and drafts keep no design systems of their own, so they stay in its file and nothing was changed.` };
  }

  const made: Made[] = [];
  const reused: UnpackPlan['reused'] = [];
  const dropped: UnpackPlan['dropped'] = [];
  const conflicts: string[] = [];
  const taken = new Set<string>([name, ...others.map((o) => o.name), ...limits.reserved]);
  for (const copy of definitions) {
    const document = copy.document as unknown as Record<string, unknown>;
    const d = await digest(document);
    const same = others.filter((o) => o.id === copy.id && o.version === copy.version);
    if (same.length > 1) return { ok: false, code: 'exists', message: `The drafts "${same[0]!.name}" and "${same[1]!.name}" are both ${terminalText(copy.id, 120)} ${terminalText(copy.version, 40)}, so which one a copy of it would be is not known, and nothing was changed. Give one of them a higher version with change_app first.` };
    const there = same[0];
    if (there !== undefined) {
      const added: string[] = [];
      const differs = there.digest === d ? await sameDigestDifference(copy, there, held, added) : undefined;
      if (there.digest === d && differs === undefined) {
        reused.push({ copy, draft: there.name, added });
        continue;
      }
      if (choices.keepExisting === true) dropped.push({ copy, draft: there.name, ...(differs === undefined ? {} : { same: differs }) });
      else conflicts.push(`the file carries ${copyWords(copy)}, and the draft "${there.name}" is that id and version too, ${differs === undefined ? 'with other content' : sameDigestWords(name, differs)}`);
      continue;
    }
    const draftName = freeName(draftNameOf(copy.id, limits.maxName), taken, limits.maxName);
    taken.add(draftName);
    const designs = designsNamed(document, scope);
    const definition = designs.length === 0 ? withoutIncluded(document) : { ...withoutIncluded(document), included: designs.map((c) => c.document) };
    made.push({ name: draftName, copy, definition });
  }
  if (conflicts.length > 0) {
    return { ok: false, code: 'exists', message: `Nothing was changed: ${conflicts.join('; ')}. Ask the person which to keep: unpack_app with keepExisting: true keeps the drafts that are there and drops those copies, and "${name}" then runs with the drafts.` };
  }
  if (limits.count + made.length > limits.maxDrafts) {
    return { ok: false, code: 'full', message: `Taking "${name}" apart would make ${made.length} drafts, and the drafts folder holds ${limits.count} of the ${limits.maxDrafts} apps it keeps, so nothing was changed. The person can remove apps they no longer want first.` };
  }

  // Other drafts that would resolve to a copy about to become a draft, and do not resolve to it today.
  const after = [...others, ...made.map((m) => ({ name: m.name, id: m.copy.id, version: m.copy.version }))];
  const affected: string[] = [];
  for (const other of others) {
    const own = carriedCopies(other.definition);
    for (const ref of referencesOf(other.definition)) {
      if (own.definition(ref.id, ref.range) !== undefined) continue;
      const before = chosen(others.filter((o) => o.name !== other.name), ref.id, ref.range);
      const then = chosen(after.filter((o) => o.name !== other.name), ref.id, ref.range);
      const added = then === undefined ? undefined : made.find((m) => m.name === then.name);
      if (added === undefined) continue;
      affected.push(`"${other.name}" would use the new draft "${added.name}" (${copyWords(added.copy)}) for uses.definitions.${terminalText(ref.alias, 64)} instead of ${before === undefined ? 'finding none' : `the draft "${before.name}" (${terminalText(before.version, 40)})`}`);
    }
  }
  if (affected.length > 0 && choices.confirm !== true) {
    return { ok: false, code: 'unconfirmed', message: `Nothing was changed: taking "${name}" apart would change what other drafts use. ${affected.slice(0, 8).join('; ')}${affected.length > 8 ? `; and ${affected.length - 8} more` : ''}. Ask the person; when they agree, call unpack_app again with confirm: true.` };
  }

  // The app itself: each reference a copy answered is found among the drafts after the step.
  const now: string[] = [];
  const kept = [...others, ...made.map((m) => ({ name: m.name, id: m.copy.id, version: m.copy.version }))];
  for (const ref of referencesOf(value)) {
    const copy = scope.definition(ref.id, ref.range);
    if (copy === undefined) continue;
    const then = chosen(kept, ref.id, ref.range);
    if (then === undefined) continue;
    const same = made.some((m) => m.name === then.name && m.copy === copy) || reused.some((r) => r.draft === then.name && r.copy === copy);
    if (!same) now.push(`"${name}" now uses the draft "${then.name}" (${terminalText(then.version, 40)}) for uses.definitions.${terminalText(ref.alias, 64)}, not the copy of ${terminalText(copy.version, 40)} its file carried.`);
  }

  // Design systems stay carried where they are named.
  const appDesigns = designsNamed(value, scope);
  const designs = scope.copies
    .filter((c) => c.kind === 'design')
    .map((c) => ({ copy: c, in: [...(appDesigns.includes(c) ? [name] : []), ...made.filter((m) => designsNamed(m.copy.document as unknown as Record<string, unknown>, scope).includes(c)).map((m) => m.name)] }))
    .filter((d) => d.in.length > 0);
  const app = appDesigns.length === 0 ? withoutIncluded(value) : { ...withoutIncluded(value), included: appDesigns.map((c) => c.document) };
  return { ok: true, plan: { made, reused, dropped, designs, app, now } };
}
