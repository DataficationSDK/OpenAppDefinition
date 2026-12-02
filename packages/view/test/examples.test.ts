/**
 * The example apps with a visual surface, presented. Each one is loaded on a
 * host with a manual clock, scripted providers from its sample data and an
 * approver that approves everything; its start view is compared with a
 * golden outline; then every handler reachable from the start view is
 * triggered with a plausible payload, including handlers inside `each` and
 * slots, following navigation. Problems the walk finds are reported, not
 * asserted: the test fails only when the presenter itself misbehaves, or
 * when the same walk through the session protocol gives different answers.
 *
 * To regenerate the golden outlines after an intended change, run from
 * packages/view:
 *
 *   OAD_UPDATE_GOLDEN=1 node --test test/examples.test.ts
 *
 * then read every changed file before committing it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { code, flush, here, loopback, nodes, viewName as topView } from './helpers.ts';
import { codeRunner, loadExample, visualExamples } from './examples.ts';
import { connectSession, coreModels, createSession, renderText, serveSession } from '../src/index.ts';
import type { Json, ViewNode, ViewSession } from '../src/index.ts';

const golden = join(here, 'golden');
const update = process.env['OAD_UPDATE_GOLDEN'] === '1';

function compare(file: string, actual: string): void {
  const path = join(golden, file);
  if (update) {
    mkdirSync(golden, { recursive: true });
    writeFileSync(path, actual);
    return;
  }
  assert.ok(existsSync(path), `${file} is missing; regenerate the golden files`);
  assert.equal(actual, readFileSync(path, 'utf8'), `${file} differs from the golden file`);
}

const short = (n: ViewNode): string => (n.control ?? 'placeholder').replace('org.openappdefinition.core:', '');
const list = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : []);
const obj = (v: Json | undefined): Record<string, Json> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** A value a person could plausibly enter into an input. */
function plausibleValue(n: ViewNode): Json | undefined {
  const p = n.props;
  switch (short(n)) {
    case 'textInput':
      return p['kind'] === 'email' ? 'someone@example.com' : p['kind'] === 'url' ? 'https://example.com' : p['kind'] === 'phone' ? '+1 555 0100' : 'Sample';
    case 'numberInput': {
      let v = 5;
      if (typeof p['min'] === 'number' && v < p['min']) v = p['min'];
      if (typeof p['max'] === 'number' && v > p['max']) v = p['max'];
      return v;
    }
    case 'dateInput':
      return p['mode'] === 'time' ? '10:00' : p['mode'] === 'datetime' ? '2026-12-01T10:00:00Z' : '2026-12-01';
    case 'toggle':
      return p['value'] !== true;
    case 'choice': {
      const values = list(p['options']).map((o) => obj(o)['value']).filter((v) => typeof v === 'string');
      return values.find((v) => v !== p['value']) ?? values[0] ?? null;
    }
    case 'multiChoice': {
      const first = obj(list(p['options'])[0])['value'];
      return typeof first === 'string' ? [first] : [];
    }
    case 'slider':
      return typeof p['min'] === 'number' ? p['min'] : 0;
    case 'fileInput':
      return [];
    default:
      return undefined;
  }
}

/** The payload a painter would plausibly send for an event, or undefined to skip it. */
function plausiblePayload(n: ViewNode, event: string): Json | undefined {
  const d = obj(n.display);
  if (event === 'change') {
    if (short(n) === 'tabs') return { value: 0 };
    const v = plausibleValue(n);
    return v === undefined ? {} : { value: v };
  }
  if (event === 'select') {
    if (short(n) === 'table') {
      const row = obj(list(d['rows'])[0]);
      return typeof row['index'] === 'number' ? { index: row['index'] } : undefined;
    }
    if (short(n) === 'chart' || n.control === PREMIUM_CHART) {
      const series = obj(list(n.props['series'])[0])['field'];
      return list(n.props['items']).length > 0 && typeof series === 'string' ? { index: 0, series } : undefined;
    }
    return typeof d['count'] === 'number' && d['count'] > 0 ? { index: 0 } : undefined;
  }
  if (event === 'sort') {
    const column = list(n.props['columns']).map(obj).find((c) => c['sortable'] === true);
    return column === undefined ? undefined : { field: column['field'] ?? '', direction: 'asc' };
  }
  if (event === 'page') return { page: 1 };
  if (event === 'pointer') {
    const target = list(n.props['scene']).map(obj).find((s) => typeof s['id'] === 'string');
    return { phase: 'down', x: 0.5, y: 0.5, target: (target?.['id'] as string | undefined) ?? null };
  }
  if (event === 'key') {
    const key = list(n.props['keys'])[0];
    return typeof key === 'string' ? { key, phase: 'down', repeat: false } : undefined;
  }
  return {};
}

