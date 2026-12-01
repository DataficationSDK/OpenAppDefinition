/**
 * Support dashboard, driven end to end through the reference host: the page as
 * a person uses it (its two sections, the chart on Overview, the filters, the
 * search, ordering and paging the ticket list, a ticket opened beside it), the
 * agent over MCP, a manual clock for the hourly refresh, narrowed and declined
 * permissions, and the data folder across restarts.
 *
 * The sample gives the help desk's tickets under `$records`, so the reference
 * records provider answers every read from them: filters, the search, the
 * order and the pages the app asks for give the tickets a real help desk
 * would. These tests check both the query the app sends, as the audit log
 * records it, and the rows that come back, against the tickets of the sample
 * filtered and ordered as the records contract says.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { exampleSample, operations, start } from './drive.ts';
import type { AuditRecord, CallResult, Driven, Page, ViewNode } from './drive.ts';

const EXAMPLE = 'support-dashboard';
const START = '2026-11-13T12:00:00Z';
/** Not solved yet: the status condition of the counts and of the list's default. */
const ACTIVE = { field: 'status', op: 'in', value: ['new', 'open', 'pending'] };
const NEWEST = [{ field: 'updatedAt', direction: 'desc' }];
const FRESH = 'Updated now. Refreshes every hour.';

interface Ticket {
  id: string;
  subject: string;
  priority: string;
  status: string;
  requester: string;
  assignee: string | null;
  channel: string;
  createdAt: string;
  updatedAt: string;
}

/** The help desk's tickets as the sample gives them, in the order they were created. */
const TICKETS = (exampleSample(EXAMPLE)['helpdesk'] as { $records: Ticket[] })['$records'];
const isActive = (t: Ticket): boolean => ['new', 'open', 'pending'].includes(t.status);
/** The open tickets by priority, waiting on the team and waiting on the customer, as the sample holds them. */
const CHART_ITEMS = [
  { label: 'Urgent', waitingOnUs: 7, waitingOnCustomer: 2 },
  { label: 'High', waitingOnUs: 30, waitingOnCustomer: 9 },
  { label: 'Normal', waitingOnUs: 78, waitingOnCustomer: 25 },
  { label: 'Low', waitingOnUs: 28, waitingOnCustomer: 11 },
];

/**
 * The tickets a help desk lists for a filter and an order, as the records
 * contract defines them: null before any text, text by code point, and ties
 * in the order the tickets were created.
 */
function listed(pass: (t: Ticket) => boolean, sort: { field: string; direction: string } = NEWEST[0]!): Ticket[] {
  const field = sort.field as keyof Ticket;
  const compare = (a: string | null, b: string | null): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1);
  return TICKETS.filter(pass).sort((a, b) => (sort.direction === 'desc' ? -1 : 1) * compare(a[field], b[field]));
}

/** The cells of one page of tickets, as the table shows them. */
function pageOf(tickets: Ticket[], page = 1): unknown[][] {
  return tickets.slice((page - 1) * 50, page * 50).map((t) => [t.subject, t.priority, t.status, t.requester, t.assignee, t.updatedAt]);
}

interface Row {
  cells: { field: string; value: unknown }[];
}

/** The query of one page of the ticket list, as the app should send it; a cursor of `true` stands for any cursor the help desk gave. */
function listQuery(filter: unknown[], sort: unknown[] = NEWEST, cursor: string | null | true = null): Record<string, unknown> {
  return { filter, sort, limit: 50, cursor };
}

/** Reads of the help desk, oldest first: by a sourced entry, or by an action when `source` is null. */
function reads(records: AuditRecord[], source?: 'overview' | 'ticketPage' | null): AuditRecord[] {
  return operations(records, 'helpdesk.list').filter((r) => source === undefined || (r.data?.['source'] ?? null) === source);
}

/** Waits until the ticket list has been read `count` times and gives the query of each read. */
async function pageQueries(app: Driven, count: number): Promise<Record<string, unknown>[]> {
  const records = await app.waitForAudit((r) => reads(r, 'ticketPage').length >= count, `${count} reads of the ticket list`);
  return reads(records, 'ticketPage').map((r) => r.data?.['input'] as Record<string, unknown>);
}

