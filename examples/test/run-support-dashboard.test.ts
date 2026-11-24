/**
 * Support dashboard, driven end to end through the reference host: the page as
 * a person uses it (its two sections, the chart on Overview, the filters, the
 * search, ordering and paging the ticket list, a ticket opened beside it), the
 * agent over MCP, a manual clock for the hourly refresh, narrowed and declined
 * permissions, and the data folder across restarts.
 *
 * The sample help desk answers every list call with the same 60 open tickets,
 * a next cursor and a total of 2,847, whatever the query. So these tests check
 * the query the app sends to the help desk, as the audit log records it,
 * rather than which rows come back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { exampleSample, operations, start, withoutAnswers } from './drive.ts';
import type { AuditRecord, CallResult, Driven, Page, ViewNode } from './drive.ts';

const EXAMPLE = 'support-dashboard';
const START = '2026-11-13T12:00:00Z';
/** Not solved yet: the status condition of the counts and of the list's default. */
const ACTIVE = { field: 'status', op: 'in', value: ['new', 'open', 'pending'] };
const NEWEST = [{ field: 'updatedAt', direction: 'desc' }];
/** The cursor the sample help desk gives for the page after the first. */
const NEXT = 'cursor-eyJvZmZzZXQiOjYwfQ';
const FRESH = 'Updated now. Refreshes every hour.';

interface Row {
  cells: { field: string; value: unknown }[];
}

/** The query of one page of the ticket list, as the app should send it. */
function listQuery(filter: unknown[], sort: unknown[] = NEWEST, cursor: string | null = null): Record<string, unknown> {
  return { filter, sort, limit: 50, cursor };
}

/** Reads of the help desk, oldest first: by a sourced entry, or by an action when `source` is null. */
function reads(records: AuditRecord[], source?: 'overview' | 'ticketPage' | null): AuditRecord[] {
  return operations(records, 'helpdesk.list').filter((r) => source === undefined || (r.data?.['source'] ?? null) === source);
}

/** Waits until the ticket list has been read `count` times and gives the query of each read. */
async function pageQueries(app: Driven, count: number): Promise<unknown[]> {
  const records = await app.waitForAudit((r) => reads(r, 'ticketPage').length >= count, `${count} reads of the ticket list`);
  return reads(records, 'ticketPage').map((r) => r.data?.['input']);
}

/**
 * Checks that what was just done read the ticket list exactly once more, with
 * `query`. `before` is the number of reads before it.
 */
async function readOnceMore(app: Driven, before: number, query: Record<string, unknown>): Promise<void> {
  const queries = await pageQueries(app, before + 1);
  assert.equal(queries.length, before + 1, 'one read for one change');
  assert.deepEqual(queries.at(-1), query);
}

async function pageReadCount(app: Driven): Promise<number> {
  return reads(await app.audit(), 'ticketPage').length;
}

function stat(page: Page, label: string): unknown {
  return page.get({ control: 'stat', text: label }).props['value'];
}

function table(page: Page): ViewNode {
  return page.get({ control: 'table' });
}

function rows(page: Page): Row[] {
  return ((table(page).display as { rows?: Row[] } | null)?.rows ?? []) as Row[];
}

function display(page: Page): Record<string, unknown> {
  return table(page).display as Record<string, unknown>;
}

function choice(page: Page, label: 'Priority' | 'Status'): unknown {
  return page.get({ control: 'choice', text: label }).props['value'];
}

function alertMessage(page: Page, title: string): unknown {
  return page.get({ control: 'alert', text: title }).props['message'];
}

function code(r: CallResult | { ok: boolean; error?: { code: string } }): string {
  return r.ok ? 'ok' : (r as { error: { code: string } }).error.code;
}

/** Waits until both sources have been read and the page shows the result. */
function loaded(app: Driven): Promise<void> {
  return app.page.waitFor((p) => p.find('freshness')?.props['value'] === FRESH && rows(p).length > 0 && !p.shows('Loading tickets'), 'the tickets to load');
}

async function open(t: Parameters<typeof start>[0], options: Partial<Parameters<typeof start>[1]> = {}): Promise<Driven> {
  const app = await start(t, { example: EXAMPLE, clock: START, ...options });
  await loaded(app);
  return app;
}

