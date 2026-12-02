/**
 * Finding the catalogs, design systems and included definitions a document
 * uses. The search covers, in this order, the core catalog shipped with this
 * implementation, the document's own folder, a `catalogs` folder beside that
 * folder when there is one, and every `--registry` directory. A document in
 * a later directory replaces one with the same id and version from an
 * earlier one.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { CORE_CATALOG_DIRECTORY, MAX_REGISTRY_FILE_BYTES, MemoryRegistry, carriedCopies, loadRegistryFromDirectories } from '@openappdefinition/core/node';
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

/** Loads registries, reporting files that cannot be read on standard error, and reuses a registry for the same directories. */
export class Registries {
  private readonly cache = new Map<string, Promise<MemoryRegistry>>();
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

  async for(file: string): Promise<MemoryRegistry> {
    this.name([file]);
    const dirs = await registryDirectories(file, this.extra);
    const key = dirs.join('\u0000');
    let found = this.cache.get(key);
    if (found === undefined) {
      found = loadRegistryFromDirectories(dirs, { onError: (path, error) => this.skipped(path, error) });
      this.cache.set(key, found);
    }
    return found;
  }

  private skipped(path: string, error: unknown): void {
    if (this.named.has(resolve(path))) return;
    const message = error instanceof Error ? error.message : String(error);
    this.report(`note: skipped ${inline(path)} while loading the registry: ${inline(message, 300)}`);
  }

  /**
   * The registry for the document at `file`, built as `for` builds it, with
   * the file each document was read from. Then, as `oad run` does, the files
   * named by relative `source` hints of `uses.definitions` (a path that ends
   * in `.oad.json`; never an address) are added, following the hints of what
   * they add, for every reference the copies its document carries do not
   * answer. A hint is read relative to the folder of the document that holds
   * it, at most `MAX_SOURCE_HINTS` in all.
   */
  async located(file: string, definition: unknown): Promise<Located> {
    this.name([file]);
    const dirs = await registryDirectories(file, this.extra);
    const registry = new MemoryRegistry();
    const pathOf = new WeakMap<object, string>();
    const documents: LocatedDocument[] = [];
    const add = (doc: unknown, path: string): boolean => {
      if (!registry.tryAdd(doc)) return false;
      pathOf.set(doc as object, path);
      documents.push({ path, doc });
      return true;
    };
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
          if (!add(await readDocument(path), path)) this.skipped(path, new TypeError('not a catalog, definition or design system with an id and a semantic version'));
        } catch (error) {
          this.skipped(path, error);
        }
      }
    }
    const seen = new Set<string>();
    const queue: { doc: unknown; base: string }[] = [{ doc: definition, base: dirname(resolve(file)) }];
    while (queue.length > 0 && seen.size < MAX_SOURCE_HINTS) {
      const { doc, base } = queue.shift()!;
      const refs = (doc as { uses?: { definitions?: unknown } } | null)?.uses?.definitions;
      if (refs === null || typeof refs !== 'object') continue;
      const carried = carriedCopies(doc);
      for (const ref of Object.values(refs as Record<string, unknown>)) {
        const { id, version, source } = (ref ?? {}) as { id?: unknown; version?: unknown; source?: unknown };
        if (typeof id === 'string' && typeof version === 'string' && carried.definition(id, version) !== undefined) continue;
        if (typeof source !== 'string' || source === '' || /^[a-z][a-z0-9+.-]*:/i.test(source) || isAbsolute(source) || !source.endsWith('.oad.json')) continue;
        let path: string;
        try {
          path = resolve(base, decodeURIComponent(source));
        } catch {
          continue;
        }
        if (seen.has(path) || seen.size >= MAX_SOURCE_HINTS) continue;
        seen.add(path);
        let read: unknown;
        try {
          read = await readDocument(path);
        } catch {
          // A hint is a hint: a file that is not there or cannot be read leaves the reference to the folders.
          continue;
        }
        if (add(read, path)) queue.push({ doc: read, base: dirname(path) });
      }
    }
    return { registry, pathOf, documents };
  }
}

/** The most files `source` hints add to one registry, as the host follows them. */
export const MAX_SOURCE_HINTS = 32;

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
