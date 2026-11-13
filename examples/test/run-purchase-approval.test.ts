/**
 * Purchase Approvals, driven end to end through the reference host: Sam asks
 * to buy something, Marisol (Sam's manager in the sample directory) decides
 * first, and someone in finance decides last. The host serves one person per
 * process, so each person is a restart on the same data folder with another
 * `person`. A manual clock runs the three-day escalation.
 *
 * The host offers no way for one person to let another use an instance. Where
 * a test needs a second person to act, `giveAccess` opens the data folder
 * between runs and delegates access from the first person through the grant
 * store, as a host with sharing would.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAppData } from '@openappdefinition/host';
import { exampleSample, operations, start, withoutAnswers } from './drive.ts';
import type { Agent, AuditRecord, CallResult, Driven, Page } from './drive.ts';

const EXAMPLE = 'purchase-approval';
const APP_ID = 'com.example.purchase-approval';
const START = '2026-11-13T12:00:00Z';

/** The person asking. The sample directory names Marisol as everyone's manager. */
const SAM = { id: 'u-0101', name: 'Sam Ortiz' };
const MARISOL = { id: 'u-0412', name: 'Marisol Vega' };
/** In finance, according to the sample directory. */
const DMITRI = { id: 'u-0177', name: 'Dmitri Holt' };
const FINANCE_TEAM = ['u-0177', 'u-0219', 'u-0350'];

interface Decision {
  at: string;
  by: string;
  byName: string;
  action: string;
  note: string;
}

interface Request {
  id: string;
  title: string;
  amount: number;
  status: string;
  requesterId: string;
  requesterName: string;
  managerId: string | null;
  managerName: string | null;
  escalatedTo: string | null;
  escalatedToName: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  history: Decision[];
  [key: string]: unknown;
}

function code(r: CallResult): string {
  return r.ok ? 'ok' : r.error.code;
}

/** An agent of its own for each person, so one person's agent never collides with another's. */
function agentOf(person: { id: string; name: string }): { id: string; name: string } {
  return { id: `agent-of-${person.id}`, name: `${person.name}'s agent` };
}

async function requests(agent: Agent): Promise<Request[]> {
  return (await agent.read('requests')) as Request[];
}

async function byTitle(agent: Agent, title: string): Promise<Request> {
  const r = (await requests(agent)).find((x) => x.title === title);
  if (r === undefined) throw new Error(`no request titled ${title}`);
  return r;
}

/** Fills the new request form on the page and submits it. */
async function askThroughPage(page: Page, fields: { title: string; amount: number; vendor?: string; category?: string; description?: string; neededBy?: string }): Promise<void> {
  await page.press({ control: 'button', text: 'New request' });
  await page.waitForView('newRequest');
  await page.input({ control: 'textInput', text: 'What do you want to buy?' }, fields.title);
  await page.input({ control: 'numberInput' }, fields.amount);
  await page.input({ control: 'textInput', text: 'Vendor' }, fields.vendor ?? 'Acme');
  await page.input({ control: 'choice' }, fields.category ?? 'equipment');
  if (fields.description !== undefined) await page.input({ control: 'textInput', text: 'Why is it needed?' }, fields.description);
  if (fields.neededBy !== undefined) await page.input({ control: 'dateInput' }, fields.neededBy);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === fields.amount, 'the amount to be typed');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('home');
}

/** Opens a request from a table on the home view, by the table's label and the request's title. */
async function openFrom(page: Page, table: string, title: string): Promise<void> {
  const node = page.get({ control: 'table', where: (n) => n.props['label'] === table });
  const rows = (node.display as { rows: { index: number; cells: { value: unknown }[] }[] }).rows;
  const row = rows.find((r) => r.cells.some((c) => c.value === title));
  if (row === undefined) throw new Error(`no row ${title} in the table ${table}. The screen shows:\n${page.text()}`);
  assert.deepEqual(await page.event({ control: 'table', where: (n) => n.props['label'] === table }, 'select', { index: row.index }), { ok: true });
  await page.waitForView('request');
  await page.waitFor((p) => p.shows(title), `the request ${title}`);
}

/** Types a note and presses a decision button, answering the confirmation when one is asked. */
async function decide(page: Page, button: 'Approve' | 'Send back for changes' | 'Decline', note: string, confirm?: boolean): Promise<void> {
  await page.input({ control: 'textInput', text: 'Note' }, note);
  await page.waitFor((p) => p.get({ control: 'textInput', text: 'Note' }).props['value'] === note, 'the note to be typed');
  const pressed = page.press({ control: 'button', text: button });
  if (confirm !== undefined) {
    const ask = await page.nextConfirmation();
    await ask.answer(confirm);
  }
  assert.deepEqual(await pressed, { ok: true });
}

/** Lines of the history list on the request view. */
function historyLines(page: Page): string[] {
  return page
    .findAll({ control: 'text' })
    .map((n) => String(n.props['value']))
    .filter((v) => /^\d{4}-\d\d-\d\dT/.test(v));
}

/**
 * Lets another person use the instance: closes the run, opens its data folder
 * and delegates full access from `from` to `to` through the grant store. No
 * part of the host offers this; it stands in for a host that can share.
 */
async function giveAccess(app: Driven, from: { id: string }, to: { id: string }): Promise<void> {
  await app.close();
  await app.running.closed;
  const store = await openAppData(app.data, APP_ID, app.clock === undefined ? {} : { clock: app.clock });
  try {
    store.grants.grantAccess({ id: APP_ID, instance: store.instance }, { id: to.id, kind: 'person' }, { actions: '*', resources: '*' }, { id: from.id, kind: 'person' });
  } finally {
    await store.close();
  }
}

/** The notices sent to someone, in order: to whom, what, by which principal, how it went, and the urgency when it is not `normal`. */
function sendTo(records: AuditRecord[]): { to: string; title: string; by: string; outcome: string; urgency?: string }[] {
  return operations(records, 'notify.sendTo').map((r) => {
    const input = r.data?.['input'] as { to: string; title: string; urgency?: string };
    return { to: input.to, title: input.title, by: String(r.principal?.id), outcome: r.error?.code ?? r.outcome, ...(input.urgency === 'normal' ? {} : { urgency: String(input.urgency) }) };
  });
}

function flowMoves(records: AuditRecord[]): string[] {
  return records.filter((r) => r.kind === 'flow').map((r) => `${String(r.data?.['from'])}>${String(r.data?.['to'])} by ${String(r.principal?.id)}`);
}

/** A record's cause chain, from the record itself back to the first record. */
function chainOf(records: AuditRecord[], from: AuditRecord): AuditRecord[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const out = [from];
  for (let r = from; r.cause !== undefined && byId.has(r.cause); ) {
    r = byId.get(r.cause)!;
    out.push(r);
  }
  return out;
}

/** Walks a record's cause chain to its first record. */
function origin(records: AuditRecord[], from: AuditRecord): AuditRecord {
  const byId = new Map(records.map((r) => [r.id, r]));
  let r = from;
  while (r.cause !== undefined && byId.has(r.cause)) r = byId.get(r.cause)!;
  return r;
}

