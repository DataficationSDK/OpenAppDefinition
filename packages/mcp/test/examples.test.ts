/**
 * The example apps with agent surfaces, loaded with scripted providers from
 * their sample data and used by an agent over MCP.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { capabilityContract, check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { agentManifest } from '@openappdefinition/inspect';
import type { App, ConfirmRequest, HostConfig, Host, Principal } from '@openappdefinition/runtime';
import { toolNameOf } from '../src/index.ts';
import { FakeProvider, agentFor, agentSession, alice, connect, errorOf, guardedApp, makeHost, needles, readJson, readText, registry, repo, ticks } from './helpers.ts';
import type { Session } from './helpers.ts';

const EXAMPLES = ['expense-agent', 'trip-savings', 'purchase-approval', 'support-dashboard'];

async function loadExample(name: string, config: Partial<HostConfig> = {}): Promise<{ host: Host; app: App; definition: Definition }> {
  const definition = readJson(join(repo, 'examples', name, `${name}.oad.json`)) as Definition;
  const samplePath = join(repo, 'examples', name, 'sample-data.json');
  const sample = (existsSync(samplePath) ? readJson(samplePath) : {}) as Record<string, Record<string, unknown>>;
  const checked = check(definition, registry());
  assert.ok(checked.ok && checked.linked !== undefined, `${name} passes check`);
  const providers: FakeProvider[] = [];
  for (const alias of Object.keys(definition.capabilities ?? {})) {
    const m = capabilityContract(checked.linked!, alias);
    if (m === undefined) continue;
    const handlers: Record<string, () => unknown> = {};
    // Records a sample gives under `$records` stand in for one unfiltered page of a list; the providers package answers them truly.
    const records = sample[alias]?.['$records'];
    // Starting data under `$demo` stands in the same way: its transactions, policy and claims as fixed answers.
    const demo = (sample[alias]?.['$demo'] ?? {}) as Record<string, unknown>;
    const fromDemo: Record<string, unknown> = { listTransactions: demo['transactions'], getPolicy: demo['policy'], listClaims: demo['claims'] };
    for (const op of Object.keys(m.contract.interface.operations ?? {})) {
      const data = Array.isArray(records) && op === 'list' ? { items: records, next: null, total: records.length } : (sample[alias]?.[op] ?? fromDemo[op]);
      handlers[op] = () => {
        if (data === undefined) throw new Error(`no sample output for ${alias}.${op}`);
        return structuredClone(data);
      };
    }
    providers.push(new FakeProvider(`example.${alias}`, `${m.catalog.id}:${m.name}`, handlers, m.catalog.version));
  }
  const { host } = makeHost({ providers, ...config });
  const r = await host.load(definition, { principal: alice });
  assert.ok(r.ok, `${name} loads`);
  if (!r.ok) throw new Error('unreachable');
  await r.app.open('agent');
  await r.app.settled();
  return { host, app: r.app, definition };
}

/** Values of the app's sensitive entries that are not constants written in the definition. */
function sensitiveNeedles(app: App, definition: Definition): string[] {
  const authored = JSON.stringify(definition);
  const out: string[] = [];
  for (const [entry, e] of Object.entries((definition.state ?? {}) as Record<string, { sensitive?: boolean }>)) {
    if (e.sensitive !== true) continue;
    for (const n of needles(app.snapshot().state[entry])) if (!authored.includes(JSON.stringify(n)) && !authored.includes(n)) out.push(n);
  }
  return out;
}

function assertNoNeedles(s: Session, list: string[], label: string): void {
  for (const m of s.sent) for (const n of list) assert.ok(!m.includes(n) && !m.includes(JSON.stringify(n).slice(1, -1)), `${label}: the sensitive value ${n} reached the agent`);
}