test('opens with the permission given: the counts, the chart and the first page of tickets', async (t) => {
  const app = await open(t);
  assert.deepEqual(
    app.reviewed.map((r) => [r.key, r.required]),
    [['readTickets', true]],
  );
  const asked = app.reviewed[0]!.raw;
  assert.deepEqual(asked['rate'], { count: 600, per: 'PT1H' });
  assert.deepEqual((asked['target'] as { scopes: { name: string }[] }).scopes.map((s) => s.name), ['records.read'], 'reading only: the app never changes a ticket');
  assert.match(String(asked['reason']), /never changes or deletes tickets/);

  const page = app.page;
  assert.deepEqual(page.sections(), ['Tickets', 'Overview']);
  assert.equal(page.section, 'Tickets');
  assert.deepEqual(page.titles(), ['Tickets']);
  assert.equal(stat(page, 'Open tickets'), 2847, 'the help desk total, not the 60 counted');
  assert.equal(stat(page, 'Urgent'), 4);
  assert.deepEqual(page.get({ control: 'stat', text: 'Urgent' }).props['trend'], { direction: 'up', label: 'Needs attention', sentiment: 'negative' });
  assert.equal(stat(page, 'Unassigned'), 21);
  assert.equal(stat(page, 'Oldest open ticket'), '21 days', 'the oldest was opened on 23 October');

  assert.equal(page.find('byPriority'), undefined, 'the chart is on Overview');
  assert.deepEqual(await page.chooseSection('Overview'), { ok: true });
  await page.waitForView('overview');
  assert.deepEqual([page.section, page.views], ['Overview', ['overview']]);
  assert.equal(stat(page, 'Open tickets'), 2847, 'the same figures lead');
  const chart = page.get('byPriority');
  assert.equal(chart.control, 'org.openappdefinition.core:chart');
  assert.equal(chart.props['kind'], 'bar');
  assert.equal(chart.props['stacked'], true);
  assert.deepEqual(chart.props['items'], [
    { label: 'Urgent', waitingOnUs: 3, waitingOnCustomer: 1 },
    { label: 'High', waitingOnUs: 11, waitingOnCustomer: 3 },
    { label: 'Normal', waitingOnUs: 23, waitingOnCustomer: 7 },
    { label: 'Low', waitingOnUs: 7, waitingOnCustomer: 5 },
  ]);
  assert.ok(page.shows('Pick a bar to list those tickets. The chart counts the 500 most recently updated of 2,847 open tickets.'), 'the chart says it is partial');
  assert.deepEqual(await page.chooseSection('Tickets'), { ok: true });
  await page.waitForView('home');
  for (const alert of ['Could not load the ticket counts', 'Could not load this page of tickets']) assert.equal(page.shows(alert), false, alert);
  assert.equal(page.find({ control: 'progress' }), undefined, 'not loading');

  assert.equal(choice(page, 'Priority'), 'any');
  assert.equal(choice(page, 'Status'), 'active');
  assert.equal(page.find({ control: 'button', text: 'Clear filters' }), undefined, 'nothing to clear');
  const d = display(page);
  assert.deepEqual([d['page'], d['pageCount'], d['total'], d['complete']], [1, 57, 2847, false]);
  assert.deepEqual(d['sort'], NEWEST[0]);
  assert.deepEqual(
    rows(page)[0]!.cells.map((c) => c.value),
    ['Need to change account owner', 'normal', 'open', 'Chloe Martin', 'Jordan', '2026-11-12T11:57:00Z'],
  );
  // The priority column is drawn by the cell template, as a badge with a tone.
  const badges = page.findAll({ control: 'badge' });
  assert.deepEqual(badges.slice(0, 2).map((b) => [b.props['label'], b.props['tone']]), [['Normal', 'neutral'], ['Open', 'neutral']], 'priority and status in words');
  assert.deepEqual(page.find({ control: 'badge', text: 'Urgent' })?.props['tone'], 'danger');
  assert.deepEqual(page.find({ control: 'badge', text: 'High' })?.props['tone'], 'warning');

  const records = await app.audit();
  const all = reads(records);
  assert.deepEqual(
    all.map((r) => r.data?.['source']),
    ['overview', 'ticketPage'],
    'each source is read once on open',
  );
  assert.deepEqual(all[0]!.data?.['input'], { filter: [ACTIVE], sort: NEWEST, limit: 500 });
  assert.deepEqual(all[1]!.data?.['input'], listQuery([ACTIVE]));
  for (const r of all) {
    assert.equal(r.outcome, 'ok');
    assert.equal(r.principal?.kind, 'app');
    // Each source went to loading before it was read.
    const loading = records.findIndex((x) => x.kind === 'state' && JSON.stringify(x.data).includes(`sources.${String(r.data?.['source'])}`));
    assert.ok(loading >= 0 && loading < records.indexOf(r), `${String(r.data?.['source'])} was loading before it was read`);
  }
});

