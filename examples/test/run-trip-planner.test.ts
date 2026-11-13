/**
 * Trip Planner, driven end to end through the reference host. The planner
 * includes Trip Savings as a part named `savings`: the tests drive the part's
 * inputs from the planner's costs and dates, read its exported state, run its
 * exported action, follow its exported events into the planner's rules and on
 * to an agent, look at its embedded view, and check whose permission and
 * whose rate each outside call uses.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exampleDefinition, exampleSample, operations, start, tempFolder, withoutAnswers } from './drive.ts';
import { raw } from '../../packages/host/test/helpers.ts';
import type { Agent, AuditRecord, CallResult, Driven, Page } from './drive.ts';

const START = '2026-11-13T12:00:00Z';
/** A minute before midnight, for tests that need the next day. */
const LATE = '2026-11-13T23:59:00Z';
/** Everything the sample bank reports as booked (the pending deposit is left out). */
const BANK_SAVED = 2039.52;
const PART = ['savings'];

function code(r: CallResult): string {
  return r.ok ? 'ok' : r.error.code;
}

/** Calls a tool that must work and returns its value. */
async function call(agent: Agent, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const r = await agent.call(name, args);
  assert.equal(code(r), 'ok', `${name}: ${JSON.stringify(r.ok ? null : r.error)}`);
  return r.ok ? r.value : undefined;
}

/** Waits until the part has applied a bank read to its state. */
async function bankApplied(app: Driven, times = 1): Promise<void> {
  await app.waitForAudit((r) => r.filter((x) => x.kind === 'state' && ((x.data?.['changes'] as Record<string, string[]> | undefined)?.['savings'] ?? []).includes('state.deposits')).length >= times, 'the part to apply a bank read');
}

function stat(page: Page, label: string): unknown {
  return page.get({ control: 'stat', text: label }).props['value'];
}

function ruleFirings(records: AuditRecord[], rule: string): AuditRecord[] {
  return records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === rule && r.data?.['phase'] === 'fire');
}

function grantFor(records: AuditRecord[], request: string): Record<string, unknown> {
  const issued = records.find((r) => r.kind === 'grant.issue' && (r.data?.['grant'] as { request?: string }).request === request);
  assert.ok(issued !== undefined, `a grant was issued for ${request}`);
  return issued.data!['grant'] as Record<string, unknown>;
}

/** Each notification sent or tried: which app tried it, the rule behind it, the grant used and how it ended. */
function notices(records: AuditRecord[]): { part: string; rule: string; grant: unknown; result: string }[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  return operations(records, 'notify.send').map((r) => ({
    part: ((r.data?.['part'] as string[]) ?? []).join('.'),
    rule: String(byId.get(r.cause ?? '')?.data?.['rule'] ?? '(unknown)'),
    grant: r.data?.['grant'],
    result: r.error?.code ?? r.outcome,
  }));
}

/** What the page's host bar reads from the host (`report`, `explanation`): the person's full view, not an agent's outline. */
async function pageInfo(app: Driven, what: string): Promise<unknown> {
  const url = new URL(app.running.url);
  const r = await raw(Number(url.port), { path: `${url.pathname}info/${what}` });
  assert.equal(r.status, 200);
  return JSON.parse(r.body) as unknown;
}

async function count(agent: Agent, event: string): Promise<number> {
  return (await agent.events()).filter((e) => e === event).length;
}

/** Types into an input and waits until the page shows the value. */
async function type(page: Page, selector: Parameters<Page['get']>[0], value: unknown): Promise<void> {
  assert.deepEqual(await page.input(selector, value), { ok: true });
  await page.waitFor((p) => p.get(selector).props['value'] === value, `the value ${String(value)} to be shown`);
}

async function addCostOnPage(page: Page, label: string, category: string, amount: number): Promise<void> {
  await page.press({ control: 'button', text: 'Add a cost' });
  await page.waitForView('addCost');
  await type(page, { control: 'textInput' }, label);
  await type(page, { control: 'choice' }, category);
  await type(page, { control: 'numberInput' }, amount);
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('home');
}

