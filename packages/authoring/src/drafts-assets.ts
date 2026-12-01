/**
 * The pictures of a draft as the drafts store handles them: what an agent
 * may write in `assets`, the bounds every host accepts (core.md, section
 * "Sizes"), and the definition put together with its pictures for its file.
 *
 * Everything the tools pass around is the definition without the `data` of
 * its assets. The pictures travel apart, by digest, and are put back only
 * in the file of a draft and in the copies of it a look, a start or the work
 * of a change reads.
 */
import { FLOOR_ASSET_COUNT, FLOOR_ASSET_DATA_CHARS, FLOOR_ASSETS_DATA_CHARS, joinAssets } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';

/** What an agent is told to use for a picture's bytes. */
export const ADD_ASSET_POINTER = 'add the picture with add_asset, which takes it by its path on this computer, its https address or its data';

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The entries of a definition's `assets`, or none when it has no object there. */
export function assetEntries(definition: unknown): Record<string, unknown> {
  const assets = isObj(definition) && Object.hasOwn(definition, 'assets') ? definition['assets'] : undefined;
  return isObj(assets) ? assets : {};
}

/** The digest an entry names, or undefined. */
export function entryDigest(entry: unknown): string | undefined {
  return isObj(entry) && typeof entry['digest'] === 'string' ? entry['digest'] : undefined;
}

/** The name of an asset, as words name it: cleaned and short. */
export function assetWords(name: string): string {
  return `"${terminalText(name, 64)}"`;
}

/** Why an agent's definition cannot be taken: an entry of `assets` carries `data`. Undefined when none does. */
export function carriedDataProblem(definition: unknown, outcome: string): string | undefined {
  for (const [name, entry] of Object.entries(assetEntries(definition))) {
    if (isObj(entry) && Object.hasOwn(entry, 'data')) {
      return `The asset ${assetWords(name)} carries data, and these tools take a picture's bytes only through add_asset, so ${outcome}: leave data out of assets and ${ADD_ASSET_POINTER}.`;
    }
  }
  return undefined;
}

/**
 * Why an agent's definition cannot be taken: an entry that is new, or names
 * another digest than the entry of that name before, names a picture the
 * tools do not hold, so it could never show. Undefined when every such entry
 * names one they hold.
 */
export async function unheldProblem(after: unknown, before: unknown, held: (digest: string) => Promise<boolean>, outcome: string): Promise<string | undefined> {
  const was = assetEntries(before);
  for (const [name, entry] of Object.entries(assetEntries(after))) {
    const digest = entryDigest(entry);
    // An entry without a digest is the checks' to report.
    if (digest === undefined) continue;
    if (Object.hasOwn(was, name) && entryDigest(was[name]) === digest) continue;
    if (!(await held(digest))) {
      return `The asset ${assetWords(name)} names a picture these tools do not hold, so it could never show and ${outcome}: ${ADD_ASSET_POINTER}.`;
    }
  }
  return undefined;
}

/** The characters of base64 that `bytes` bytes take. */
export function base64Chars(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

/** The bytes the base64 of `chars` characters holds at most. */
export function bytesOfChars(chars: number): number {
  return (chars / 4) * 3;
}

/**
 * Why a definition, with the pictures it would carry, passes what every
 * host accepts of its assets: more than `FLOOR_ASSET_COUNT` entries, a
 * picture longer than `FLOOR_ASSET_DATA_CHARS` characters of base64, or all
 * of them longer than `FLOOR_ASSETS_DATA_CHARS`. `sizeOf` gives the bytes of
 * the picture an entry would carry, or undefined when it carries none.
 * Undefined when it passes none.
 */
export function pictureBoundsProblem(definition: unknown, sizeOf: (digest: string) => number | undefined, outcome: string): string | undefined {
  const entries = Object.entries(assetEntries(definition));
  if (entries.length > FLOOR_ASSET_COUNT) {
    return `The app would have ${entries.length} assets, more than the ${FLOOR_ASSET_COUNT} every host accepts, so ${outcome}: remove the ones it does not use.`;
  }
  let total = 0;
  for (const [name, entry] of entries) {
    const digest = entryDigest(entry);
    const bytes = digest === undefined ? undefined : sizeOf(digest);
    if (bytes === undefined) continue;
    const chars = base64Chars(bytes);
    if (chars > FLOOR_ASSET_DATA_CHARS) {
      return `The picture of the asset ${assetWords(name)} is ${bytes} bytes, more than the ${bytesOfChars(FLOOR_ASSET_DATA_CHARS)} bytes (${FLOOR_ASSET_DATA_CHARS} characters of base64) every host accepts for one picture, so ${outcome}: these tools do not shrink pictures, so use a smaller version of it.`;
    }
    total += chars;
  }
  if (total > FLOOR_ASSETS_DATA_CHARS) {
    return `The pictures of the app would come to ${total} characters of base64, more than the ${FLOOR_ASSETS_DATA_CHARS} (${bytesOfChars(FLOOR_ASSETS_DATA_CHARS)} bytes of pictures) every host accepts for all of them together, so ${outcome}: use fewer or smaller pictures.`;
  }
  return undefined;
}

/** The definition with its `assets` member moved to the end, as the file of a draft writes it; the same object when it has none. */
export function assetsLast<T>(definition: T): T {
  if (!isObj(definition) || !Object.hasOwn(definition, 'assets')) return definition;
  const { assets, ...rest } = definition;
  return { ...rest, assets } as T;
}

/**
 * The definition put together with its pictures for the file of a draft:
 * `data` filled in for every entry whose picture `sources` give, the first
 * that has it, and `assets` last. `missing` names the entries left without
 * their picture.
 */
export async function withPictures<T>(definition: T, sources: readonly ((digest: string) => Uint8Array | undefined | Promise<Uint8Array | undefined>)[]): Promise<{ definition: T; missing: string[] }> {
  if (Object.keys(assetEntries(definition)).length === 0) return { definition: assetsLast(definition), missing: [] };
  const joined = await joinAssets(definition, {
    get: async (digest: string) => {
      for (const source of sources) {
        const bytes = await source(digest);
        if (bytes !== undefined) return { type: '', bytes };
      }
      return undefined;
    },
  });
  return { definition: assetsLast(joined.definition), missing: joined.missing };
}
