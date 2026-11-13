/** Node-only helpers: loading registries from the filesystem. */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRegistry } from './registry.ts';

/** The directory that holds the core catalog and the default design system shipped with this implementation. */
export const CORE_CATALOG_DIRECTORY: string = fileURLToPath(new URL('../../../catalogs/core/', import.meta.url));

export interface LoadOptions {
  /** Called for each file that cannot be read, parsed or added. Without it, such files are skipped silently. */
  onError?(file: string, error: unknown): void;
}

const SUFFIXES = ['.oad.json', '.oadcatalog.json', '.oaddesign.json'];

/** Largest registry file read, in bytes. A larger file is reported and skipped. */
export const MAX_REGISTRY_FILE_BYTES = 16 * 1024 * 1024;

/** Folders never searched: dependency trees and hidden folders hold no registry documents and can be very large. */
function skipped(name: string): boolean {
  return name === 'node_modules' || name.startsWith('.');
}

async function readDocument(file: string): Promise<unknown> {
  const info = await stat(file);
  if (info.size > MAX_REGISTRY_FILE_BYTES) throw new RangeError(`larger than ${MAX_REGISTRY_FILE_BYTES} bytes`);
  return JSON.parse(await readFile(file, 'utf8'));
}

async function collect(dir: string, out: string[], depth: number): Promise<void> {
  if (depth > 32) return;
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipped(entry.name)) await collect(path, out, depth + 1);
    }
    else if (entry.isFile() && SUFFIXES.some((s) => entry.name.endsWith(s))) out.push(path);
  }
}

/**
 * Loads every `*.oad.json`, `*.oadcatalog.json` and `*.oaddesign.json` below
 * `dir`, recursively, into a new registry. Folders named `node_modules` and
 * folders whose name starts with a dot are not searched, and a file larger
 * than `MAX_REGISTRY_FILE_BYTES` is skipped. Files are added in path order, so
 * a later file with the same id and version replaces an earlier one. Rejects
 * only when `dir` itself cannot be read.
 */
export async function loadRegistryFromDirectory(dir: string, options: LoadOptions = {}): Promise<MemoryRegistry> {
  const registry = new MemoryRegistry();
  const files: string[] = [];
  await collect(dir, files, 0);
  for (const file of files) {
    try {
      const doc: unknown = await readDocument(file);
      if (!registry.tryAdd(doc)) options.onError?.(file, new TypeError('not a catalog, definition or design system with an id and a semantic version'));
    } catch (error) {
      options.onError?.(file, error);
    }
  }
  return registry;
}

/**
 * Loads several directories into one registry, in the order given, so a
 * document in a later directory replaces one with the same id and version
 * from an earlier directory. A directory that cannot be read is reported
 * through `onError` and skipped.
 */
export async function loadRegistryFromDirectories(dirs: readonly string[], options: LoadOptions = {}): Promise<MemoryRegistry> {
  const registry = new MemoryRegistry();
  for (const dir of dirs) {
    const files: string[] = [];
    try {
      await collect(dir, files, 0);
    } catch (error) {
      options.onError?.(dir, error);
      continue;
    }
    for (const file of files) {
      try {
        const doc: unknown = await readDocument(file);
        if (!registry.tryAdd(doc)) options.onError?.(file, new TypeError('not a catalog, definition or design system with an id and a semantic version'));
      } catch (error) {
        options.onError?.(file, error);
      }
    }
  }
  return registry;
}

export * from './index.ts';