test('opens: the part asks through the planner, with the planner’s limits, and its goal starts at the trip’s cost of zero', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  assert.deepEqual(
    app.reviewed.map((r) => [r.key, r.part, r.required]),
    [
      ['tripNotices', [], false],
      ['savings.readSavingsDeposits', PART, true],
    ],
    'the notification request of the part is declined by the planner and never put to the person',
  );
  const bank = app.reviewed[1]!.raw;
  assert.equal(bank['reason'], JSON.parse(readFileSync(exampleDefinition('trip-savings'), 'utf8')).grants.readSavingsDeposits.reason, 'the part’s own reason');
  assert.equal(bank['where'], "input.accountKind == 'savings' && input.direction == 'in'");
  assert.deepEqual(bank['rate'], { count: 8, per: 'P1D' }, 'the planner’s lower rate, not the part’s 24');
  assert.equal(bank['duration'], 'P9M', 'the planner’s shorter duration, not the part’s year');
  assert.deepEqual((bank['target'] as { capability: string; scopes: { name: string }[] }).scopes.map((s) => s.name), ['transactions.read']);

  await bankApplied(app);
  const records = await app.audit();
  const partGrant = grantFor(records, 'readSavingsDeposits');
  assert.deepEqual(partGrant['part'], PART);
  assert.deepEqual(partGrant['rate'], { count: 8, per: 'P1D' });
  assert.equal(partGrant['expiresAt'], '2027-08-13T12:00:00Z', 'nine months');
  assert.ok(!records.some((r) => r.kind === 'grant.issue' && (r.data?.['grant'] as { request?: string }).request === 'progressNotices'));
  const reads = operations(records, 'bank.listTransactions');
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0]!.data?.['part'], PART);
  assert.equal(reads[0]!.data?.['grant'], partGrant['id'], 'the part’s read uses the part’s grant');
  assert.equal(reads[0]!.principal?.kind, 'app');

  const agent = await app.agent();
  const report = (await pageInfo(app, 'report')) as { items: { kind: string; name: string; status: string; note?: string }[] };
  const item = (name: string) => report.items.find((i) => i.name === name);
  assert.deepEqual([item('savings')?.kind, item('savings')?.status], ['part', 'satisfied']);
  assert.equal(item('savings.progressNotices')?.status, 'missing');
  assert.equal(item('savings.progressNotices')?.note, 'declined by the including app');
  assert.match(String(item('savings.bank')?.note), /uses the parent's capability bank/);

  const page = app.page;
  assert.equal(page.tree().title, 'Plan a trip');
  assert.ok(page.shows('Where are you going?'));
  assert.equal(page.shows('Saved toward the trip'), false, 'the savings card waits for a cost');
  assert.equal(page.shows('The trip is paid for'), false);
  assert.deepEqual(
    { tripCost: await agent.read('tripCost'), savingsLeft: await agent.read('savingsLeft'), savingsPerWeek: await agent.read('savingsPerWeek'), funded: await agent.read('funded'), daysToGo: await agent.read('daysToGo') },
    { tripCost: 0, savingsLeft: 0, savingsPerWeek: null, funded: false, daysToGo: null },
    'the part’s own goal of 5000 is replaced by the planner’s cost of 0, and its date by no date',
  );
});

test('planning the trip on the page: the form checks its fields, the guard’s refusal is shown, and the details are saved', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  const agent = await app.agent();
  const page = app.page;
  await page.press({ control: 'button', text: 'Plan the trip' });
  await page.waitForView('editTrip');

  // Nothing filled in, then a destination that is too long and no travelers.
  let refused = await page.submit();
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  await page.input({ control: 'textInput' }, 'x'.repeat(81));
  await page.input({ control: 'numberInput', text: 'Travelers' }, 0);
  await page.waitFor((p) => p.get({ control: 'textInput' }).problems.length > 0 && p.get({ control: 'numberInput' }).problems.length > 0, 'both inputs to be flagged');
  assert.deepEqual(page.get({ control: 'textInput' }).problems.map((x) => x.code), ['maxLength']);
  assert.deepEqual(page.get({ control: 'numberInput' }).problems.map((x) => x.code), ['min']);
  refused = await page.submit();
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  assert.deepEqual(await page.cancel(), { ok: true });
  await page.waitForView('home');
  assert.equal(await agent.read('destination'), null, 'nothing was saved');

  // Leaving today passes the input's own limit but not the action's guard.
  await page.press({ control: 'button', text: 'Plan the trip' });
  await page.waitForView('editTrip');
  await type(page, { control: 'textInput' }, '  Lisbon ');
  await type(page, { control: 'numberInput', text: 'Travelers' }, 2);
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2026-11-13');
  assert.deepEqual(page.get({ control: 'dateInput', text: 'Leaving on' }).problems, []);
  assert.deepEqual(await page.submit(), { ok: true }, 'the handler ran and caught the refusal');
  await page.waitForText('Those details could not be saved');
  assert.equal(page.view, 'editTrip');

  // Coming back before leaving is flagged by the input, whose minimum follows the departure.
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2027-03-01');
  assert.equal(page.get({ control: 'dateInput', text: 'Coming back on' }).props['min'], '2027-03-01');
  await type(page, { control: 'dateInput', text: 'Coming back on' }, '2027-02-20');
  await page.waitFor((p) => p.get({ control: 'dateInput', text: 'Coming back on' }).problems.some((x) => x.code === 'min'), 'the return date to be flagged');
  refused = await page.submit();
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');

  await type(page, { control: 'dateInput', text: 'Coming back on' }, '2027-03-10');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('home');
  assert.equal(page.tree().title, 'Trip to Lisbon');
  assert.ok(page.shows('Lisbon'));
  assert.ok(page.shows('2027-03-01 to 2027-03-10, leaving in 108 days'));
  assert.deepEqual(
    [await agent.read('destination'), await agent.read('departs'), await agent.read('returns'), await agent.read('travelers'), await agent.read('daysToGo')],
    ['Lisbon', '2027-03-01', '2027-03-10', 2, 108],
  );

  // Changing the details: the form opens with what was saved.
  await page.press({ control: 'button', text: 'Change trip details' });
  await page.waitForView('editTrip');
  assert.equal(page.shows('Those details could not be saved'), false, 'the earlier refusal was cleared by the save');
  assert.deepEqual(
    [page.get({ control: 'textInput' }).props['value'], page.get({ control: 'dateInput', text: 'Leaving on' }).props['value'], page.get({ control: 'dateInput', text: 'Coming back on' }).props['value'], page.get({ control: 'numberInput' }).props['value']],
    ['Lisbon', '2027-03-01', '2027-03-10', 2],
  );
  await type(page, { control: 'dateInput', text: 'Coming back on' }, null);
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2027-04-01');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('home');
  assert.ok(page.shows('Leaving 2027-04-01, 139 days from now'));
  assert.equal(await agent.read('returns'), null);
});