test('the clock: minutes since the update, an hourly re-read of both sources, and the age of the oldest ticket', async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  const page = app.page;

  app.advance('PT30M');
  await page.waitFor((p) => p.find('freshness')?.props['value'] === 'Updated 30 minutes ago. Refreshes every hour.', 'half an hour later');
  assert.equal(reads(await app.audit()).length, 2, 'nothing is read between refreshes');

  app.advance('PT30M');
  const readAt = (at: string) => (r: AuditRecord[]) => ['overview', 'ticketPage'].every((s) => reads(r, s as 'overview').some((x) => x.at === at && x.outcome === 'ok'));
  await app.waitForAudit(readAt('2026-11-13T13:00:00Z'), 'both sources read an hour later');
  await page.waitFor((p) => p.find('freshness')?.props['value'] === FRESH, 'the update time to move');

  // The oldest ticket's age is counted in calendar days, so it grows at midnight; the agent is told.
  const changed: string[] = [];
  agent.client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => {
    changed.push(n.params.uri);
  });
  const oldest = await agent.uri('oldestOpenDays');
  await agent.client.subscribeResource({ uri: oldest });
  assert.equal(await agent.read('oldestOpenDays'), 21);
  // Hour by hour: a jump of several hours at once is caught up with fewer reads, all at the time jumped to.
  for (let hour = 14; hour <= 24; hour++) {
    app.advance('PT1H');
    await app.waitForAudit(readAt(hour === 24 ? '2026-11-14T00:00:00Z' : `2026-11-13T${hour}:00:00Z`), `both sources read at ${hour}:00`);
  }
  await page.waitFor((p) => stat(p, 'Oldest open ticket') === '22 days', 'the oldest ticket to be a day older');
  assert.equal(await agent.read('oldestOpenDays'), 22, 'the agent reads what the page shows');
  assert.ok(changed.includes(oldest), 'the agent heard that oldestOpenDays changed');
  const hourly = reads(await app.auditAll(), 'overview').filter((r) => r.at > START);
  assert.deepEqual(
    hourly.map((r) => r.at.slice(11, 16)),
    ['13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00', '00:00'],
    'once every hour, on the hour',
  );
});

test('narrowing the list from the page: priority, status and search each change the query once, and Clear filters puts it back', async (t) => {
  const app = await open(t);
  const page = app.page;
  let n = await pageReadCount(app);

  assert.deepEqual(await page.input({ control: 'choice', text: 'Priority' }, 'urgent'), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'urgent' }, ACTIVE]));
  await page.waitFor((p) => choice(p, 'Priority') === 'urgent' && p.find({ control: 'button', text: 'Clear filters' }) !== undefined, 'the priority to show');
  assert.equal(table(page).props['empty'], 'No tickets match these filters.');

  assert.deepEqual(await page.input({ control: 'choice', text: 'Status' }, 'solved'), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'urgent' }, { field: 'status', op: 'eq', value: 'solved' }]));

  // A status the list does not offer is refused by the control and changes nothing.
  const refused = await page.input({ control: 'choice', text: 'Status' }, 'archived');
  assert.equal(code(refused), 'action.invalidInput');

  assert.deepEqual(await page.input({ control: 'choice', text: 'Status' }, 'any'), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'urgent' }]));
  assert.deepEqual(await page.input({ control: 'choice', text: 'Priority' }, 'any'), { ok: true });
  await readOnceMore(app, n++, listQuery([]));
  await page.waitFor((p) => choice(p, 'Priority') === 'any', 'any priority');
  assert.equal(table(page).props['empty'], 'No tickets with this status.');

  // The search is applied when submitted, trimmed.
  await page.input({ control: 'textInput' }, '  refund ');
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === '  refund ', 'the words to be typed');
  assert.equal(await pageReadCount(app), n, 'typing alone does not search');
  assert.deepEqual(await page.submit(), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'subject', op: 'contains', value: 'refund' }]));
  assert.equal(table(page).props['empty'], 'No tickets match these filters.');

  assert.deepEqual(await page.press({ control: 'button', text: 'Clear filters' }), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE]));
  await page.waitFor((p) => p.find({ control: 'button', text: 'Clear filters' }) === undefined, 'the button to go');
  assert.equal(page.get({ control: 'textInput' }).props['value'], null, 'the search box is emptied');
  assert.deepEqual([choice(page, 'Priority'), choice(page, 'Status')], ['any', 'active']);

  // Choosing what is already chosen does not read the list again.
  await page.input({ control: 'choice', text: 'Status' }, 'active');
  await page.input({ control: 'choice', text: 'Priority' }, 'low');
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'low' }, ACTIVE]));
  assert.equal(reads(await app.audit(), 'overview').length, 1, 'the counts do not depend on the filters');
});

test('picking a bar of the chart filters the list to that priority and to tickets not solved yet', async (t) => {
  const app = await open(t);
  const page = app.page;
  await page.input({ control: 'choice', text: 'Status' }, 'closed');
  let n = (await pageQueries(app, 2)).length;
  await page.chooseSection('Overview');
  await page.waitForView('overview');

  assert.deepEqual(await page.event('byPriority', 'select', { index: 1, series: 'waitingOnCustomer' }), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'high' }, ACTIVE]));
  await page.waitFor((p) => p.section === 'Tickets' && choice(p, 'Priority') === 'high' && choice(p, 'Status') === 'active', 'Tickets, with the filters following the bar');
  await page.chooseSection('Overview');
  await page.waitForView('overview');

  assert.deepEqual(await page.event('byPriority', 'select', { index: 3, series: 'waitingOnUs' }), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'low' }, ACTIVE]));

  // What a chart cannot pick.
  await page.chooseSection('Overview');
  await page.waitForView('overview');
  assert.equal(code(await page.event('byPriority', 'select', { index: 4, series: 'waitingOnUs' })), 'action.invalidInput');
  assert.equal(code(await page.event('byPriority', 'select', { index: 0, series: 'label' })), 'action.invalidInput', 'the category is not a series');
  await page.chooseSection('Overview');
  await page.waitForView('overview');
  assert.deepEqual(await page.event('byPriority', 'select', { index: 0, series: 'waitingOnUs' }), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'urgent' }, ACTIVE]));
});