// One person

test('opens for the first person: three required permissions, the home view, and what the agent is offered', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  assert.deepEqual(
    app.reviewed.map((r) => [r.key, r.required]),
    [
      ['lookUpPeople', true],
      ['notifyApprovers', true],
      ['escalateUnattended', true],
    ],
    'no request is optional',
  );
  assert.equal(app.reviewed[0]!.raw['where'], '!has(input.text)');
  assert.deepEqual(app.reviewed[0]!.raw['rate'], { count: 500, per: 'P1D' });
  assert.deepEqual(app.reviewed[1]!.raw['rate'], { count: 200, per: 'P1D' });

  const page = app.page;
  assert.equal(page.view, 'home');
  assert.ok(page.shows("Requests over 500 USD need your manager's approval, then finance's."));
  assert.ok(page.shows('You have not asked to buy anything yet. Use New request to start.'));
  assert.equal(page.find('waitingForYou'), undefined, 'nothing waits for Sam');
  // The person who installs the instance holds every declared role, finance included.
  assert.notEqual(page.find('finance'), undefined, 'the finance overview is shown');
  assert.equal(page.get({ control: 'stat', text: 'Approved this month' }).props['value'], 0);
  assert.ok(page.shows('Approval limit (now 500)'));

  const agent = await app.agent();
  assert.match(agent.client.getInstructions() ?? '', /Use myQueue to see what waits on the user/);
  assert.deepEqual(await agent.tools(), ['approveRequest', 'editDraft', 'myQueue', 'rejectRequest', 'requestPurchase', 'sendBackRequest', 'setApprovalLimit', 'submitRequest', 'withdrawRequest']);
  assert.deepEqual(await agent.resources(), ['approvedThisMonth', 'audit', 'events', 'manifest', 'openRequests', 'overdue', 'report', 'requests', 'settings']);
  assert.deepEqual(await agent.read('settings'), { threshold: 500, currency: 'USD' });
  assert.deepEqual(await agent.read('requests'), []);
  for (const hidden of ['draftTitle', 'decisionNote', 'formError', 'draftLimit']) {
    await assert.rejects(agent.read((await agent.uri('settings')).replace(/settings$/, hidden)), Error, hidden);
  }
  // Internal actions are refused exactly as unknown names are.
  for (const internal of ['findManagerOf', 'findFinanceTeam']) {
    const r = await agent.call(internal, {});
    const unknown = await agent.call('nope');
    assert.equal(code(r), 'action.forbidden');
    assert.deepEqual(!r.ok && r.error, !unknown.ok && unknown.error);
  }
  const manifest = (await agent.read('manifest')) as { events: { name: string }[] };
  assert.deepEqual(manifest.events.map((e) => e.name), ['flow:approval']);
  // Nothing outside the app was touched on open.
  assert.deepEqual(operations(await app.audit()), []);
});