/**
 * Checks that what was just done read the ticket list exactly once more, with
 * `query`. `before` is the number of reads before it. A cursor of `true`
 * stands for any cursor the help desk gave.
 */
async function readOnceMore(app: Driven, before: number, query: Record<string, unknown>): Promise<void> {
  const queries = await pageQueries(app, before + 1);
  assert.equal(queries.length, before + 1, 'one read for one change');
  const last = { ...queries.at(-1)! };
  if (query['cursor'] === true) {
    assert.equal(typeof last['cursor'], 'string', 'a cursor the help desk gave');
    last['cursor'] = true;
  }
  assert.deepEqual(last, query);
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

function shown(page: Page): unknown[][] {
  return rows(page).map((r) => r.cells.map((c) => c.value));
}

function display(page: Page): Record<string, unknown> {
  return table(page).display as Record<string, unknown>;
}

/** Waits until the table shows these tickets, on this page of as many as the list holds. */
async function showsTickets(page: Page, tickets: Ticket[], what: string, at = 1): Promise<void> {
  const want = JSON.stringify(pageOf(tickets, at));
  await page.waitFor((p) => JSON.stringify(shown(p)) === want && display(p)['page'] === at && display(p)['total'] === tickets.length, what);
  assert.equal(display(page)['pageCount'], Math.max(1, Math.ceil(tickets.length / 50)), `${what}: the pages`);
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

test('the sample holds a help desk to read: every priority and status, open and finished tickets, and a combination that finds nothing', () => {
  assert.equal(TICKETS.length, 240);
  assert.equal(TICKETS.filter(isActive).length, 190);
  for (const p of ['urgent', 'high', 'normal', 'low']) assert.ok(TICKETS.some((t) => t.priority === p), p);
  for (const s of ['new', 'open', 'pending', 'solved', 'closed']) assert.ok(TICKETS.some((t) => t.status === s), s);
  for (const c of ['email', 'chat', 'phone', 'web']) assert.ok(TICKETS.some((t) => t.channel === c), c);
  assert.equal(TICKETS.filter((t) => t.priority === 'urgent' && t.status === 'closed').length, 0, 'no urgent ticket is closed');
  assert.equal(new Set(TICKETS.map((t) => t.id)).size, TICKETS.length, 'each ticket has its own number');
  for (const t of TICKETS) assert.ok(t.createdAt <= t.updatedAt && t.updatedAt < START, `${t.id} was opened before its last activity, and both before the tests' day`);
});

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
  assert.equal(stat(page, 'Open tickets'), 190, 'the help desk total');
  assert.equal(stat(page, 'Urgent'), 9);
  assert.deepEqual(page.get({ control: 'stat', text: 'Urgent' }).props['trend'], { direction: 'up', label: 'Needs attention', sentiment: 'negative' });
  assert.equal(stat(page, 'Unassigned'), 34);
  assert.equal(stat(page, 'Oldest open ticket'), '22 days', 'the oldest was opened on 22 October');

  assert.equal(page.find('byPriority'), undefined, 'the chart is on Overview');
  assert.deepEqual(await page.chooseSection('Overview'), { ok: true });
  await page.waitForView('overview');
  assert.deepEqual([page.section, page.views], ['Overview', ['overview']]);
  assert.equal(stat(page, 'Open tickets'), 190, 'the same figures lead');
  const chart = page.get('byPriority');
  assert.equal(chart.control, 'org.openappdefinition.core:chart');
  assert.equal(chart.props['kind'], 'bar');
  assert.equal(chart.props['stacked'], true);
  assert.deepEqual(chart.props['items'], CHART_ITEMS);
  assert.ok(page.shows('Pick a bar to list those tickets.'), 'the chart counts every open ticket');
  assert.equal(page.shows(/^Pick a bar to list those tickets\. The chart counts/), false, 'and does not say it is partial');
  assert.deepEqual(await page.chooseSection('Tickets'), { ok: true });
  await page.waitForView('home');
  for (const alert of ['Could not load the ticket counts', 'Could not load this page of tickets']) assert.equal(page.shows(alert), false, alert);
  assert.equal(page.find({ control: 'progress' }), undefined, 'not loading');

  assert.equal(choice(page, 'Priority'), 'any');
  assert.equal(choice(page, 'Status'), 'active');
  assert.equal(page.find({ control: 'button', text: 'Clear filters' }), undefined, 'nothing to clear');
  const d = display(page);
  assert.deepEqual([d['page'], d['pageCount'], d['total'], d['complete']], [1, 4, 190, false]);
  assert.deepEqual(d['sort'], NEWEST[0]);
  assert.deepEqual(shown(page), pageOf(listed(isActive)), 'the 50 open tickets with the latest activity, newest first');
  assert.deepEqual(shown(page)[0], ['Need to change account owner', 'normal', 'pending', 'Rosa Pinto', 'Sam', '2026-11-13T11:43:00Z']);
  // The priority column is drawn by the cell template, as a badge with a tone.
  const badges = page.findAll({ control: 'badge' });
  assert.deepEqual(badges.slice(0, 2).map((b) => [b.props['label'], b.props['tone']]), [['Normal', 'neutral'], ['Waiting on customer', 'warning']], 'priority and status in words');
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
  assert.equal(await agent.read('oldestOpenDays'), 22);
  // Hour by hour: a jump of several hours at once is caught up with fewer reads, all at the time jumped to.
  for (let hour = 14; hour <= 24; hour++) {
    app.advance('PT1H');
    await app.waitForAudit(readAt(hour === 24 ? '2026-11-14T00:00:00Z' : `2026-11-13T${hour}:00:00Z`), `both sources read at ${hour}:00`);
  }
  await page.waitFor((p) => stat(p, 'Oldest open ticket') === '23 days', 'the oldest ticket to be a day older');
  assert.equal(await agent.read('oldestOpenDays'), 23, 'the agent reads what the page shows');
  assert.ok(changed.includes(oldest), 'the agent heard that oldestOpenDays changed');
  const hourly = reads(await app.auditAll(), 'overview').filter((r) => r.at > START);
  assert.deepEqual(
    hourly.map((r) => r.at.slice(11, 16)),
    ['13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00', '00:00'],
    'once every hour, on the hour',
  );
});

