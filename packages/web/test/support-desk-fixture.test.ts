/**
 * The support desk fixture against its sample's records: the reference
 * records provider answers its ticket list, so the filters, the search, the
 * order and the pages a person chooses change what is listed, and the last
 * page says there is no next one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { App, Approver, Decision } from '@openappdefinition/runtime';
import { createSession } from '@openappdefinition/view';
import type { LocalSession, ViewNode } from '@openappdefinition/view';
import { webControls } from '../src/index.ts';
import { alice, readJson, registry, repo } from './helpers.ts';

const DIR = join(repo, 'packages/web/fixtures/support-desk');

interface Ticket {
  id: string;
  subject: string;
  priority: string;
  status: string;
  updatedAt: string;
}

interface TicketPage {
  items: Ticket[];
  next?: string | null;
  total?: number;
}

const TICKETS = (readJson(join(DIR, 'sample-data.json')) as { helpdesk: { $records: Ticket[] } }).helpdesk.$records;
const ACTIVE = TICKETS.filter((t) => ['new', 'open', 'pending'].includes(t.status));

const approveAll: Approver = {
  async decide(requests) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

interface Desk {
  app: App;
  session: LocalSession;
}

async function desk(): Promise<Desk> {
  const reg = registry();
  const definition = readJson(join(DIR, 'support-desk.oad.json')) as Definition;
  const checked = check(definition, reg);
  assert.ok(checked.linked !== undefined, 'the fixture links');
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  let n = 0;
  const set = providersFor(checked.linked, { clock, newId: () => `id-${++n}`, sample: readJson(join(DIR, 'sample-data.json')) });
  const host = new Host({ registry: reg, providers: set.providers, approver: approveAll, clock, random: new SeededRandom(3), storage: new MemoryStorage(), isHostReference: set.isHostReference });
  const loaded = await host.load(definition, { principal: alice });
  assert.ok(loaded.ok, loaded.ok ? '' : loaded.error.message);
  await loaded.app.settled();
  await loaded.app.open('visual');
  await loaded.app.settled();
  const session = createSession(loaded.app, { controls: webControls, confirm: async () => true });
  await session.settled();
  return { app: loaded.app, session };
}

function page(d: Desk): TicketPage {
  return d.app.evaluate('=state.ticketPage') as TicketPage;
}

/** Every node shown, depth first. */
function shown(d: Desk): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    out.push(n);
    for (const c of n.children) visit(c);
    for (const instances of Object.values(n.slots)) for (const i of instances) for (const c of i.nodes) visit(c);
  };
  for (const v of d.session.current().views) if (v.root !== null) visit(v.root);
  return out;
}

/** The node of a control (by its name in the core catalog) with this label. */
function control(d: Desk, name: string, label?: string): ViewNode {
  const n = shown(d).find((x) => x.control === `org.openappdefinition.core:${name}` && (label === undefined || x.props['label'] === label));
  assert.ok(n !== undefined, `a ${name} ${label ?? ''} is shown`);
  return n;
}

/** Sends an event to a control as the person's page does, and waits for the list to follow. */
async function press(d: Desk, node: ViewNode, event: string, payload?: unknown): Promise<void> {
  const r = await d.session.event(node.key, event, payload);
  assert.ok(r.ok, JSON.stringify(r));
  await d.app.settled();
  await d.session.settled();
}

const TABLE = 'table';

test('the support desk lists its active tickets a page at a time, newest activity first, from the sample’s records', async () => {
  const d = await desk();
  const first = page(d);
  const newest = [...ACTIVE].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  assert.equal(first.total, ACTIVE.length);
  assert.deepEqual(first.items.map((t) => t.id), newest.slice(0, 50).map((t) => t.id));
  assert.equal(typeof first.next, 'string', 'there is a next page');
  assert.equal(d.app.evaluate('=state.chartIsPartial'), false, 'the chart counts every open ticket');
  await press(d, control(d, TABLE), 'page', { page: 2 });
  assert.deepEqual(page(d).items.map((t) => t.id), newest.slice(50, 100).map((t) => t.id), 'the second page follows the first');
});

test('a search, a status and an order change what is listed, and the last page has no next one', async () => {
  const d = await desk();
  const form = control(d, 'form', 'Search tickets');
  const words = shown(d).find((n) => n.control === 'org.openappdefinition.core:textInput' && n.pointer.startsWith(`${form.pointer}/`));
  assert.ok(words !== undefined, 'the search words input');
  assert.ok((await d.session.input(words.key, 'value', 'REFUND')).ok);
  await press(d, control(d, 'form', 'Search tickets'), 'submit');
  const found = page(d);
  const refunds = ACTIVE.filter((t) => t.subject.toLowerCase().includes('refund'));
  assert.ok(refunds.length > 0 && refunds.length < ACTIVE.length);
  assert.equal(found.total, refunds.length, 'whatever its capitals');
  assert.deepEqual(found.items.map((t) => t.id).sort(), refunds.map((t) => t.id).sort());

  assert.ok((await d.session.input(words.key, 'value', '')).ok);
  await press(d, control(d, 'form', 'Search tickets'), 'submit');
  await press(d, control(d, 'choice', 'Status'), 'change', { value: 'solved' });
  const solved = TICKETS.filter((t) => t.status === 'solved');
  assert.equal(page(d).total, solved.length);
  assert.ok(page(d).items.every((t) => t.status === 'solved'));

  await press(d, control(d, 'choice', 'Status'), 'change', { value: 'any' });
  await press(d, control(d, TABLE), 'sort', { field: 'subject', direction: 'asc' });
  const bySubject = page(d).items.map((t) => t.subject);
  assert.deepEqual(bySubject, [...bySubject].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.equal(page(d).total, TICKETS.length);
  const pages = Math.ceil(TICKETS.length / 50);
  for (let p = 2; p <= pages; p++) await press(d, control(d, TABLE), 'page', { page: p });
  const last = page(d);
  assert.equal(last.next, null, 'the last page says there is no next one');
  assert.equal(last.items.length, TICKETS.length - (pages - 1) * 50);
  assert.equal((await d.session.event(control(d, TABLE).key, 'page', { page: pages + 1 })).ok, false, 'and no page after it can be reached');
  const columns = control(d, TABLE).props['columns'] as { field: string; sortable?: boolean }[];
  assert.deepEqual(columns.filter((c) => c.sortable === true).map((c) => c.field), ['subject', 'requester', 'assignee', 'updatedAt'], 'priority and status are not offered for ordering');
});
