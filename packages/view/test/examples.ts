/**
 * Loads the example apps that declare a visual surface on a host with a
 * manual clock, scripted providers answering from each example's
 * sample-data.json (and listing the records it gives under `$records`), an
 * approver that approves everything, and the sandbox's
 * code runner when it can be created here.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, capabilityContract, check } from '@openappdefinition/core';
import type { Definition, Linked } from '@openappdefinition/core';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { App, CodeRunner, HostConfig } from '@openappdefinition/runtime';
import { FakeProvider, alice, approveAll, readJson, repo } from './helpers.ts';

export const examplesDir = join(repo, 'examples');

/** Example folders whose definition declares a visual surface. */
export function visualExamples(): string[] {
  if (!existsSync(examplesDir)) return [];
  return readdirSync(examplesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(examplesDir, e.name, `${e.name}.oad.json`)))
    .map((e) => e.name)
    .filter((name) => (readJson(join(examplesDir, name, `${name}.oad.json`)) as Definition).surfaces?.visual !== undefined)
    .sort();
}

export function exampleRegistry(): MemoryRegistry {
  const reg = new MemoryRegistry();
  const add = (dir: string, suffix: string[]): void => {
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir).sort()) if (suffix.some((s) => f.endsWith(s))) reg.tryAdd(readJson(join(dir, f)));
  };
  add(join(repo, 'catalogs/core'), ['.oadcatalog.json', '.oaddesign.json']);
  add(join(examplesDir, 'catalogs'), ['.oadcatalog.json', '.oaddesign.json']);
  if (existsSync(examplesDir)) for (const e of readdirSync(examplesDir, { withFileTypes: true })) if (e.isDirectory()) add(join(examplesDir, e.name), ['.oad.json']);
  return reg;
}

let runnerPromise: Promise<(CodeRunner & { dispose(): void }) | undefined> | undefined;

/** The sandbox's runner, shared by the example tests, when it can be created here. */
export function codeRunner(): Promise<(CodeRunner & { dispose(): void }) | undefined> {
  runnerPromise ??= (async () => {
    try {
      const specifier = '@openappdefinition/sandbox';
      const mod = (await import(specifier)) as { createCodeRunner(): Promise<CodeRunner & { dispose(): void }> };
      return await mod.createCodeRunner();
    } catch {
      return undefined;
    }
  })();
  return runnerPromise;
}

export interface LoadedExample {
  name: string;
  app: App;
  host: Host;
  clock: ManualClock;
  definition: Definition;
  providers: FakeProvider[];
}

/**
 * One page of the records a sample gives under `$records`, as a records
 * provider lists them: those that pass every eq, ne, in and contains
 * condition (contains ignoring letter case), ordered by the sort keys (null first, then by value), ties in
 * the order given, paged by an offset carried in the cursor.
 */
function listRecords(records: Record<string, unknown>[], input: Record<string, unknown>): unknown {
  const filter = (Array.isArray(input['filter']) ? input['filter'] : []) as { field: string; op: string; value: unknown }[];
  const sort = (Array.isArray(input['sort']) ? input['sort'] : []) as { field: string; direction: string }[];
  const passes = (r: Record<string, unknown>): boolean =>
    filter.every((c) => {
      const v = r[c.field] ?? null;
      if (c.op === 'eq') return v === c.value;
      if (c.op === 'ne') return v !== c.value;
      if (c.op === 'in') return Array.isArray(c.value) && c.value.includes(v);
      if (c.op === 'contains') return typeof v === 'string' && typeof c.value === 'string' && v.toLowerCase().includes(c.value.toLowerCase());
      return false;
    });
  const order = (a: unknown, b: unknown): number => (a === b ? 0 : a === null || a === undefined ? -1 : b === null || b === undefined ? 1 : (a as string) < (b as string) ? -1 : 1);
  const found = records.filter(passes).sort((a, b) => {
    for (const k of sort) {
      const c = order(a[k.field], b[k.field]);
      if (c !== 0) return k.direction === 'desc' ? -c : c;
    }
    return 0;
  });
  const limit = typeof input['limit'] === 'number' ? input['limit'] : 50;
  const from = typeof input['cursor'] === 'string' ? Number(input['cursor'].slice('offset-'.length)) : 0;
  const items = found.slice(from, from + limit);
  return { items: structuredClone(items), next: from + limit < found.length ? `offset-${from + limit}` : null, total: found.length };
}

/** Host references in the examples' sample data look like `host-file://...`. */
export const isHostReference = (value: string): boolean => value.startsWith('host-file://');

export async function loadExample(name: string, config: Partial<HostConfig> = {}): Promise<LoadedExample> {
  const reg = exampleRegistry();
  const definition = readJson(join(examplesDir, name, `${name}.oad.json`)) as Definition;
  const samplePath = join(examplesDir, name, 'sample-data.json');
  const sample = (existsSync(samplePath) ? readJson(samplePath) : {}) as Record<string, Record<string, unknown>>;
  const checked = check(definition, reg);
  if (!checked.ok || checked.linked === undefined) throw new Error(`${name} does not pass check: ${checked.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.pointer}`).join('; ')}`);
  const providers: FakeProvider[] = [];
  const seen = new Set<string>();
  const visit = (linked: Linked): void => {
    for (const alias of Object.keys(linked.definition.capabilities ?? {})) {
      const m = capabilityContract(linked, alias);
      if (m === undefined) continue;
      const id = `${m.catalog.id}:${m.name}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const handlers: Record<string, (input: Record<string, unknown>) => unknown> = {};
      const records = sample[alias]?.['$records'];
      for (const op of Object.keys(m.contract.interface.operations ?? {})) {
        if (Array.isArray(records) && op === 'list') {
          handlers[op] = (input) => listRecords(records as Record<string, unknown>[], input);
          continue;
        }
        const data = sample[alias]?.[op];
        handlers[op] = () => {
          if (data === undefined) throw new Error(`no sample output for ${alias}.${op}`);
          return structuredClone(data);
        };
      }
      providers.push(new FakeProvider(`example.${alias}`, id, handlers, m.catalog.version));
    }
    for (const child of Object.values(linked.parts)) visit(child);
  };
  visit(checked.linked);
  const runner = await codeRunner();
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  const host = new Host({
    registry: reg,
    providers,
    approver: approveAll,
    clock,
    random: new SeededRandom(11),
    storage: new MemoryStorage(),
    isHostReference,
    ...(runner === undefined ? {} : { codeRunner: runner }),
    ...config,
  });
  const r = await host.load(definition, { principal: alice });
  if (!r.ok) throw new Error(`${name} did not load: ${r.error.message}`);
  await r.app.settled();
  await r.app.open('visual');
  await r.app.settled();
  return { name, app: r.app, host, clock, definition, providers };
}