test('ordering the list by a column asks the help desk for that order, from the first page', async (t) => {
  const app = await open(t);
  const page = app.page;
  assert.deepEqual(await page.event({ control: 'table' }, 'page', { page: 2 }), { ok: true });
  let n = (await pageQueries(app, 2)).length;

  assert.deepEqual(await page.event({ control: 'table' }, 'sort', { field: 'subject', direction: 'asc' }), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE], [{ field: 'subject', direction: 'asc' }]));
  await page.waitFor((p) => display(p)['page'] === 1, 'the first page');
  assert.deepEqual(table(page).props['sort'], { field: 'subject', direction: 'asc' });

  for (const field of ['priority', 'status', 'requester', 'assignee', 'updatedAt']) {
    assert.deepEqual(await page.event({ control: 'table' }, 'sort', { field, direction: 'desc' }), { ok: true }, field);
    await readOnceMore(app, n++, listQuery([ACTIVE], [{ field, direction: 'desc' }]));
  }
  // A column the table does not show, and a direction that does not exist.
  assert.equal(code(await page.event({ control: 'table' }, 'sort', { field: 'channel', direction: 'asc' })), 'action.invalidInput');
  assert.equal(code(await page.event({ control: 'table' }, 'sort', { field: 'subject', direction: 'up' })), 'action.invalidInput');
  assert.equal(await pageReadCount(app), n);
});

test('paging by cursor: the next page, pages already visited, and pages that cannot be reached yet', async (t) => {
  const app = await open(t);
  const page = app.page;
  const go = (p: number) => page.event({ control: 'table' }, 'page', { page: p });
  let n = await pageReadCount(app);

  assert.deepEqual(await go(2), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, NEXT));
  await page.waitFor((p) => display(p)['page'] === 2, 'page 2');
  // The sample help desk gives the same next cursor on every page, so page 3 asks what page 2 asked, and nothing is read again.
  assert.deepEqual(await go(3), { ok: true });
  await page.waitFor((p) => display(p)['page'] === 3, 'page 3');
  assert.equal(await pageReadCount(app), n);

  // Skipping ahead: the help desk has given no cursor for page 5 yet.
  const skip = await go(5);
  assert.equal(code(skip), 'action.forbidden');
  assert.equal(code(await go(57)), 'action.forbidden', 'the last page is not reachable by cursor');
  // Pages the table knows do not exist.
  assert.equal(code(await go(0)), 'action.invalidInput');
  assert.equal(code(await go(58)), 'action.invalidInput');
  assert.equal(await pageReadCount(app), n, 'refused moves read nothing');

  assert.deepEqual(await go(1), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE]));

  // The hourly refresh re-reads the page that is showing.
  assert.deepEqual(await go(2), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, NEXT));
  app.advance('PT1H');
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, NEXT));

  // A new filter starts again from the first page, with one read.
  assert.deepEqual(await page.input({ control: 'choice', text: 'Priority' }, 'normal'), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'normal' }, ACTIVE]));
  await page.waitFor((p) => display(p)['page'] === 1, 'back to page 1');
  // And the cursors visited before are forgotten.
  assert.equal(code(await go(3)), 'action.forbidden');
});

test('a page move the app refuses leaves the table on the page it shows', async (t) => {
  const app = await open(t);
  const page = app.page;
  assert.deepEqual(await page.event({ control: 'table' }, 'page', { page: 2 }), { ok: true });
  await page.waitFor((p) => display(p)['page'] === 2, 'page 2');
  assert.equal(code(await page.event({ control: 'table' }, 'page', { page: 5 })), 'action.forbidden');
  assert.equal(display(page)['page'], 2, 'the page the rows belong to');
  assert.equal(table(page).props['page'], 2);
});

test('the last page of the help desk: without a next cursor the list goes no further, and the chart is complete', async (t) => {
  const sample = exampleSample(EXAMPLE);
  const list = sample['helpdesk']!['list'] as Record<string, unknown>;
  delete list['next'];
  delete list['total'];
  const app = await open(t, { sample, agent: true });
  const page = app.page;
  assert.equal(stat(page, 'Open tickets'), 60, 'without a total, the tickets counted');
  assert.equal(page.shows(/^The chart counts the 500/), false, 'the chart counts every open ticket');
  assert.equal(display(page)['total'], null);
  assert.equal(code(await page.event({ control: 'table' }, 'page', { page: 2 })), 'action.forbidden');
  const agent = await app.agent();
  assert.equal(await agent.read('chartIsPartial'), false);
  assert.equal(await agent.read('openCount'), 60);
});

