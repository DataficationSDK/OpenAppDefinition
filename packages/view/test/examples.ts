/**
 * Loads the example apps that declare a visual surface on a host with a
 * manual clock, scripted providers answering from each example's
 * sample-data.json, an approver that approves everything, and the sandbox's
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
      const handlers: Record<string, () => unknown> = {};
      for (const op of Object.keys(m.contract.interface.operations ?? {})) {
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