function describe(n: ViewNode): string {
  return `${short(n)}${n.accessibility.label === null ? '' : ` ${JSON.stringify(n.accessibility.label)}`}`;
}

/** Fills every writable input inside a form, so that its submit can run. */
async function fill(s: ViewSession, settle: () => Promise<void>, form: ViewNode, log: string[]): Promise<void> {
  for (const n of nodes(form)) {
    if (n === form || !Object.hasOwn(n.writable, 'value') || n.disabled || n.hidden) continue;
    const now = nodes(s.current()).find((x) => x.key === n.key);
    if (now === undefined) continue;
    const v = plausibleValue(now);
    if (v === undefined) continue;
    const r = await s.input(now.key, 'value', v);
    await settle();
    if (!r.ok) log.push(`  fill ${describe(now)}: ${code(r)} ${r.error.message}`);
  }
}

const PREMIUM_CHART = 'com.example.premium-charts:breakdownChart';

/** The premium chart accepts every prop of the core chart with the same meaning, so the host gives it the core chart's model. */
const models = { [PREMIUM_CHART]: coreModels()['org.openappdefinition.core:chart']! };

const PRESENTER_FAILURES = ['the control could not handle the event', 'the control produced a payload'];

/**
 * Triggers every handler reachable from the current view, following
 * navigation two levels deep. `enter` brings the walk back into this view
 * when one of its handlers left it for a view it cannot go back from.
 */
/**
 * An app whose start view has nothing to press, only links to its main
 * sections (a gallery of pages), is walked section by section, each from
 * its own view.
 */
async function walkSections(s: ViewSession, settle: () => Promise<void>, log: string[]): Promise<void> {
  if (log.some((l) => !l.startsWith('  '))) return;
  for (const section of (s.current().sections ?? []).slice(1)) {
    await s.chooseSection(section.key);
    await settle();
    log.push(`  -> ${section.view}, chosen as a section`);
    await walk(s, settle, log, new Set([section.view]), 0);
  }
}

async function walk(s: ViewSession, settle: () => Promise<void>, log: string[], visited: Set<string>, depth: number, enter?: () => Promise<boolean>): Promise<void> {
  const viewName = topView(s.current());
  const done = new Set<string>();
  // Handlers that appear because of earlier ones (a row added by a form) are walked in a later pass.
  for (let pass = 0; pass < 3; pass++) {
    if (topView(s.current()) !== viewName) break;
    const targets = nodes(s.current())
      .flatMap((n) => n.handled.map((event) => ({ key: n.key, event })))
      .filter((t) => !done.has(`${t.key} ${t.event}`));
    if (targets.length === 0) break;
    for (const target of targets) {
      done.add(`${target.key} ${target.event}`);
      if (topView(s.current()) !== viewName && (enter === undefined || !(await enter()))) {
        log.push(`  left ${viewName}; its remaining handlers were not triggered`);
        return;
      }
      const node = nodes(s.current()).find((n) => n.key === target.key);
      if (node === undefined) {
        log.push(`${viewName}: ${target.event} on ${target.key.slice(-60)}: skipped, the node is gone`);
        continue;
      }
      if (node.hidden || node.disabled) {
        log.push(`${viewName}: ${describe(node)} ${target.event}: skipped, the node is ${node.hidden ? 'hidden' : 'disabled'}`);
        continue;
      }
      if (target.event === 'submit') await fill(s, settle, node, log);
      const payload = plausiblePayload(node, target.event);
      if (payload === undefined) {
        log.push(`${viewName}: ${describe(node)} ${target.event}: skipped, nothing to pick`);
        continue;
      }
      const r = await s.event(node.key, target.event, payload);
      await settle();
      log.push(`${viewName}: ${describe(node)} ${target.event}: ${code(r)}${r.ok ? '' : ` (${r.error.message})`}`);
      const reached = topView(s.current());
      if (reached === viewName) continue;
      log.push(`  -> ${reached}`);
      if (depth < 2 && reached !== null && !visited.has(reached)) {
        visited.add(reached);
        const reenter = async (): Promise<boolean> => {
          while (topView(s.current()) !== viewName && s.current().canGoBack) {
            await s.back();
            await settle();
          }
          if (topView(s.current()) !== viewName) return false;
          const again = nodes(s.current()).find((n) => n.key === target.key);
          if (again === undefined) return false;
          await s.event(again.key, target.event, plausiblePayload(again, target.event) ?? {});
          await settle();
          return topView(s.current()) === reached;
        };
        await walk(s, settle, log, visited, depth + 1, reenter);
      }
      while (topView(s.current()) !== viewName && s.current().canGoBack) {
        await s.back();
        await settle();
      }
    }
  }
}