test('a request at or under the limit is approved at once, and the form checks what is typed', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  const page = app.page;
  await page.press({ control: 'button', text: 'New request' });
  await page.waitForView('newRequest');
  assert.ok(page.shows('Total price (USD)'));
  assert.equal(page.get({ control: 'dateInput' }).props['min'], '2026-11-13');

  // An empty form, an amount below the minimum and a missing category are refused by the form.
  const empty = await page.submit();
  assert.equal(empty.ok, false);
  await page.input({ control: 'numberInput' }, 0);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).problems.some((x) => x.code === 'min'), 'the amount to be flagged');
  await page.input({ control: 'textInput', text: 'What do you want to buy?' }, 'Chair');
  await page.input({ control: 'numberInput' }, 500);
  await page.input({ control: 'textInput', text: 'Vendor' }, 'Seats Inc');
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === 500, 'the amount');
  const noCategory = await page.submit();
  assert.equal(noCategory.ok, false, 'category is required in the form, though the handler would default it to other');
  assert.equal(page.shows(/over the approval limit/), false, 'exactly at the limit is not over it');
  await page.input({ control: 'numberInput' }, 501);
  await page.waitForText('This is over the approval limit, so it will go to your manager and then finance.');
  await page.input({ control: 'numberInput' }, 500);

  // Cancelling files nothing.
  assert.deepEqual(await page.cancel(), { ok: true });
  await page.waitForView('home');
  const agent = await app.agent();
  assert.deepEqual(await agent.read('requests'), []);

  await askThroughPage(page, { title: 'Chair', amount: 500, vendor: '  Seats Inc  ', category: 'supplies', description: 'Mine broke', neededBy: '2026-12-01' });
  const chair = await byTitle(agent, 'Chair');
  assert.equal(chair.status, 'approved');
  assert.deepEqual(
    { vendor: chair['vendor'], category: chair['category'], description: chair['description'], neededBy: chair['neededBy'], currency: chair['currency'], requesterId: chair.requesterId, requesterName: chair.requesterName, submittedAt: chair.submittedAt, decidedAt: chair.decidedAt, managerId: chair.managerId },
    { vendor: 'Seats Inc', category: 'supplies', description: 'Mine broke', neededBy: '2026-12-01', currency: 'USD', requesterId: SAM.id, requesterName: SAM.name, submittedAt: START, decidedAt: START, managerId: null },
  );
  assert.deepEqual(chair.history, [{ at: START, by: SAM.id, byName: SAM.name, action: 'approved', note: 'At or under the limit of 500 USD, so it is approved without review.' }]);
  assert.ok(page.shows('Approved'), 'the status badge');
  assert.equal(page.get({ control: 'stat', text: 'Approved this month' }).props['value'], 500);
  assert.equal(await agent.read('approvedThisMonth'), 500);

  // Nobody is told: the requester approved it themselves. The manager is looked up all the same.
  assert.deepEqual(operations(await app.audit()).map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])}`), ['people.manager']);
  await agent.waitForEvent('flow:approval');

  // The form was cleared for the next request.
  await page.press({ control: 'button', text: 'New request' });
  await page.waitForView('newRequest');
  assert.equal(page.get({ control: 'textInput', text: 'What do you want to buy?' }).props['value'] ?? null, null);
});

test('over the limit: the manager is looked up and told, and the request waits for them', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  const agent = await app.agent();
  const laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'managerReview');
  assert.deepEqual([laptop.managerId, laptop.managerName, laptop.submittedAt, laptop.decidedAt], [MARISOL.id, MARISOL.name, START, null]);
  assert.deepEqual(laptop.history.map((h) => [h.action, h.note]), [['submitted', 'Over the limit of 500 USD, so it goes to Marisol Vega, then finance.']]);
  assert.ok(app.page.shows('With your manager'));
  assert.deepEqual(((await agent.read('openRequests')) as Request[]).map((r) => r.title), ['Laptop']);
  assert.deepEqual(await agent.call('myQueue').then((r) => r.ok && r.value), [], 'nothing waits on Sam');

  const records = await app.audit();
  const lookUp = operations(records, 'people.manager');
  assert.equal(lookUp.length, 1);
  assert.deepEqual(lookUp[0]!.data?.['input'], { of: SAM.id });
  const notices = operations(records, 'notify.sendTo');
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0]!.data?.['input'], { to: MARISOL.id, title: 'Purchase request from Sam Ortiz', body: 'Laptop: 1200 USD from Acme. It is waiting for your approval.', view: 'home', urgency: 'normal' });
  // Each outside effect names the grant it used and traces back to the page's handler.
  for (const op of [lookUp[0]!, notices[0]!]) {
    assert.equal(typeof op.data?.['grant'], 'string');
    assert.equal(op.principal?.id, SAM.id);
    const first = origin(records, op);
    assert.equal(first.kind, 'action');
    assert.equal(first.surface, 'visual');
    assert.match(String(first.data?.['handler']), /newRequest\/body\/on\/submit$/);
  }
  assert.deepEqual(flowMoves(records), [`draft>managerReview by ${SAM.id}`]);
});

test('the agent: inputs that fail validation, guards both ways, drafts edited and submitted, withdrawing', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  const agent = await app.agent();
  const base = { title: 'Pens', amount: 20, vendor: 'Shop', category: 'supplies' };
  const ask = async (input: Record<string, unknown>): Promise<string> => code(await agent.call('requestPurchase', input));
  assert.equal(await ask({ amount: 20, vendor: 'Shop', category: 'supplies' }), 'action.invalidInput', 'no title');
  assert.equal(await ask({ ...base, category: 'food' }), 'action.invalidInput', 'an unknown category');
  assert.equal(await ask({ ...base, neededBy: 'tomorrow' }), 'action.invalidInput', 'a date that is not a date');
  assert.equal(await ask({ ...base, amount: '20' }), 'action.invalidInput', 'an amount as text');
  assert.equal(await ask({ ...base, colour: 'red' }), 'action.invalidInput', 'a field the action does not take');
  assert.equal(await ask({ ...base, title: '   ' }), 'action.forbidden', 'a blank title');
  assert.equal(await ask({ ...base, vendor: ' ' }), 'action.forbidden', 'a blank vendor');
  assert.equal(await ask({ ...base, amount: 0 }), 'action.forbidden', 'nothing to pay');
  assert.equal(await ask({ ...base, amount: -3 }), 'action.forbidden', 'a negative amount');
  assert.deepEqual(await agent.read('requests'), [], 'nothing was filed');

  // A draft is kept, edited and submitted later.
  const drafted = await agent.call('requestPurchase', { ...base, title: ' Desk ', amount: 300, submitNow: false, neededBy: '2026-12-01' });
  assert.equal(code(drafted), 'ok');
  const desk = drafted.ok ? (drafted.value as Request) : undefined!;
  assert.deepEqual([desk.title, desk.status, desk.submittedAt, desk.history], ['Desk', 'draft', null, []]);
  const edit = async (input: Record<string, unknown>): Promise<string> => code(await agent.call('editDraft', { id: desk.id, ...input }));
  assert.equal(await edit({ amount: 0 }), 'action.forbidden');
  assert.equal(await edit({ title: '  ' }), 'action.forbidden');
  assert.equal(await edit({ vendor: '' }), 'action.forbidden');
  assert.equal(code(await agent.call('editDraft', { id: 'nope', title: 'x' })), 'action.forbidden');
  assert.equal(await edit({ amount: 'a lot' }), 'action.invalidInput');
  assert.equal(await edit({ amount: 900, description: 'A standing desk' }), 'ok');
  let now = await byTitle(agent, 'Desk');
  assert.deepEqual([now.amount, now['description'], now['vendor']], [900, 'A standing desk', 'Shop'], 'what was left out stays the same');
  assert.equal(code(await agent.call('submitRequest', { id: desk.id })), 'ok');
  assert.equal((await byTitle(agent, 'Desk')).status, 'managerReview');
  assert.equal(code(await agent.call('submitRequest', { id: desk.id })), 'action.forbidden', 'no longer a draft');
  assert.equal(await edit({ amount: 100 }), 'action.forbidden', 'no longer a draft');
  assert.equal(code(await agent.call('submitRequest', { id: 'nope' })), 'action.forbidden');
  assert.equal(code(await agent.call('submitRequest', {})), 'action.invalidInput');

  // A request under the limit through the agent is approved at once.
  const pens = await agent.call('requestPurchase', base);
  assert.equal(pens.ok && (pens.value as Request).status, 'approved');

  // Withdrawing: an open request can be taken back, a decided one cannot.
  assert.equal(code(await agent.call('withdrawRequest', { id: (await byTitle(agent, 'Pens')).id })), 'flow.noTransition');
  assert.equal(code(await agent.call('withdrawRequest', { id: 'nope' })), 'action.forbidden');
  assert.equal(code(await agent.call('withdrawRequest', { id: desk.id, note: 'Bought one second hand' })), 'ok');
  now = await byTitle(agent, 'Desk');
  assert.equal(now.status, 'withdrawn');
  assert.deepEqual(now.history.at(-1), { at: START, by: 'local-agent', byName: 'Agent', action: 'withdrawn', note: 'Bought one second hand' });
  assert.equal(code(await agent.call('withdrawRequest', { id: desk.id })), 'flow.noTransition');
  // Sending back or declining needs a note.
  assert.equal(code(await agent.call('sendBackRequest', { id: desk.id })), 'action.invalidInput');
  assert.equal(code(await agent.call('rejectRequest', { id: desk.id })), 'action.invalidInput');

  await agent.waitFor(async () => (await agent.events()).filter((e) => e === 'flow:approval').length === 3, 'three flow events: submit, approve at once, withdraw');
});

test('the agent files requests under its own id, not the person it acts for', async (t) => {
  // The definition records `user.id` as the requester. For an agent's call `user` is the agent,
  // so the request is not Sam's: it is missing from his own list and the directory is asked for the agent's manager.
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  const agent = await app.agent();
  const r = await agent.call('requestPurchase', { title: 'Laptop', amount: 1200, vendor: 'Acme', category: 'equipment' });
  assert.equal(code(r), 'ok');
  const laptop = r.ok ? (r.value as Request) : undefined!;
  assert.deepEqual([laptop.requesterId, laptop.requesterName], ['local-agent', 'Agent']);
  assert.deepEqual(operations(await app.audit(), 'people.manager')[0]!.data?.['input'], { of: 'local-agent' });
  assert.ok(app.page.shows('You have not asked to buy anything yet. Use New request to start.'), "not in Sam's own list");
  await app.page.waitFor((p) => p.shows(/^Laptop \| Agent \| Marisol Vega/), 'the finance overview to list it');
});

test('the agent cannot approve, send back or set the limit for the person it acts for', async (t) => {
  // Every manager guard compares `user.id` with the stored manager, and every finance guard needs the
  // finance role. The agent is `user` and holds no roles, so these tools never work for it, and approveRequest
  // asks the person to confirm before the flow refuses.
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  await giveAccess(app, SAM, MARISOL);
  const m = await app.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  const agent = await m.agent();
  const id = (await byTitle(agent, 'Laptop')).id;
  assert.deepEqual(await agent.call('myQueue').then((r) => r.ok && r.value), [], 'nothing waits on the agent, though the request waits on Marisol');

  const call = agent.call('approveRequest', { id });
  const ask = await m.page.nextConfirmation();
  assert.equal(ask.principal.kind, 'agent');
  assert.equal(ask.principal.onBehalfOf?.id, MARISOL.id);
  await ask.answer(true);
  const approved = await call;
  assert.equal(code(approved), 'flow.forbidden');
  assert.equal(!approved.ok && approved.error.message, 'approval: approve is not allowed in managerReview');
  assert.equal(code(await agent.call('sendBackRequest', { id, note: 'Get a quote' })), 'flow.forbidden');
  assert.equal(code(await agent.call('setApprovalLimit', { threshold: 800 })), 'action.forbidden');
  assert.equal((await byTitle(agent, 'Laptop')).status, 'managerReview');
});

// Several people on one instance

test('a second person on the instance: loads, is asked nothing, sees everything, and can do nothing', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  const m = await app.restart({ person: MARISOL });
  assert.equal(m.ready.ok, true, 'the instance opens');
  assert.deepEqual(m.reviewed, [], "the capability grants Sam approved are the instance's, so Marisol is asked nothing");
  // The view is drawn for Marisol with all shared state: her queue and the finance overview.
  const page = m.page;
  await page.waitFor((p) => p.find('waitingForYou') !== undefined, 'her queue');
  assert.ok(page.shows(/^Laptop \| Sam Ortiz \| 1200/));
  assert.notEqual(page.find('finance'), undefined);
  // Every handler and every binding is refused: she holds no access to the instance.
  const opened = await page.event({ control: 'table', where: (n) => n.props['label'] === 'Requests waiting for your decision' }, 'select', { index: 0 });
  assert.deepEqual(opened, { ok: false, error: { code: 'grant.denied', message: 'the caller holds no access to this app' } });
  assert.equal(page.view, 'home');
  const nav = await page.press({ control: 'button', text: 'New request' });
  assert.equal(!nav.ok && nav.error.code, 'grant.denied');
  const typed = await page.input({ control: 'numberInput' }, 800);
  assert.deepEqual(typed, { ok: false, error: { code: 'grant.denied', message: 'no access grant lets this principal read draftLimit' } });
  // Load tried to give her the root access grant and the grant store refused it.
  const records = await m.audit();
  const denied = records.filter((r) => r.kind === 'grant.deny' && r.principal?.id === MARISOL.id && r.data?.['check'] === 'grantAccess');
  assert.equal(denied.length, 1);
  assert.equal(denied[0]!.error?.message, 'the issuer does not hold access that covers what is given');
  assert.deepEqual(denied[0]!.data, { check: 'grantAccess' });
  // The audit view on her page still lists every record, Sam's included.
  assert.ok(records.some((r) => r.principal?.id === SAM.id && r.kind === 'action'));
});

test('an agent for a second person: refused without access, and refused when the agent id was used before', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  await app.agent();
  // Without access of her own, Marisol cannot give an agent any.
  const fresh = await app.restart({ person: MARISOL, agent: agentOf(MARISOL), allowFailure: true });
  assert.equal(!fresh.ready.ok && fresh.ready.error.code, 'host.agent');
  assert.ok(fresh.log.includes('error: The agent could not be given access: the issuer does not hold access that covers what is given'));

  await giveAccess(fresh, SAM, MARISOL);
  // With access, an agent of her own works.
  const own = await fresh.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  assert.equal(own.ready.ok, true);
  assert.equal(code(await (await own.agent()).call('myQueue')), 'ok');
  // The default agent id still holds Sam's delegation, which Marisol may not withdraw, so the start fails.
  const shared = await own.restart({ person: MARISOL, agent: true, allowFailure: true });
  assert.equal(!shared.ready.ok && shared.ready.error.code, 'host.agent');
  assert.ok(shared.log.includes("error: The agent's earlier access could not be withdrawn: only the holder or issuer of this grant or of one of its ancestors may revoke it"));
  // Sam may withdraw what Marisol delegated, because his grant is an ancestor of hers: starting with her agent's id takes it over.
  const taken = await shared.restart({ person: SAM, agent: agentOf(MARISOL) });
  assert.equal(taken.ready.ok, true);
  const records = await taken.auditAll();
  const revoked = records.filter((r) => r.kind === 'grant.revoke' && r.principal?.id === SAM.id);
  assert.equal(revoked.length, 1, "Sam's start revoked the access Marisol gave her agent");
});

test('Sam asks, Marisol sends it back, Sam corrects it, Marisol approves, finance decides', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: agentOf(SAM) });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200, description: 'For the new hire' });
  await giveAccess(app, SAM, MARISOL);
  await giveAccess(app, SAM, DMITRI);

  // Marisol sends it back: a note is required.
  let m = await app.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  assert.deepEqual(m.reviewed, []);
  await openFrom(m.page, 'Requests waiting for your decision', 'Laptop');
  assert.ok(m.page.shows('For the new hire'));
  assert.deepEqual(historyLines(m.page), ['2026-11-13T12:00:00Z: Sam Ortiz submitted. Over the limit of 500 USD, so it goes to Marisol Vega, then finance.']);
  await decide(m.page, 'Send back for changes', '   ');
  await m.page.waitForText('approval: sendBack is not allowed in managerReview');
  await m.page.event({ control: 'alert', text: 'That did not work' }, 'dismiss');
  await decide(m.page, 'Send back for changes', '  Please get a second quote.  ');
  await m.page.waitFor((p) => p.find({ control: 'button', text: 'Approve' }) === undefined, 'the decision panel to close');
  let agent = await m.agent();
  let laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'draft');
  assert.deepEqual(laptop.history.at(-1), { at: START, by: MARISOL.id, byName: MARISOL.name, action: 'sentBack', note: 'Please get a second quote.' });

  // Sam sees it back as a draft, changes the amount and submits it again.
  const s = await m.restart({ person: SAM, agent: agentOf(SAM) });
  assert.ok(s.page.shows('Draft'));
  await openFrom(s.page, 'Your purchase requests', 'Laptop');
  assert.ok(s.page.shows('Submit for approval'));
  await s.page.press({ control: 'button', text: 'Change details' });
  await s.page.waitForView('editRequest');
  assert.equal(s.page.get({ control: 'numberInput' }).props['value'], 1200, 'prefilled');
  assert.equal(s.page.get({ control: 'textInput', text: 'What do you want to buy?' }).props['value'], 'Laptop');
  await s.page.input({ control: 'numberInput' }, 1100);
  await s.page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === 1100, 'the new amount');
  assert.deepEqual(await s.page.submit(), { ok: true });
  await s.page.waitForView('request');
  await s.page.waitForText('Amount');
  assert.equal(s.page.get({ control: 'stat', text: 'Amount' }).props['value'], 1100);
  assert.deepEqual(await s.page.press({ control: 'button', text: 'Submit for approval' }), { ok: true });
  agent = await s.agent();
  laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'managerReview');
  assert.equal(laptop.amount, 1100);
  // The edit form left its values in the session, so a new request starts from them.
  await s.page.press({ control: 'button', text: 'Back' });
  await s.page.waitForView('home');
  await s.page.press({ control: 'button', text: 'New request' });
  await s.page.waitForView('newRequest');
  assert.equal(s.page.get({ control: 'textInput', text: 'What do you want to buy?' }).props['value'], 'Laptop', 'recorded as it is today');

  // Marisol approves, and confirms it. A declined confirmation changes nothing.
  m = await s.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  await openFrom(m.page, 'Requests waiting for your decision', 'Laptop');
  await decide(m.page, 'Approve', '', false);
  await m.page.waitForText('That did not work');
  agent = await m.agent();
  assert.equal((await byTitle(agent, 'Laptop')).status, 'managerReview');
  await decide(m.page, 'Approve', 'Fine by me', true);
  laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'financeReview');
  assert.deepEqual(laptop.history.at(-1), { at: START, by: MARISOL.id, byName: MARISOL.name, action: 'approved', note: 'Fine by me' });

  // Dmitri, in finance, gives the final approval.
  const d = await m.restart({ person: DMITRI, agent: agentOf(DMITRI) });
  await openFrom(d.page, 'Requests waiting for your decision', 'Laptop');
  await decide(d.page, 'Approve', '', true);
  agent = await d.agent();
  laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'approved');
  assert.equal(laptop.decidedAt, START);
  assert.deepEqual(
    laptop.history.map((h) => `${h.action} by ${h.byName}`),
    ['submitted by Sam Ortiz', 'sentBack by Marisol Vega', 'submitted by Sam Ortiz', 'approved by Marisol Vega', 'approved by Dmitri Holt'],
  );
  assert.equal(await agent.read('approvedThisMonth'), 1100);

  // The audit log says who did what, and every notice went out under the grants Sam approved.
  const records = await d.auditAll();
  assert.deepEqual(flowMoves(records), [
    `draft>managerReview by ${SAM.id}`,
    `managerReview>draft by ${MARISOL.id}`,
    `draft>managerReview by ${SAM.id}`,
    `managerReview>financeReview by ${MARISOL.id}`,
    `financeReview>approved by ${DMITRI.id}`,
  ]);
  assert.deepEqual(sendTo(records), [
    { to: MARISOL.id, title: 'Purchase request from Sam Ortiz', by: SAM.id, outcome: 'ok' },
    { to: MARISOL.id, title: 'Purchase request from Sam Ortiz', by: SAM.id, outcome: 'ok' },
    ...FINANCE_TEAM.map((to) => ({ to, title: 'Purchase request ready for finance', by: MARISOL.id, outcome: 'ok' })),
    { to: SAM.id, title: 'Purchase approved', by: DMITRI.id, outcome: 'ok' },
  ]);
  const samGrants = new Set(records.filter((r) => r.kind === 'grant.issue' && r.principal?.id === SAM.id).map((r) => (r.data?.['grant'] as { id: string }).id));
  for (const op of operations(records)) assert.ok(samGrants.has(String(op.data?.['grant'])), `${String(op.data?.['operation'])} by ${String(op.principal?.id)} used a grant Sam approved`);
  const delegations = records.filter((r) => r.kind === 'grant.delegate' && (r.data?.['grant'] as { holder: { kind: string } }).holder.kind === 'person');
  assert.deepEqual(
    delegations.map((r) => [r.principal?.id, (r.data?.['grant'] as { holder: { id: string } }).holder.id]),
    [
      [SAM.id, MARISOL.id],
      [SAM.id, DMITRI.id],
    ],
  );
  // Nobody but Sam was ever asked to approve a permission.
  assert.deepEqual([...new Set(records.filter((r) => r.kind === 'grant.issue').map((r) => r.principal?.id))], [SAM.id]);
});

test("every person holds every declared role, so finance's approval is not limited to finance", { todo: "host: personOf gives every person no roles and the runtime's loadApp then gives them every declared role; the directory's roles are never read" }, async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  await giveAccess(app, SAM, MARISOL);
  const m = await app.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  await openFrom(m.page, 'Requests waiting for your decision', 'Laptop');
  await decide(m.page, 'Approve', '', true);
  // Marisol is not in finance according to the directory, so she has no second decision to make.
  assert.equal(m.page.find({ control: 'button', text: 'Approve' }), undefined, 'the decision panel is gone');
  assert.equal(m.page.find('finance'), undefined, 'no finance overview for a manager');
});

test('what roles a second person holds today: every declared role, from the host, not the directory', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  await giveAccess(app, SAM, MARISOL);
  const m = await app.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  await openFrom(m.page, 'Requests waiting for your decision', 'Laptop');
  const pressed = m.page.press({ control: 'button', text: 'Approve' });
  const ask = await m.page.nextConfirmation();
  assert.deepEqual((ask.principal as unknown as { roles: string[] }).roles, ['finance'], 'the directory lists her as a manager only');
  await ask.answer(true);
  assert.deepEqual(await pressed, { ok: true });
  // She approves a second time, as finance, and the request is approved by one person.
  await decide(m.page, 'Approve', '', true);
  const agent = await m.agent();
  const laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'approved');
  assert.deepEqual(laptop.history.map((h) => `${h.action} by ${h.byName}`), ['submitted by Sam Ortiz', 'approved by Marisol Vega', 'approved by Marisol Vega']);
});

test('finance cannot approve their own request: the decision is not offered to them', async (t) => {
  // With no manager on file the request goes straight to finance. Sam holds finance as the installer.
  const sample = withoutAnswers(exampleSample(EXAMPLE), 'people.manager');
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true, sample });
  await askThroughPage(app.page, { title: 'Monitor', amount: 900 });
  const agent = await app.agent();
  const monitor = await byTitle(agent, 'Monitor');
  assert.equal(monitor.status, 'financeReview');
  assert.deepEqual(monitor.history.map((h) => h.note), ['No manager is on file for the requester, so it goes straight to finance.']);
  assert.equal(operations(await app.audit(), 'people.manager')[0]!.error?.code, 'capability.failed', 'the look-up failed and did not stop the submission');
  assert.ok(app.page.shows('With finance'));
  assert.equal(app.page.find('waitingForYou'), undefined, 'not in his queue');
  assert.ok(app.page.shows(/^Monitor \| Sam Ortiz \|  \| financeReview/), 'listed in the finance overview, with no manager');
  await openFrom(app.page, 'Your purchase requests', 'Monitor');
  assert.equal(app.page.find({ control: 'button', text: 'Approve' }), undefined, 'no decision panel on his own request');
  // Every finance member except the requester is told: Sam is not in the sample team, so all three.
  assert.deepEqual(sendTo(await app.audit()).map((n) => n.to), FINANCE_TEAM);
  // He can still take it back while finance has it.
  assert.deepEqual(await app.page.press({ control: 'button', text: 'Withdraw request' }), { ok: true });
  assert.equal((await byTitle(agent, 'Monitor')).status, 'withdrawn');

  // A finance member asking for themselves is left out of the notices.
  const fresh = await start(t, { example: EXAMPLE, clock: START, person: DMITRI, sample });
  await askThroughPage(fresh.page, { title: 'Calculator', amount: 900 });
  assert.deepEqual(sendTo(await fresh.audit()).map((n) => n.to), ['u-0219', 'u-0350']);
});

test('declining: a note is required, the person confirms, and the requester is told why', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  await askThroughPage(app.page, { title: 'Monitor', amount: 900 });
  await giveAccess(app, SAM, MARISOL);
  await giveAccess(app, SAM, DMITRI);
  const m = await app.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  await openFrom(m.page, 'Requests waiting for your decision', 'Laptop');
  // Without a note the flow refuses after the confirmation.
  await decide(m.page, 'Decline', '', true);
  await m.page.waitForText('approval: reject is not allowed in managerReview');
  await m.page.event({ control: 'alert', text: 'That did not work' }, 'dismiss');
  await decide(m.page, 'Decline', 'Not in this budget', true);
  let agent = await m.agent();
  const laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'rejected');
  assert.equal(laptop.decidedAt, START);
  assert.deepEqual(laptop.history.at(-1), { at: START, by: MARISOL.id, byName: MARISOL.name, action: 'rejected', note: 'Not in this budget' });
  // A decided request takes no more decisions; the person is still asked to confirm first.
  const again = agent.call('rejectRequest', { id: laptop.id, note: 'again' });
  await (await m.page.nextConfirmation()).answer(true);
  assert.equal(code(await again), 'flow.noTransition');

  // Monitor reaches finance, and Dmitri declines it there.
  await m.page.press({ control: 'button', text: 'Back' });
  await m.page.waitForView('home');
  await openFrom(m.page, 'Requests waiting for your decision', 'Monitor');
  await decide(m.page, 'Approve', '', true);
  const d = await m.restart({ person: DMITRI, agent: agentOf(DMITRI) });
  await openFrom(d.page, 'Requests waiting for your decision', 'Monitor');
  await decide(d.page, 'Send back for changes', '', undefined);
  await d.page.waitForText('approval: sendBack is not allowed in financeReview');
  await decide(d.page, 'Decline', 'We have spare monitors', true);
  agent = await d.agent();
  assert.equal((await byTitle(agent, 'Monitor')).status, 'rejected');

  const records = await d.auditAll();
  const declined = operations(records, 'notify.sendTo').filter((r) => (r.data?.['input'] as { title: string }).title === 'Purchase request declined');
  assert.deepEqual(
    declined.map((r) => [r.principal?.id, (r.data?.['input'] as { to: string; body: string }).to, (r.data?.['input'] as { body: string }).body]),
    [
      [MARISOL.id, SAM.id, 'Laptop was declined: Not in this budget'],
      [DMITRI.id, SAM.id, 'Monitor was declined: We have spare monitors'],
    ],
  );
});

test('finance sends a request back, and the requester withdraws it from the draft', async (t) => {
  const sample = withoutAnswers(exampleSample(EXAMPLE), 'people.manager');
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, sample });
  await askThroughPage(app.page, { title: 'Monitor', amount: 900 });
  await giveAccess(app, SAM, DMITRI);
  const d = await app.restart({ person: DMITRI, agent: agentOf(DMITRI) });
  await openFrom(d.page, 'Requests waiting for your decision', 'Monitor');
  await decide(d.page, 'Send back for changes', 'Which model?');
  const agent = await d.agent();
  assert.equal((await byTitle(agent, 'Monitor')).status, 'draft');
  const s = await d.restart({ person: SAM, agent: false });
  await openFrom(s.page, 'Your purchase requests', 'Monitor');
  assert.deepEqual(await s.page.press({ control: 'button', text: 'Withdraw request' }), { ok: true });
  await s.page.waitFor((p) => p.find({ control: 'button', text: 'Withdraw request' }) === undefined, 'the requester toolbar to close');
  assert.equal(s.page.find({ control: 'button', text: 'Submit for approval' }), undefined);
  assert.equal(historyLines(s.page).at(-1), '2026-11-13T12:00:00Z: Sam Ortiz withdrawn');
  const records = await s.auditAll();
  assert.deepEqual(flowMoves(records), [`draft>financeReview by ${SAM.id}`, `financeReview>draft by ${DMITRI.id}`, `draft>withdrawn by ${SAM.id}`]);
});

// The escalation

test('three days without an answer escalates, with nobody at the page, and the manager can still decide', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  // No page and no agent: the background permission keeps the timer running.
  const idle = await app.restart({ page: false, agent: false });
  assert.deepEqual(idle.reviewed, []);
  idle.advance('PT71H59M');
  idle.advance('PT1M');
  await idle.waitForAudit((r) => r.some((x) => x.kind === 'flow' && x.data?.['to'] === 'escalated'), 'the escalation');
  const records = await idle.auditAll();
  const escalation = records.find((r) => r.kind === 'flow' && r.data?.['to'] === 'escalated')!;
  assert.equal(escalation.at, '2026-11-16T12:00:00Z', 'exactly three days after submission');
  assert.equal(escalation.data?.['event'], null);
  assert.equal(escalation.principal?.kind, 'app');
  assert.equal(escalation.principal?.onBehalfOf?.id, SAM.id, 'on behalf of whoever runs the host at the time');
  // A timed transition names as its cause the transition that put the request in the state it waited in: the submission.
  const submitted = records.find((r) => r.kind === 'flow' && r.data?.['from'] === 'draft' && r.data?.['to'] === 'managerReview' && r.data?.['key'] === escalation.data?.['key'])!;
  assert.equal(escalation.cause, submitted.id, 'caused by the move into managerReview');
  assert.deepEqual([submitted.data?.['event'], submitted.principal?.id], ['submit', SAM.id]);
  const chain = chainOf(records, escalation);
  assert.deepEqual(chain.map((r) => `${r.kind}:${String(r.data?.['to'] ?? r.data?.['action'] ?? (r.data?.['handler'] === undefined ? '' : 'handler'))}`), ['flow:escalated', 'flow:managerReview', 'action:submitRequest', 'action:requestPurchase', 'action:handler']);
  const submission = chain.at(-1)!;
  assert.deepEqual([submission.principal?.id, submission.principal?.kind, submission.surface], [SAM.id, 'person', 'visual'], 'the chain starts where Sam submitted the request');
  // Two notices: to the manager's manager (the sample answers Marisol whoever is asked), and a reminder.
  const notices = sendTo(records).slice(1);
  assert.deepEqual(notices, [
    { to: MARISOL.id, title: 'Escalated purchase request from Sam Ortiz', by: escalation.principal!.id, outcome: 'ok', urgency: 'high' },
    { to: MARISOL.id, title: 'Reminder: a purchase request is waiting for you', by: escalation.principal!.id, outcome: 'ok' },
  ]);
  for (const n of operations(records, 'notify.sendTo').slice(1)) {
    const path = chainOf(records, n).map((r) => r.id);
    assert.ok(path.includes(escalation.id), 'each notice traces back through the escalation');
    assert.equal(origin(records, n).id, submission.id, 'and from there to the submission');
  }
  const skip = operations(records, 'people.manager').at(-1)!;
  assert.deepEqual(skip.data?.['input'], { of: MARISOL.id });
  assert.ok(chainOf(records, skip).some((r) => r.id === escalation.id), 'the manager lookup traces back through the escalation');
  assert.equal(origin(records, skip).id, submission.id);

  await giveAccess(idle, SAM, MARISOL);
  const m = await idle.restart({ person: MARISOL, page: true, agent: agentOf(MARISOL) });
  const agent = await m.agent();
  const laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'escalated');
  assert.deepEqual([laptop.escalatedTo, laptop.escalatedToName], [MARISOL.id, MARISOL.name]);
  assert.deepEqual(laptop.history.at(-1), {
    at: '2026-11-16T12:00:00Z',
    by: escalation.principal!.id,
    byName: 'Purchase Approvals',
    action: 'escalated',
    note: 'No answer from Marisol Vega for three days, so Marisol Vega can decide too.',
  });
  assert.ok(m.page.shows(/^Laptop \| Sam Ortiz \| Marisol Vega \| escalated/));
  await openFrom(m.page, 'Requests waiting for your decision', 'Laptop');
  await decide(m.page, 'Approve', '', true);
  assert.equal((await byTitle(agent, 'Laptop')).status, 'financeReview');
});

test('an escalation that fell due while the host was closed happens when it opens again', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  const later = await app.restart({ clock: '2026-11-17T09:00:00Z' });
  // A past-due timer is set to fire at once; the manual clock runs it when it next moves.
  later.advance(0);
  const agent = await later.agent();
  await agent.waitFor(async () => (await byTitle(agent, 'Laptop')).status === 'escalated', 'the escalation');
  assert.equal((await byTitle(agent, 'Laptop')).history.at(-1)!.at, '2026-11-17T09:00:00Z', 'recorded when it was noticed');
  // Escalated requests can be withdrawn, and waited over five days counts from submission.
  assert.equal(later.page.get({ control: 'stat', text: 'Waiting over five days' }).props['value'], 0);
  assert.deepEqual(await agent.read('overdue'), []);
  later.advance('P3D');
  await later.page.waitFor((p) => p.get({ control: 'stat', text: 'Waiting over five days' }).props['value'] === 1, 'the overdue count');
  assert.deepEqual(((await agent.read('overdue')) as Request[]).map((r) => r.title), ['Laptop']);
  assert.equal(code(await agent.call('withdrawRequest', { id: (await byTitle(agent, 'Laptop')).id })), 'action.forbidden', 'the agent is not the requester');
  assert.ok(later.page.shows('Escalated'), 'the status badge');
  await openFrom(later.page, 'Your purchase requests', 'Laptop');
  assert.deepEqual(await later.page.press({ control: 'button', text: 'Withdraw request' }), { ok: true });
  assert.equal((await byTitle(agent, 'Laptop')).status, 'withdrawn');
});

test('when the directory cannot name the next manager, the escalation reminds the manager again', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  const later = await app.restart({ sample: withoutAnswers(exampleSample(EXAMPLE), 'people.manager') });
  later.advance('P3D');
  const agent = await later.agent();
  await agent.waitFor(async () => (await byTitle(agent, 'Laptop')).status === 'escalated', 'the escalation');
  const laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.escalatedTo, null);
  assert.equal(laptop.history.at(-1)!.note, 'No answer from Marisol Vega for three days, and nobody above them is on file. Reminding them again.');
  const records = await later.auditAll();
  assert.deepEqual(sendTo(records).map((n) => n.title), ['Purchase request from Sam Ortiz', 'Reminder: a purchase request is waiting for you']);
});

// Notices and the directory failing

test('a failed notice or directory look-up never blocks a decision', async (t) => {
  const sample = withoutAnswers(exampleSample(EXAMPLE), 'notify.sendTo', 'people.members');
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, sample });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  await giveAccess(app, SAM, MARISOL);
  await giveAccess(app, SAM, DMITRI);
  const m = await app.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  let agent = await m.agent();
  let laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'managerReview');
  assert.deepEqual(laptop.history.at(-1), { at: START, by: SAM.id, byName: SAM.name, action: 'noticeFailed', note: 'Could not notify Marisol Vega: notify.sendTo failed: no sample output for notify.sendTo' });
  await openFrom(m.page, 'Requests waiting for your decision', 'Laptop');
  assert.ok(historyLines(m.page).includes('2026-11-13T12:00:00Z: Sam Ortiz could not send a notification. Could not notify Marisol Vega: notify.sendTo failed: no sample output for notify.sendTo'));
  await decide(m.page, 'Approve', '', true);
  // Nobody in finance could be found, so nobody is told; the request still waits for finance.
  laptop = await byTitle(agent, 'Laptop');
  assert.equal(laptop.status, 'financeReview');
  const d = await m.restart({ person: DMITRI, agent: agentOf(DMITRI) });
  await openFrom(d.page, 'Requests waiting for your decision', 'Laptop');
  await decide(d.page, 'Approve', '', true);
  agent = await d.agent();
  assert.equal((await byTitle(agent, 'Laptop')).status, 'approved');
  const records = await d.auditAll();
  assert.deepEqual(
    operations(records).map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${r.error?.code ?? r.outcome}`),
    ['people.manager ok', 'notify.sendTo capability.failed', 'people.members capability.failed', 'notify.sendTo capability.failed'],
  );
});