test('an empty help desk: no counts, no oldest ticket, and the empty list says why', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: { helpdesk: { list: { items: [], total: 0 } } } });
  const page = app.page;
  await page.waitFor((p) => p.find('freshness')?.props['value'] === FRESH, 'the empty list to load');
  assert.equal(stat(page, 'Open tickets'), 0);
  assert.equal(stat(page, 'Urgent'), 0);
  assert.deepEqual(page.get({ control: 'stat', text: 'Urgent' }).props['trend'], { direction: 'flat', label: 'None open', sentiment: 'positive' });
  assert.equal(stat(page, 'Oldest open ticket'), 'None');
  assert.deepEqual(rows(page), []);
  assert.equal(table(page).props['empty'], 'No tickets with this status.');
  await page.input({ control: 'textInput' }, 'refund');
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === 'refund', 'the words to be typed');
  await page.submit();
  await page.waitFor((p) => table(p).props['empty'] === 'No tickets match these filters.', 'the empty message for a search');
});

test('a ticket opens beside the list with its details, and closing it leaves the list as it was', async (t) => {
  const app = await open(t);
  const page = app.page;
  await page.input({ control: 'choice', text: 'Priority' }, 'high');
  await pageQueries(app, 2);

  assert.deepEqual(await page.select(/^How do I export my data\? \|/), { ok: true });
  await page.waitForView('ticket');
  assert.deepEqual(page.titles(), ['Tickets', 'How do I export my data?'], 'beside the list, titled by its subject');
  assert.equal(page.shows('This ticket is no longer in the list'), false);
  assert.deepEqual(page.get({ control: 'badge', text: 'High priority' }).props['tone'], 'warning');
  assert.ok(page.find({ control: 'badge', text: 'New' }) !== undefined);
  for (const [label, value] of [['Requester', 'Ivan Petrov'], ['Assignee', 'Nobody yet'], ['Opened', 'Nov 10, 2026'], ['Came in by', 'Chat'], ['Last activity', 'yesterday']] as const) {
    assert.ok(page.shows(label) && page.shows(value), `${label}: ${value}`);
  }
  assert.equal(page.find({ control: 'button', text: /^Back/ }), undefined, 'no Back button: the list stays beside it');
  assert.equal(choice(page, 'Priority'), 'high', 'the filters are as they were');

  assert.deepEqual(await page.select(/^Need to change account owner \|/), { ok: true });
  await page.waitFor((p) => p.titles()[1] === 'Need to change account owner', 'the other ticket beside the list');
  assert.ok(page.shows('Jordan'));
  await page.back();
  await page.waitFor((p) => p.views.length === 1, 'the ticket to close');
  assert.equal(code(await page.event({ control: 'table' }, 'select', { index: 60 })), 'action.invalidInput', 'no row there');
  assert.equal(await pageReadCount(app), 2, 'opening a ticket reads nothing');
});

test('the help desk cannot be reached: both parts of the page say so, the rest still works, and a later start recovers', async (t) => {
  const failing = await start(t, { example: EXAMPLE, clock: START, sample: withoutAnswers(exampleSample(EXAMPLE), 'helpdesk.list') });
  const page = failing.page;
  await page.waitFor((p) => p.shows('Could not load the ticket counts') && p.shows('Could not load this page of tickets'), 'both errors');
  assert.equal(alertMessage(page, 'Could not load the ticket counts'), 'The help desk did not answer. The counts will appear at the next hourly refresh.');
  assert.equal(alertMessage(page, 'Could not load this page of tickets'), 'The help desk did not answer. Try changing a filter, or come back later.');
  assert.equal(page.get('freshness').props['value'], 'Not loaded yet');
  assert.equal(stat(page, 'Oldest open ticket'), 'None');
  assert.equal(page.find({ control: 'progress' }), undefined, 'no longer loading');
  assert.deepEqual(rows(page), []);
  const records = await failing.audit();
  assert.deepEqual(
    reads(records).map((r) => [r.data?.['source'], r.error?.code]),
    [
      ['overview', 'capability.failed'],
      ['ticketPage', 'capability.failed'],
    ],
  );
  // Changing a filter tries again, as the message suggests.
  await page.input({ control: 'choice', text: 'Priority' }, 'urgent');
  const again = await failing.waitForAudit((r) => reads(r, 'ticketPage').length === 2, 'another try');
  assert.equal(reads(again, 'ticketPage')[1]!.outcome, 'error');

  const recovered = await failing.restart({ sample: exampleSample(EXAMPLE) });
  await loaded(recovered);
  assert.equal(recovered.page.shows('Could not load the ticket counts'), false);
  assert.equal(recovered.page.shows('Could not load this page of tickets'), false);
  assert.equal(stat(recovered.page, 'Open tickets'), 2847);
});