test('narrowing the list from the page: priority, status, both, a search and Clear filters each send one query and show the tickets it finds', async (t) => {
  const app = await open(t);
  const page = app.page;
  let n = await pageReadCount(app);
  const urgent = { field: 'priority', op: 'eq', value: 'urgent' };

  assert.deepEqual(await page.input({ control: 'choice', text: 'Priority' }, 'urgent'), { ok: true });
  await readOnceMore(app, n++, listQuery([urgent, ACTIVE]));
  await showsTickets(page, listed((x) => x.priority === 'urgent' && isActive(x)), 'the nine open urgent tickets');
  assert.equal(rows(page).length, 9);
  assert.ok(page.find({ control: 'button', text: 'Clear filters' }) !== undefined);

  assert.deepEqual(await page.input({ control: 'choice', text: 'Status' }, 'solved'), { ok: true });
  await readOnceMore(app, n++, listQuery([urgent, { field: 'status', op: 'eq', value: 'solved' }]));
  await showsTickets(page, listed((x) => x.priority === 'urgent' && x.status === 'solved'), 'the three solved urgent tickets');
  assert.equal(rows(page).length, 3);

  // A combination the help desk holds no ticket for.
  assert.deepEqual(await page.input({ control: 'choice', text: 'Status' }, 'closed'), { ok: true });
  await readOnceMore(app, n++, listQuery([urgent, { field: 'status', op: 'eq', value: 'closed' }]));
  await page.waitFor((p) => display(p)['total'] === 0 && rows(p).length === 0, 'no urgent ticket is closed');
  assert.equal(table(page).props['empty'], 'No tickets match these filters.');
  assert.ok(page.shows('No tickets match these filters.'), 'the empty list says why');

  // A status the list does not offer is refused by the control and changes nothing.
  const refused = await page.input({ control: 'choice', text: 'Status' }, 'archived');
  assert.equal(code(refused), 'action.invalidInput');

  assert.deepEqual(await page.input({ control: 'choice', text: 'Status' }, 'any'), { ok: true });
  await readOnceMore(app, n++, listQuery([urgent]));
  await showsTickets(page, listed((x) => x.priority === 'urgent'), 'every urgent ticket');
  assert.deepEqual(await page.input({ control: 'choice', text: 'Priority' }, 'any'), { ok: true });
  await readOnceMore(app, n++, listQuery([]));
  await showsTickets(page, listed(() => true), 'every ticket, finished ones too');
  assert.equal(display(page)['total'], 240);

  // A status alone.
  assert.deepEqual(await page.input({ control: 'choice', text: 'Status' }, 'pending'), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'status', op: 'eq', value: 'pending' }]));
  await showsTickets(page, listed((x) => x.status === 'pending'), 'the tickets waiting on the customer');
  assert.ok(shown(page).every((r) => r[2] === 'pending'));
  assert.deepEqual(await page.input({ control: 'choice', text: 'Status' }, 'active'), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE]));

  // The search is applied when submitted, trimmed, and finds the words in any letter case.
  await page.input({ control: 'textInput' }, '  refund ');
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === '  refund ', 'the words to be typed');
  assert.equal(await pageReadCount(app), n, 'typing alone does not search');
  assert.deepEqual(await page.submit(), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE, { field: 'subject', op: 'contains', value: 'refund' }]));
  const refunds = listed((x) => isActive(x) && x.subject.toLowerCase().includes('refund'));
  assert.ok(refunds.some((x) => x.subject.includes('refund')) && refunds.some((x) => !x.subject.includes('refund')), 'the sample writes the word both with and without a capital');
  await showsTickets(page, refunds, 'every open ticket whose subject says refund, in any case');
  assert.ok(shown(page).every((r) => String(r[0]).toLowerCase().includes('refund')));
  assert.ok(shown(page).some((r) => r[0] === 'Refund not received for order'), 'a subject that starts with a capital is found by the word in small letters');

  assert.deepEqual(await page.press({ control: 'button', text: 'Clear filters' }), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE]));
  await page.waitFor((p) => p.find({ control: 'button', text: 'Clear filters' }) === undefined, 'the button to go');
  await showsTickets(page, listed(isActive), 'the open tickets again');
  assert.equal(page.get({ control: 'textInput' }).props['value'], null, 'the search box is emptied');
  assert.deepEqual([choice(page, 'Priority'), choice(page, 'Status')], ['any', 'active']);

  // Choosing what is already chosen does not read the list again.
  await page.input({ control: 'choice', text: 'Status' }, 'active');
  await page.input({ control: 'choice', text: 'Priority' }, 'low');
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'low' }, ACTIVE]));
  await showsTickets(page, listed((x) => x.priority === 'low' && isActive(x)), 'the open low tickets');
  assert.equal(reads(await app.audit(), 'overview').length, 1, 'the counts do not depend on the filters');
  assert.equal(stat(page, 'Open tickets'), 190, 'nor do the figures');
});