test('a refusal on one form is not shown on the next form', { todo: 'definition: every form shares state.formError, and cancelling a form does not clear it' }, async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START });
  const page = app.page;
  await page.press({ control: 'button', text: 'Plan the trip' });
  await page.waitForView('editTrip');
  await type(page, { control: 'textInput' }, 'Lisbon');
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2026-11-13');
  await page.submit();
  await page.waitForText('Those details could not be saved');
  await page.cancel();
  await page.waitForView('home');
  await page.press({ control: 'button', text: 'Add a cost' });
  await page.waitForView('addCost');
  assert.equal(page.shows('That cost could not be added'), false);
});

test('costs on the page: added with the form, booked with the toggle, removed with the button; the savings goal follows', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  const page = app.page;

  // The form refuses an empty cost and an option it does not offer.
  await page.press({ control: 'button', text: 'Add a cost' });
  await page.waitForView('addCost');
  const refused = await page.submit();
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  const boat = await page.input({ control: 'choice' }, 'boat');
  assert.equal(!boat.ok && boat.error.code, 'action.invalidInput');
  await page.input({ control: 'numberInput' }, -1);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).problems.some((x) => x.code === 'min'), 'a negative amount to be flagged');
  await page.cancel();
  await page.waitForView('home');

  await addCostOnPage(page, 'Hotel', 'lodging', 3000);
  await page.waitFor((p) => p.shows(/^Hotel \| lodging \| 3000 \| false \| /), 'the hotel row');
  // The savings card of the part appears with the first cost, and its goal is the cost.
  await page.waitForText('Saved toward the trip');
  const progress = page.get({ control: 'progress', text: 'Saved toward the trip' });
  assert.deepEqual([progress.props['value'], progress.props['max']], [BANK_SAVED, 3000]);
  assert.deepEqual(progress.part, PART, 'drawn by the part');
  assert.equal(stat(page, 'Still to save'), 960.48);
  assert.equal(stat(page, 'Each week'), 'Set a date', 'the trip has no date yet');
  assert.equal(page.shows('Trip cost by category'), false, 'one category needs no chart');

  await addCostOnPage(page, 'Flights', 'flights', 1200);
  await page.waitFor((p) => stat(p, 'Total cost') === 4200, 'the new total');
  assert.equal(stat(page, 'Still to save'), 4200 - BANK_SAVED);
  assert.ok(page.shows('Trip cost by category'));
  assert.deepEqual(page.get({ control: 'chart' }).props['items'], [
    { label: 'Flights', amount: 1200 },
    { label: 'Lodging', amount: 3000 },
  ]);
  assert.equal(await agent.read('savingsLeft'), 4200 - BANK_SAVED);

  assert.deepEqual(await page.event({ control: 'toggle', text: 'Hotel booked' }, 'change', { value: true }), { ok: true });
  await page.waitFor((p) => stat(p, 'Not booked yet') === 1200, 'the hotel to be booked');
  assert.equal(page.get({ control: 'toggle', text: 'Hotel booked' }).props['value'], true);
  assert.equal(stat(page, 'Total cost'), 4200, 'booking does not change the cost');

  assert.deepEqual(await page.press({ control: 'button', text: 'Remove Flights' }), { ok: true });
  await page.waitFor((p) => stat(p, 'Total cost') === 3000, 'the flights to go');
  assert.equal(page.shows('Trip cost by category'), false);
  assert.equal(stat(page, 'Still to save'), 960.48);
  assert.deepEqual(((await agent.read('costs')) as { label: string; booked: boolean }[]).map((c) => [c.label, c.booked]), [['Hotel', true]]);
  assert.equal(await agent.read('stillToBook'), 0);

  // Ticking tasks off on the page.
  assert.deepEqual(await page.event({ control: 'toggle', text: 'Pack' }, 'change', { value: true }), { ok: true });
  await page.waitFor((p) => p.get({ control: 'toggle', text: 'Pack' }).props['value'] === true, 'the task to be ticked');
  assert.equal(((await agent.read('tasks')) as { id: string; done: boolean }[]).find((x) => x.id === 'packing')?.done, true);
});

