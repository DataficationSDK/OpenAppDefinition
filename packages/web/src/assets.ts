/**
 * The pictures an app carries in its own file (`assets`), as a host shows
 * them: a document is taken apart where it comes in, its pictures held to the
 * sizes every host accepts and their bytes kept by digest; an asset reference
 * is resolved in the definition of the part that draws it; bytes from
 * anywhere else are checked against the entry before they are shown.
 */
import { ASSET_MAX_SIDE, FLOOR_ASSET_BYTES, beyondFloor, digestBytesSync, parseAssetRef, readPictureHeader, splitAssets } from '@openappdefinition/core';
import type { AssetEntry, AssetSource, Linked } from '@openappdefinition/core';

/** A name or id as it may appear in words: cut short and quoted. */
function quoted(text: unknown, max = 64): string {
  const s = typeof text === 'string' ? text : String(text);
  return JSON.stringify(s.length > max ? `${s.slice(0, max)}…` : s);
}

/**
 * Why a document carries more pictures than every host accepts (core
 * section 18.1): more assets than the count, one asset's `data` longer than
 * one picture may be, or the `data` of all together longer than all may be.
 * Each reason says the size found and the size accepted. The size of the
 * definition itself is not judged here: each host keeps its own bound.
 * Undefined when it is within all three.
 */
export function assetBoundsWords(definition: unknown, what = 'The app'): string | undefined {
  const over = beyondFloor(definition).filter((e) => e.code !== 'document.beyondFloor');
  if (over.length === 0) return undefined;
  return `${what} carries more pictures than this host takes: ${over.map((e) => e.message).join('; ')}.`;
}

/** A document taken apart where it comes in: the definition without picture bytes, and the bytes by digest. */
export type TakenApart<T> = { ok: true; definition: T; bytes: Map<string, Uint8Array> } | { ok: false; message: string };

/**
 * Takes a document apart where it comes into a host: refused when its
 * pictures are beyond the sizes every host accepts (`assetBoundsWords`) or
 * when the `data` of an asset breaks a rule (not base64, another digest,
 * another type, more than 4096 pixels a side, a size it does not say). The
 * words name the asset and what is wrong, and never hold any of its `data`.
 * `what` names the document in those words, such as `The app` or
 * `The included app "com.example.part"`.
 */
export function takeApartAssets<T>(definition: T, what = 'The app'): TakenApart<T> {
  const bounds = assetBoundsWords(definition, what);
  if (bounds !== undefined) return { ok: false, message: bounds };
  const split = splitAssets(definition);
  if (split.problems.length > 0) {
    const listed = split.problems.slice(0, 5).map((p) => `the picture ${quoted(p.name)} cannot be shown: ${p.message}`);
    const more = split.problems.length > 5 ? `; and ${split.problems.length - 5} more` : '';
    return { ok: false, message: `${what} carries a picture this host cannot use: ${listed.join('; ')}${more}.` };
  }
  return { ok: true, definition: split.definition, bytes: split.bytes };
}

/** The linked definition of a part path (`[]` for the app itself), or undefined when there is no such part. */
export function linkedAt(linked: Linked, part: readonly unknown[]): Linked | undefined {
  let at: Linked | undefined = linked;
  for (const name of part) {
    if (at === undefined || typeof name !== 'string' || !Object.hasOwn(at.parts, name)) return undefined;
    at = at.parts[name];
  }
  return at;
}

/**
 * The entry an asset reference names in the definition of the part that draws
 * it, never a parent's or a child's, or undefined when the value is not an
 * asset reference or that definition has no asset of that name.
 */
export function assetEntryAt(linked: Linked, part: readonly unknown[], value: unknown): { name: string; entry: AssetEntry } | undefined {
  const name = parseAssetRef(value);
  if (name === undefined) return undefined;
  const assets = linkedAt(linked, part)?.definition.assets as unknown;
  if (assets === null || typeof assets !== 'object' || !Object.hasOwn(assets, name)) return undefined;
  const entry = (assets as Record<string, unknown>)[name] as AssetEntry | undefined;
  if (entry === null || typeof entry !== 'object' || typeof entry.digest !== 'string' || typeof entry.type !== 'string') return undefined;
  return { name, entry };
}

