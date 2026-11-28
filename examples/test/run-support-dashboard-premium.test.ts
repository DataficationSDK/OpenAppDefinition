/**
 * Support plus, the support dashboard with premium charts, driven end to end through the
 * reference host. The reference host draws only core controls, so the
 * vendor's breakdownChart is never drawn here: these tests check what is drawn
 * instead (the node's fallback), that the dashboard then works exactly as the
 * plain one does, what the resolution report says about it, and what the
 * person is asked to permit: the help desk, while saving files, which only
 * the vendor chart's export button would use, is given by use.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { exampleDefinition, exampleSample, operations, start } from './drive.ts';
import type { AuditRecord, Driven, Page, ViewNode } from './drive.ts';

const EXAMPLE = 'support-dashboard-premium';
const START = '2026-11-13T12:00:00Z';
const ACTIVE = { field: 'status', op: 'in', value: ['new', 'open', 'pending'] };
const NEWEST = [{ field: 'updatedAt', direction: 'desc' }];
const FRESH = 'Updated now. Refreshes every hour.';
/** The plain dashboard's folder, so the host can check what Support plus says it is derived from. */
const PLAIN = resolve(exampleDefinition('support-dashboard'), '..');
/** The open tickets of the sample by priority, waiting on the team and waiting on the customer. */
const CHART_ITEMS = [
  { label: 'Urgent', waitingOnUs: 7, waitingOnCustomer: 2 },
  { label: 'High', waitingOnUs: 30, waitingOnCustomer: 9 },
  { label: 'Normal', waitingOnUs: 78, waitingOnCustomer: 25 },
  { label: 'Low', waitingOnUs: 28, waitingOnCustomer: 11 },
];
/** The help desk's tickets as the sample gives them, in the order they were created. */
const TICKETS = (exampleSample(EXAMPLE)['helpdesk'] as { $records: { subject: string; priority: string; requester: string }[] })['$records'];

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
  const app = await start(t, { example: EXAMPLE, clock: START, developer: true, ...options });
  await loaded(app);
  return app;
}

/** The resolution report as it stands, read in App info with the developer part. */
async function report(app: Driven): Promise<ReportItem[]> {
  return (await app.page.info<{ items: ReportItem[] }>('report')).items;
}

/** Shows Overview, where the chart is. */
async function overview(page: Page): Promise<void> {
  assert.deepEqual(await page.chooseSection('Overview'), { ok: true });
  await page.waitForView('overview');
}

function item(items: ReportItem[], kind: string, name: string, pointer?: string): ReportItem | undefined {
  return items.find((i) => i.kind === kind && i.name === name && (pointer === undefined || i.pointer === pointer));
}

/** The chart drawn on Overview: any node whose control is a chart, from either catalog. */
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
 * order, page, open a ticket and come back, search, clear the filters. Gives
 * what the screen showed after each step and every query sent to the help
 * desk, with each cursor the help desk gave written as `<cursor>`, since a
 * cursor is good only for the app instance it was given to.
 */
async function visit(app: Driven, chartId: string): Promise<{ screens: string[]; queries: unknown[] }> {
  const page = app.page;
  const screens = [page.text()];
  let n = 1;
  const step = async (work: () => Promise<unknown>, reads: number): Promise<void> => {
    assert.deepEqual(await work(), { ok: true });
    n += reads;
    await pageQueries(app, n);
    await page.waitFor((p) => p.views.join() === 'home' && p.find({ control: 'progress' }) === undefined, 'the list to settle');
    screens.push(page.text());
  };
  await overview(page);
  screens.push(page.text());
  await step(() => page.event(chartId, 'select', { index: 2, series: 'waitingOnUs' }), 1);
  await step(() => page.input({ control: 'choice', text: 'Status' }, 'any'), 1);
  await step(() => page.event({ control: 'table' }, 'sort', { field: 'requester', direction: 'asc' }), 1);
  await step(() => page.event({ control: 'table' }, 'page', { page: 2 }), 1);
  assert.deepEqual(await page.event({ control: 'table' }, 'select', { index: 4 }), { ok: true });
  await page.waitForView('ticket');
  screens.push(page.text());
  await step(() => page.back(), 0);
  await page.input({ control: 'textInput' }, 'invoice');
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === 'invoice', 'the words to be typed');
  await step(() => page.submit(), 1);
  await step(() => page.press({ control: 'button', text: 'Clear filters' }), 1);
  const queries = operations(await app.audit(), 'helpdesk.list').map((r) => {
    const input = r.data?.['input'] as Record<string, unknown>;
    return typeof input['cursor'] === 'string' ? { ...input, cursor: '<cursor>' } : input;
  });
  return { screens, queries };
}