test('a refresh that fails keeps the last counts and page and says so, and the next refresh recovers', async (t) => {
  const app = await open(t);
  const page = app.page;
  app.answer('helpdesk.list', { error: 'The help desk is down for maintenance.' });
  app.advance('PT1H');
  await page.waitFor((p) => p.shows('Could not load the ticket counts') && p.shows('Could not load this page of tickets'), 'both refreshes to fail');
  assert.equal(alertMessage(page, 'Could not load the ticket counts'), 'Showing the counts from the last successful refresh.');
  assert.equal(alertMessage(page, 'Could not load this page of tickets'), 'Showing the page as it was last loaded.');
  assert.equal(stat(page, 'Open tickets'), 2847, 'the last counts stay');
  assert.equal(rows(page).length > 0, true, 'the last page stays');
  assert.equal(page.get('freshness').props['value'], 'Updated 1 hour ago. Refreshes every hour.');

  app.answer('helpdesk.list', undefined);
  app.advance('PT1H');
  await page.waitFor((p) => !p.shows('Could not load the ticket counts') && !p.shows('Could not load this page of tickets'), 'the next refresh to work');
  assert.equal(page.get('freshness').props['value'], FRESH);
  assert.deepEqual(
    reads(await app.audit()).map((r) => `${r.at.slice(11, 16)} ${String(r.data?.['source'])} ${r.error?.code ?? r.outcome}`),
    ['12:00 overview ok', '12:00 ticketPage ok', '13:00 overview capability.failed', '13:00 ticketPage capability.failed', '14:00 overview ok', '14:00 ticketPage ok'],
  );
});

test('a refresh beyond a narrowed rate is put off: the last counts and page stay with no error, and the read is made once the rate allows', async (t) => {
  // Three reads in an hour and a half: the two on open and one for a filter, then none until the first ones age out.
  const app = await open(t, { approve: { readTickets: { rate: { count: 3, per: 'PT90M' } } } });
  const page = app.page;
  await page.input({ control: 'choice', text: 'Priority' }, 'high');
  await pageQueries(app, 2);
  const log = async (): Promise<string[]> => reads(await app.audit()).map((r) => `${r.at.slice(11, 16)} ${String(r.data?.['source'])} ${r.error?.code ?? r.outcome}`);

  app.advance('PT1H');
  await app.waitForAudit((r) => r.filter((x) => x.kind === 'grant.deny' && x.error?.code === 'grant.rateLimited').length >= 2, 'both refreshes to be put off');
  assert.deepEqual(await log(), ['12:00 overview ok', '12:00 ticketPage ok', '12:00 ticketPage ok'], 'no read was made');
  assert.equal(page.shows('Could not load the ticket counts'), false, 'a read put off is not an error');
  assert.equal(page.shows('Could not load this page of tickets'), false);
  assert.equal(stat(page, 'Open tickets'), 2847, 'the last counts stay');
  assert.equal(rows(page).length > 0, true, 'the last page stays');
  assert.equal(page.get('freshness').props['value'], 'Updated 1 hour ago. Refreshes every hour.');

  // An hour and a half after the first reads the rate allows them again: each source is read once.
  app.advance('PT30M');
  await page.waitFor((p) => p.find('freshness')?.props['value'] === FRESH, 'the reads the rate put off');
  assert.deepEqual(await log(), ['12:00 overview ok', '12:00 ticketPage ok', '12:00 ticketPage ok', '13:30 overview ok', '13:30 ticketPage ok']);
  assert.equal(page.shows('Could not load the ticket counts'), false);
});

test('a permission narrowed to small reads: the list works and the counts say they could not load', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, agent: true, approve: { readTickets: { where: 'input.limit <= 100' } } });
  const page = app.page;
  await page.waitFor((p) => p.shows('Could not load the ticket counts') && rows(p).length > 0, 'the list without the counts');
  assert.equal(page.get('freshness').props['value'], 'Not loaded yet');
  assert.equal(page.shows('Could not load this page of tickets'), false);
  const records = await app.audit();
  assert.deepEqual(
    reads(records).map((r) => [r.data?.['source'], r.error?.code ?? r.outcome]),
    [
      ['overview', 'grant.denied'],
      ['ticketPage', 'ok'],
    ],
  );
  const agent = await app.agent();
  assert.equal(code(await agent.call('findTickets', { limit: 100 })), 'ok', 'within the narrowed permission');
});

test('the help desk permission declined: the app does not open and the page says why', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: { readTickets: false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  assert.equal(!app.ready.ok && app.ready.error.code, 'host.load');
  const status = await app.page.waitForStatus(['declined']);
  assert.deepEqual((status['declined'] as { requests: { key: string }[] }).requests.map((r) => r.key), ['readTickets']);
});

test('a declined permission is recorded in the audit log', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: { readTickets: false }, allowFailure: true });
  const records = await app.auditAll();
  const denied = records.find((r) => r.kind === 'grant.deny' && r.data?.['request'] === 'readTickets');
  assert.equal(denied?.data?.['decision'], 'declined');
});