test("the agent's tools: results, guards both ways and input that fails validation", async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();

  assert.equal(code(await agent.call('planTrip', { destination: 'Rome', departs: '2026-11-13' })), 'action.forbidden', 'leaving today');
  assert.equal(code(await agent.call('planTrip', { destination: '   ', departs: '2027-01-10' })), 'action.forbidden', 'a blank destination');
  assert.equal(code(await agent.call('planTrip', { destination: 'Rome', departs: '2027-01-10', returns: '2027-01-09' })), 'action.forbidden', 'back before leaving');
  assert.equal(code(await agent.call('planTrip', { destination: 'Rome', departs: '2027-01-10', travelers: 0 })), 'action.forbidden');
  assert.equal(code(await agent.call('planTrip', { destination: 'Rome', departs: '2027-01-10', travelers: 1.5 })), 'action.invalidInput');
  assert.equal(code(await agent.call('planTrip', { destination: 'Rome' })), 'action.invalidInput');
  assert.equal(code(await agent.call('planTrip', { destination: 'Rome', departs: 'soon' })), 'action.invalidInput');
  assert.equal(await call(agent, 'planTrip', { destination: ' Rome ', departs: '2027-01-10', returns: '2027-01-10' }), null);
  assert.deepEqual([await agent.read('destination'), await agent.read('travelers'), await agent.read('returns')], ['Rome', 1, '2027-01-10']);

  const hotel = String(await call(agent, 'addCost', { label: ' Hotel ', category: 'lodging', amount: 900 }));
  assert.match(hotel, /^[0-9a-f-]{36}$/);
  const free = String(await call(agent, 'addCost', { label: 'Museum pass', category: 'activities', amount: 0, booked: true }));
  assert.equal(code(await agent.call('addCost', { label: 'Taxi', category: 'transport', amount: -1 })), 'action.forbidden');
  assert.equal(code(await agent.call('addCost', { label: ' ', category: 'transport', amount: 10 })), 'action.forbidden');
  assert.equal(code(await agent.call('addCost', { label: 'Boat', category: 'boats', amount: 10 })), 'action.invalidInput');
  assert.equal(code(await agent.call('addCost', { label: 'Boat', amount: 10 })), 'action.invalidInput');
  assert.equal(code(await agent.call('addCost', { label: 'Boat', category: 'other', amount: '10' })), 'action.invalidInput');
  assert.deepEqual(
    ((await agent.read('costs')) as Record<string, unknown>[]).map((c) => [c['label'], c['category'], c['amount'], c['booked']]),
    [
      ['Hotel', 'lodging', 900, false],
      ['Museum pass', 'activities', 0, true],
    ],
  );

  assert.equal(code(await agent.call('updateCost', { id: hotel, amount: 3500 })), 'ok');
  assert.equal(code(await agent.call('updateCost', { id: hotel, booked: true })), 'ok');
  assert.deepEqual(((await agent.read('costs')) as { amount: number; booked: boolean }[])[0], { id: hotel, label: 'Hotel', category: 'lodging', amount: 3500, booked: true }, 'each field left out stays');
  assert.equal(code(await agent.call('updateCost', { id: hotel, amount: -5 })), 'action.forbidden');
  assert.equal(code(await agent.call('updateCost', { id: 'nope', booked: true })), 'action.forbidden');
  assert.equal(code(await agent.call('updateCost', { amount: 5 })), 'action.invalidInput');
  assert.equal(await agent.read('tripCost'), 3500);
  assert.equal(await agent.read('stillToBook'), 0);
  assert.equal(await agent.read('savingsLeft'), 3500 - BANK_SAVED, 'the part’s goal followed the change');

  assert.equal(code(await agent.call('removeCost', { id: free })), 'ok');
  assert.equal(code(await agent.call('removeCost', { id: free })), 'action.forbidden', 'already removed');
  assert.equal(code(await agent.call('removeCost', {})), 'action.invalidInput');

  assert.equal(code(await agent.call('setTaskDone', { id: 'documents', done: true })), 'ok');
  assert.equal(code(await agent.call('setTaskDone', { id: 'documents', done: false })), 'ok');
  assert.equal(code(await agent.call('setTaskDone', { id: 'visa', done: true })), 'action.forbidden');
  assert.equal(code(await agent.call('setTaskDone', { id: 'packing', done: 'yes' })), 'action.invalidInput');
  assert.equal(((await agent.read('tasks')) as { done: boolean }[]).filter((x) => x.done).length, 0);

  // saveCash runs the part's exported action, whose guard still applies.
  const deposit = await call(agent, 'saveCash', { amount: 25 });
  assert.match(String(deposit), /^[0-9a-f-]{36}$/, 'the part’s output is passed back');
  assert.equal(code(await agent.call('saveCash', { amount: 0 })), 'action.forbidden', 'refused by the part’s guard');
  assert.equal(code(await agent.call('saveCash', { amount: -3 })), 'action.forbidden');
  assert.equal(code(await agent.call('saveCash', { amount: 'five' })), 'action.invalidInput');
  assert.equal(code(await agent.call('saveCash', { amount: 5, on: '2026-11-01' })), 'action.invalidInput', 'the planner’s tool does not take the part’s other inputs');
  assert.equal(await agent.read('savingsLeft'), 3500 - BANK_SAVED - 25);
  const records = await app.audit();
  const nested = records.filter((r) => r.kind === 'action' && r.data?.['action'] === 'addCashDeposit' && r.data?.['phase'] === 'invoke');
  assert.deepEqual(nested[0]?.data?.['part'], PART);
  assert.deepEqual(nested[0]?.data?.['input'], { amount: 25, note: 'Cash for the trip' }, 'the planner’s default note');
  assert.equal(nested[0]?.principal?.kind, 'agent', 'the part acts for the agent that called the planner');
});