test('what the person is asked to permit: reading the help desk; saving files for the vendor chart is given by use', async (t) => {
  const app = await open(t);
  assert.deepEqual(app.reviewed.map((r) => [r.key, r.required]), [['readTickets', true]]);
  const save = (await app.page.permissions()).find((p) => p.key === 'chartExport')!;
  assert.deepEqual([save.status, save.byUse, save.required, save.personal], ['held', true, false, true], 'saving a file is the person choosing where, so using it is the permission');
  const request = save.request as Record<string, unknown>;
  const target = request['target'] as { capability: string; contract: string; scopes: { name: string; sensitivity: string; consent: string }[] };
  assert.deepEqual([target.capability, target.contract], ['files', 'org.openappdefinition.core:files']);
  assert.deepEqual(target.scopes.map((s) => [s.name, s.sensitivity, s.consent]), [['files.save', 'medium', 'use']], 'only saving, as the vendor control requires');
  assert.deepEqual(request['rate'], { count: 20, per: 'P1D' });
  assert.match(String(request['reason']), /Nothing is saved without you choosing where/);
  // The help desk request is the plain dashboard's, word for word.
  const plain = await start(t, { example: 'support-dashboard', clock: START });
  assert.deepEqual(app.reviewed[0]!.raw, plain.reviewed[0]!.raw);
});

test('the host cannot draw the vendor chart: the fallback core chart shows the same data, and nothing only the vendor control adds', async (t) => {
  const app = await open(t);
  const page = app.page;
  await overview(page);
  const drawn = charts(page);
  assert.deepEqual(
    drawn.map((n) => [n.id, n.control]),
    [['byPriorityBasic', 'org.openappdefinition.core:chart']],
    'only the fallback node is in the view',
  );
  const chart = drawn[0]!;
  assert.match(chart.key, /:\/surfaces\/visual\/views\/overview\/body\/children\/3\/fallback$/);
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
  await overview(plain.page);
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
  const normal = { field: 'priority', op: 'eq', value: 'normal' };
  const invoice = { field: 'subject', op: 'contains', value: 'invoice' };
  const byRequester = [{ field: 'requester', direction: 'asc' }];
  assert.deepEqual(a.queries.slice(1), [
    { filter: [ACTIVE], sort: NEWEST, limit: 50, cursor: null },
    { filter: [normal, ACTIVE], sort: NEWEST, limit: 50, cursor: null },
    { filter: [normal], sort: NEWEST, limit: 50, cursor: null },
    { filter: [normal], sort: byRequester, limit: 50, cursor: null },
    { filter: [normal], sort: byRequester, limit: 50, cursor: '<cursor>' },
    { filter: [normal, invoice], sort: byRequester, limit: 50, cursor: null },
    { filter: [ACTIVE], sort: byRequester, limit: 50, cursor: null },
  ], 'clearing the filters keeps the order');
  // The normal tickets ordered by requester, by code point with ties in the order they came in: the fifth row of page 2 is the 55th.
  const byName = (x: { requester: string }, y: { requester: string }): number => (x.requester === y.requester ? 0 : x.requester < y.requester ? -1 : 1);
  const fifth = TICKETS.filter((x) => x.priority === 'normal').sort(byName)[54]!.subject;
  assert.ok(a.screens[6]!.startsWith(`# Tickets\n# ${fifth}\n`), 'the ticket beside the list');
});

