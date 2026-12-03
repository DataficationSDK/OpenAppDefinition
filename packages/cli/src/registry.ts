/**
 * Finding the catalogs, design systems and included definitions a document
 * uses. Every command that resolves the references of a document finds them
 * the same way, the way `oad run` finds them: the core catalog shipped with
 * this implementation, the document's own folder, a `catalogs` folder beside
 * that folder when there is one, every `--registry` directory, and then the
 * files named by the relative `source` hints of its references. A document
 * in a later place replaces one with the same id and version from an earlier
 * one.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { CORE_CATALOG_DIRECTORY, MAX_REGISTRY_FILE_BYTES, MemoryRegistry, carriedCopies, documentKind } from '@openappdefinition/core/node';
import type { RegistryDocumentKind } from '@openappdefinition/core';
import { inline } from './text.ts';

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** The directories searched for the document at `file`, without duplicates. */
export async function registryDirectories(file: string, extra: readonly string[]): Promise<string[]> {
  const folder = dirname(resolve(file));
  const dirs = [resolve(CORE_CATALOG_DIRECTORY), folder];
  const beside = join(dirname(folder), 'catalogs');
  if (beside !== folder && (await isDirectory(beside))) dirs.push(beside);
  for (const dir of extra) dirs.push(resolve(dir));
  const out: string[] = [];
  for (const dir of dirs) if (!out.includes(dir)) out.push(dir);
  return out;
}

/** The most files `source` hints add to one registry, as the host follows them. */
export const MAX_SOURCE_HINTS = 32;

/** A `source` hint that names an address rather than a file. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * The file a `source` hint names, read relative to `base`, or undefined when
 * the hint is not followed: it is not a string, names an address or an
 * absolute path, does not end in `.oad.json`, or cannot be decoded.
 */
export function hintPath(source: unknown, base: string): string | undefined {
  if (typeof source !== 'string' || source === '' || SCHEME.test(source) || isAbsolute(source) || !source.endsWith('.oad.json')) return undefined;
  try {
    return resolve(base, decodeURIComponent(source));
  } catch {
    return undefined;
  }
}

/** What the file a relative `source` hint names turned out to hold. */
export type HintOutcome =
  | { read: false; why: 'absent' | 'notJson' | 'unreadable' }
  | { read: false; why: 'notDocument' }
  | { read: true; kind: RegistryDocumentKind; id: string; version: string };

/** A relative `source` hint of a reference, with the file it names and what that file held. */
export interface FollowedHint {
  /** The `id` and version range of the reference that holds the hint. */
  id: string | undefined;
  range: string | undefined;
  /** The hint as written. */
  source: string;
  /** The file it names, made absolute. */
  path: string;
  outcome: HintOutcome;
}

/** Loads registries, reporting files that cannot be read on standard error, and reads each set of folders once. */
export class Registries {
  private readonly folders = new Map<string, Promise<LocatedDocument[]>>();
  private readonly extra: readonly string[];
  private readonly report: (line: string) => void;
  /**
   * Files named on the command line. When one of them is not a usable
   * registry document, its own diagnostics say why, so no note is printed
   * for it while loading the registry.
   */
  private readonly named = new Set<string>();

  constructor(extra: readonly string[], report: (line: string) => void) {
    this.extra = extra;
    this.report = report;
  }

  /** Records files named on the command line, before any registry that may hold them is loaded. */
  name(files: readonly string[]): void {
    for (const file of files) this.named.add(resolve(file));
  }

  /** Forgets the folders read so far, so that the next lookup reads them as they are now (after a command wrote into one). */
  forget(): void {
    this.folders.clear();
  }

  private skipped(path: string, error: unknown): void {
    if (this.named.has(resolve(path))) return;
    const message = error instanceof Error ? error.message : String(error);
    this.report(`note: skipped ${inline(path)} while loading the registry: ${inline(message, 300)}`);
  }

  /** The registry documents of the folders, each with its file, read once for each set of folders. */
  private read(dirs: readonly string[]): Promise<LocatedDocument[]> {
    const key = dirs.join('\u0000');
    let found = this.folders.get(key);
    if (found === undefined) {
      found = (async () => {
        const out: LocatedDocument[] = [];
        for (const dir of dirs) {
          const files: string[] = [];
          try {
            await collect(dir, files, 0);
          } catch (error) {
            this.skipped(dir, error);
            continue;
          }
          for (const path of files) {
            try {
              const doc = await readDocument(path);
              if (new MemoryRegistry().tryAdd(doc)) out.push({ path, doc });
              else this.skipped(path, new TypeError('not a catalog, definition or design system with an id and a semantic version'));
            } catch (error) {
              this.skipped(path, error);
            }
          }
        }
        return out;
      })();
      this.folders.set(key, found);
    }
    return found;
  }