test('the agent sees exactly what the planner’s surface lists, and the part only through it', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  assert.match(agent.client.getInstructions() ?? '', /saveCash records cash set aside/);
  assert.deepEqual(await agent.tools(), ['addCost', 'planTrip', 'removeCost', 'saveCash', 'setTaskDone', 'updateCost']);
  const listed = ['destination', 'departs', 'returns', 'travelers', 'costs', 'tripCost', 'stillToBook', 'savingsLeft', 'savingsPerWeek', 'funded', 'daysToGo', 'tasks'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  const manifest = (await agent.read('manifest')) as { events: { name: string }[]; tools: { name: string }[] };
  assert.deepEqual(manifest.events.map((e) => e.name).sort(), ['departureSoon', 'savingsMilestone', 'tripFunded']);

  // The part's actions, its other state and the planner's drafts are refused exactly as an unknown name is.
  const unknown = await agent.call('bogus');
  assert.equal(code(unknown), 'action.forbidden');
  for (const name of ['addCashDeposit', 'savings.addCashDeposit', 'savings.setGoal', 'setGoal', 'startOver', 'removeCashDeposit']) {
    const r = await agent.call(name, { amount: 10 });
    assert.deepEqual(!r.ok && r.error, !unknown.ok && unknown.error, name);
  }
  const base = await agent.uri('tripCost');
  for (const hidden of ['goal', 'saved', 'remaining', 'cashDeposits', 'deposits', 'savings.remaining', 'parts.savings.state.remaining', 'draftAmount', 'formError']) {
    await assert.rejects(agent.read(base.replace(/tripCost$/, hidden)), Error, hidden);
  }
  // The part's events reach the agent only as the planner re-emits them.
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await agent.waitForEvent('savingsMilestone');
  assert.deepEqual(await agent.events(), ['savingsMilestone'], 'not milestoneReached, which the part raised');
  const seen = (await agent.read('events')) as { events: Record<string, unknown>[] };
  assert.deepEqual(Object.keys(seen.events[0]!).sort(), ['at', 'name', 'seq'], 'names and times only, no payload');
});

test('the part follows the planner: a cost raises its goal, the trip’s date is its deadline, and its milestone and goal come back as the planner’s events', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  const page = app.page;

  // The first cost lifts the goal from zero past the halfway mark of what is saved.
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await agent.waitForEvent('savingsMilestone');
  let records = await app.audit();
  assert.deepEqual(ruleFirings(records, 'celebrateHalfway').map((r) => r.data?.['part']), [PART], 'the part’s own rule fired inside the planner');
  assert.deepEqual(ruleFirings(records, 'passOnMilestone').map((r) => r.data?.['trigger']), ['savings.milestoneReached']);
  assert.equal(await agent.read('savingsLeft'), 4000 - BANK_SAVED);
  assert.equal(await agent.read('savingsPerWeek'), null, 'no date, no weekly amount');
  await page.waitFor((p) => p.shows('Saved toward the trip') && stat(p, 'Each week') === 'Set a date', 'the savings card without a date');

  // Moving the trip moves the deadline.
  await call(agent, 'planTrip', { destination: 'Lisbon', departs: '2027-03-01' });
  assert.equal(await agent.read('savingsPerWeek'), 127.07);
  await call(agent, 'planTrip', { destination: 'Lisbon', departs: '2027-01-01' });
  assert.equal(await agent.read('savingsPerWeek'), 280.07);
  await page.waitFor((p) => stat(p, 'Each week') === 280.07, 'the card to follow the new date');

  // Cash through the page goes into the part and funds the trip.
  await page.press({ control: 'button', text: 'Add cash savings' });
  await page.waitForView('addCash');
  await page.input({ control: 'numberInput' }, 0);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).problems.some((x) => x.code === 'min'), 'nothing to add is flagged');
  const refused = await page.submit();
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  await type(page, { control: 'numberInput' }, 2000);
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('home');
  await page.waitForText('The trip is paid for');
  assert.equal(stat(page, 'Still to save'), 0);
  assert.equal(await agent.read('funded'), true);
  assert.equal(await agent.read('savingsLeft'), 0);
  await agent.waitForEvent('tripFunded');

  records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification');
  const grants = { trip: grantFor(records, 'tripNotices')['id'] };
  assert.deepEqual(notices(records), [
    { part: 'savings', rule: 'celebrateHalfway', grant: undefined, result: 'grant.denied' },
    { part: 'savings', rule: 'celebrateGoal', grant: undefined, result: 'grant.denied' },
    { part: '', rule: 'announceFunded', grant: grants.trip, result: 'ok' },
  ], 'the part’s notifications are declined and never borrow the planner’s grant');
  const deny = records.filter((r) => r.kind === 'grant.deny');
  assert.deepEqual(deny.map((r) => [r.data?.['part'], r.data?.['capability']]), [[PART, 'notify'], [PART, 'notify']]);
  const cash = records.find((r) => r.kind === 'action' && r.data?.['action'] === 'addCashDeposit' && r.data?.['phase'] === 'invoke');
  assert.equal(cash?.principal?.kind, 'person', 'the page’s person, through the planner');
  assert.equal(cash?.surface, 'visual');
});

