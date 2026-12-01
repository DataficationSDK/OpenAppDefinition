/**
 * What hosts, providers and approvers are told, and the resolution report's
 * decision for each control.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeProvider, alice, approveAll, def, here, loadOk, makeHost, readJson, repo, testRegistry } from './helpers.ts';
import type { ApprovalContext, HostReferenceContext, ReportItem } from '../src/index.ts';

const BANK = 'org.openappdefinition.test:bank';
const trip = () => readJson(join(here, 'fixtures/trip-planner.oad.json')) as Record<string, unknown> & { parts: { budget: Record<string, unknown> } };

test('a provider learns the part it serves: the root and a part with an unmapped capability', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const d = trip();
  delete d.parts.budget['capabilities'];
  const app = await loadOk(host, d);
  assert.deepEqual(
    bank.contexts.map((c) => ({ alias: c.alias, part: c.part })),
    [
      { alias: 'bank', part: [] },
      { alias: 'bank', part: ['budget'] },
    ],
  );
  for (const c of bank.contexts) assert.deepEqual(c.app, app.ref);
  assert.ok(app.report.items.some((i) => i.kind === 'capability' && i.name === 'budget.bank' && i.status === 'satisfied'));
});

test('a mapped part capability shares the parent\'s connection', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  await loadOk(host, trip());
  assert.deepEqual(bank.contexts.map((c) => c.part), [[]]);
});

test('isHostReference is told the app and part whose view loads the value; one-argument hosts keep working', async () => {
  const seen: { value: string; ctx: HostReferenceContext | undefined }[] = [];
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank], isHostReference: (value, ctx) => (seen.push({ value, ctx }), value === `file:${ctx.app.instance}`) });
  const app = await loadOk(host, trip());
  assert.equal(app.egress(`file:${app.ref.instance}`).allowed, true);
  assert.equal(app.egress('file:someone-else').allowed, false);
  assert.equal(app.parts['budget']!.egress(`file:${app.ref.instance}`).allowed, true);
  assert.deepEqual(seen.map((s) => s.ctx), [
    { app: app.ref, part: [] },
    { app: app.ref, part: [] },
    { app: app.ref, part: ['budget'] },
  ]);
  const legacy = makeHost({ isHostReference: (value: string) => value === 'bundled:logo' });
  const other = await loadOk(legacy.host, def({}));
  assert.equal(other.egress('bundled:logo').allowed, true);
  assert.equal(other.egress('bundled:other').allowed, false);
});

test('an approver learns what the app calls itself', async () => {
  const seen: ApprovalContext[] = [];
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank], approver: { decide: (requests, ctx) => (seen.push(ctx), approveAll.decide(requests, ctx)) } });
  const app = await loadOk(host, trip());
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.meta, { name: 'Trip Planner', description: 'Plans a trip and includes a budget.' });
  assert.deepEqual(seen[0]!.app, app.ref);
  assert.equal(seen[0]!.principal.id, 'alice');
});

/** The core catalog under another id, with one control that declares a visual degradation. */
function degradingCatalog(): unknown {
  const core = JSON.parse(readFileSync(join(repo, 'catalogs/core/core.oadcatalog.json'), 'utf8')) as Record<string, unknown> & { contracts: Record<string, { surfaces?: { visual?: unknown } }> };
  core['id'] = 'org.example.widgets';
  core.contracts['slider']!.surfaces!.visual = { support: 'none', note: 'Not drawn here.', degradeTo: 'numberInput' };
  return core;
}

test('every control item says what is drawn: the control, its fallback, the declared degradation or a placeholder', async () => {
  const registry = testRegistry([degradingCatalog()]);
  const { host } = makeHost({
    registry,
    surfaces: ['visual'],
    controls: (catalog, name) => (name === 'chart' || name === 'image' ? 'none' : name === 'progress' ? 'degraded' : catalog === 'org.example.widgets' && name === 'slider' ? 'none' : 'full'),
  });
  const d = def({
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, w: { id: 'org.example.widgets', version: '^0.2.0' } } },
    state: { v: { type: 'number', initial: 1 }, xs: { type: 'any[]', initial: [] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:progress', props: { value: '=state.v', label: 'P' } },
                { control: 'core:chart', props: { kind: 'bar', items: '=state.xs', category: 'date', series: [{ field: 'amount', label: 'A' }], label: 'C' }, fallback: { control: 'core:text', props: { value: 'no chart' } } },
                { control: 'w:slider', props: { label: 'S' }, bind: { value: 'state.v' } },
                { control: 'core:image', props: { source: 'picture-x', alt: 'I' } },
              ],
            },
          },
        },
      },
    },
  });
  const app = await loadOk(host, d);
  const controls = app.report.items.filter((i) => i.kind === 'control');
  const at = (pointer: string): ReportItem => controls.find((i) => i.pointer === pointer)!;
  const base = '/surfaces/visual/views/home/body';
  assert.deepEqual(at(base).detail, { use: 'control', contract: 'org.openappdefinition.core:stack' });
  assert.equal(at(base).status, 'satisfied');
  assert.deepEqual(at(`${base}/children/0`).detail, { use: 'control', contract: 'org.openappdefinition.core:progress' });
  assert.equal(at(`${base}/children/0`).status, 'degraded');
  assert.deepEqual(at(`${base}/children/1`).detail, { use: 'fallback', contract: 'org.openappdefinition.core:text' });
  assert.match(String(at(`${base}/children/1`).note), /fallback/);
  assert.deepEqual(at(`${base}/children/1/fallback`).detail, { use: 'control', contract: 'org.openappdefinition.core:text' });
  assert.deepEqual(at(`${base}/children/2`).detail, { use: 'degradeTo', contract: 'org.example.widgets:numberInput', degradeTo: 'numberInput' });
  assert.match(String(at(`${base}/children/2`).note), /degrades to numberInput/);
  assert.deepEqual(at(`${base}/children/3`).detail, { use: 'placeholder' });
  assert.equal(at(`${base}/children/3`).status, 'missing');
  assert.ok(controls.every((i) => ['control', 'fallback', 'degradeTo', 'placeholder'].includes(String((i.detail as { use?: unknown }).use))));
});

test('a part\'s own App reports the controls of its views, with pointers into its definition', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank], controls: (_c, name) => (name === 'numberInput' ? 'none' : 'full') });
  const app = await loadOk(host, trip());
  const part = app.parts['budget']!;
  const controlsOf = (items: ReportItem[]) => items.filter((i) => i.kind === 'control').map((i) => [i.pointer, (i.detail as { use: string }).use]);
  assert.deepEqual(controlsOf(app.report.items), [
    ['/surfaces/visual/views/home/body', 'control'],
    ['/surfaces/visual/views/home/body/children/1', 'control'],
  ]);
  assert.deepEqual(controlsOf(part.report.items), [
    ['/surfaces/visual/views/summary/body', 'control'],
    ['/surfaces/visual/views/summary/body/children/0', 'placeholder'],
    ['/surfaces/visual/views/summary/body/children/1', 'control'],
  ]);
  const others = (items: ReportItem[]) => items.filter((i) => i.kind !== 'control');
  assert.deepEqual(others(part.report.items), others(app.report.items), 'the other items are the same for every app in the tree');
  assert.equal(part.report.ok, app.report.ok);
});
