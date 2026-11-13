/**
 * Loads every example app on a host with `providersFor` and the example's
 * own sample data, the way a demo host would, opens the surfaces it
 * declares, and reports sourced entries that end in error.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import { Host, ManualClock, SeededRandom } from '@openappdefinition/runtime';
import type { App, ApprovalRequest, Approver, CodeRunner, Decision, Surface } from '@openappdefinition/runtime';
import { providersFor } from '../src/index.ts';
import { readSampleBeside } from '../src/node.ts';
import { EXAMPLES, alice, counter, exampleRegistry, readJson, repo } from './helpers.ts';

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

/** The sandbox's runner, reached by name so this package needs no dependency on it. */
async function codeRunner(): Promise<(CodeRunner & { dispose(): void }) | undefined> {
  try {
    const specifier = '@openappdefinition/sandbox';
    const mod = (await import(specifier)) as { createCodeRunner(): Promise<CodeRunner & { dispose(): void }> };
    return await mod.createCodeRunner();
  } catch {
    return undefined;
  }
}

function sourceErrors(app: App): string[] {
  const out: string[] = [];
  const visit = (a: App): void => {
    for (const [name, st] of Object.entries(a.snapshot().sources)) {
      const s = st as { status: string; error?: { code: string; message: string } | null };
      if (s.status === 'error') out.push(`${[...a.path, name].join('.')}: ${s.error?.code} ${s.error?.message}`);
    }
    for (const p of Object.values(a.parts)) visit(p);
  };
  visit(app);
  return out;
}

for (const name of EXAMPLES) {
  test(`example ${name} loads with providersFor and its sample data`, async (t) => {
    const registry = exampleRegistry();
    const path = join(repo, `examples/${name}/${name}.oad.json`);
    const definition = readJson(path) as { code?: Record<string, unknown>; surfaces?: Record<string, unknown> };
    const linked = check(definition, registry).linked;
    assert.ok(linked !== undefined, `${name} does not link`);
    const clock = new ManualClock('2026-11-12T09:00:00Z');
    const set = providersFor(linked, { clock, newId: counter(name), sample: readSampleBeside(path) });
    const runner = definition.code === undefined ? undefined : await codeRunner();
    if (definition.code !== undefined) assert.ok(runner !== undefined, 'the sandbox code runner is not available');
    const host = new Host({
      registry,
      providers: set.providers,
      approver: approveAll,
      clock,
      random: new SeededRandom(1),
      isHostReference: set.isHostReference,
      ...(runner === undefined ? {} : { codeRunner: runner }),
    });
    try {
      const r = await host.load(definition, { principal: alice });
      assert.ok(r.ok, r.ok ? '' : `${r.error.code} ${r.error.message}: ${JSON.stringify(r.report.items.filter((i) => i.status === 'missing'))}`);
      const app = r.app;
      t.diagnostic(`providers: ${app.report.items.filter((i) => i.kind === 'capability').map((i) => `${i.name}=${(i.detail as { provider?: string } | undefined)?.provider ?? 'none'}`).join(', ') || 'none'}`);
      for (const item of app.report.items) if (item.status !== 'satisfied') t.diagnostic(`report: ${item.kind} ${item.name} ${item.status}${item.note === undefined ? '' : ` (${item.note})`}`);
      for (const s of ['visual', 'agent', 'voice'] as Surface[]) if (definition.surfaces?.[s] !== undefined) await app.open(s);
      await app.settled();
      const errors = sourceErrors(app);
      t.diagnostic(errors.length === 0 ? 'sourced entries: no errors' : `sourced entries in error: ${errors.join('; ')}`);
      t.diagnostic(`scripted calls: ${set.scripted.calls().map((c) => `${c.alias}.${c.operation}${c.ok ? '' : ' (failed)'}`).join(', ') || 'none'}`);
      await app.dispose();
    } finally {
      runner?.dispose();
    }
  });
}
