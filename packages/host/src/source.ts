/**
 * Loading an app from files on disk: the definition, the registry it is
 * checked against, and the sample document for scripted providers.
 *
 * The registry holds, in this order (a later document replaces an earlier
 * one with the same id and version): the core catalog directory, the files
 * directly in the definition's folder, a `catalogs` folder beside the
 * definition's folder when there is one, the directories in `registry`, and
 * the local files named by a relative `source` hint of a `uses.definitions`
 * entry. The definition's own folder is not searched below its top level,
 * so running a definition kept in a large folder (a home directory) does
 * not read everything under it.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Definition, Diagnostic, Linked } from '@openappdefinition/core';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectories } from '@openappdefinition/core/node';
import { treeBindings, validateSample } from '@openappdefinition/providers';
import type { SampleDocument } from '@openappdefinition/providers';
import type { Principal } from '@openappdefinition/runtime';
import { HostError, messageOf } from './errors.ts';

export interface AppSource {
  /** Path of the definition file. */
  definition: string;
  /** Extra directories searched for catalogs, design systems and included definitions. The core catalog directory and the definition's own folder are always searched. */
  registry?: string[];
  /** Path of a sample document for scripted providers, or false for none. Default: `sample-data.json` beside the definition when it exists. */
  sample?: string | false;
  /** Directory for state, grants and the audit log. Default: `.oad` in the working directory. */
  data?: string;
  /** Who is using the app. Default `{ id: 'local-user', name: 'You' }`. */
  person?: { id: string; name?: string };
  /**
   * Capabilities to leave unbound, by alias (or `part.alias` for a part's own
   * capability), as on a device that lacks them: `capabilities.<alias>.available`
   * is false, and leaving out a required one fails the load.
   */
  without?: string[];
}

/** An app read from disk and checked, ready to be loaded on a host. */
export interface LoadedSource {
  /** Absolute path of the definition file. */
  path: string;
  definition: Definition;
  linked: Linked;
  registry: MemoryRegistry;
  /** The sample document, or undefined when none is used. */
  sample: SampleDocument | undefined;
  /** Absolute path of the sample document in use. */
  samplePath?: string;
  /** Absolute path of the data directory. */
  dataDir: string;
  person: Principal;
  /** Capabilities left unbound, as `AppSource.without` named them. */
  without: string[];
  /** Problems that did not stop the load: unreadable registry files, sample entries that do not fit. */
  warnings: string[];
  /** Warnings of the definition's checks. */
  diagnostics: Diagnostic[];
}

const SUFFIXES = ['.oad.json', '.oadcatalog.json', '.oaddesign.json'];
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
const MAX_SOURCE_HINTS = 32;

export const DEFAULT_PERSON = Object.freeze({ id: 'local-user', name: 'You' });

/** The person principal for `AppSource.person`. */
export function personOf(person: AppSource['person']): Principal {
  const p = person ?? DEFAULT_PERSON;
  if (p === null || typeof p !== 'object' || typeof p.id !== 'string' || p.id.trim() === '' || p.id.length > 200) {
    throw new HostError('host.options', 'person needs an id: a non-empty text of at most 200 characters.');
  }
  if (p.name !== undefined && (typeof p.name !== 'string' || p.name.length > 200)) throw new HostError('host.options', "person's name must be a text of at most 200 characters.");
  return { id: p.id, kind: 'person', ...(p.name === undefined ? {} : { name: p.name }), roles: [], onBehalfOf: null };
}

async function readJsonFile(path: string, what: string, code: 'host.definition' | 'host.sample'): Promise<unknown> {
  let s;
  try {
    s = await stat(path);
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === 'ENOENT';
    throw new HostError(code, missing ? `The ${what} ${path} does not exist.` : `The ${what} ${path} could not be read: ${messageOf(e)}`, { cause: e });
  }
  if (!s.isFile()) throw new HostError(code, `The ${what} ${path} is not a file.`);
  if (s.size > MAX_DOCUMENT_BYTES) throw new HostError(code, `The ${what} ${path} is larger than ${MAX_DOCUMENT_BYTES} bytes.`);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
  } catch (e) {
    throw new HostError(code, `The ${what} ${path} could not be read as UTF-8 text: ${messageOf(e)}`, { cause: e });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new HostError(code, `The ${what} ${path} is not valid JSON: ${messageOf(e)}`, { cause: e });
  }
}

