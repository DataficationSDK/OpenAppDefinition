/**
 * Support Dashboard with premium charts, driven end to end through the
 * reference host. The reference host draws only core controls, so the
 * vendor's breakdownChart is never drawn here: these tests check what is drawn
 * instead (the node's fallback), that the dashboard then works exactly as the
 * plain one does, what the resolution report says about it, and what the
 * person is asked to permit, including the optional permission to save files
 * that only the vendor chart's export button would use.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exampleSample, operations, start, withoutAnswers } from './drive.ts';
import type { AuditRecord, Driven, Page, ViewNode } from './drive.ts';
import { raw } from '../../packages/host/test/helpers.ts';

const EXAMPLE = 'support-dashboard-premium';
const START = '2026-11-13T12:00:00Z';
const ACTIVE = { field: 'status', op: 'in', value: ['new', 'open', 'pending'] };
const NEWEST = [{ field: 'updatedAt', direction: 'desc' }];
const NEXT = 'cursor-eyJvZmZzZXQiOjYwfQ';
const FRESH = 'Updated 0 minutes ago. Refreshes every hour.';
const CHART_ITEMS = [
  { label: 'Urgent', waitingOnUs: 3, waitingOnCustomer: 1 },
  { label: 'High', waitingOnUs: 11, waitingOnCustomer: 3 },
  { label: 'Normal', waitingOnUs: 23, waitingOnCustomer: 7 },
  { label: 'Low', waitingOnUs: 7, waitingOnCustomer: 5 },
];

interface ReportItem {
  kind: string;
  name: string;
  pointer?: string;
  status: string;
  note?: string;
  detail?: Record<string, unknown>;
}

function reads(records: AuditRecord[], source?: 'overview' | 'ticketPage'): AuditRecord[] {
  return operations(records, 'helpdesk.list').filter((r) => source === undefined || r.data?.['source'] === source);
}

function rows(page: Page): unknown[] {
  return ((page.get({ control: 'table' }).display as { rows?: unknown[] } | null)?.rows ?? []) as unknown[];
}

function stat(page: Page, label: string): unknown {
  return page.get({ control: 'stat', text: label }).props['value'];
}

function choice(page: Page, label: 'Priority' | 'Status'): unknown {
  return page.get({ control: 'choice', text: label }).props['value'];
}

function code(r: { ok: boolean; error?: { code: string } }): string {
  return r.ok ? 'ok' : r.error!.code;
}

function loaded(app: Driven): Promise<void> {
  return app.page.waitFor((p) => p.find('freshness')?.props['value'] === FRESH && rows(p).length > 0, 'the tickets to load');
}

async function open(t: Parameters<typeof start>[0], options: Partial<Parameters<typeof start>[1]> = {}): Promise<Driven> {
  const app = await start(t, { example: EXAMPLE, clock: START, ...options });
  await loaded(app);
  return app;
}

/** The resolution report the page's host bar shows the person. */
async function report(app: Driven): Promise<ReportItem[]> {
  const url = new URL(app.running.url);
  const r = await raw(Number(url.port), { path: `${url.pathname}info/report` });
  assert.equal(r.status, 200);
  return (JSON.parse(r.body) as { items: ReportItem[] }).items;
}

function item(items: ReportItem[], kind: string, name: string, pointer?: string): ReportItem | undefined {
  return items.find((i) => i.kind === kind && i.name === name && (pointer === undefined || i.pointer === pointer));
}

/** The chart drawn on the home view: any node whose control is a chart, from either catalog. */
function charts(page: Page): ViewNode[] {
  return page.findAll({ where: (n) => /:(chart|breakdownChart)$/.test(n.control ?? ''), hidden: true });
}

/** Waits until the ticket list has been read `count` times and gives the query of each read. */
async function pageQueries(app: Driven, count: number): Promise<unknown[]> {
  const records = await app.waitForAudit((r) => reads(r, 'ticketPage').length >= count, `${count} reads of the ticket list`);
  return reads(records, 'ticketPage').map((r) => r.data?.['input']);
}