for (const name of EXAMPLES) {
  test(`${name}: an agent with full access lists, reads and calls what the surface exposes`, async () => {
    const { host, app, definition } = await loadExample(name);
    const session = await agentSession(host, app, agentFor(alice));
    const violations: string[] = [];
    const s = await connect({ host, app: guardedApp(session, violations) });
    const manifest = agentManifest(app.linked);
    const { tools } = await s.client.listTools();
    assert.deepEqual(tools.map((t) => t.name), manifest.tools.map((t) => toolNameOf(t.name)));
    for (const t of tools) {
      assert.equal(t.inputSchema.type, 'object');
      if (t.outputSchema !== undefined) assert.equal(t.outputSchema.type, 'object');
      const m = manifest.tools.find((x) => toolNameOf(x.name) === t.name)!;
      if (m.confirm) assert.match(t.description ?? '', /A person must confirm/);
    }
    const { resources } = await s.client.listResources();
    const stateUris = resources.filter((r) => r.uri.includes('/state/'));
    assert.deepEqual(stateUris.map((r) => r.name), manifest.resources.map((r) => r.name));
    for (const r of resources) {
      const text = await readText(s.client, r.uri);
      if (r.uri.includes('/state/')) {
        const direct = session.read(r.name);
        assert.ok(direct.ok);
        assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(direct.ok ? direct.value ?? null : null)));
      }
    }
    for (const r of stateUris) await s.client.subscribeResource({ uri: r.uri });
    // Call every tool that needs no input. Each either succeeds or fails as a tool error with a stable code.
    for (const t of manifest.tools) {
      const required = (t.inputSchema['required'] as string[] | undefined) ?? [];
      if (required.length > 0) continue;
      const r = await s.call(toolNameOf(t.name), {});
      if (r.isError === true) assert.match(errorOf(r).code, /^[a-z]+\.[A-Za-z]+$/);
      else if (tools.find((x) => x.name === toolNameOf(t.name))?.outputSchema !== undefined) assert.ok(r.structuredContent !== undefined);
    }
    await app.settled();
    await ticks();
    // Internal actions are refused like an unknown name.
    const baseline = await s.call('no-such-tool');
    for (const [action, a] of Object.entries(definition.actions ?? {})) {
      if (a.internal === true || !manifest.tools.some((t) => t.name === action)) assert.deepEqual(await s.call(action, {}), baseline, action);
    }
    assertNoNeedles(s, sensitiveNeedles(app, definition), name);
    await s.close();
    assert.deepEqual(violations, []);
  });

  test(`${name}: a narrow agent sees only its tool and resource`, async () => {
    const { host, app, definition } = await loadExample(name);
    const manifest = agentManifest(app.linked);
    const tool = manifest.tools[0]!.name;
    const resource = manifest.resources[0]!.name;
    const agent: Principal = agentFor(alice, 'narrow');
    const s = await connect({ host, app: await agentSession(host, app, agent, { actions: [tool], resources: [resource] }) });
    assert.deepEqual((await s.client.listTools()).tools.map((t) => t.name), [toolNameOf(tool)]);
    const uris = (await s.client.listResources()).resources.map((r) => r.uri).filter((u) => u.includes('/state/'));
    assert.deepEqual(uris, [`oad://${encodeURIComponent(app.ref.id)}/${encodeURIComponent(app.ref.instance)}/state/${resource}`]);
    for (const other of manifest.tools.slice(1)) assert.deepEqual(errorOf(await s.call(toolNameOf(other.name), {})), { code: 'action.forbidden', message: 'this action is not available' });
    // Sensitive entries that the surface does not list are never resources.
    for (const [entry, e] of Object.entries((definition.state ?? {}) as Record<string, { sensitive?: boolean }>)) {
      if (e.sensitive === true && !manifest.resources.some((r) => r.name === entry)) {
        const uri = `oad://${encodeURIComponent(app.ref.id)}/${encodeURIComponent(app.ref.instance)}/state/${entry}`;
        await assert.rejects(s.client.readResource({ uri }));
      }
    }
    await s.close();
  });
}

test('trip-savings: the sensitive bank deposits are never exposed, and startOver needs a person', async () => {
  const { host, app, definition } = await loadExample('trip-savings');
  const s = await connect({ host, app: await agentSession(host, app, agentFor(alice)) });
  const base = `oad://${app.ref.id}/${app.ref.instance}`;
  await assert.rejects(s.client.readResource({ uri: `${base}/state/deposits` }));
  const e = errorOf(await s.call('startOver'));
  assert.equal(e.code, 'action.declined');
  const goal = await s.call('setGoal', { amount: 1200, by: '2026-09-01' });
  assert.notEqual(goal.isError, true);
  assert.equal(JSON.parse(await readText(s.client, `${base}/state/goal`)), 1200);
  const cash = await s.call('addCashDeposit', { amount: 50, on: '2026-03-02' });
  assert.notEqual(cash.isError, true, JSON.stringify(cash));
  const needlesFound = sensitiveNeedles(app, definition);
  assert.ok(needlesFound.length > 0, 'the sample bank data gives the sensitive entry values to look for');
  assertNoNeedles(s, needlesFound, 'trip-savings');
  await s.close();
});

test('purchase-approval: a request an agent files is its person\'s, and approval is refused before anyone is asked', async () => {
  const asked: string[] = [];
  const { host, app } = await loadExample('purchase-approval', { confirm: async (r: ConfirmRequest) => (asked.push(r.prompt.action), true) });
  const s = await connect({ host, app: await agentSession(host, app, agentFor(alice)), confirmation: 'ask' });
  const made = await s.call('requestPurchase', { title: 'Laptop stand', amount: 40, vendor: 'Example Supply', category: 'equipment', description: 'For the desk.', neededBy: '2026-04-01' });
  const request = made.structuredContent as { id: string; requesterId: string; status: string };
  assert.equal(request.requesterId, 'alice', 'the request belongs to the person the agent acts for');
  assert.deepEqual(JSON.parse((made.content[0] as { text: string }).text), request);
  // Submitting moved the approval flow, an event the surface lists for agents.
  const events = JSON.parse(await readText(s.client, `oad://${app.ref.id}/${app.ref.instance}/events`)) as { events: { name: string }[] };
  assert.ok(events.events.some((e) => e.name === 'flow:approval'), JSON.stringify(events));
  // The action's allow guard is checked before anyone is asked, so a person is not bothered with a call that cannot run.
  const approve = await s.call('approveRequest', { id: 'no-such-request' });
  assert.equal(errorOf(approve).code, 'action.forbidden');
  assert.deepEqual(asked, []);
  await s.close();
});