const examples = visualExamples();

test('there are seventeen examples with a visual surface', () => {
  assert.equal(examples.length, 17, examples.join(', '));
});

for (const name of examples) {
  test(`example ${name}: golden start view, then every reachable handler, locally and through the protocol`, async (t) => {
    // Local session.
    const a = await loadExample(name);
    const local = createSession(a.app, { confirm: async () => true, acceptFiles: () => true, models });
    await local.settled();
    compare(`${name}.txt`, renderText(local.current()));
    const localLog: string[] = [];
    await walk(local, () => local.settled(), localLog, new Set([topView(local.current()) ?? '']), 0);
    await walkSections(local, () => local.settled(), localLog);
    const localEnd = renderText(local.current());

    // The same walk through the session protocol, on a second instance loaded the same way.
    const b = await loadExample(name);
    const served = createSession(b.app, { confirm: async () => true, acceptFiles: () => true, models });
    await served.settled();
    const wire = loopback();
    const server = serveSession(served, wire.server, { maxMessageLength: 1 << 20 });
    const client = connectSession(wire.client);
    await flush();
    const remoteLog: string[] = [];
    const settleRemote = async (): Promise<void> => {
      await served.settled();
      await flush();
      await client.settled();
    };
    await walk(client, settleRemote, remoteLog, new Set([topView(client.current()) ?? '']), 0);
    await walkSections(client, settleRemote, remoteLog);
    const remoteEnd = renderText(client.current());

    const problems = localLog.filter((l) => !/: ok$/.test(l) && !l.includes(': skipped,') && !l.startsWith('  -> ') && !l.startsWith('  left '));
    const pressed = localLog.filter((l) => !l.startsWith('  ')).length;
    t.diagnostic(`${name}: ${pressed} handler(s) triggered, ${problems.length} not ok${problems.length === 0 ? '' : `\n    ${problems.join('\n    ')}`}`);
    for (const d of local.current().diagnostics) t.diagnostic(`${name} diagnostic at the end: ${d.code} ${d.message}`);
    if (process.env['OAD_VIEW_WALK_LOG'] === '1') t.diagnostic(`${name} walk:\n    ${localLog.join('\n    ')}`);

    assert.ok(!localLog.some((l) => PRESENTER_FAILURES.some((f) => l.includes(f))), `the presenter failed: ${localLog.join('\n')}`);
    assert.deepEqual(remoteLog, localLog, 'the protocol gives the same answers as a local session');
    assert.equal(remoteEnd, localEnd, 'and the same final tree');
    assert.ok(pressed > 0, 'at least one handler is reachable');

    server.close();
    await client.dispose();
    await local.dispose();
    await served.dispose();
    await a.app.dispose();
    await b.app.dispose();
  });
}

test('the premium chart is drawn by its fallback when the painter draws only core controls', async () => {
  const ex = await loadExample('support-dashboard-premium', { controls: (catalogId: string) => (catalogId === 'org.openappdefinition.core' ? 'full' : 'none') });
  const s = createSession(ex.app);
  await s.settled();
  // The chart is on the Overview section, which a person opens from the main navigation.
  assert.equal(code(await s.chooseSection('overview')), 'ok');
  await s.settled();
  const chart = nodes(s.current()).find((n) => n.id === 'byPriorityBasic');
  assert.ok(chart !== undefined);
  assert.equal(chart.control, 'org.openappdefinition.core:chart');
  assert.equal(chart.replaced?.requested, 'com.example.premium-charts:breakdownChart');
  assert.equal(chart.replaced?.by, 'fallback');
  assert.equal(code(await s.event(chart.key, 'select', { index: 0, series: 'waitingOnUs' })), 'ok');
  await s.dispose();
  await ex.app.dispose();
});

test('every golden file belongs to a current example', () => {
  if (update || !existsSync(golden)) return;
  for (const file of readdirSync(golden)) assert.ok(examples.includes(file.replace(/\.txt$/, '')), `${file} has no matching example`);
});

test.after(async () => {
  (await codeRunner())?.dispose();
});