test('a first cost below what is already saved still tells the person the trip is paid for', { todo: 'definition: the part’s goal rule is edge-triggered and its condition already holds while the driven goal is zero, so a first cost below savings never raises goalReached' }, async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 1000 });
  await app.page.waitForText('The trip is paid for');
  assert.equal(await agent.read('funded'), true);
  await agent.waitForEvent('tripFunded', 1000);
});

test('raising the cost after the trip was paid for, then saving enough again, says so again', { todo: 'definition: the part forgets its celebrated milestones only in setGoal, which a driven goal never runs' }, async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await call(agent, 'saveCash', { amount: 2000 });
  await agent.waitForEvent('tripFunded');
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 3000 });
  assert.equal(await agent.read('funded'), false);
  await call(agent, 'saveCash', { amount: 3000 });
  assert.equal(await agent.read('funded'), true);
  await agent.waitFor(async () => (await count(agent, 'tripFunded')) === 2, 'a second tripFunded', 1000);
});

test('falling behind needs a date: none without one, and with one the part’s warning reaches the planner’s rule', async (t) => {
  // A minute before midnight, so the next day comes with one tick of the clock.
  const app = await start(t, { example: 'trip-planner', clock: LATE, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Safari', category: 'activities', amount: 100000 });
  // The trip form offers departures from today on, so it shows when the app has seen the day change.
  await app.page.press({ control: 'button', text: 'Plan the trip' });
  await app.page.waitForView('editTrip');
  assert.equal(app.page.get({ control: 'dateInput', text: 'Leaving on' }).props['min'], '2026-11-13');
  app.advance('PT1M');
  await app.page.waitFor((p) => p.get({ control: 'dateInput', text: 'Leaving on' }).props['min'] === '2026-11-14', 'the next day');
  assert.deepEqual(await app.page.cancel(), { ok: true });
  await app.page.waitForView('home');
  await agent.waitFor(async () => (await agent.read('daysToGo')) === null && (await agent.read('savingsLeft')) === 100000 - BANK_SAVED, 'the planner without a date');
  await app.page.waitFor((p) => stat(p, 'Each week') === 'Set a date', 'the card without a date');
  let records = await app.audit();
  assert.equal(ruleFirings(records, 'warnWhenBehind').length, 0, 'no date, so no even pace to fall behind');
  assert.equal(await agent.read('savingsPerWeek'), null);

  // With a departure date the even pace exists, and one day in the part is behind it.
  await call(agent, 'planTrip', { destination: 'Nairobi', departs: '2026-12-01' });
  records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'warnBehind'), 'the planner’s reminder');
  assert.deepEqual(ruleFirings(records, 'warnWhenBehind').map((r) => r.data?.['part']), [PART]);
  assert.deepEqual(ruleFirings(records, 'warnBehind').map((r) => r.data?.['trigger']), ['savings.fellBehind']);
  assert.deepEqual(
    notices(records).map((n) => [n.part, n.rule, n.result]),
    [
      ['savings', 'warnWhenBehind', 'grant.denied'],
      ['', 'warnBehind', 'ok'],
    ],
  );
  assert.equal(await agent.read('savingsPerWeek'), 40336.67);
  assert.deepEqual(await agent.events(), [], 'fellBehind is not one of the planner’s agent events');
});

test('two weeks before departure: a reminder of what is still open, once, and none when everything is done', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: LATE, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-28' });
  assert.equal(await agent.read('daysToGo'), 15);
  app.advance('PT1M');
  await agent.waitForEvent('departureSoon');
  assert.equal(await agent.read('daysToGo'), 14);
  const records = await app.waitForAudit((r) => notices(r).length === 1, 'the reminder');
  const sent = operations(records, 'notify.send')[0]!;
  assert.equal(sent.outcome, 'ok');
  assert.equal(sent.data?.['grant'], grantFor(records, 'tripNotices')['id']);
  assert.deepEqual(sent.data?.['input'], {
    title: '14 days to go',
    body: 'Still to do: Book flights, Book somewhere to stay, Check passports and visas, Arrange travel insurance, Pack.',
    view: 'home',
    urgency: 'normal',
  });
  // A day later the condition still holds: no second reminder.
  app.advance('P1D');
  await app.page.waitFor((p) => p.shows('Leaving 2026-11-28, 13 days from now'), 'the day after', 15_000);
  assert.equal(await count(agent, 'departureSoon'), 1);

  // Everything done and nothing to book, then the trip moves away and back: nothing is open, so no reminder.
  for (const id of ['flights', 'lodging', 'documents', 'insurance', 'packing']) await call(agent, 'setTaskDone', { id, done: true });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2027-02-01' });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-25' });
  // An open task makes the next move into range remind again.
  await call(agent, 'setTaskDone', { id: 'packing', done: false });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2027-02-01' });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-26' });
  await agent.waitFor(async () => (await count(agent, 'departureSoon')) === 2, 'the second reminder');
  const all = await app.auditAll();
  assert.deepEqual(
    notices(all).map((n) => n.result),
    ['ok', 'ok'],
  );
  assert.match(String((operations(all, 'notify.send')[1]!.data?.['input'] as { body: string }).body), /^Still to do: Pack\.$/);
});