test('the notice rate is shared by everyone on the instance, and a refused notice is recorded on the request', async (t) => {
  // Sam narrows notices to one a day; the next one, made for Marisol, is refused under the same grant.
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, approve: { notifyApprovers: { rate: { count: 1, per: 'P1D' } } } });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  await giveAccess(app, SAM, MARISOL);
  const m = await app.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  await openFrom(m.page, 'Requests waiting for your decision', 'Laptop');
  await decide(m.page, 'Approve', '', true);
  const agent = await m.agent();
  assert.equal((await byTitle(agent, 'Laptop')).status, 'financeReview');
  const records = await m.audit();
  assert.deepEqual(sendTo(records).map((n) => `${n.by} ${n.outcome}`), [`${SAM.id} ok`, `${MARISOL.id} grant.rateLimited`, `${MARISOL.id} grant.rateLimited`, `${MARISOL.id} grant.rateLimited`]);
});

test('a refused notice is recorded on the request in words a person can read', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true, approve: { notifyApprovers: { rate: { count: 1, per: 'P1D' } } } });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  await askThroughPage(app.page, { title: 'Monitor', amount: 900 });
  const agent = await app.agent();
  const note = (await byTitle(agent, 'Monitor')).history.at(-1)!.note;
  assert.match(note, /^Could not notify Marisol Vega: /);
  assert.doesNotMatch(note, /[0-9a-f]{8}-[0-9a-f]{4}-/);
});