test('picking a bar of the chart lists the open tickets of that priority', async (t) => {
  const app = await open(t);
  const page = app.page;
  await page.input({ control: 'choice', text: 'Status' }, 'closed');
  await showsTickets(page, listed((x) => x.status === 'closed'), 'the closed tickets');
  let n = (await pageQueries(app, 2)).length;
  await page.chooseSection('Overview');
  await page.waitForView('overview');

  assert.deepEqual(await page.event('byPriority', 'select', { index: 1, series: 'waitingOnCustomer' }), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'high' }, ACTIVE]));
  await page.waitFor((p) => p.section === 'Tickets' && choice(p, 'Priority') === 'high' && choice(p, 'Status') === 'active', 'Tickets, with the filters following the bar');
  const high = listed((x) => x.priority === 'high' && isActive(x));
  await showsTickets(page, high, 'the open high tickets');
  assert.equal(high.length, CHART_ITEMS[1]!.waitingOnUs + CHART_ITEMS[1]!.waitingOnCustomer, 'as many as the bar counts');
  await page.chooseSection('Overview');
  await page.waitForView('overview');
  // Back on Overview, the bar pressed before is not left marked: the list it opened shows the filters instead.
  assert.equal((page.get('byPriority').display as { selected?: unknown }).selected ?? null, null);

  assert.deepEqual(await page.event('byPriority', 'select', { index: 3, series: 'waitingOnUs' }), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'low' }, ACTIVE]));
  await showsTickets(page, listed((x) => x.priority === 'low' && isActive(x)), 'the open low tickets');

  // What a chart cannot pick.
  await page.chooseSection('Overview');
  await page.waitForView('overview');
  assert.equal(code(await page.event('byPriority', 'select', { index: 4, series: 'waitingOnUs' })), 'action.invalidInput');
  assert.equal(code(await page.event('byPriority', 'select', { index: 0, series: 'label' })), 'action.invalidInput', 'the category is not a series');
  await page.chooseSection('Overview');
  await page.waitForView('overview');
  assert.deepEqual(await page.event('byPriority', 'select', { index: 0, series: 'waitingOnUs' }), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'urgent' }, ACTIVE]));
  await showsTickets(page, listed((x) => x.priority === 'urgent' && isActive(x)), 'the open urgent tickets');
});