test('the planner’s notices use its own grant and its own rate of two a day', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  let fired = 0;
  for (const departs of ['2026-11-20', '2027-03-01', '2026-11-21', '2027-03-01', '2026-11-22']) {
    await call(agent, 'planTrip', { destination: 'Oslo', departs });
    if (departs < '2027') {
      fired += 1;
      const n = fired;
      await app.waitForAudit((r) => ruleFirings(r, 'departureSoon').length === n && notices(r).length === n, `reminder ${n}`);
    }
  }
  const records = await app.audit();
  const trip = grantFor(records, 'tripNotices');
  assert.deepEqual(trip['rate'], { count: 2, per: 'P1D' });
  assert.deepEqual(
    notices(records).map((n) => n.result),
    ['ok', 'ok', 'grant.rateLimited'],
  );
  assert.ok(notices(records).slice(0, 2).every((n) => n.grant === trip['id']));
  await agent.waitFor(async () => (await count(agent, 'departureSoon')) === 3, 'three departureSoon events');
});

test('the bank cannot be reached: the savings card says so and the planner works', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true, sample: withoutAnswers(exampleSample('trip-planner'), 'bank.listTransactions') });
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 500 });
  await app.page.waitForText('Could not reach the bank; figures are from the last successful check.');
  assert.equal(await agent.read('savingsLeft'), 500);
  await call(agent, 'saveCash', { amount: 500 });
  await app.page.waitForText('The trip is paid for');
  assert.equal(operations(await app.audit(), 'bank.listTransactions')[0]?.outcome, 'error');
});

test('the person narrows the part’s bank permission further: the six-hourly read is refused and the card says so', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true, approve: { 'savings.readSavingsDeposits': { rate: { count: 1, per: 'P1D' } } } });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 3000 });
  assert.deepEqual(grantFor(await app.audit(), 'readSavingsDeposits')['rate'], { count: 1, per: 'P1D' });
  app.advance('PT6H');
  await app.page.waitForText('Could not reach the bank; figures are from the last successful check.');
  assert.equal(await agent.read('savingsLeft'), 3000 - BANK_SAVED, 'the last figures stay');
  assert.deepEqual(
    operations(await app.audit(), 'bank.listTransactions').map((r) => r.error?.code ?? r.outcome),
    ['ok', 'grant.rateLimited'],
  );
});

test('the planner’s limit of eight bank reads a day holds across restarts', async (t) => {
  let app = await start(t, { example: 'trip-planner', clock: START });
  for (let run = 1; run <= 9; run++) {
    await app.waitForAudit((r) => operations(r, 'bank.listTransactions').length === run, `the read of start ${run}`);
    if (run < 9) app = await app.restart();
  }
  const reads = operations(await app.auditAll(), 'bank.listTransactions');
  assert.deepEqual(
    reads.map((r) => r.error?.code ?? r.outcome),
    ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'grant.rateLimited'],
  );
  assert.equal(new Set(reads.slice(0, 8).map((r) => r.data?.['grant'])).size, 1, 'one grant, kept between starts');
});

test('trip notices declined: the planner still works and agents still hear about it', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true, approve: { tripNotices: false } });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await call(agent, 'saveCash', { amount: 2000 });
  await agent.waitForEvent('tripFunded');
  assert.ok((await agent.events()).includes('savingsMilestone'));
  await app.page.waitForText('The trip is paid for');
  const records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification attempt');
  assert.deepEqual(notices(records).find((n) => n.rule === 'announceFunded')?.result, 'grant.denied');
  assert.ok(notices(records).every((n) => n.result === 'grant.denied'));
});