async function addTopLevel(registry: MemoryRegistry, dir: string, warnings: string[]): Promise<void> {
  let names: string[];
  try {
    names = (await readdir(dir)).sort();
  } catch (e) {
    warnings.push(`the folder ${dir} could not be read: ${messageOf(e)}`);
    return;
  }
  for (const name of names) {
    if (!SUFFIXES.some((s) => name.endsWith(s))) continue;
    const path = join(dir, name);
    try {
      const s = await stat(path);
      if (!s.isFile() || s.size > MAX_DOCUMENT_BYTES) continue;
      if (!registry.tryAdd(JSON.parse(await readFile(path, 'utf8')) as unknown)) warnings.push(`${path} is not a catalog, definition or design system with an id and a version`);
    } catch (e) {
      warnings.push(`${path} could not be read: ${messageOf(e)}`);
    }
  }
}

/** Adds the files named by relative `source` hints of `uses.definitions`, following the hints of what they add. */
async function addSourceHints(registry: MemoryRegistry, definition: unknown, base: string, warnings: string[]): Promise<void> {
  const seen = new Set<string>();
  const queue: { doc: unknown; base: string }[] = [{ doc: definition, base }];
  while (queue.length > 0 && seen.size < MAX_SOURCE_HINTS) {
    const { doc, base: dir } = queue.shift()!;
    const defs = (doc as { uses?: { definitions?: unknown } } | null)?.uses?.definitions;
    if (defs === null || typeof defs !== 'object') continue;
    for (const ref of Object.values(defs as Record<string, unknown>)) {
      const source = (ref as { source?: unknown } | null)?.source;
      // Only a relative reference to a definition file; anything with a scheme is a fetch this host does not make.
      if (typeof source !== 'string' || source === '' || /^[a-z][a-z0-9+.-]*:/i.test(source) || isAbsolute(source) || !source.endsWith('.oad.json')) continue;
      let decoded: string;
      try {
        decoded = decodeURIComponent(source);
      } catch {
        continue;
      }
      const path = resolve(dir, decoded);
      if (seen.has(path) || seen.size >= MAX_SOURCE_HINTS) continue;
      seen.add(path);
      try {
        const s = statSync(path);
        if (!s.isFile() || s.size > MAX_DOCUMENT_BYTES) continue;
        const included = JSON.parse(await readFile(path, 'utf8')) as unknown;
        if (registry.tryAdd(included)) queue.push({ doc: included, base: dirname(path) });
        else warnings.push(`${path} is not a definition with an id and a version`);
      } catch (e) {
        warnings.push(`the included definition ${path} could not be read: ${messageOf(e)}`);
      }
    }
  }
}

/** Builds the registry for a definition at `path`. Throws `host.registry` for a listed directory that cannot be read. */
export async function buildRegistry(path: string, definition: unknown, extra: readonly string[], warnings: string[]): Promise<MemoryRegistry> {
  const listed = extra.map((d) => resolve(d));
  for (const dir of listed) {
    try {
      const s = await stat(dir);
      if (!s.isDirectory()) throw new Error('it is not a directory');
      await readdir(dir);
    } catch (e) {
      throw new HostError('host.registry', `The registry directory ${dir} could not be read: ${messageOf(e)}`, { cause: e });
    }
  }
  const folder = dirname(path);
  const catalogs = join(dirname(folder), 'catalogs');
  const before = [CORE_CATALOG_DIRECTORY];
  let core: MemoryRegistry;
  try {
    core = await loadRegistryFromDirectories(before, { onError: (file, e) => warnings.push(`${file} could not be read: ${messageOf(e)}`) });
  } catch (e) {
    throw new HostError('host.registry', `The core catalog could not be read: ${messageOf(e)}`, { cause: e });
  }
  const registry = new MemoryRegistry();
  const copy = (from: MemoryRegistry): void => {
    for (const doc of from.documents()) registry.tryAdd(doc);
  };
  copy(core);
  await addTopLevel(registry, folder, warnings);
  const after: string[] = [];
  if (existsSync(catalogs) && statSync(catalogs).isDirectory() && resolve(catalogs) !== resolve(folder)) after.push(catalogs);
  after.push(...listed);
  if (after.length > 0) copy(await loadRegistryFromDirectories(after, { onError: (file, e) => warnings.push(`${file} could not be read: ${messageOf(e)}`) }));
  await addSourceHints(registry, definition, folder, warnings);
  return registry;
}