test('ordering the list by a column, both ways: the help desk orders every page, from the first', async (t) => {
  const app = await open(t);
  const page = app.page;
  assert.deepEqual(await page.event({ control: 'table' }, 'page', { page: 2 }), { ok: true });
  await showsTickets(page, listed(isActive), 'page 2', 2);
  let n = (await pageQueries(app, 2)).length;

  for (const field of ['subject', 'requester', 'assignee', 'updatedAt']) {
    for (const direction of ['asc', 'desc']) {
      assert.deepEqual(await page.event({ control: 'table' }, 'sort', { field, direction }), { ok: true }, `${field} ${direction}`);
      await readOnceMore(app, n++, listQuery([ACTIVE], [{ field, direction }]));
      await showsTickets(page, listed(isActive, { field, direction }), `ordered by ${field}, ${direction}`);
      assert.deepEqual(table(page).props['sort'], { field, direction });
    }
  }
  // Priority and status are stored as words whose order as text means nothing to a person: neither column offers an order, and the action refuses both.
  const columns = table(page).props['columns'] as { field: string; sortable?: boolean }[];
  assert.deepEqual(columns.filter((c) => c.sortable === true).map((c) => c.field), ['subject', 'requester', 'assignee', 'updatedAt']);
  for (const field of ['priority', 'status']) {
    assert.equal(code(await page.event({ control: 'table' }, 'sort', { field, direction: 'asc' })), 'action.invalidInput', field);
  }
  // Tickets nobody is assigned to come first in ascending order.
  await page.event({ control: 'table' }, 'sort', { field: 'assignee', direction: 'asc' });
  await readOnceMore(app, n++, listQuery([ACTIVE], [{ field: 'assignee', direction: 'asc' }]));
  await showsTickets(page, listed(isActive, { field: 'assignee', direction: 'asc' }), 'by assignee');
  assert.deepEqual(shown(page).slice(0, 34).map((r) => r[4]), Array(34).fill(null));

  // A column the table does not show, and a direction that does not exist.
  assert.equal(code(await page.event({ control: 'table' }, 'sort', { field: 'channel', direction: 'asc' })), 'action.invalidInput');
  assert.equal(code(await page.event({ control: 'table' }, 'sort', { field: 'subject', direction: 'up' })), 'action.invalidInput');
  assert.equal(await pageReadCount(app), n);
});