/**
 * Whether bytes are the picture an entry names: their digest is the entry's
 * `digest`, their header is a picture of the entry's `type` of at most 4096
 * pixels a side, and they are no more than the bytes of one picture every
 * host accepts. Bytes that do not pass are never shown.
 */
export function bytesFitEntry(entry: AssetEntry, bytes: unknown): bytes is Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length > FLOOR_ASSET_BYTES) return false;
  if (digestBytesSync(bytes) !== entry.digest) return false;
  const header = readPictureHeader(bytes);
  return header !== undefined && header.type === entry.type && header.width <= ASSET_MAX_SIDE && header.height <= ASSET_MAX_SIDE;
}

/**
 * The bytes of pictures by digest, for a host: the bytes it holds first, then
 * an `AssetSource` given from elsewhere. An answer from the source is checked
 * against the entry (`bytesFitEntry`) once for each digest, and kept: bytes
 * that do not fit are not used, and the source is not asked again for that
 * digest.
 */
export class AssetBytes {
  private readonly own: Map<string, Uint8Array>;
  private readonly source: AssetSource | undefined;
  private readonly asked = new Map<string, Promise<Uint8Array | undefined>>();
  /** Whether the bytes held for a digest are a picture of a type, worked out once for each digest and type. */
  private readonly fits = new Map<string, boolean>();

  constructor(own: Map<string, Uint8Array> = new Map(), source?: AssetSource) {
    this.own = own;
    this.source = source;
  }

  /** Adds bytes taken from a document this host was given. */
  add(bytes: ReadonlyMap<string, Uint8Array>): void {
    for (const [digest, b] of bytes) if (!this.own.has(digest)) this.own.set(digest, b);
  }

  /** The bytes this host holds for a digest itself, without asking the source. */
  held(digest: string): Uint8Array | undefined {
    return this.own.get(digest);
  }

  /** The bytes held for a digest, as a read-only view of them all. */
  get all(): ReadonlyMap<string, Uint8Array> {
    return this.own;
  }

  /** The bytes of the picture an entry names, from this host's own first, or undefined when there are none that fit. */
  async get(entry: AssetEntry): Promise<Uint8Array | undefined> {
    const own = this.own.get(entry.digest);
    if (own !== undefined) {
      const key = `${entry.digest}\u0000${String(entry.type)}`;
      let fits = this.fits.get(key);
      if (fits === undefined) {
        fits = bytesFitEntry(entry, own);
        this.fits.set(key, fits);
      }
      return fits ? own : undefined;
    }
    const source = this.source;
    if (source === undefined) return undefined;
    let asked = this.asked.get(entry.digest);
    if (asked === undefined) {
      asked = (async () => {
        try {
          const answer: unknown = await source.get(entry.digest);
          const bytes = answer !== null && typeof answer === 'object' ? (answer as { bytes?: unknown }).bytes : undefined;
          return bytesFitEntry(entry, bytes) ? bytes : undefined;
        } catch {
          return undefined;
        }
      })();
      this.asked.set(entry.digest, asked);
    }
    return asked;
  }

  /** An `AssetSource` over these bytes, for joining a definition again: own bytes, then the source's, each checked. */
  sourceFor(entries: Iterable<AssetEntry>): AssetSource {
    const byDigest = new Map<string, AssetEntry>();
    for (const e of entries) if (e !== null && typeof e === 'object' && typeof e.digest === 'string') byDigest.set(e.digest, e);
    return {
      get: async (digest: string) => {
        const entry = byDigest.get(digest);
        if (entry === undefined) return undefined;
        const bytes = await this.get(entry);
        return bytes === undefined ? undefined : { type: entry.type, bytes };
      },
    };
  }
}
