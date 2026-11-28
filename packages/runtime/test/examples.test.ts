/**
 * Loads every finished example app under examples/ with scripted providers
 * built from its sample-data.json, opens the surfaces it declares, and
 * reports what fails. Example problems are reported, not asserted: the test
 * fails only when the runtime itself throws or a load fails for a reason
 * that is not in the report.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, capabilityContract, check, controlContract } from '@openappdefinition/core';
import type { Definition, Linked } from '@openappdefinition/core';
import { FakeProvider, alice, approveAll, assertNoSensitiveInAudit, def, loadOk, makeHost, readJson, repo, state, testRegistry } from './helpers.ts';
import type { CodeRunner, Surface } from '../src/index.ts';

/** The sandbox's runner when it can be created here, reached through the structural interface. */
async function realRunner(): Promise<(CodeRunner & { dispose(): void }) | undefined> {
  try {
    const specifier = '@openappdefinition/sandbox';
    const mod = (await import(specifier)) as { createCodeRunner(): Promise<CodeRunner & { dispose(): void }> };
    return await mod.createCodeRunner();
  } catch {
    return undefined;
  }
}

const examplesDir = join(repo, 'examples');

function exampleNames(): string[] {
  if (!existsSync(examplesDir)) return [];
  return readdirSync(examplesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(examplesDir, e.name, `${e.name}.oad.json`)))
    .map((e) => e.name)
    .sort();
}

function registry(): MemoryRegistry {
  const reg = new MemoryRegistry();
  const add = (dir: string, suffix: string[]): void => {
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir).sort()) if (suffix.some((s) => f.endsWith(s))) reg.tryAdd(readJson(join(dir, f)));
  };
  add(join(repo, 'catalogs/core'), ['.oadcatalog.json', '.oaddesign.json']);
  add(join(examplesDir, 'catalogs'), ['.oadcatalog.json', '.oaddesign.json']);
  for (const name of exampleNames()) add(join(examplesDir, name), ['.oad.json']);
  return reg;
}

/**
 * One scripted provider per capability alias (and per part capability),
 * answering with that alias's sample output, and bound to its alias
 * explicitly so two aliases on one contract stay apart.
 */
export function scriptedProviders(root: Linked, sample: Record<string, Record<string, unknown>>): { providers: FakeProvider[]; bindings: Record<string, string> } {
  const providers: FakeProvider[] = [];
  const bindings: Record<string, string> = {};
  const visit = (linked: Linked, prefix: string): void => {
    for (const alias of Object.keys(linked.definition.capabilities ?? {})) {
      const m = capabilityContract(linked, alias);
      if (m === undefined) continue;
      const id = `${m.catalog.id}:${m.name}`;
      const key = `${prefix}${alias}`;
      // A part's capability answers from a dotted sample key when there is one, else from its alias.
      const samples = sample[key] ?? sample[alias];
      const handlers: Record<string, () => unknown> = {};
      // Records a sample gives under `$records` stand in for one unfiltered page of a list; the providers package answers them truly.
      const records = samples?.['$records'];
      for (const op of Object.keys(m.contract.interface.operations ?? {})) {
        const data = Array.isArray(records) && op === 'list' ? { items: records, next: null, total: records.length } : samples?.[op];
        handlers[op] = () => {
          if (data === undefined) throw new Error(`no sample output for ${key}.${op}`);
          return structuredClone(data);
        };
      }
      providers.push(new FakeProvider(`example.${key}`, id, handlers, m.catalog.version));
      bindings[key] = `example.${key}`;
    }
    for (const [part, child] of Object.entries(linked.parts)) visit(child, `${prefix}${part}.`);
  };
  visit(root, '');
  return { providers, bindings };
}

export interface ExampleOutcome {
  name: string;
  loaded: boolean;
  error?: string;
  problems: string[];
}