// Permissions

test('permissions: every request is required, so declining any one keeps the app closed', async (t) => {
  for (const key of ['lookUpPeople', 'notifyApprovers', 'escalateUnattended']) {
    const app = await start(t, { example: EXAMPLE, approve: { [key]: false }, allowFailure: true });
    assert.equal(app.ready.ok, false, key);
    assert.match(String(app.page.headless.status?.['message']), new RegExp(`${key} was declined`));
    await app.close();
  }
});

test('permissions: a directory narrowed to role look-ups sends every request straight to finance', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true, approve: { lookUpPeople: { where: 'has(input.role)' } } });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  const agent = await app.agent();
  assert.equal((await byTitle(agent, 'Laptop')).status, 'financeReview');
  const records = await app.audit();
  assert.equal(operations(records, 'people.manager')[0]!.error?.code, 'grant.denied');
  assert.equal(operations(records, 'people.members')[0]!.outcome, 'ok');
  assert.deepEqual(sendTo(records).map((n) => n.to), FINANCE_TEAM);
});

// The finance overview and the limit

test('the finance overview and changing the limit, by one person and then another', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: agentOf(SAM) });
  const page = app.page;
  await askThroughPage(page, { title: 'Chair', amount: 300 });
  await askThroughPage(page, { title: 'Laptop', amount: 1200 });
  assert.equal(page.get({ control: 'stat', text: 'Approved this month' }).props['value'], 300);
  assert.equal(page.get({ control: 'stat', text: 'Waiting for a decision' }).props['value'], 1);
  assert.equal(page.get({ control: 'stat', text: 'Waiting over five days' }).props['value'], 0);

  // A negative limit is refused by the form; through the agent, by the guard. The agent holds no roles.
  await page.input({ control: 'numberInput' }, -5);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).problems.some((x) => x.code === 'min'), 'the limit to be flagged');
  assert.equal((await page.submit()).ok, false);
  const agent = await app.agent();
  assert.equal(code(await agent.call('setApprovalLimit', { threshold: 800 })), 'action.forbidden');
  assert.equal(code(await agent.call('setApprovalLimit', {})), 'action.invalidInput');

  await page.input({ control: 'numberInput' }, 800);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === 800, 'the new limit');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForText('Approval limit (now 800)');
  assert.ok(page.shows("Requests over 800 USD need your manager's approval, then finance's."));
  assert.equal(page.get({ control: 'numberInput' }).props['value'] ?? null, null, 'the field is cleared');
  assert.deepEqual(await agent.read('settings'), { threshold: 800, currency: 'USD' });
  // A request already waiting stays where it is; a new one under the new limit is approved at once.
  await askThroughPage(page, { title: 'Monitor', amount: 700 });
  assert.equal((await byTitle(agent, 'Monitor')).status, 'approved');
  assert.equal((await byTitle(agent, 'Laptop')).status, 'managerReview');

  // A second person changes it after the first: the write is based on the current value, so nothing conflicts.
  await giveAccess(app, SAM, MARISOL);
  const m = await app.restart({ person: MARISOL, agent: agentOf(MARISOL) });
  assert.ok(m.page.shows('Approval limit (now 800)'));
  await m.page.input({ control: 'numberInput' }, 900);
  await m.page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === 900, 'the new limit');
  assert.deepEqual(await m.page.submit(), { ok: true });
  await m.page.waitForText('Approval limit (now 900)');
  const records = await m.auditAll();
  assert.equal(records.filter((r) => r.error?.code === 'state.conflict').length, 0);
  const changes = records.filter((r) => r.kind === 'action' && r.data?.['action'] === 'setApprovalLimit' && r.data?.['phase'] === 'invoke' && r.principal?.kind === 'person');
  assert.deepEqual(changes.map((r) => [r.principal?.id, (r.data?.['input'] as { threshold: number }).threshold]), [
    [SAM.id, 800],
    [MARISOL.id, 900],
  ]);
});

