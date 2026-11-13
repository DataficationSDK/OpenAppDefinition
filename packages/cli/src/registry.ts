/**
 * Finding the catalogs, design systems and included definitions a document
 * uses. The search covers, in this order, the core catalog shipped with this
 * implementation, the document's own folder, a `catalogs` folder beside that
 * folder when there is one, and every `--registry` directory. A document in
 * a later directory replaces one with the same id and version from an
 * earlier one.
 */
import { stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectories } from '@openappdefinition/core/node';
import type { MemoryRegistry } from '@openappdefinition/core';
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
      found = loadRegistryFromDirectories(dirs, {
        onError: (path, error) => {
          if (this.named.has(resolve(path))) return;
          const message = error instanceof Error ? error.message : String(error);
          this.report(`note: skipped ${inline(path)} while loading the registry: ${inline(message, 300)}`);
        },
      });
      this.cache.set(key, found);
    }
    return found;
  }
}