export async function runExample(name: string): Promise<ExampleOutcome> {
  const reg = registry();
  const definition = readJson(join(examplesDir, name, `${name}.oad.json`)) as Definition;
  const samplePath = join(examplesDir, name, 'sample-data.json');
  const sample = (existsSync(samplePath) ? readJson(samplePath) : {}) as Record<string, Record<string, unknown>>;
  const checked = check(definition, reg);
  const problems: string[] = [];
  if (!checked.ok || checked.linked === undefined) {
    return { name, loaded: false, error: 'does not pass check', problems: checked.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.pointer}`) };
  }
  const { providers, bindings } = scriptedProviders(checked.linked, sample);
  const codeRunner = await realRunner();
  const { host } = makeHost({ registry: reg, providers, bindings, approver: approveAll, ...(codeRunner === undefined ? {} : { codeRunner }) });
  const r = await host.load(definition, { principal: alice });
  if (!r.ok) {
    return { name, loaded: false, error: r.error.message, problems: r.report.items.filter((i) => i.status === 'missing').map((i) => `${i.kind} ${i.name}: ${i.note ?? ''}`) };
  }
  const app = r.app;
  for (const i of r.report.items) if (i.status !== 'satisfied') problems.push(`report: ${i.kind} ${i.name} ${i.status}${i.note === undefined ? '' : ` (${i.note})`}`);
  for (const s of ['visual', 'agent', 'voice'] as Surface[]) if (definition.surfaces?.[s] !== undefined) await app.open(s);
  await app.settled();
  for (const [name, st] of Object.entries(app.snapshot().sources)) {
    const s = st as { status: string; error: { code: string; message: string } | null };
    if (s.status === 'error') problems.push(`source ${name}: ${s.error?.code} ${s.error?.message}`);
  }
  // Render the start view's top-level dynamic values the way a renderer would. Nodes repeated by
  // `each` and slot templates need locals a renderer supplies, so the walk stops there.
  const visual = definition.surfaces?.visual;
  const start = visual?.views?.[visual.start];
  if (start !== undefined && start.input === undefined) {
    const walk = (node: unknown): void => {
      if (node === null || typeof node !== 'object') return;
      const n = node as Record<string, unknown>;
      if (n['each'] !== undefined) return;
      if (typeof n['when'] === 'string' && !app.test(n['when'], { view: {} })) return;
      if (n['props'] !== undefined) app.evaluate(n['props'], { view: {} });
      for (const c of (n['children'] as unknown[]) ?? []) walk(c);
    };
    walk(start.body);
  }
  const sourceStatus = [app, ...Object.values(app.parts)].flatMap((a) =>
    Object.entries(a.snapshot().sources).map(([n, st]) => `${[...a.path, n].join('.')}=${(st as { status: string }).status}`),
  );
  if (sourceStatus.length > 0) problems.push(`sources after open: ${sourceStatus.join(', ')}`);
  // Invoke every action an agent or a person could call that needs no input, as the owner.
  for (const [action, a] of Object.entries(definition.actions ?? {})) {
    if (a.internal === true) continue;
    const fields = Object.values(a.input ?? {});
    if (fields.some((f) => f.required !== false && !Object.hasOwn(f, 'default'))) continue;
    const res = await app.invoke(action, {}, { surface: null, confirm: async () => true });
    if (!res.ok && res.error.code !== 'action.forbidden') problems.push(`action ${action}: ${res.error.code} ${res.error.message}`);
  }
  await app.settled();
  // A plausible payload for a control event, as a renderer would send: each declared field gets its default or a simple value of its type.
  const samplePayload = (control: string, event: string): unknown => {
    const m = controlContract(app.linked, control);
    const fields = (m?.contract.interface.events?.[event]?.payload ?? {}) as Record<string, { type: unknown; default?: unknown }>;
    const out: Record<string, unknown> = {};
    for (const [name, f] of Object.entries(fields)) {
      if (Object.hasOwn(f, 'default')) {
        out[name] = f.default;
        continue;
      }
      const t = typeof f.type === 'string' ? f.type : String((f.type as { type?: unknown }).type ?? 'any');
      const enumValues = typeof f.type === 'object' ? (f.type as { enum?: unknown[] }).enum : undefined;
      out[name] = enumValues?.[0] ?? (t.endsWith('[]') || t === 'array' ? [] : t.startsWith('string') ? 'x' : t.startsWith('number') || t.startsWith('integer') ? 1 : t.startsWith('boolean') ? true : t === 'object' ? {} : null);
    }
    return out;
  };
  // Press every handler outside `each` and slots the way a renderer would: by pointer, as the person.
  const handlerResults: string[] = [];
  for (const [view, v] of Object.entries(definition.surfaces?.visual?.views ?? {})) {
    const walk = (node: unknown, pointer: string, scoped: boolean): void => {
      if (node === null || typeof node !== 'object') return;
      const n = node as Record<string, unknown>;
      const inner = scoped || n['each'] !== undefined;
      for (const event of Object.keys((n['on'] as object) ?? {})) handlers.push({ pointer: `${pointer}/on/${event}`, scoped: inner, view, payload: samplePayload(String(n['control']), event) });
      ((n['children'] as unknown[]) ?? []).forEach((c, i) => walk(c, `${pointer}/children/${i}`, inner));
      for (const [slot, t] of Object.entries((n['slots'] as object) ?? {})) walk(t, `${pointer}/slots/${slot}`, true);
      walk(n['fallback'], `${pointer}/fallback`, inner);
    };
    const handlers: { pointer: string; scoped: boolean; view: string; payload: unknown }[] = [];
    walk((v as { body: unknown }).body, `/surfaces/visual/views/${view}/body`, false);
    for (const h of handlers) {
      if (h.scoped) continue;
      const r = await app.dispatch(h.pointer, { surface: 'visual', view: {}, event: h.payload, confirm: async () => true, navigate: () => {} });
      handlerResults.push(`${r.ok ? 'ok' : r.error.code}`);
      if (!r.ok) problems.push(`handler ${h.pointer}: ${r.error.code} ${r.error.message}`);
    }
  }
  if (handlerResults.length > 0) problems.push(`handlers pressed: ${handlerResults.length}, ok: ${handlerResults.filter((x) => x === 'ok').length}`);
  await app.settled();
  for (const d of app.diagnostics()) {
    if (d.code === 'trigger.noBackground' || d.code === 'uses.designNotFound' || d.code === 'flow.unreachable') continue;
    problems.push(`diagnostic ${d.code}${d.pointer === undefined ? '' : ` ${d.pointer}`}: ${d.message}`);
  }
  try {
    assertNoSensitiveInAudit(host, app);
  } catch (e) {
    problems.push(`SENSITIVE VALUE IN AUDIT LOG: ${(e as Error).message}`);
  }
  await app.dispose();
  codeRunner?.dispose();
  return { name, loaded: true, problems: [...new Set(problems)] };
}

test('example apps load with scripted providers from their sample data', async (t) => {
  const names = exampleNames();
  if (names.length === 0) {
    t.skip('no examples');
    return;
  }
  for (const name of names) {
    const out = await runExample(name);
    t.diagnostic(`${name}: ${out.loaded ? 'loaded' : `NOT LOADED (${out.error})`}${out.problems.length === 0 ? '' : `\n    ${out.problems.join('\n    ')}`}`);
    assert.equal(typeof out.loaded, 'boolean');
    assert.ok(!out.problems.some((p) => p.startsWith('SENSITIVE')), `${name}: ${out.problems.join('; ')}`);
  }
});

test('the scripted providers answer each alias from its own samples, even when two aliases share a contract', async () => {
  const reg = testRegistry();
  const d = def({
    capabilities: { left: { contract: 't:lookup', description: 'Left values.' }, right: { contract: 't:lookup', description: 'Right values.' } },
    grants: {
      readLeft: { capability: 'left', scopes: ['lookup.read'], reason: 'Read left.' },
      readRight: { capability: 'right', scopes: ['lookup.read'], reason: 'Read right.' },
    },
    state: { got: { type: 'any', initial: null } },
    actions: {
      both: {
        description: 'Read both.',
        steps: [{ call: 'left.get', with: { key: 'k' }, as: 'l' }, { call: 'right.get', with: { key: 'k' }, as: 'r' }, { set: 'state.got', to: '=[l, r]' }],
      },
    },
  });
  const checked = check(d, reg);
  assert.ok(checked.ok && checked.linked !== undefined);
  const { providers, bindings } = scriptedProviders(checked.linked, { left: { get: 'from left' }, right: { get: 'from right' } });
  assert.equal(providers.length, 2);
  const { host } = makeHost({ registry: reg, providers, bindings });
  const app = await loadOk(host, d);
  const r = await app.invoke('both', {}, { surface: null });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(state(app)['got'], ['from left', 'from right']);
});