test('approved this month starts again with the month', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: '2026-11-30T23:00:00Z', person: SAM, agent: true });
  await askThroughPage(app.page, { title: 'Chair', amount: 300 });
  const agent = await app.agent();
  assert.equal(await agent.read('approvedThisMonth'), 300);
  app.advance('PT2H');
  await app.page.waitFor((p) => p.get({ control: 'stat', text: 'Approved this month' }).props['value'] === 0, 'a new month');
});

// Persistence and the audit log

test('what persists across a restart, and what does not', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  await askThroughPage(app.page, { title: 'Laptop', amount: 1200 });
  await app.page.input({ control: 'numberInput' }, 800);
  await app.page.submit();
  await app.page.waitForText('Approval limit (now 800)');
  await app.page.press({ control: 'button', text: 'New request' });
  await app.page.waitForView('newRequest');
  await app.page.input({ control: 'textInput', text: 'What do you want to buy?' }, 'Half typed');
  let agent = await app.agent();
  const before = await agent.read('requests');

  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'nothing is asked again');
  agent = await again.agent();
  assert.deepEqual(await agent.read('requests'), before);
  assert.deepEqual(await agent.read('settings'), { threshold: 800, currency: 'USD' });
  assert.equal(again.page.view, 'home');
  await again.page.press({ control: 'button', text: 'New request' });
  await again.page.waitForView('newRequest');
  assert.equal(again.page.get({ control: 'textInput', text: 'What do you want to buy?' }).props['value'] ?? null, null, 'session state is gone');
  // The flow carried on where it was: the request is still waiting and the escalation timer still runs.
  again.advance('P3D');
  await agent.waitFor(async () => (await byTitle(agent, 'Laptop')).status === 'escalated', 'the escalation after a restart');
});

