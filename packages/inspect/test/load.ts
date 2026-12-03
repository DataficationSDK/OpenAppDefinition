/** Test helpers: a registry of every catalog, example and fixture in the repository. */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRegistry, link, loadRegistryFromDirectory } from '@openappdefinition/core/node';
import type { Definition, Linked } from '@openappdefinition/core';

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

let cached: MemoryRegistry | undefined;

export async function registry(): Promise<MemoryRegistry> {
  if (cached !== undefined) return cached;
  const reg = new MemoryRegistry();
  for (const dir of ['catalogs', 'examples', 'conformance/0.2/semantic/registry']) {
    const r = await loadRegistryFromDirectory(join(repo, dir));
    for (const doc of r.documents()) reg.tryAdd(doc);
  }
  cached = reg;
  return reg;
}

/** Links a definition against the repository's documents and some more, such as a catalog or part written for one test. */
export async function linkWith(def: unknown, extra: unknown[]): Promise<Linked> {
  const reg = new MemoryRegistry();
  for (const doc of (await registry()).documents()) reg.tryAdd(doc);
  for (const doc of extra) reg.add(doc as never);
  const { linked } = link(def as Definition, reg);
  if (linked === undefined) throw new Error('could not link');
  return linked;
}

export function readDefinition(path: string): Definition {
  return JSON.parse(readFileSync(path, 'utf8')) as Definition;
}

export async function linkDefinition(def: Definition): Promise<Linked> {
  const { linked } = link(def, await registry());
  if (linked === undefined) throw new Error('could not link');
  return linked;
}

/**
 * The valid structural fixtures under conformance/0.2/definitions/valid/
 * that have no golden files, and why: they are valid documents but refer to
 * catalogs or definitions the repository does not hold, or call operations
 * of those catalogs without the inputs the repository's versions need, so
 * they do not pass `check` here. Every other fixture there has golden files.
 * `test/golden.test.ts` fails when a fixture moves from one group to the
 * other, so neither list can drift silently.
 */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  'catalog-types.oad.json': 'its catalog com.example.finance ^1.3.0 is not in the repository',
  'full-metadata.oad.json': 'its catalog com.example.legacy-controls is not in the repository',
  'grant-operations.oad.json': 'its definition com.example.budget is not in the repository',
  'parts.oad.json': 'its definitions com.example.budget and com.example.packing are not in the repository',
  'state-kinds.oad.json': 'it calls bank.getBalance without the accountId the repository’s finance catalog requires',
  'step-failure-handling.oad.json': 'it calls bank.getBalance without the accountId the repository’s finance catalog requires',
  'view-state.oad.json': 'it calls bank.getBalance without the accountId the repository’s finance catalog requires',
  'visual.oad.json': 'its catalog com.example.charts is not in the repository',
};

/** The example apps, each of which must pass `check` and has golden files. */
export const EXAMPLES: readonly string[] = ['book-club', 'component-gallery', 'expense-agent', 'five-in-a-row', 'front-desk', 'goal', 'grid-sketch', 'orrery', 'purchase-approval', 'rosette', 'site-inspection', 'slide', 'stackfall', 'support-dashboard', 'support-dashboard-premium', 'table-for-two', 'trip-planner', 'trip-savings', 'word-game'];

/**
 * Definitions with golden files: every semantic fixture, every structural
 * fixture not in `LEFT_OUT`, and every example app.
 */
export async function goldenSubjects(): Promise<{ name: string; path: string }[]> {
  const out: { name: string; path: string }[] = [];
  const valid = join(repo, 'conformance/0.2/semantic/valid');
  for (const file of readdirSync(valid).sort()) if (file.endsWith('.oad.json')) out.push({ name: `semantic-${file.replace('.oad.json', '')}`, path: join(valid, file) });
  const structural = join(repo, 'conformance/0.2/definitions/valid');
  for (const file of readdirSync(structural).sort()) {
    if (file.endsWith('.oad.json') && !Object.hasOwn(LEFT_OUT, file)) out.push({ name: `definition-${file.replace('.oad.json', '')}`, path: join(structural, file) });
  }
  for (const dir of EXAMPLES) out.push({ name: `example-${dir}`, path: join(repo, 'examples', dir, `${dir}.oad.json`) });
  return out;
}
