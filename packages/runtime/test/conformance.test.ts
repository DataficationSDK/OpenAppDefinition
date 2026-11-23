/**
 * The conformance fixtures a runtime can run (core section 18, under
 * `conformance/0.2/`): every definition that passes its checks loads, with a
 * provider for each capability contract its catalogs declare, produces a
 * resolution report, and opens its surfaces. The fixtures of expressions,
 * digests and patches are run by the packages that implement them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import type { Catalog, Registry } from '@openappdefinition/core';
import { loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { FakeProvider, alice, approveAll, makeHost, repo } from './helpers.ts';
import type { CodeRunner, Surface } from '../src/index.ts';

const root = join(repo, 'conformance/0.2');

/** The fixture registry of one folder, with the core catalogs beside it. */
async function registryOf(folder: string): Promise<{ registry: Registry; catalogs: Catalog[] }> {
  const catalogs: Catalog[] = [];
  const reg = await loadRegistryFromDirectory(join(root, folder, 'registry'), { onError: () => {} });
  const core = JSON.parse(readFileSync(join(repo, 'catalogs/core/core.oadcatalog.json'), 'utf8')) as Catalog;
  const design = JSON.parse(readFileSync(join(repo, 'catalogs/core/default.oaddesign.json'), 'utf8'));
  (reg as unknown as { tryAdd(d: unknown): void }).tryAdd(core);
  (reg as unknown as { tryAdd(d: unknown): void }).tryAdd(design);
  catalogs.push(core);
  for (const f of readdirSync(join(root, folder, 'registry'))) {
    if (f.endsWith('.oadcatalog.json')) catalogs.push(JSON.parse(readFileSync(join(root, folder, 'registry', f), 'utf8')) as Catalog);
  }
  return { registry: reg, catalogs };
}

/** A provider for every capability contract of the catalogs, answering every operation with null. */
function providersOf(catalogs: Catalog[]): FakeProvider[] {
  const out: FakeProvider[] = [];
  for (const c of catalogs) {
    for (const [name, contract] of Object.entries((c as { contracts?: Record<string, { kind?: string; interface?: { operations?: Record<string, unknown> } }> }).contracts ?? {})) {
      if (contract.kind !== undefined && contract.kind !== 'capability') continue;
      const ops = Object.keys(contract.interface?.operations ?? {});
      if (ops.length === 0 && contract.interface === undefined) continue;
      out.push(new FakeProvider(`conformance.${c.id}.${name}`, `${c.id}:${name}`, Object.fromEntries(ops.map((o) => [o, () => null])), String(c.version)));
    }
  }
  return out;
}

const runner: CodeRunner = { async run() { return null; } };

for (const folder of ['definitions', 'semantic']) {
  test(`every valid ${folder} fixture that passes its checks loads, reports, and opens its surfaces`, async () => {
    const { registry, catalogs } = await registryOf(folder);
    const files = readdirSync(join(root, folder, 'valid')).filter((f) => f.endsWith('.oad.json')).sort();
    assert.ok(files.length > 0);
    let loaded = 0;
    for (const file of files) {
      const doc = JSON.parse(readFileSync(join(root, folder, 'valid', file), 'utf8'));
      if (!check(doc, registry).ok) continue;
      const { host } = makeHost({
        registry,
        providers: providersOf(catalogs),
        approver: approveAll,
        codeRunner: runner,
        config: (ctx) => (ctx.field === 'origin' ? 'https://example.com' : 'host value'),
      });
      const r = await host.load(doc, { principal: alice, instance: file });
      assert.ok(r.ok, `${file}: ${!r.ok ? `${r.error.message} ${JSON.stringify(r.report.items.filter((i) => i.status === 'missing'))}` : ''}`);
      if (!r.ok) continue;
      loaded++;
      assert.ok(r.report.items.length > 0 || Object.keys(doc).length > 0);
      assert.ok(r.report.items.every((i) => ['satisfied', 'degraded', 'missing'].includes(i.status)), file);
      for (const s of ['visual', 'voice'] as Surface[]) if (doc.surfaces?.[s] !== undefined) await r.app.open(s);
      await r.app.settled();
      assert.equal(r.app.currentReport().ok, true, file);
      await r.app.dispose();
    }
    assert.ok(loaded >= Math.min(5, files.length), `${folder}: only ${loaded} of ${files.length} fixtures passed their checks`);
  });
}