test('picking a bar of the fallback chart filters the list; what a chart cannot pick is refused', async (t) => {
  const app = await open(t);
  const page = app.page;
  await overview(page);
  assert.deepEqual(await page.event('byPriorityBasic', 'select', { index: 2, series: 'waitingOnCustomer' }), { ok: true });
  const queries = await pageQueries(app, 2);
  assert.deepEqual(queries[1], { filter: [{ field: 'priority', op: 'eq', value: 'normal' }, ACTIVE], sort: NEWEST, limit: 50, cursor: null });
  await page.waitFor((p) => p.section === 'Tickets' && choice(p, 'Priority') === 'normal', 'Tickets, with the filter following the bar');
  await overview(page);
  assert.equal(code(await page.event('byPriorityBasic', 'select', { index: 4, series: 'waitingOnUs' })), 'action.invalidInput');
  assert.equal(code(await page.event('byPriorityBasic', 'select', { index: 0, series: 'label' })), 'action.invalidInput');
  // The vendor node is not drawn, so it takes no events.
  assert.throws(() => page.get('byPriority'), /no the node with id byPriority/);
  assert.equal(reads(await app.audit(), 'ticketPage').length, 2);
});

test('the resolution report says the vendor chart is degraded and the fallback stands in for it', async (t) => {
  const app = await open(t, { agent: true, run: { registry: [PLAIN] } });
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
  assert.equal(vendor?.pointer, '/surfaces/visual/views/overview/body/children/3');
  assert.match(String(vendor?.note), /fallback/);
  assert.deepEqual(vendor?.detail, { use: 'fallback', contract: 'org.openappdefinition.core:chart' });
  assert.equal(item(items, 'control', 'core:chart', '/surfaces/visual/views/overview/body/children/3/fallback')?.status, 'satisfied');
  assert.equal(item(items, 'origin', 'com.example.support-dashboard')?.status, 'satisfied', 'what it is derived from is checked against the plain dashboard');
  assert.deepEqual(
    items.filter((i) => i.status !== 'satisfied').map((i) => `${i.kind} ${i.name}`),
    ['control charts:breakdownChart'],
    'nothing else is degraded or missing',
  );
  assert.deepEqual(item(items, 'capability', 'files')?.detail, { contract: 'org.openappdefinition.core:files', provider: 'org.openappdefinition.providers.files', required: false });
  assert.deepEqual(
    items.filter((i) => i.kind === 'grant').map((i) => [i.name, i.status, i.detail?.['required'] ?? null, i.detail?.['byUse'] ?? null]),
    [
      ['access', 'satisfied', null, null],
      ['readTickets', 'satisfied', true, false],
      ['chartExport', 'satisfied', false, true],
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

test('saving files turned off in App info: the app works, the report says so, and it can be turned on again', async (t) => {
  const app = await open(t, { agent: true });
  const page = app.page;
  assert.deepEqual(await page.setPermission('chartExport', false), { ok: true });
  assert.equal((await page.permissions()).find((p) => p.key === 'chartExport')?.status, 'declined');
  await overview(page);
  assert.deepEqual(charts(page).map((n) => n.id), ['byPriorityBasic']);
  assert.deepEqual(await page.event('byPriorityBasic', 'select', { index: 0, series: 'waitingOnUs' }), { ok: true });
  await page.waitFor((p) => choice(p, 'Priority') === 'urgent', 'the filter to follow the bar');
  const grant = item(await report(app), 'grant', 'chartExport');
  assert.equal(grant?.status, 'missing');
  assert.equal(item(await report(app), 'capability', 'files')?.status, 'satisfied', 'the capability is there; only the permission is not');
  assert.ok((await app.audit()).some((r) => r.kind === 'grant.deny' || r.kind === 'grant.revoke'), 'turning it off is in the log');
  assert.deepEqual(await (await app.agent()).tools(), ['findTickets', 'host_changes']);
  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'a permission given by use is not put on the sheet, even when it is off');
  assert.deepEqual(await again.page.setPermission('chartExport', true), { ok: true });
  assert.equal((await again.page.permissions()).find((p) => p.key === 'chartExport')?.status, 'held');
});

test('the help desk permission declined: the app does not open, and nothing is read', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { readTickets: false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  const status = await app.page.waitForStatus(['declined']);
  assert.deepEqual((status['declined'] as { requests: { key: string }[] }).requests.map((r) => r.key), ['readTickets']);
  const records = await app.auditAll();
  assert.ok(records.some((r) => r.kind === 'grant.deny' && r.data?.['request'] === 'readTickets'), 'the decline is in the log');
  assert.equal(operations(records).length, 0, 'nothing was read');
});

test('no file is ever saved: with the fallback drawn, the only outside effects are reads of the help desk, each in the audit log', async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  await overview(app.page);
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
  assert.equal((await app.page.permissions()).find((p) => p.key === 'chartExport')?.status, 'held', 'saving files is permitted, and still nothing was saved');
});

test('the agent sees the same surface as on the plain dashboard', async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  assert.deepEqual(await agent.tools(), ['findTickets', 'host_changes']);
  const listed = ['openCount', 'urgentCount', 'unassignedCount', 'oldestOpenDays', 'priorityChart', 'chartIsPartial'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  assert.deepEqual(
    await agent.read('priorityChart'),
    CHART_ITEMS.map((c) => ({ priority: c.label.toLowerCase(), ...c })),
  );
  assert.equal(await agent.read('openCount'), 190);
  assert.equal(await agent.read('chartIsPartial'), false);
  for (const name of ['filterTickets', 'sortTickets', 'goToPage', 'clearFilters']) assert.equal(code(await agent.call(name)), 'action.forbidden', name);
  await assert.rejects(agent.read((await agent.uri('openCount')).replace(/openCount$/, 'filters')));
  const manifest = (await agent.read('manifest')) as { id: string; tools: { name: string }[] };
  assert.equal(manifest.id, 'com.example.support-dashboard-premium');
  assert.deepEqual(manifest.tools.map((x) => x.name), ['findTickets']);
});

test('the help desk does not answer: the fallback chart shows empty bars and the page says why', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: { helpdesk: {} } });
  const page = app.page;
  await page.waitFor((p) => p.shows('Could not load the ticket counts') && p.shows('Could not load this page of tickets'), 'both errors');
  await overview(page);
  assert.deepEqual(
    page.get('byPriorityBasic').props['items'],
    CHART_ITEMS.map((c) => ({ ...c, waitingOnUs: 0, waitingOnCustomer: 0 })),
  );
  assert.ok(page.shows('Not loaded yet'));
});

