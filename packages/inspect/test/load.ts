/** Test helpers: a registry of every catalog, example and fixture in the repository. */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRegistry, check, link, loadRegistryFromDirectory } from '@openappdefinition/core/node';
import type { Definition, Linked } from '@openappdefinition/core';

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

let cached: MemoryRegistry | undefined;

export async function registry(): Promise<MemoryRegistry> {
  if (cached !== undefined) return cached;
  const reg = new MemoryRegistry();
  for (const dir of ['catalogs', 'examples', 'conformance/0.1/semantic/registry']) {
    const r = await loadRegistryFromDirectory(join(repo, dir));
    for (const doc of r.documents()) reg.tryAdd(doc);
  }
  cached = reg;
  return reg;
}

export function readDefinition(path: string): Definition {
  return JSON.parse(readFileSync(path, 'utf8')) as Definition;
}

export async function linkDefinition(def: Definition): Promise<Linked> {
  const { linked } = link(def, await registry());
  if (linked === undefined) throw new Error('could not link');
  return linked;
}

/** Definitions with golden files: the semantic fixtures, and every example that passes `check`. */
export async function goldenSubjects(): Promise<{ name: string; path: string }[]> {
  const out: { name: string; path: string }[] = [];
  const valid = join(repo, 'conformance/0.1/semantic/valid');
  for (const file of readdirSync(valid).sort()) if (file.endsWith('.oad.json')) out.push({ name: `semantic-${file.replace('.oad.json', '')}`, path: join(valid, file) });
  const examples = join(repo, 'examples');
  const reg = await registry();
  for (const dir of readdirSync(examples).sort()) {
    const path = join(examples, dir, `${dir}.oad.json`);
    if (!existsSync(path)) continue;
    if (check(readDefinition(path), reg).ok) out.push({ name: `example-${dir}`, path });
  }
  return out;
}