  /**
   * The registry for `definition`, the document at `file`, with the file
   * each of its documents was read from. Every command resolves references
   * through it, so that they are found alike everywhere and as `oad run`
   * finds them: the folders of `registryDirectories`, then the files named by
   * relative `source` hints of `uses.definitions` (a path that ends in
   * `.oad.json`; never an address, never absolute), following the hints of
   * what they add, for every reference the copies its document carries do
   * not answer. A hint is read relative to the folder of the document that
   * holds it, at most `MAX_SOURCE_HINTS` files in all. A hint whose file is
   * not there, cannot be read or is not the document named leaves the
   * reference to the folders; `hints` says what each one held.
   */
  async located(file: string, definition: unknown): Promise<Located> {
    this.name([file]);
    const dirs = await registryDirectories(file, this.extra);
    const registry = new MemoryRegistry();
    const pathOf = new WeakMap<object, string>();
    const documents: LocatedDocument[] = [];
    const hints: FollowedHint[] = [];
    const add = (doc: unknown, path: string): boolean => {
      if (!registry.tryAdd(doc)) return false;
      pathOf.set(doc as object, path);
      documents.push({ path, doc });
      return true;
    };
    for (const d of await this.read(dirs)) add(d.doc, d.path);
    const outcomes = new Map<string, HintOutcome>();
    const queue: { doc: unknown; base: string }[] = [{ doc: definition, base: dirname(resolve(file)) }];
    while (queue.length > 0 && outcomes.size < MAX_SOURCE_HINTS) {
      const { doc, base } = queue.shift()!;
      const refs = (doc as { uses?: { definitions?: unknown } } | null)?.uses?.definitions;
      if (refs === null || typeof refs !== 'object') continue;
      const carried = carriedCopies(doc);
      for (const ref of Object.values(refs as Record<string, unknown>)) {
        const { id, version, source } = (ref ?? {}) as { id?: unknown; version?: unknown; source?: unknown };
        if (typeof id === 'string' && typeof version === 'string' && carried.definition(id, version) !== undefined) continue;
        const path = hintPath(source, base);
        if (path === undefined) continue;
        let outcome = outcomes.get(path);
        if (outcome === undefined) {
          if (outcomes.size >= MAX_SOURCE_HINTS) continue;
          let read: unknown;
          try {
            read = await readDocument(path);
          } catch (error) {
            // A hint is a hint: a file that is not there or cannot be read leaves the reference to the folders.
            const code = (error as { code?: unknown } | null)?.code;
            outcome = { read: false, why: code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : error instanceof SyntaxError ? 'notJson' : 'unreadable' };
          }
          if (outcome === undefined) {
            if (add(read, path)) {
              const r = read as { id: string; version: string };
              outcome = { read: true, kind: documentKind(read)!, id: r.id, version: r.version };
              queue.push({ doc: read, base: dirname(path) });
            } else {
              outcome = { read: false, why: 'notDocument' };
            }
          }
          outcomes.set(path, outcome);
        }
        hints.push({ id: typeof id === 'string' ? id : undefined, range: typeof version === 'string' ? version : undefined, source: source as string, path, outcome });
      }
    }
    return { registry, pathOf, documents, hints };
  }
}

/** A document of a registry with the file it was read from. */
export interface LocatedDocument {
  path: string;
  doc: unknown;
}

/** A registry that knows the file each of its documents was read from. */
export interface Located {
  registry: MemoryRegistry;
  /** The file a document of the registry was read from, by the document itself. */
  pathOf: WeakMap<object, string>;
  /** Every document added, in the order added; a later one of the same kind, id and version replaced an earlier one in the registry. */
  documents: LocatedDocument[];
  /** Every relative `source` hint followed, in the order met, with what its file held. */
  hints: FollowedHint[];
}

const SUFFIXES = ['.oad.json', '.oadcatalog.json', '.oaddesign.json'];

/** The registry files below `dir`, as the core loader finds them: in name order, not in `node_modules` or a folder whose name starts with a dot, at most 32 levels down. */
async function collect(dir: string, out: string[], depth: number): Promise<void> {
  if (depth > 32) return;
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) await collect(path, out, depth + 1);
    } else if (entry.isFile() && SUFFIXES.some((s) => entry.name.endsWith(s))) out.push(path);
  }
}

/** Every registry document below one folder, each with its file, as `collect` finds them; files that cannot be read are passed over. */
export async function documentsIn(dir: string): Promise<LocatedDocument[]> {
  const files: string[] = [];
  try {
    await collect(dir, files, 0);
  } catch {
    return [];
  }
  const out: LocatedDocument[] = [];
  for (const path of files) {
    try {
      out.push({ path, doc: await readDocument(path) });
    } catch {
      // Not a document this folder can be said to hold.
    }
  }
  return out;
}

async function readDocument(path: string): Promise<unknown> {
  const info = await stat(path);
  if (!info.isFile()) throw new TypeError('not a regular file');
  if (info.size > MAX_REGISTRY_FILE_BYTES) throw new RangeError(`larger than ${MAX_REGISTRY_FILE_BYTES} bytes`);
  return JSON.parse(await readFile(path, 'utf8'));
}