function describeDiagnostics(diagnostics: readonly Diagnostic[]): string {
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const shown = (errors.length > 0 ? errors : diagnostics).slice(0, 20);
  const lines = shown.map((d) => `  ${d.code} at ${d.pointer === '' ? '(the document)' : d.pointer}: ${d.message}`);
  const more = (errors.length > 0 ? errors : diagnostics).length - shown.length;
  if (more > 0) lines.push(`  and ${more} more`);
  return lines.join('\n');
}

const CAPABILITY_NAME = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*){0,16}$/;

function readWithout(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64 || !value.every((n) => typeof n === 'string' && n.length <= 256 && CAPABILITY_NAME.test(n))) {
    throw new HostError('host.options', 'without must be a list of capability aliases, such as camera, or part.alias for a part.');
  }
  return [...new Set(value as string[])];
}

/** Reads and checks an app from disk. Every failure is a `HostError` with a message a person can act on. */
export async function loadSource(source: AppSource): Promise<LoadedSource> {
  if (source === null || typeof source !== 'object' || typeof source.definition !== 'string' || source.definition === '') {
    throw new HostError('host.options', 'Name the definition file to run.');
  }
  if (source.registry !== undefined && (!Array.isArray(source.registry) || !source.registry.every((d) => typeof d === 'string' && d !== ''))) {
    throw new HostError('host.options', 'registry must be a list of directory paths.');
  }
  if (source.sample !== undefined && source.sample !== false && (typeof source.sample !== 'string' || source.sample === '')) {
    throw new HostError('host.options', 'sample must be the path of a sample document, or false for none.');
  }
  if (source.data !== undefined && (typeof source.data !== 'string' || source.data === '')) throw new HostError('host.options', 'data must be a directory path.');
  const without = readWithout(source.without);
  const person = personOf(source.person);
  const path = resolve(source.definition);
  const definition = await readJsonFile(path, 'definition file', 'host.definition');
  if (definition === null || typeof definition !== 'object' || Array.isArray(definition)) throw new HostError('host.definition', `The definition file ${path} does not hold a definition object.`);
  const warnings: string[] = [];
  const registry = await buildRegistry(path, definition, source.registry ?? [], warnings);

  let sample: SampleDocument | undefined;
  let samplePath: string | undefined;
  if (source.sample !== false) {
    const explicit = typeof source.sample === 'string';
    const candidate = explicit ? resolve(source.sample as string) : join(dirname(path), 'sample-data.json');
    if (explicit || existsSync(candidate)) {
      const value = await readJsonFile(candidate, 'sample document', 'host.sample');
      if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new HostError('host.sample', `The sample document ${candidate} does not hold an object.`);
      sample = value as SampleDocument;
      samplePath = candidate;
    }
  }

  let checked: ReturnType<typeof check>;
  try {
    checked = check(definition, registry);
  } catch (e) {
    throw new HostError('host.definition', `The definition ${path} could not be checked: ${messageOf(e)}`, { cause: e });
  }
  if (!checked.ok || checked.linked === undefined) {
    throw new HostError('host.definition', `The definition ${path} does not pass its checks:\n${describeDiagnostics(checked.diagnostics)}`, { diagnostics: checked.diagnostics });
  }
  const linked = checked.linked;
  const declared = treeBindings(linked).map((b) => [...b.path, b.alias].join('.'));
  for (const name of without) {
    const known = name.includes('.') ? declared.includes(name) : declared.some((d) => d === name || d.endsWith(`.${name}`));
    if (!known) throw new HostError('host.options', `without names ${name}, which is not a capability of this app. It declares: ${declared.length === 0 ? 'none' : declared.join(', ')}.`);
  }
  if (sample !== undefined) {
    for (const p of validateSample(linked, sample)) warnings.push(`sample document: ${p.path === '' ? '' : `${p.path}: `}${p.message}`);
  }
  return {
    path,
    definition: linked.definition,
    linked,
    registry,
    sample,
    ...(samplePath === undefined ? {} : { samplePath }),
    dataDir: resolve(source.data ?? '.oad'),
    person,
    without,
    warnings,
    diagnostics: checked.diagnostics.filter((d) => d.severity !== 'error'),
  };
}