test('the agent sees exactly what the agent surface lists', async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  assert.deepEqual(await agent.tools(), ['findTickets'], 'the view plumbing is not offered');
  const listed = ['openCount', 'urgentCount', 'unassignedCount', 'oldestOpenDays', 'priorityChart', 'chartIsPartial'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  assert.deepEqual(Object.fromEntries(await Promise.all(listed.map(async (n) => [n, await agent.read(n)] as const))), {
    openCount: 2847,
    urgentCount: 4,
    unassignedCount: 21,
    oldestOpenDays: 21,
    priorityChart: [
      { priority: 'urgent', label: 'Urgent', waitingOnUs: 3, waitingOnCustomer: 1 },
      { priority: 'high', label: 'High', waitingOnUs: 11, waitingOnCustomer: 3 },
      { priority: 'normal', label: 'Normal', waitingOnUs: 23, waitingOnCustomer: 7 },
      { priority: 'low', label: 'Low', waitingOnUs: 7, waitingOnCustomer: 5 },
    ],
    chartIsPartial: true,
  });

  // Entries not listed read as unknown, and cannot be watched.
  const base = await agent.uri('openCount');
  for (const name of ['filters', 'sortKey', 'page', 'cursors', 'searchDraft', 'overview', 'ticketPage', 'openTickets', 'byPriority']) {
    const uri = base.replace(/openCount$/, name);
    await assert.rejects(agent.read(uri), name);
    await assert.rejects(agent.client.subscribeResource({ uri }), name);
  }

  // The internal actions are refused exactly as a name that does not exist.
  const unknown = await agent.call('bogus');
  assert.equal(code(unknown), 'action.forbidden');
  for (const [name, args] of [
    ['filterTickets', { priority: 'high' }],
    ['clearFilters', {}],
    ['sortTickets', { field: 'subject', direction: 'asc' }],
    ['goToPage', { page: 2 }],
  ] as const) {
    const r = await agent.call(name, args);
    assert.deepEqual(r.ok ? null : r.error, unknown.ok ? null : unknown.error, name);
  }

  const manifest = (await agent.read('manifest')) as { tools: { name: string }[]; events: unknown[]; instructions: string };
  assert.deepEqual(manifest.tools.map((x) => x.name), ['findTickets']);
  assert.deepEqual(manifest.events, []);
  assert.match(manifest.instructions, /chartIsPartial says whether there are more/);
  assert.deepEqual(await agent.events(), []);
  // The agent does not hold full access, so its resolution report is names and statuses only.
  const report = (await agent.read('report')) as { items: Record<string, unknown>[] };
  assert.ok(report.items.length > 0);
  for (const item of report.items) assert.deepEqual(Object.keys(item).sort(), ['kind', 'name', 'status']);
  assert.ok(report.items.every((i) => i['status'] === 'satisfied'));
});

test("the agent's findTickets: the query it sends, guards both ways, and input that fails validation", async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  const base = reads(await app.audit()).length;

  const found = await agent.call('findTickets');
  assert.equal(code(found), 'ok');
  const tickets = found.ok ? (found.value as { id: string }[]) : [];
  assert.equal(tickets[0]?.id, 'T-48232');
  assert.equal(code(await agent.call('findTickets', { priority: 'urgent', status: 'solved', search: '  refund ', limit: 100 })), 'ok');
  assert.equal(code(await agent.call('findTickets', { priority: null, status: 'any', search: '   ', limit: 1 })), 'ok');

  assert.equal(code(await agent.call('findTickets', { limit: 0 })), 'action.forbidden');
  assert.equal(code(await agent.call('findTickets', { limit: 101 })), 'action.forbidden');
  assert.equal(code(await agent.call('findTickets', { limit: 'ten' })), 'action.invalidInput');
  assert.equal(code(await agent.call('findTickets', { limit: 2.5 })), 'action.invalidInput');
  assert.equal(code(await agent.call('findTickets', { priority: 1 })), 'action.invalidInput');
  assert.equal(code(await agent.call('findTickets', { assignee: 'Sam' })), 'action.invalidInput');

  const records = await app.audit();
  const calls = reads(records, null);
  assert.equal(reads(records).length, base + 3, 'refused calls never reach the help desk');
  assert.deepEqual(
    calls.map((r) => r.data?.['input']),
    [
      { filter: [ACTIVE], sort: NEWEST, limit: 20 },
      {
        filter: [
          { field: 'priority', op: 'eq', value: 'urgent' },
          { field: 'status', op: 'eq', value: 'solved' },
          { field: 'subject', op: 'contains', value: 'refund' },
        ],
        sort: NEWEST,
        limit: 100,
      },
      { filter: [], sort: NEWEST, limit: 1 },
    ],
  );
  for (const r of calls) {
    assert.equal(r.principal?.kind, 'agent');
    const cause = records.find((x) => x.id === r.cause);
    assert.equal(cause?.kind, 'action');
    assert.equal(cause?.data?.['action'], 'findTickets');
    assert.equal(cause?.surface, 'agent');
  }

  // The agent reads its own calls in full in the audit log.
  const own = ((await agent.read('audit')) as { records: { kind: string; data: Record<string, unknown> | null; outline?: boolean }[] }).records;
  const invoked = own.filter((r) => r.kind === 'action' && r.data?.['action'] === 'findTickets' && r.data?.['phase'] === 'invoke');
  assert.ok(invoked.some((r) => JSON.stringify(r.data?.['input']) === JSON.stringify({ limit: 101 })), 'its refused call too');
  assert.ok(own.filter((r) => r.kind === 'operation').every((r) => r.outline === true), 'the reads its calls caused are in outline');
});