/**
 * The same visit to either dashboard: open, pick a bar, change the status,
 * search, order, page, open a ticket and come back, clear the filters. Gives
 * what the screen showed after each step and every query sent to the help desk.
 */
async function visit(app: Driven, chartId: string): Promise<{ screens: string[]; queries: unknown[] }> {
  const page = app.page;
  const screens = [page.text()];
  let n = 1;
  const step = async (work: () => Promise<unknown>, reads: number): Promise<void> => {
    assert.deepEqual(await work(), { ok: true });
    n += reads;
    await pageQueries(app, n);
    await page.waitFor((p) => p.view === 'home' && p.find({ control: 'progress' }) === undefined, 'the list to settle');
    screens.push(page.text());
  };
  await step(() => page.event(chartId, 'select', { index: 0, series: 'waitingOnUs' }), 1);
  await step(() => page.input({ control: 'choice', text: 'Status' }, 'pending'), 1);
  await page.input({ control: 'textInput' }, 'refund');
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === 'refund', 'the words to be typed');
  await step(() => page.submit(), 1);
  await step(() => page.event({ control: 'table' }, 'sort', { field: 'priority', direction: 'asc' }), 1);
  await step(() => page.event({ control: 'table' }, 'page', { page: 2 }), 1);
  assert.deepEqual(await page.event({ control: 'table' }, 'select', { index: 4 }), { ok: true });
  await page.waitForView('ticket');
  screens.push(page.text());
  await step(() => page.press({ control: 'button', text: 'Back to tickets' }), 0);
  await step(() => page.press({ control: 'button', text: 'Clear filters' }), 1);
  const queries = operations(await app.audit(), 'helpdesk.list').map((r) => r.data?.['input']);
  return { screens, queries };
}

test('what the person is asked to permit: reading the help desk, and, optionally, saving files for the vendor chart', async (t) => {
  const app = await open(t);
  assert.deepEqual(
    app.reviewed.map((r) => [r.key, r.required]),
    [
      ['readTickets', true],
      ['chartExport', false],
    ],
  );
  const save = app.reviewed[1]!.raw;
  const target = save['target'] as { capability: string; contract: string; scopes: { name: string; sensitivity: string }[] };
  assert.equal(target.capability, 'files');
  assert.equal(target.contract, 'org.openappdefinition.core:files');
  assert.deepEqual(target.scopes.map((s) => [s.name, s.sensitivity]), [['files.save', 'medium']], 'only saving, as the vendor control requires');
  assert.deepEqual(save['rate'], { count: 20, per: 'P1D' });
  assert.match(String(save['reason']), /Nothing is saved without you choosing where/);
  assert.deepEqual(save['provider'], { id: 'org.openappdefinition.providers.files', pricing: { model: 'free' } });
  // The help desk request is the plain dashboard's, word for word.
  const plain = await start(t, { example: 'support-dashboard', clock: START });
  assert.deepEqual(app.reviewed[0]!.raw, plain.reviewed[0]!.raw);
});

test('the host cannot draw the vendor chart: the fallback core chart shows the same data, and nothing only the vendor control adds', async (t) => {
  const app = await open(t);
  const page = app.page;
  const drawn = charts(page);
  assert.deepEqual(
    drawn.map((n) => [n.id, n.control]),
    [['byPriorityBasic', 'org.openappdefinition.core:chart']],
    'only the fallback node is in the view',
  );
  const chart = drawn[0]!;
  assert.equal(chart.key, '/surfaces/visual/views/home/body/children/3/fallback');
  assert.deepEqual(chart.props['items'], CHART_ITEMS);
  assert.equal(chart.props['kind'], 'bar');
  assert.equal(chart.props['stacked'], true);
  assert.equal(chart.props['label'], 'Open tickets by priority');
  assert.deepEqual(chart.props['series'], [
    { field: 'waitingOnUs', label: 'Waiting on us', color: 'category1' },
    { field: 'waitingOnCustomer', label: 'Waiting on the customer', color: 'category2' },
  ]);
  for (const prop of ['referenceLines', 'showValues', 'exportable']) assert.equal(Object.hasOwn(chart.props, prop), false, `no ${prop}`);
  assert.equal(page.shows(/Target: no more than 5/), false, 'no target line');
  assert.equal(page.find({ control: 'button', text: /export|save/i }), undefined, 'no export button');

  // The rest of the page is the plain dashboard's, line for line.
  const plain = await start(t, { example: 'support-dashboard', clock: START });
  await loaded(plain);
  assert.equal(page.text(), plain.page.text());
  assert.deepEqual(plain.page.get('byPriority').props, chart.props, 'the same chart, drawn by the same control');
});