test('paging by cursor: the next pages to the last, back again, and pages that cannot be reached yet', async (t) => {
  const app = await open(t);
  const page = app.page;
  const go = (p: number) => page.event({ control: 'table' }, 'page', { page: p });
  const active = listed(isActive);
  let n = await pageReadCount(app);

  assert.deepEqual(await go(2), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, true));
  await showsTickets(page, active, 'page 2', 2);
  const cursors = [(await pageQueries(app, n)).at(-1)!['cursor']];

  // Skipping ahead: the help desk has given no cursor for page 4 yet.
  assert.equal(code(await go(4)), 'action.forbidden');
  // Pages the table knows do not exist.
  assert.equal(code(await go(0)), 'action.invalidInput');
  assert.equal(code(await go(5)), 'action.invalidInput');
  assert.equal(await pageReadCount(app), n, 'refused moves read nothing');

  assert.deepEqual(await go(3), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, true));
  await showsTickets(page, active, 'page 3', 3);
  cursors.push((await pageQueries(app, n)).at(-1)!['cursor']);
  assert.notEqual(cursors[1], cursors[0], 'each page has a cursor of its own');

  assert.deepEqual(await go(4), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, true));
  await showsTickets(page, active, 'the last page', 4);
  assert.equal(rows(page).length, 40, 'the last 40 of 190');
  assert.equal(display(page)['hasNext'], false, 'the help desk says there is no page after it');

  // Back: each page visited is read again with the cursor kept for it.
  assert.deepEqual(await go(2), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, true));
  assert.equal((await pageQueries(app, n)).at(-1)!['cursor'], cursors[0], 'the cursor kept for page 2');
  await showsTickets(page, active, 'page 2 again', 2);
  assert.deepEqual(await go(1), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE]));
  await showsTickets(page, active, 'page 1 again');

  // The hourly refresh re-reads the page that is showing.
  assert.deepEqual(await go(3), { ok: true });
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, cursors[1] as string));
  app.advance('PT1H');
  await readOnceMore(app, n++, listQuery([ACTIVE], NEWEST, cursors[1] as string));
  await showsTickets(page, active, 'page 3 after the refresh', 3);

  // A new filter starts again from the first page, with one read.
  assert.deepEqual(await page.input({ control: 'choice', text: 'Priority' }, 'normal'), { ok: true });
  await readOnceMore(app, n++, listQuery([{ field: 'priority', op: 'eq', value: 'normal' }, ACTIVE]));
  await showsTickets(page, listed((x) => x.priority === 'normal' && isActive(x)), 'the open normal tickets, from the first page');
  // And the cursors visited before are forgotten.
  assert.equal(code(await go(3)), 'action.forbidden');
});

test('a page move the app refuses leaves the table on the page it shows', async (t) => {
  const app = await open(t);
  const page = app.page;
  assert.deepEqual(await page.event({ control: 'table' }, 'page', { page: 2 }), { ok: true });
  await page.waitFor((p) => display(p)['page'] === 2, 'page 2');
  assert.equal(code(await page.event({ control: 'table' }, 'page', { page: 4 })), 'action.forbidden');
  assert.equal(display(page)['page'], 2, 'the page the rows belong to');
  assert.equal(table(page).props['page'], 2);
});

test('more open tickets than the chart counts: it says it counts the 500 most recently updated', async (t) => {
  // 520 open tickets, one urgent in every ten, updated a minute apart.
  const many = Array.from({ length: 520 }, (_, i) => ({
    ...TICKETS[0]!,
    id: `T-${10000 + i}`,
    priority: i % 10 === 0 ? 'urgent' : 'normal',
    status: 'open',
    updatedAt: new Date(Date.parse('2026-11-12T00:00:00Z') + i * 60_000).toISOString().replace('.000', ''),
  }));
  const app = await open(t, { sample: { helpdesk: { $records: many } }, agent: true });
  const page = app.page;
  assert.equal(stat(page, 'Open tickets'), 520, 'the help desk total');
  assert.equal(stat(page, 'Urgent'), 50, 'counted among the 500 read');
  await page.chooseSection('Overview');
  await page.waitForView('overview');
  assert.ok(page.shows('Pick a bar to list those tickets. The chart counts the 500 most recently updated of 520 open tickets.'));
  const agent = await app.agent();
  assert.equal(await agent.read('chartIsPartial'), true);
  assert.equal(await agent.read('openCount'), 520);
});