test('findTickets refuses a priority or status it does not offer, as the page does', async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  assert.equal(code(await agent.call('findTickets', { status: 'archived' })), 'action.forbidden');
  assert.equal(code(await agent.call('findTickets', { priority: 'whenever' })), 'action.forbidden');
  assert.equal(code(await agent.call('findTickets', { priority: 'urgent', status: 'any' })), 'ok');
});

test('what persists across a restart: the filters and the order, but not the page or the words being typed', async (t) => {
  const app = await open(t);
  const page = app.page;
  await page.input({ control: 'choice', text: 'Priority' }, 'high');
  await page.input({ control: 'textInput' }, 'refund');
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === 'refund', 'the words to be typed');
  await page.submit();
  await page.event({ control: 'table' }, 'sort', { field: 'requester', direction: 'desc' });
  await page.event({ control: 'table' }, 'page', { page: 2 });
  await page.input({ control: 'textInput' }, 'half typed');
  const kept = [
    { field: 'priority', op: 'eq', value: 'high' },
    ACTIVE,
    { field: 'subject', op: 'contains', value: 'refund' },
  ];
  await readOnceMore(app, 4, listQuery(kept, [{ field: 'requester', direction: 'desc' }], NEXT));

  const again = await app.restart({ clock: '2026-11-14T09:00:00Z' });
  assert.deepEqual(again.reviewed, [], 'the permission given before is not asked again');
  await loaded(again);
  const p2 = again.page;
  assert.equal(p2.view, 'home');
  assert.equal(choice(p2, 'Priority'), 'high');
  assert.ok(p2.find({ control: 'button', text: 'Clear filters' }) !== undefined);
  assert.deepEqual(table(p2).props['sort'], { field: 'requester', direction: 'desc' });
  assert.equal(display(p2)['page'], 1, 'the page is for one visit only');
  assert.equal(p2.get({ control: 'textInput' }).props['value'], null, 'the half-typed search is gone');
  assert.equal(stat(p2, 'Oldest open ticket'), '22 days');
  const after = reads(await again.audit()).filter((r) => r.at === '2026-11-14T09:00:00Z');
  assert.deepEqual(
    after.map((r) => r.data?.['input']),
    [{ filter: [ACTIVE], sort: NEWEST, limit: 500 }, listQuery(kept, [{ field: 'requester', direction: 'desc' }])],
    'the first read after the restart uses the kept filters and order, from the first page',
  );
});

test('every outside effect is in the audit log, only reads, and each can be traced to what caused it', async (t) => {
  const app = await open(t, { agent: true });
  const agent = await app.agent();
  await app.page.chooseSection('Overview');
  await app.page.waitForView('overview');
  await app.page.event('byPriority', 'select', { index: 0, series: 'waitingOnUs' });
  assert.equal(code(await agent.call('findTickets', { limit: 5 })), 'ok');
  app.advance('PT1H');
  const records = await app.waitForAudit((r) => reads(r).length === 6, 'six reads');
  const effects = operations(records);
  assert.equal(effects.length, 6);
  for (const e of effects) {
    assert.equal(`${String(e.data?.['capability'])}.${String(e.data?.['operation'])}`, 'helpdesk.list', 'the app only lists tickets');
    assert.equal(e.data?.['scope'], 'records.read');
    assert.equal(typeof e.data?.['grant'], 'string', 'each names the grant used');
    assert.equal(e.outcome, 'ok');
  }
  const byId = new Map(records.map((r) => [r.id, r]));
  const rootOf = (r: AuditRecord): AuditRecord => {
    let x = r;
    while (x.cause !== undefined && byId.has(x.cause)) x = byId.get(x.cause)!;
    return x;
  };
  const [overview, firstPage, picked, agentRead] = effects;
  assert.deepEqual(rootOf(overview!).data, { event: 'load', definition: 'com.example.support-dashboard', version: '1.0.0' });
  assert.equal(byId.get(firstPage!.cause!)?.data?.['event'], 'open');
  const handler = rootOf(picked!);
  assert.equal(handler.kind, 'handler');
  assert.equal(handler.principal?.kind, 'person');
  assert.equal(handler.surface, 'visual');
  assert.match(String(handler.data?.['handler']), /\/on\/select$/, 'the bar the person picked');
  assert.equal(rootOf(agentRead!).principal?.kind, 'agent');
});