test('the dashboard works as before: the same visit gives the same screens and the same queries as the plain dashboard', async (t) => {
  const premium = await open(t);
  const plain = await start(t, { example: 'support-dashboard', clock: START });
  await loaded(plain);
  const a = await visit(premium, 'byPriorityBasic');
  const b = await visit(plain, 'byPriority');
  assert.deepEqual(a.queries, b.queries);
  assert.deepEqual(a.screens, b.screens);
  // And the queries are what each step asks for.
  const urgent = { field: 'priority', op: 'eq', value: 'urgent' };
  const pending = { field: 'status', op: 'eq', value: 'pending' };
  const refund = { field: 'subject', op: 'contains', value: 'refund' };
  const byPriority = [{ field: 'priority', direction: 'asc' }];
  assert.deepEqual(a.queries.slice(1), [
    { filter: [ACTIVE], sort: NEWEST, limit: 50, cursor: null },
    { filter: [urgent, ACTIVE], sort: NEWEST, limit: 50, cursor: null },
    { filter: [urgent, pending], sort: NEWEST, limit: 50, cursor: null },
    { filter: [urgent, pending, refund], sort: NEWEST, limit: 50, cursor: null },
    { filter: [urgent, pending, refund], sort: byPriority, limit: 50, cursor: null },
    { filter: [urgent, pending, refund], sort: byPriority, limit: 50, cursor: NEXT },
    { filter: [ACTIVE], sort: byPriority, limit: 50, cursor: null },
  ], 'clearing the filters keeps the order');
  assert.match(a.screens[6]!, /^Charged twice this month\nPriority: high\n/, 'the ticket view');
});

test('picking a bar of the fallback chart filters the list; what a chart cannot pick is refused', async (t) => {
  const app = await open(t);
  const page = app.page;
  assert.deepEqual(await page.event('byPriorityBasic', 'select', { index: 2, series: 'waitingOnCustomer' }), { ok: true });
  const queries = await pageQueries(app, 2);
  assert.deepEqual(queries[1], { filter: [{ field: 'priority', op: 'eq', value: 'normal' }, ACTIVE], sort: NEWEST, limit: 50, cursor: null });
  await page.waitFor((p) => choice(p, 'Priority') === 'normal', 'the filter to follow the bar');
  assert.equal(code(await page.event('byPriorityBasic', 'select', { index: 4, series: 'waitingOnUs' })), 'action.invalidInput');
  assert.equal(code(await page.event('byPriorityBasic', 'select', { index: 0, series: 'label' })), 'action.invalidInput');
  // The vendor node is not drawn, so it takes no events.
  assert.throws(() => page.get('byPriority'), /no the node with id byPriority/);
  assert.equal(reads(await app.audit(), 'ticketPage').length, 2);
});