test('across a restart: nothing is asked again, the filters are kept and the fallback is still drawn', async (t) => {
  const app = await open(t);
  await overview(app.page);
  await app.page.event('byPriorityBasic', 'select', { index: 3, series: 'waitingOnUs' });
  await pageQueries(app, 2);
  const again = await app.restart({ clock: '2026-11-14T09:00:00Z' });
  assert.deepEqual(again.reviewed, []);
  await loaded(again);
  assert.equal(choice(again.page, 'Priority'), 'low');
  await overview(again.page);
  assert.deepEqual(charts(again.page).map((n) => n.id), ['byPriorityBasic']);
  assert.equal(item(await report(again), 'control', 'charts:breakdownChart')?.status, 'degraded');
  assert.equal(stat(again.page, 'Oldest open ticket'), '23 days');
});

test('a year and a few days after the day of its dates, the sample still reads as current: the newest ticket is days old, and so is the oldest open one', async (t) => {
  // 369 days later; the sample's dates move by 52 whole weeks, so each keeps its weekday and its distance from the others.
  const app = await open(t, { clock: '2027-11-17T12:00:00Z' });
  const page = app.page;
  const newest = (rows(page)[0] as { cells: { value: unknown }[] }).cells.map((c) => c.value);
  assert.ok(newest.includes('2027-11-12T11:43:00Z'), `the newest ticket's last activity was five days ago: ${JSON.stringify(newest)}`);
  assert.equal(stat(page, 'Oldest open ticket'), '27 days', 'as on the day of the sample, 22 days, and the five days since its last whole week');
});