test('every outside effect is in the audit log with its grant, and traces back to what started it', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, person: SAM, agent: true });
  const agent = await app.agent();
  // One request from the agent, one from the page.
  assert.equal(code(await agent.call('requestPurchase', { title: 'Laptop', amount: 1200, vendor: 'Acme', category: 'equipment' })), 'ok');
  await askThroughPage(app.page, { title: 'Monitor', amount: 900 });
  const records = await app.audit();
  const effects = operations(records);
  assert.deepEqual(
    effects.map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${String(r.principal?.kind)} ${r.outcome}`),
    ['people.manager agent ok', 'notify.sendTo agent ok', 'people.manager person ok', 'notify.sendTo person ok'],
  );
  for (const e of effects) {
    assert.equal(typeof e.data?.['grant'], 'string');
    assert.equal(typeof e.data?.['scope'], 'string');
    const first = origin(records, e);
    assert.equal(first.kind, 'action');
    assert.equal(first.surface, e.principal?.kind === 'agent' ? 'agent' : 'visual');
  }
  // The agent reads in full only what its own calls did; Sam's page work is not shown to it.
  const seen = ((await agent.read('audit')) as { records: { principal?: { id: string }; outline?: boolean }[] }).records;
  assert.ok(seen.length > 0);
  assert.ok(seen.every((r) => r.principal?.id !== SAM.id));
});