test('the resolution report says the vendor chart is degraded and the fallback stands in for it', async (t) => {
  const app = await open(t, { agent: true });
  const items = await report(app);
  assert.deepEqual(item(items, 'catalog', 'charts'), {
    kind: 'catalog',
    name: 'charts',
    pointer: '/uses/catalogs/charts',
    status: 'satisfied',
    detail: { id: 'com.example.premium-charts', version: '1.2.0' },
  });
  const vendor = item(items, 'control', 'charts:breakdownChart');
  assert.equal(vendor?.status, 'degraded');
  assert.equal(vendor?.pointer, '/surfaces/visual/views/home/body/children/3');
  assert.match(String(vendor?.note), /fallback/);
  assert.deepEqual(vendor?.detail, { use: 'fallback', contract: 'org.openappdefinition.core:chart' });
  assert.equal(item(items, 'control', 'core:chart', '/surfaces/visual/views/home/body/children/3/fallback')?.status, 'satisfied');
  assert.deepEqual(
    items.filter((i) => i.status !== 'satisfied').map((i) => `${i.kind} ${i.name}`),
    ['control charts:breakdownChart'],
    'nothing else is degraded or missing',
  );
  assert.deepEqual(item(items, 'capability', 'files')?.detail, { contract: 'org.openappdefinition.core:files', provider: 'org.openappdefinition.providers.files', required: false });
  assert.deepEqual(
    items.filter((i) => i.kind === 'grant').map((i) => [i.name, i.status, i.detail?.['required'] ?? null]),
    [
      ['access', 'satisfied', null],
      ['readTickets', 'satisfied', true],
      ['chartExport', 'satisfied', false],
    ],
  );

  // An agent without full access reads the same report as names and statuses.
  const agent = await app.agent();
  const reduced = ((await agent.read('report')) as { items: Record<string, unknown>[] }).items;
  assert.deepEqual(
    reduced,
    items.map((i) => ({ kind: i.kind, name: i.name, status: i.status })),
  );
});

test('saving files declined: the app opens and works, and the report says the permission was declined', async (t) => {
  const app = await open(t, { agent: true, approve: { chartExport: false } });
  const page = app.page;
  assert.deepEqual(charts(page).map((n) => n.id), ['byPriorityBasic']);
  assert.equal(stat(page, 'Open tickets'), 2847);
  assert.deepEqual(await page.event('byPriorityBasic', 'select', { index: 0, series: 'waitingOnUs' }), { ok: true });
  await page.waitFor((p) => choice(p, 'Priority') === 'urgent', 'the filter to follow the bar');

  const items = await report(app);
  const grant = item(items, 'grant', 'chartExport');
  assert.equal(grant?.status, 'missing');
  assert.equal(grant?.note, 'declined by the approver');
  assert.deepEqual(grant?.detail, { required: false });
  assert.equal(item(items, 'capability', 'files')?.status, 'satisfied', 'the capability is there; only the permission is not');
  const issued = (await app.audit()).filter((r) => r.kind === 'grant.issue').map((r) => (r.data?.['grant'] as { request?: string }).request ?? 'access');
  assert.deepEqual(issued, ['access', 'readTickets']);

  const agent = await app.agent();
  assert.deepEqual(await agent.tools(), ['findTickets']);
  assert.equal(code(await agent.call('findTickets', { priority: 'urgent' })), 'ok');

  // A declined request is asked again at the next start, alone.
  const again = await app.restart();
  assert.deepEqual(
    again.reviewed.map((r) => [r.key, r.required]),
    [['chartExport', false]],
  );
});

test('a declined permission is recorded in the audit log', { todo: 'runtime: a request the approver declines is never passed to the grant store, so no grant.deny record is written' }, async (t) => {
  const app = await open(t, { approve: { chartExport: false } });
  const records = await app.auditAll();
  const denied = records.find((r) => r.kind === 'grant.deny' && r.data?.['request'] === 'chartExport');
  assert.equal(denied?.data?.['decision'], 'declined');
});

test('the help desk permission declined: the app does not open, and the permission to save files that was given is withdrawn', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { readTickets: false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  await app.page.headless.waitFor(() => app.page.headless.status?.['state'] === 'failed');
  assert.match(String(app.page.headless.status?.['message']), /the required grant readTickets was declined/);
  const records = await app.auditAll();
  const issued = records.filter((r) => r.kind === 'grant.issue' && (r.data?.['grant'] as { request?: string }).request === 'chartExport');
  assert.equal(issued.length, 1);
  const id = (issued[0]!.data?.['grant'] as { id: string }).id;
  assert.ok(
    records.some((r) => r.kind === 'grant.revoke' && r.data?.['grant'] === id),
    'the optional grant does not outlive the failed load',
  );
  assert.equal(operations(records).length, 0, 'nothing was read');
});