test('a help desk whose one page says there is no next one and gives no total: the list goes no further, and the chart counts what it read', async (t) => {
  // A fixed answer, as a help desk that does not count would give it.
  const items = listed(isActive).slice(0, 60);
  const app = await open(t, { sample: { helpdesk: { list: { items, next: null } } }, agent: true });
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
  const app = await start(t, { example: EXAMPLE, clock: START, sample: { helpdesk: { $records: [] } } });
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
  const high = listed((x) => x.priority === 'high' && isActive(x));
  await showsTickets(page, high, 'the open high tickets');

  assert.deepEqual(await page.select(/^How do I export my data\? \| high \| new \|/), { ok: true });
  await page.waitForView('ticket');
  assert.deepEqual(page.titles(), ['Tickets', 'How do I export my data?'], 'beside the list, titled by its subject');
  assert.equal(page.shows('This ticket is no longer in the list'), false);
  assert.deepEqual(page.get({ control: 'badge', text: 'High priority' }).props['tone'], 'warning');
  assert.ok(page.find({ control: 'badge', text: 'New' }) !== undefined);
  for (const [label, value] of [['Requester', 'Femi Adeyemi'], ['Assignee', 'Nobody yet'], ['Opened', 'Nov 13, 2026'], ['Came in by', 'Chat'], ['Last activity', '26 minutes ago']] as const) {
    assert.ok(page.shows(label) && page.shows(value), `${label}: ${value}`);
  }
  assert.equal(page.find({ control: 'button', text: /^Back/ }), undefined, 'no Back button: the list stays beside it');
  assert.equal(choice(page, 'Priority'), 'high', 'the filters are as they were');

  const other = high.find((x) => x.assignee !== null && high.filter((y) => y.subject === x.subject).length === 1)!;
  assert.deepEqual(await page.select(new RegExp(`^${other.subject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|`)), { ok: true });
  await page.waitFor((p) => p.titles()[1] === other.subject, 'the other ticket beside the list');
  assert.ok(page.shows(other.assignee!));
  await page.back();
  await page.waitFor((p) => p.views.length === 1, 'the ticket to close');
  assert.equal(code(await page.event({ control: 'table' }, 'select', { index: high.length })), 'action.invalidInput', 'no row there');
  assert.equal(await pageReadCount(app), 2, 'opening a ticket reads nothing');
});

test('the help desk does not answer: both parts of the page say so, the rest still works, and a later start recovers', async (t) => {
  const failing = await start(t, { example: EXAMPLE, clock: START, sample: { helpdesk: {} } });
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
  assert.equal(stat(recovered.page, 'Open tickets'), 190);
  assert.deepEqual(shown(recovered.page), pageOf(listed((x) => x.priority === 'urgent' && isActive(x))), 'the priority chosen before is kept');
});