test('the part’s bank permission declined: the planner does not open and the page says why', async (t) => {
  const app = await start(t, { example: 'trip-planner', approve: { 'savings.readSavingsDeposits': false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  assert.equal(!app.ready.ok && app.ready.error.code, 'host.load');
  await app.page.headless.waitFor(() => app.page.headless.status?.['state'] === 'failed');
  assert.match(String(app.page.headless.status?.['message']), /readSavingsDeposits was declined/);
});

test('a planner that reaches past the part’s exports does not load', async (t) => {
  const dir = tempFolder(t);
  const examples = resolve(exampleDefinition('trip-planner'), '../..');
  mkdirSync(join(dir, 'trip-planner'));
  mkdirSync(join(dir, 'trip-savings'));
  cpSync(join(examples, 'catalogs'), join(dir, 'catalogs'), { recursive: true });
  cpSync(exampleDefinition('trip-savings'), join(dir, 'trip-savings', 'trip-savings.oad.json'));
  const planner = JSON.parse(readFileSync(exampleDefinition('trip-planner'), 'utf8')) as Record<string, any>;
  const reaches: Record<string, [(d: Record<string, any>) => void, RegExp]> = {
    state: [(d) => (d['state'].peek = { type: 'any', derive: 'parts.savings.state.cashDeposits' }), /part savings does not export state cashDeposits/],
    action: [(d) => (d['actions'].saveCash.steps[0].run = 'savings.removeCashDeposit'), /part savings does not export action removeCashDeposit/],
    event: [(d) => (d['rules'].passOnMilestone.when.event = 'savings.goalChanged'), /part savings does not export event goalChanged/],
    view: [(d) => (d['surfaces'].visual.views.home.body.children[3].view = 'editGoal'), /part savings does not export view editGoal/],
    input: [(d) => (d['parts'].savings.with.startDate = '=env.today'), /part savings does not export input startDate/],
    write: [(d) => d['actions'].planTrip.steps.push({ set: 'parts.savings.state.goal', to: 1 }), /is not writable here/],
  };
  for (const [name, [change, message]] of Object.entries(reaches)) {
    const d = structuredClone(planner);
    change(d);
    const path = join(dir, 'trip-planner', `${name}.oad.json`);
    writeFileSync(path, JSON.stringify(d));
    await assert.rejects(start(t, { definition: path, sample: false }), (e: Error & { code?: string }) => e.code === 'host.definition' && message.test(e.message), name);
  }
});

test('what persists across a restart, and what does not', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'planTrip', { destination: 'Lisbon', departs: '2027-03-01', travelers: 3 });
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await call(agent, 'setTaskDone', { id: 'packing', done: true });
  await call(agent, 'saveCash', { amount: 2000 });
  await agent.waitForEvent('tripFunded');
  // A typed draft is kept only for the session.
  await app.page.press({ control: 'button', text: 'Add a cost' });
  await app.page.waitForView('addCost');
  await type(app.page, { control: 'textInput' }, 'Half typed');
  await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification');

  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'permissions given before are not asked again');
  // The bank is read again on this start, and finds what it found before.
  const reread = await again.waitForAudit((r) => operations(r, 'bank.listTransactions').filter((x) => x.outcome === 'ok').length === 2, 'the bank read on this start');
  const since = reread.findLastIndex((r) => r.kind === 'lifecycle' && r.data?.['event'] === 'load');
  assert.ok(since > 0 && reread.indexOf(operations(reread, 'bank.listTransactions').at(-1)!) > since, 'the second read belongs to this start');
  // The deposits read before the restart were restored with the state, so the read changes nothing the part derives from them.
  const derivedAgain = reread.slice(since).filter((x) => x.kind === 'state' && ((x.data?.['changes'] as Record<string, string[]> | undefined)?.['savings'] ?? []).includes('state.deposits'));
  assert.deepEqual(derivedAgain, [], 'the sourced value was there at once');
  const agent2 = await again.agent();
  assert.deepEqual(
    [await agent2.read('destination'), await agent2.read('travelers'), await agent2.read('tripCost'), await agent2.read('savingsLeft'), await agent2.read('funded')],
    ['Lisbon', 3, 4000, 0, true],
    'the planner’s state and the part’s cash are kept',
  );
  assert.equal(((await agent2.read('tasks')) as { id: string; done: boolean }[]).find((x) => x.id === 'packing')?.done, true);
  const page = again.page;
  assert.equal(page.view, 'home');
  await page.waitForText('The trip is paid for');
  await page.press({ control: 'button', text: 'Add a cost' });
  await page.waitForView('addCost');
  assert.equal(page.get({ control: 'textInput' }).props['value'], null, 'the draft is gone');
  // The part remembers its milestones: the bank read on this start does not announce the goal again.
  const records = await again.audit();
  assert.deepEqual(ruleFirings(records.slice(records.findLastIndex((r) => r.kind === 'lifecycle' && r.data?.['event'] === 'load')), 'celebrateGoal'), [], 'the goal rule did not fire on this start');
  assert.equal(notices(records).filter((n) => n.rule === 'announceFunded').length, 1);
  assert.equal(ruleFirings(records, 'celebrateGoal').length, 1);
});

test('every outside effect is in the audit log, and the planner’s notice traces back through the part to the agent', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await call(agent, 'saveCash', { amount: 2000 });
  const records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification');
  assert.deepEqual(
    operations(records).map((r) => `${((r.data?.['part'] as string[]) ?? []).join('.') || 'planner'} ${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${r.error?.code ?? r.outcome}`),
    ['savings bank.listTransactions ok', 'savings notify.send grant.denied', 'savings notify.send grant.denied', 'planner notify.send ok'],
  );
  for (const r of operations(records).filter((x) => x.outcome === 'ok')) assert.equal(typeof r.data?.['grant'], 'string', 'each names the grant used');
  const byId = new Map(records.map((r) => [r.id, r]));
  const chain: string[] = [];
  const last = operations(records).at(-1);
  for (let r: AuditRecord | undefined = last; r !== undefined; r = r.cause === undefined ? undefined : byId.get(r.cause)) {
    chain.push(`${r.kind}:${String(r.data?.['rule'] ?? r.data?.['action'] ?? r.data?.['operation'] ?? '')}`);
  }
  assert.equal(chain[0], 'operation:send');
  assert.ok(chain.includes('rule:announceFunded'), chain.join(' < '));
  assert.ok(chain.includes('rule:celebrateGoal'), chain.join(' < '));
  assert.equal(chain.at(-1), 'action:saveCash', chain.join(' < '));
});

test('the embedded savings card keeps the id the planner gave it', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 3000 });
  await app.page.waitForText('Saved toward the trip');
  assert.ok(app.page.find('savingsSummary') !== undefined);
});