test('no file is ever saved: with the fallback drawn, the only outside effects are reads of the help desk, each in the audit log', async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  await app.page.event('byPriorityBasic', 'select', { index: 1, series: 'waitingOnUs' });
  assert.equal(code(await agent.call('findTickets', { limit: 5 })), 'ok');
  app.advance('PT1H');
  const records = await app.waitForAudit((r) => operations(r).length === 6, 'six reads');
  const effects = operations(records);
  assert.deepEqual(
    effects.map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${String(r.data?.['source'] ?? r.principal?.kind)} ${r.outcome}`),
    ['helpdesk.list overview ok', 'helpdesk.list ticketPage ok', 'helpdesk.list ticketPage ok', 'helpdesk.list agent ok', 'helpdesk.list overview ok', 'helpdesk.list ticketPage ok'],
  );
  for (const e of effects) assert.equal(typeof e.data?.['grant'], 'string');
  const saving = records.find((r) => r.kind === 'grant.issue' && (r.data?.['grant'] as { request?: string }).request === 'chartExport');
  assert.ok(saving !== undefined, 'saving files was permitted, and still nothing was saved');
});

test('the agent sees the same surface as on the plain dashboard', async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  assert.deepEqual(await agent.tools(), ['findTickets']);
  const listed = ['openCount', 'urgentCount', 'unassignedCount', 'oldestOpenDays', 'priorityChart', 'chartIsPartial'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  assert.deepEqual(
    await agent.read('priorityChart'),
    CHART_ITEMS.map((c) => ({ priority: c.label.toLowerCase(), ...c })),
  );
  assert.equal(await agent.read('openCount'), 2847);
  assert.equal(await agent.read('chartIsPartial'), true);
  for (const name of ['filterTickets', 'sortTickets', 'goToPage', 'clearFilters']) assert.equal(code(await agent.call(name)), 'action.forbidden', name);
  await assert.rejects(agent.read((await agent.uri('openCount')).replace(/openCount$/, 'filters')));
  const manifest = (await agent.read('manifest')) as { id: string; tools: { name: string }[] };
  assert.equal(manifest.id, 'com.example.support-dashboard-premium');
  assert.deepEqual(manifest.tools.map((x) => x.name), ['findTickets']);
});

test('the help desk cannot be reached: the fallback chart shows empty bars and the page says why', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: withoutAnswers(exampleSample(EXAMPLE), 'helpdesk.list') });
  const page = app.page;
  await page.waitFor((p) => p.shows('Could not load the ticket counts') && p.shows('Could not load this page of tickets'), 'both errors');
  assert.deepEqual(
    page.get('byPriorityBasic').props['items'],
    CHART_ITEMS.map((c) => ({ ...c, waitingOnUs: 0, waitingOnCustomer: 0 })),
  );
  assert.equal(page.get('freshness').props['value'], 'Not loaded yet');
});

test('across a restart: nothing is asked again, the filters are kept and the fallback is still drawn', async (t) => {
  const app = await open(t);
  await app.page.event('byPriorityBasic', 'select', { index: 3, series: 'waitingOnUs' });
  await pageQueries(app, 2);
  const again = await app.restart({ clock: '2026-11-14T09:00:00Z' });
  assert.deepEqual(again.reviewed, []);
  await loaded(again);
  assert.equal(choice(again.page, 'Priority'), 'low');
  assert.deepEqual(charts(again.page).map((n) => n.id), ['byPriorityBasic']);
  assert.equal(item(await report(again), 'control', 'charts:breakdownChart')?.status, 'degraded');
  assert.equal(stat(again.page, 'Oldest open ticket'), '22 days');
});