test('a refresh that fails keeps the last counts and page and says so, and the next refresh recovers', async (t) => {
  const app = await open(t);
  const page = app.page;
  app.answer('helpdesk.list', { error: 'The help desk is down for maintenance.' });
  app.advance('PT1H');
  await page.waitFor((p) => p.shows('Could not load the ticket counts') && p.shows('Could not load this page of tickets'), 'both refreshes to fail');
  assert.equal(alertMessage(page, 'Could not load the ticket counts'), 'Showing the counts from the last successful refresh.');
  assert.equal(alertMessage(page, 'Could not load this page of tickets'), 'Showing the page as it was last loaded.');
  assert.equal(stat(page, 'Open tickets'), 190, 'the last counts stay');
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
  assert.equal(stat(page, 'Open tickets'), 190, 'the last counts stay');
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
  assert.deepEqual(await agent.tools(), ['findTickets', 'host_changes'], 'the view plumbing is not offered');
  const listed = ['openCount', 'urgentCount', 'unassignedCount', 'oldestOpenDays', 'priorityChart', 'chartIsPartial'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  assert.deepEqual(Object.fromEntries(await Promise.all(listed.map(async (n) => [n, await agent.read(n)] as const))), {
    openCount: 190,
    urgentCount: 9,
    unassignedCount: 34,
    oldestOpenDays: 22,
    priorityChart: ['urgent', 'high', 'normal', 'low'].map((priority, i) => ({ priority, ...CHART_ITEMS[i]! })),
    chartIsPartial: false,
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
  const tickets = found.ok ? (found.value as Ticket[]) : [];
  assert.deepEqual(tickets, listed(isActive).slice(0, 20), 'the 20 open tickets with the latest activity');
  const narrowed = await agent.call('findTickets', { priority: 'low', status: 'pending', limit: 100 });
  assert.deepEqual(narrowed.ok ? narrowed.value : null, listed((x) => x.priority === 'low' && x.status === 'pending'), 'what it asks for, and nothing else');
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
  assert.equal(reads(records).length, base + 4, 'refused calls never reach the help desk');
  assert.deepEqual(
    calls.map((r) => r.data?.['input']),
    [
      { filter: [ACTIVE], sort: NEWEST, limit: 20 },
      { filter: [{ field: 'priority', op: 'eq', value: 'low' }, { field: 'status', op: 'eq', value: 'pending' }], sort: NEWEST, limit: 100 },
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
  const byRequester = { field: 'requester', direction: 'desc' };
  const found = listed((x) => x.subject.toLowerCase().includes('not'), byRequester);
  assert.equal(Math.ceil(found.length / 50), 2, 'two pages of tickets whose subject says not');
  await page.input({ control: 'choice', text: 'Status' }, 'any');
  await page.input({ control: 'textInput' }, 'not');
  await page.waitFor((p) => p.get({ control: 'textInput' }).props['value'] === 'not', 'the words to be typed');
  await page.submit();
  await page.event({ control: 'table' }, 'sort', byRequester);
  await showsTickets(page, found, 'the tickets found, by requester');
  await page.event({ control: 'table' }, 'page', { page: 2 });
  await showsTickets(page, found, 'the second page', 2);
  await page.input({ control: 'textInput' }, 'half typed');
  const kept = [{ field: 'subject', op: 'contains', value: 'not' }];
  await readOnceMore(app, 4, listQuery(kept, [byRequester], true));

  const again = await app.restart({ clock: '2026-11-14T09:00:00Z' });
  assert.deepEqual(again.reviewed, [], 'the permission given before is not asked again');
  await loaded(again);
  const p2 = again.page;
  assert.equal(p2.view, 'home');
  assert.deepEqual([choice(p2, 'Priority'), choice(p2, 'Status')], ['any', 'any']);
  assert.ok(p2.find({ control: 'button', text: 'Clear filters' }) !== undefined);
  assert.deepEqual(table(p2).props['sort'], byRequester);
  assert.equal(display(p2)['page'], 1, 'the page is for one visit only');
  await showsTickets(p2, found, 'the first page of what the kept filters find');
  assert.equal(p2.get({ control: 'textInput' }).props['value'], null, 'the half-typed search is gone');
  assert.equal(stat(p2, 'Oldest open ticket'), '23 days');
  const after = reads(await again.audit()).filter((r) => r.at === '2026-11-14T09:00:00Z');
  assert.deepEqual(
    after.map((r) => r.data?.['input']),
    [{ filter: [ACTIVE], sort: NEWEST, limit: 500 }, listQuery(kept, [byRequester])],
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

test('a year and a few days after the day of its dates, the sample still reads as current: the newest ticket is days old, and so is the oldest open one', async (t) => {
  // 369 days later; the sample's dates move by 52 whole weeks, so each keeps its weekday and its distance from the others.
  const app = await open(t, { clock: '2027-11-17T12:00:00Z' });
  const page = app.page;
  const newest = rows(page)[0]!.cells.map((c) => c.value);
  assert.ok(newest.includes('2027-11-12T11:43:00Z'), `the newest ticket's last activity was five days ago: ${JSON.stringify(newest)}`);
  assert.equal(stat(page, 'Oldest open ticket'), '27 days', 'as on the day of the sample, 22 days, and the five days since its last whole week');
});
