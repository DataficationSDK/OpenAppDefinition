/**
 * Trip planner, driven end to end through the reference host. The planner
 * includes Trip savings as a part named `savings`: the tests drive the part's
 * inputs from the planner's costs and dates, read its exported state, run its
 * exported action, follow its exported events into the planner's rules and on
 * to an agent, look at its embedded card, and check whose permission and
 * whose rate each outside call uses.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { causes, exampleDefinition, exampleSample, operations, start as startApp, tempFolder, withoutAnswers } from './drive.ts';
import type { Agent, AuditRecord, CallResult, Driven, Page, Review, Selector, StartOptions, TestLike } from './drive.ts';

const EXAMPLE = 'trip-planner';
const START = '2026-11-13T12:00:00Z';
/** A minute before midnight, for tests that need the next day. */
const LATE = '2026-11-13T23:59:00Z';
/** Everything the sample bank reports as booked (the pending deposit is left out). */
const BANK_SAVED = 2039.52;
const PART = ['savings'];

/**
 * The example's bank as fixed answers: every read returns the deposits of its
 * starting data, whatever the read asks, so these tests can check the app's
 * figures with money already saved since the start date. The tests at the end
 * of this file drive the example's own sample, whose demonstration bank
 * answers each read by what it asks.
 */
function fixedSample(): Record<string, Record<string, unknown>> {
  const bank = exampleSample(EXAMPLE)['bank']!['$demo'] as { transactions: unknown[] };
  return { bank: { listTransactions: bank.transactions } };
}

/** Starts the app on the fixed answers above unless a test gives a sample of its own. */
function start(t: TestLike, options: StartOptions): Promise<Driven> {
  return startApp(t, { sample: fixedSample(), ...options });
}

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

function near(actual: unknown, expected: number, what: string): void {
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 0.005, `${what}: ${String(actual)} is not ${expected}`);
}

function ruleFirings(records: AuditRecord[], rule: string): AuditRecord[] {
  return records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === rule && r.data?.['phase'] === 'fire');
}

function grantFor(records: AuditRecord[], request: string): Record<string, unknown> {
  const issued = records.find((r) => r.kind === 'grant.issue' && r.data?.['request'] === request);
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

async function count(agent: Agent, event: string): Promise<number> {
  return (await agent.events()).filter((e) => e === event).length;
}

/** Types into an input and waits until the page shows the value. */
async function type(page: Page, selector: Selector, value: unknown): Promise<void> {
  assert.deepEqual(await page.input(selector, value), { ok: true });
  await page.waitFor((p) => p.get(selector).props['value'] === value, `the value ${String(value)} to be shown`);
}

async function closed(page: Page, view: string): Promise<void> {
  await page.waitFor((p) => !p.views.includes(view), `the ${view} form to close`);
}

async function addCostOnPage(page: Page, label: string, category: string, amount: number): Promise<void> {
  await page.press({ control: 'button', text: 'Add a cost' });
  await page.waitForView('addCost');
  await type(page, { control: 'textInput', text: 'What is it?' }, label);
  await type(page, { control: 'choice', text: 'Category' }, category);
  await type(page, { control: 'numberInput', text: 'Amount' }, amount);
  assert.deepEqual(await page.submit(), { ok: true });
  await closed(page, 'addCost');
}

/** The person turns the planner's notifications on in App info and allows them on the sheet that opens. */
async function allowNotices(page: Page): Promise<void> {
  const turning = page.setPermission('tripNotices', true);
  assert.equal(await (await page.review()).answer('all'), 204);
  assert.deepEqual(await turning, { ok: true });
}

test('opens: the part asks through the planner, with the planner’s limits, and its goal starts at the trip’s cost of zero', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true, developer: true });
  assert.deepEqual(app.reviewed.map((r) => [r.key, r.part, r.required]), [['savings.readSavingsDeposits', PART, true]], 'notifications are not asked as the app opens, and the part’s own are declined by the planner');
  const bank = app.reviewed[0]!.raw;
  assert.equal(bank['reason'], JSON.parse(readFileSync(exampleDefinition('trip-savings'), 'utf8')).grants.readSavingsDeposits.reason, 'the part’s own reason');
  assert.equal(bank['where'], "input.accountKind == 'savings' && input.direction == 'in'");
  assert.deepEqual(bank['rate'], { count: 8, per: 'P1D' }, 'the planner’s lower rate, not the part’s 24');
  assert.equal(bank['duration'], 'P9M', 'the planner’s shorter duration, not the part’s year');

  await bankApplied(app);
  const records = await app.audit();
  const partGrant = grantFor(records, 'readSavingsDeposits');
  assert.deepEqual(partGrant['part'], PART);
  assert.equal(partGrant['expiresAt'], '2027-08-13T12:00:00Z', 'nine months');
  const reads = operations(records, 'bank.listTransactions');
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0]!.data?.['part'], PART);
  assert.equal(reads[0]!.data?.['grant'], partGrant['id'], 'the part’s read uses the part’s grant');
  assert.equal(reads[0]!.principal?.kind, 'app');

  const page = app.page;
  assert.deepEqual((await page.permissions()).map((p) => [p.key, p.status]), [['tripNotices', 'unanswered'], ['savings.readSavingsDeposits', 'held'], ['savings.progressNotices', 'declinedByParent']]);
  const report = await page.info<{ items: { kind: string; name: string; status: string; note?: string }[] }>('report');
  const item = (name: string) => report.items.find((i) => i.name === name);
  assert.deepEqual([item('savings')?.kind, item('savings')?.status], ['part', 'satisfied']);
  assert.equal(item('savings.progressNotices')?.status, 'degraded');
  assert.equal(item('savings.progressNotices')?.note, 'declined by the including app');
  assert.match(String(item('savings.bank')?.note), /uses the parent's capability bank/);

  assert.deepEqual(page.titles(), ['Plan a trip']);
  assert.ok(page.shows('Where are you going?'));
  assert.equal(page.shows('Saved toward the trip'), false, 'the savings card waits for a cost');
  const agent = await app.agent();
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
  assert.ok(page.titles().includes('Trip details'));
  const empty = await page.submit();
  assert.equal(!empty.ok && empty.error.code, 'action.invalidInput', 'nothing filled in');
  await page.input({ control: 'textInput', text: 'Destination' }, 'x'.repeat(81));
  await page.waitFor((p) => p.get({ control: 'textInput' }).problems.length > 0, 'a destination too long to be flagged');
  assert.deepEqual(page.get({ control: 'textInput' }).problems.map((x) => x.code), ['maxLength']);
  const none = await page.input({ control: 'numberInput', text: 'Travelers' }, 0);
  assert.equal(!none.ok && none.error.code, 'action.invalidInput', 'no travelers is refused as it is typed');
  const tooLong = await page.submit();
  assert.equal(!tooLong.ok && tooLong.error.code, 'action.invalidInput');
  assert.deepEqual(await page.cancel(), { ok: true });
  await closed(page, 'editTrip');
  assert.equal(await agent.read('destination'), null, 'nothing was saved');

  // Leaving today passes the input's own limit but not the action's guard.
  await page.press({ control: 'button', text: 'Plan the trip' });
  await page.waitForView('editTrip');
  await type(page, { control: 'textInput', text: 'Destination' }, '  Lisbon ');
  await type(page, { control: 'numberInput', text: 'Travelers' }, 2);
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2026-11-13');
  assert.deepEqual(await page.submit(), { ok: true }, 'the handler ran and caught the refusal');
  await page.waitForText('Those details could not be saved');
  assert.ok(page.views.includes('editTrip'));

  // Coming back before leaving is refused by the input, whose minimum follows the departure.
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2027-03-01');
  assert.equal(page.get({ control: 'dateInput', text: 'Coming back on' }).props['min'], '2027-03-01');
  const early = await page.input({ control: 'dateInput', text: 'Coming back on' }, '2027-02-20');
  assert.equal(!early.ok && early.error.code, 'action.invalidInput');
  await type(page, { control: 'dateInput', text: 'Coming back on' }, '2027-03-10');
  assert.deepEqual(await page.submit(), { ok: true });
  await closed(page, 'editTrip');
  assert.deepEqual(page.titles(), ['Trip to Lisbon']);
  assert.ok(page.shows('Mar 1, 2027 to Mar 10, 2027, 9 nights, 2 travelers.'));
  assert.equal(stat(page, 'Days to go'), 108);
  assert.deepEqual([await agent.read('destination'), await agent.read('departs'), await agent.read('returns'), await agent.read('travelers')], ['Lisbon', '2027-03-01', '2027-03-10', 2]);

  // Changing the details: the form opens with what was saved, and the earlier refusal is gone.
  await page.press({ control: 'button', text: 'Change trip details' });
  await page.waitForView('editTrip');
  assert.equal(page.shows('Those details could not be saved'), false);
  assert.deepEqual(['Destination', 'Leaving on', 'Coming back on', 'Travelers'].map((label) => page.get({ text: label, where: (n) => 'value' in n.props }).props['value']), ['Lisbon', '2027-03-01', '2027-03-10', 2]);
  await type(page, { control: 'dateInput', text: 'Coming back on' }, null);
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2027-04-01');
  assert.deepEqual(await page.submit(), { ok: true });
  await closed(page, 'editTrip');
  await page.waitFor((p) => stat(p, 'Days to go') === 139, 'the new departure');
  assert.equal(await agent.read('returns'), null);
});

test('a refusal belongs to its form: the next form does not show it, and cancelling clears it', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START });
  const page = app.page;
  await page.press({ control: 'button', text: 'Plan the trip' });
  await page.waitForView('editTrip');
  await type(page, { control: 'textInput', text: 'Destination' }, 'Lisbon');
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2026-11-13');
  await page.submit();
  await page.waitForText('Those details could not be saved');
  await page.cancel();
  await closed(page, 'editTrip');
  await page.press({ control: 'button', text: 'Add a cost' });
  await page.waitForView('addCost');
  assert.equal(page.shows('That cost could not be added'), false);
  assert.equal(page.shows('Those details could not be saved'), false);
  await page.cancel();
  await closed(page, 'addCost');
  await page.press({ control: 'button', text: 'Plan the trip' });
  await page.waitForView('editTrip');
  assert.equal(page.shows('Those details could not be saved'), false, 'the trip form opened again starts clean');
});

test('costs on the page: added with the form, opened beside the list, booked and removed there; the savings goal follows', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  const page = app.page;
  await call(agent, 'planTrip', { destination: 'Lisbon', departs: '2027-03-01' });
  await page.waitFor((p) => p.titles()[0] === 'Trip to Lisbon', 'the trip');

  await page.press({ control: 'button', text: 'Add a cost' });
  await page.waitForView('addCost');
  const refused = await page.submit();
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput', 'an empty cost');
  for (const [selector, value] of [[{ control: 'choice' }, 'boat'], [{ control: 'numberInput' }, -1]] as const) {
    const typed = await page.input(selector, value);
    assert.equal(!typed.ok && typed.error.code, 'action.invalidInput', `${String(value)} is refused`);
  }
  await page.cancel();
  await closed(page, 'addCost');

  await addCostOnPage(page, 'Hotel', 'lodging', 3000);
  await page.waitForText('Hotel | 3000 | lodging | false');
  await page.waitForText('Saved toward the trip');
  const progress = page.get({ control: 'progress', text: 'Saved toward the trip' });
  assert.deepEqual([progress.props['value'], progress.props['max']], [BANK_SAVED, 3000]);
  assert.deepEqual(progress.part, PART, 'drawn by the part');
  near(stat(page, 'Still to save'), 960.48, 'still to save');
  assert.equal(page.shows('Trip cost by category'), false, 'one category needs no chart');

  await addCostOnPage(page, 'Flights', 'flights', 1200);
  await page.waitFor((p) => stat(p, 'Total cost') === 4200, 'the new total');
  near(stat(page, 'Still to save'), 4200 - BANK_SAVED, 'still to save');
  assert.ok(page.shows('Costs') && page.shows(/^\$4,200 of it is not booked yet\./));
  assert.ok(page.shows('Trip cost by category'));
  assert.deepEqual(page.get({ control: 'chart' }).props['items'], [{ label: 'Flights', amount: 1200 }, { label: 'Lodging', amount: 3000 }]);

  await page.select('Hotel | 3000 | lodging | false');
  await page.waitForView('cost');
  assert.deepEqual(page.titles(), ['Trip to Lisbon', 'Hotel'], 'the cost opens beside the list');
  for (const text of ['Not booked yet', '$3,000', 'Lodging']) assert.ok(page.shows(text), text);
  assert.deepEqual(await page.event({ control: 'toggle', text: 'Booked' }, 'change', { value: true }), { ok: true });
  await page.waitFor((p) => p.shows('Hotel | 3000 | lodging | true') && p.shows(/^\$1,200 of it is not booked yet\./), 'the hotel to be booked');
  assert.equal(stat(page, 'Total cost'), 4200, 'booking does not change the cost');

  await page.select('Flights | 1200 | flights | false');
  await page.waitFor((p) => p.titles()[1] === 'Flights', 'the flights beside the list');
  assert.deepEqual(await page.press({ control: 'button', text: 'Remove' }), { ok: true });
  await page.waitFor((p) => stat(p, 'Total cost') === 3000, 'the flights to go');
  assert.equal(page.shows('Trip cost by category'), false);
  assert.deepEqual(((await agent.read('costs')) as { label: string; booked: boolean }[]).map((c) => [c.label, c.booked]), [['Hotel', true]]);
  assert.equal(await agent.read('stillToBook'), 0);

  assert.ok(page.shows('0 of 5 done'));
  assert.deepEqual(await page.event({ control: 'toggle', text: 'Pack' }, 'change', { value: true }), { ok: true });
  await page.waitForText('1 of 5 done');
  assert.equal(((await agent.read('tasks')) as { id: string; done: boolean }[]).find((x) => x.id === 'packing')?.done, true);
});

test("the agent's tools: results, guards both ways and input that fails validation", async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  for (const [input, why] of [
    [{ destination: 'Rome', departs: '2026-11-13' }, 'leaving today'],
    [{ destination: '   ', departs: '2027-01-10' }, 'a blank destination'],
    [{ destination: 'Rome', departs: '2027-01-10', returns: '2027-01-09' }, 'back before leaving'],
    [{ destination: 'Rome', departs: '2027-01-10', travelers: 0 }, 'no travelers'],
  ] as const) assert.equal(code(await agent.call('planTrip', input)), 'action.forbidden', why);
  for (const input of [{ destination: 'Rome', departs: '2027-01-10', travelers: 1.5 }, { destination: 'Rome' }, { destination: 'Rome', departs: 'soon' }]) assert.equal(code(await agent.call('planTrip', input)), 'action.invalidInput', JSON.stringify(input));
  assert.equal(await call(agent, 'planTrip', { destination: ' Rome ', departs: '2027-01-10', returns: '2027-01-10' }), null);
  assert.deepEqual([await agent.read('destination'), await agent.read('travelers'), await agent.read('returns')], ['Rome', 1, '2027-01-10']);

  const hotel = String(await call(agent, 'addCost', { label: ' Hotel ', category: 'lodging', amount: 900 }));
  assert.match(hotel, /^[0-9a-f-]{36}$/);
  const free = String(await call(agent, 'addCost', { label: 'Museum pass', category: 'activities', amount: 0, booked: true }));
  for (const input of [{ label: 'Taxi', category: 'transport', amount: -1 }, { label: ' ', category: 'transport', amount: 10 }]) assert.equal(code(await agent.call('addCost', input)), 'action.forbidden');
  for (const input of [{ label: 'Boat', category: 'boats', amount: 10 }, { label: 'Boat', amount: 10 }, { label: 'Boat', category: 'other', amount: '10' }]) assert.equal(code(await agent.call('addCost', input)), 'action.invalidInput');
  assert.deepEqual(((await agent.read('costs')) as Record<string, unknown>[]).map((c) => [c['label'], c['category'], c['amount'], c['booked']]), [['Hotel', 'lodging', 900, false], ['Museum pass', 'activities', 0, true]]);

  assert.equal(code(await agent.call('updateCost', { id: hotel, amount: 3500 })), 'ok');
  assert.equal(code(await agent.call('updateCost', { id: hotel, booked: true })), 'ok');
  assert.deepEqual(((await agent.read('costs')) as unknown[])[0], { id: hotel, label: 'Hotel', category: 'lodging', amount: 3500, booked: true }, 'each field left out stays');
  assert.equal(code(await agent.call('updateCost', { id: hotel, amount: -5 })), 'action.forbidden');
  assert.equal(code(await agent.call('updateCost', { id: 'nope', booked: true })), 'action.forbidden');
  assert.equal(code(await agent.call('updateCost', { amount: 5 })), 'action.invalidInput');
  assert.equal(await agent.read('tripCost'), 3500);
  near(await agent.read('savingsLeft'), 3500 - BANK_SAVED, 'the part’s goal followed the change');
  assert.equal(code(await agent.call('removeCost', { id: free })), 'ok');
  assert.equal(code(await agent.call('removeCost', { id: free })), 'action.forbidden', 'already removed');
  assert.equal(code(await agent.call('removeCost', {})), 'action.invalidInput');

  assert.equal(code(await agent.call('setTaskDone', { id: 'documents', done: true })), 'ok');
  assert.equal(code(await agent.call('setTaskDone', { id: 'documents', done: false })), 'ok');
  assert.equal(code(await agent.call('setTaskDone', { id: 'visa', done: true })), 'action.forbidden');
  assert.equal(code(await agent.call('setTaskDone', { id: 'packing', done: 'yes' })), 'action.invalidInput');

  // saveCash runs the part's exported action, whose guard still applies.
  assert.match(String(await call(agent, 'saveCash', { amount: 25 })), /^[0-9a-f-]{36}$/, 'the part’s output is passed back');
  for (const amount of [0, -3]) assert.equal(code(await agent.call('saveCash', { amount })), 'action.forbidden', 'refused by the part’s guard');
  assert.equal(code(await agent.call('saveCash', { amount: 'five' })), 'action.invalidInput');
  assert.equal(code(await agent.call('saveCash', { amount: 5, on: '2026-11-01' })), 'action.invalidInput', 'the planner’s tool does not take the part’s other inputs');
  near(await agent.read('savingsLeft'), 3500 - BANK_SAVED - 25, 'savings left');
  const nested = (await app.audit()).find((r) => r.kind === 'action' && r.data?.['action'] === 'addCashDeposit' && r.data?.['phase'] === 'invoke');
  assert.deepEqual(nested?.data?.['part'], PART);
  assert.deepEqual(nested?.data?.['input'], { amount: 25, note: 'Cash for the trip' }, 'the planner’s default note');
  assert.equal(nested?.principal?.kind, 'agent', 'the part acts for the agent that called the planner');
});

test('the agent sees exactly what the planner’s surface lists, and the part only through it', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  assert.match(agent.client.getInstructions() ?? '', /saveCash records cash set aside/);
  assert.deepEqual(await agent.tools(), ['addCost', 'host_changes', 'planTrip', 'removeCost', 'saveCash', 'setTaskDone', 'updateCost']);
  const listed = ['destination', 'departs', 'returns', 'travelers', 'costs', 'tripCost', 'stillToBook', 'savingsLeft', 'savingsPerWeek', 'funded', 'daysToGo', 'tasks'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  const manifest = (await agent.read('manifest')) as { events: { name: string }[] };
  assert.deepEqual(manifest.events.map((e) => e.name).sort(), ['departureSoon', 'savingsMilestone', 'tripFunded']);
  const unknown = await agent.call('bogus');
  assert.equal(code(unknown), 'action.forbidden');
  for (const name of ['addCashDeposit', 'savings.addCashDeposit', 'savings.setGoal', 'setGoal', 'startOver', 'removeCashDeposit']) {
    const r = await agent.call(name, { amount: 10 });
    assert.deepEqual(!r.ok && r.error, !unknown.ok && unknown.error, `${name} is refused exactly as an unknown name`);
  }
  const base = await agent.uri('tripCost');
  for (const hidden of ['goal', 'saved', 'remaining', 'cashDeposits', 'deposits', 'savings.remaining', 'parts.savings.state.remaining', 'draftAmount', 'formError']) await assert.rejects(agent.read(base.replace(/tripCost$/, hidden)), Error, hidden);
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await agent.waitForEvent('savingsMilestone');
  assert.deepEqual(await agent.events(), ['savingsMilestone'], 'not milestoneReached, which the part raised');
  const seen = (await agent.read('events')) as { events: Record<string, unknown>[] };
  assert.deepEqual(Object.keys(seen.events[0]!).sort(), ['at', 'name', 'seq'], 'names and times only, no payload');
});

test('the part follows the planner: a cost raises its goal, the trip’s date is its deadline, and its milestone and goal come back as the planner’s events', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  await allowNotices(app.page);
  const agent = await app.agent();
  const page = app.page;

  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await agent.waitForEvent('savingsMilestone');
  let records = await app.audit();
  assert.deepEqual(ruleFirings(records, 'celebrateHalfway').map((r) => r.data?.['part']), [PART], 'the part’s own rule fired inside the planner');
  assert.deepEqual(ruleFirings(records, 'passOnMilestone').map((r) => r.data?.['trigger']), ['savings.milestoneReached']);
  assert.equal(await agent.read('savingsPerWeek'), null, 'no date, no weekly amount');
  await page.waitFor((p) => p.shows('Saved toward the trip') && !p.shows(/a week gets you there/), 'the savings card without a date');

  await call(agent, 'planTrip', { destination: 'Lisbon', departs: '2027-03-01' });
  assert.equal(await agent.read('savingsPerWeek'), 127.07);
  await call(agent, 'planTrip', { destination: 'Lisbon', departs: '2027-01-01' });
  assert.equal(await agent.read('savingsPerWeek'), 280.07);
  await page.waitForText(/Putting aside \$280\.07 a week gets you there in time\./);

  // Cash through the page goes into the part and funds the trip.
  await page.press({ control: 'button', text: 'Add cash savings' });
  await page.waitForView('addCash');
  const zero = await page.input({ control: 'numberInput', text: 'Amount set aside' }, 0);
  assert.equal(!zero.ok && zero.error.code, 'action.invalidInput', 'nothing to add is refused');
  await type(page, { control: 'numberInput', text: 'Amount set aside' }, 2000);
  assert.deepEqual(await page.submit(), { ok: true });
  await closed(page, 'addCash');
  await page.waitForText('The trip is paid for');
  assert.equal(stat(page, 'Still to save'), 0);
  assert.equal(await agent.read('funded'), true);
  await agent.waitForEvent('tripFunded');

  records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification');
  const trip = grantFor(records, 'tripNotices')['id'];
  assert.deepEqual(notices(records), [
    { part: 'savings', rule: 'celebrateHalfway', grant: undefined, result: 'grant.denied' },
    { part: 'savings', rule: 'celebrateGoal', grant: undefined, result: 'grant.denied' },
    { part: '', rule: 'announceFunded', grant: trip, result: 'ok' },
  ], 'the part’s notifications are declined and never borrow the planner’s grant');
  const cash = records.find((r) => r.kind === 'action' && r.data?.['action'] === 'addCashDeposit' && r.data?.['phase'] === 'invoke');
  assert.equal(cash?.principal?.kind, 'person', 'the page’s person, through the planner');
  assert.equal(cash?.surface, 'visual');
});

test('a first cost below what is already saved still tells the person the trip is paid for', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  await allowNotices(app.page);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 1000 });
  await app.page.waitForText('The trip is paid for');
  await agent.waitForEvent('tripFunded');
  const records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification');
  assert.deepEqual(notices(records).map((n) => [n.rule, n.result]), [['celebrateGoal', 'grant.denied'], ['announceFunded', 'ok']], 'the goal is reached without passing halfway first');
});

test('raising the cost after the trip was paid for, then saving enough again, says so again', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  await allowNotices(app.page);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await call(agent, 'saveCash', { amount: 2000 });
  await agent.waitForEvent('tripFunded');
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 3000 });
  await call(agent, 'saveCash', { amount: 3000 });
  await agent.waitFor(async () => (await count(agent, 'tripFunded')) === 2, 'a second tripFunded');
  await app.page.waitForText('The trip is paid for');
  const records = await app.waitForAudit((r) => notices(r).filter((n) => n.rule === 'announceFunded').length === 2, 'the second notification');
  assert.equal(ruleFirings(records, 'celebrateGoal').length, 2, 'the part celebrated its goal again');
});

test('falling behind needs a date: none without one, and with one the part’s warning reaches the planner’s rule', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: LATE, agent: true });
  await bankApplied(app);
  await allowNotices(app.page);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Safari', category: 'activities', amount: 100000 });
  // The trip form offers departures from today on, so it shows when the app has seen the day change.
  await app.page.press({ control: 'button', text: 'Plan the trip' });
  await app.page.waitForView('editTrip');
  assert.equal(app.page.get({ control: 'dateInput', text: 'Leaving on' }).props['min'], '2026-11-13');
  app.advance('PT1M');
  await app.page.waitFor((p) => p.get({ control: 'dateInput', text: 'Leaving on' }).props['min'] === '2026-11-14', 'the next day');
  await app.page.cancel();
  assert.equal(ruleFirings(await app.audit(), 'warnWhenBehind').length, 0, 'no date, so no even pace to fall behind');
  assert.equal(await agent.read('savingsPerWeek'), null);

  await call(agent, 'planTrip', { destination: 'Nairobi', departs: '2026-12-01' });
  const records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'warnBehind'), 'the planner’s reminder');
  assert.deepEqual(ruleFirings(records, 'warnWhenBehind').map((r) => r.data?.['part']), [PART]);
  assert.deepEqual(ruleFirings(records, 'warnBehind').map((r) => r.data?.['trigger']), ['savings.fellBehind']);
  assert.deepEqual(notices(records).map((n) => [n.part, n.rule, n.result]), [['savings', 'warnWhenBehind', 'grant.denied'], ['', 'warnBehind', 'ok']]);
  assert.equal(await agent.read('savingsPerWeek'), 40336.67);
  assert.deepEqual(await agent.events(), [], 'fellBehind is not one of the planner’s agent events');
});

test('two weeks before departure: a reminder of what is still open, once, and none when everything is done', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: LATE, agent: true });
  await bankApplied(app);
  await allowNotices(app.page);
  const agent = await app.agent();
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-28' });
  assert.equal(await agent.read('daysToGo'), 15);
  app.advance('PT1M');
  await agent.waitForEvent('departureSoon');
  const records = await app.waitForAudit((r) => notices(r).length === 1, 'the reminder');
  const sent = operations(records, 'notify.send')[0]!;
  assert.equal(sent.outcome, 'ok');
  assert.equal(sent.data?.['grant'], grantFor(records, 'tripNotices')['id']);
  assert.deepEqual(sent.data?.['input'], { title: '14 days to go', body: 'Still to do: Book flights, Book somewhere to stay, Check passports and visas, Arrange travel insurance, Pack.', view: 'home', urgency: 'normal' });
  app.advance('P1D');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 13, 'the day after', 15_000);
  assert.equal(await count(agent, 'departureSoon'), 1, 'the condition still holds: no second reminder');

  for (const id of ['flights', 'lodging', 'documents', 'insurance', 'packing']) await call(agent, 'setTaskDone', { id, done: true });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2027-02-01' });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-25' });
  await call(agent, 'setTaskDone', { id: 'packing', done: false });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2027-02-01' });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-26' });
  await agent.waitFor(async () => (await count(agent, 'departureSoon')) === 2, 'the second reminder');
  const all = await app.auditAll();
  assert.deepEqual(notices(all).map((n) => n.result), ['ok', 'ok'], 'nothing open, no reminder');
  assert.match(String((operations(all, 'notify.send')[1]!.data?.['input'] as { body: string }).body), /^Still to do: Pack\.$/);
});

test('the planner’s notices use its own grant and its own rate of two a day', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  await allowNotices(app.page);
  const agent = await app.agent();
  let fired = 0;
  for (const departs of ['2026-11-20', '2027-03-01', '2026-11-21', '2027-03-01', '2026-11-22']) {
    await call(agent, 'planTrip', { destination: 'Oslo', departs });
    if (departs < '2027') {
      const n = ++fired;
      await app.waitForAudit((r) => ruleFirings(r, 'departureSoon').length === n && notices(r).length === n, `reminder ${n}`);
    }
  }
  const records = await app.audit();
  const trip = grantFor(records, 'tripNotices');
  assert.deepEqual(trip['rate'], { count: 2, per: 'P1D' });
  assert.deepEqual(notices(records).map((n) => n.result), ['ok', 'ok', 'grant.rateLimited']);
  assert.ok(notices(records).slice(0, 2).every((n) => n.grant === trip['id']));
  await agent.waitFor(async () => (await count(agent, 'departureSoon')) === 3, 'three departureSoon events');
});

const NOTICES_REASON = 'Tell you when you have saved enough for the trip, when savings fall behind, and two weeks before departure.';

/** Waits for the prompt for the planner's notices at the page, while the act that needs it is held. */
async function noticesAsked(page: Page, isSettled: () => boolean): Promise<Review> {
  const asked = await page.review();
  assert.equal(asked.moment, 'call', 'the small prompt at the act, not the sheet');
  assert.deepEqual(asked.requests.map((r) => [r.key, r.raw['reason']]), [['tripNotices', NOTICES_REASON]]);
  assert.equal(isSettled(), false, 'the act waits for the answer');
  return asked;
}

/** Starts an agent's call and reports whether it has settled. */
function pending(agent: Agent, name: string, args: Record<string, unknown>): { result: Promise<CallResult>; settled: () => boolean } {
  let done = false;
  const result = agent.call(name, args).finally(() => (done = true));
  return { result, settled: () => done };
}

test('notifications are asked the first time the planner has one to send: the agent’s call waits at the person’s page, and allowed, the reminder is sent', async (t) => {
  // The agent acts for the person while their page is open, and the date it sets starts the reminder.
  const app = await start(t, { example: 'trip-planner', clock: LATE, agent: true, prompts: 'test' });
  await bankApplied(app);
  const agent = await app.agent();
  const planned = pending(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-20' });
  const asked = await noticesAsked(app.page, planned.settled);
  assert.equal(await asked.answer('all'), 204);
  assert.equal(code(await planned.result), 'ok');
  const records = await app.waitForAudit((r) => notices(r).length === 1, 'the reminder');
  assert.equal(notices(records)[0]?.result, 'ok');
  assert.equal((await app.page.permissions()).find((p) => p.key === 'tripNotices')?.status, 'held');
  assert.equal(app.page.shows(/^Notifications are not reaching you/), false);
});

test('notifications asked at the person’s own act: closed without an answer nothing is sent and the next reminder asks again; declined, nothing is sent and nobody is asked again', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: LATE, agent: true, prompts: 'test' });
  await bankApplied(app);
  const page = app.page;
  await page.press({ control: 'button', text: 'Plan the trip' });
  await page.waitForView('editTrip');
  await type(page, { control: 'textInput', text: 'Destination' }, 'Oslo');
  await type(page, { control: 'numberInput', text: 'Travelers' }, 1);
  await type(page, { control: 'dateInput', text: 'Leaving on' }, '2026-11-20');
  let saved = false;
  const submitted = page.submit().finally(() => (saved = true));
  const first = await noticesAsked(page, () => saved);
  assert.equal(await first.dismiss(), 204);
  assert.deepEqual(await submitted, { ok: true });
  await closed(page, 'editTrip');
  assert.deepEqual(page.titles(), ['Trip to Oslo']);
  let records = await app.waitForAudit((r) => notices(r).length === 1, 'the reminder tried');
  assert.deepEqual(notices(records).map((n) => n.result), ['grant.denied'], 'nothing was sent');
  await page.waitForText(/^Notifications are not reaching you: /);
  assert.equal((await page.permissions()).find((p) => p.key === 'tripNotices')?.status, 'unanswered', 'closing decides nothing');

  // A later departure, then a near one again: the next reminder asks again, and is declined.
  const agent = await app.agent();
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2027-03-01' });
  const near = pending(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-21' });
  const second = await noticesAsked(page, near.settled);
  assert.equal(await second.answer('none'), 204);
  assert.equal(code(await near.result), 'ok');
  records = await app.waitForAudit((r) => notices(r).length === 2, 'the second reminder tried');
  assert.deepEqual(notices(records).map((n) => n.result), ['grant.denied', 'grant.denied']);
  assert.equal((await page.permissions()).find((p) => p.key === 'tripNotices')?.status, 'declined');

  // The decline stands: the third reminder is not asked about, and nothing is sent.
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2027-03-01' });
  await call(agent, 'planTrip', { destination: 'Oslo', departs: '2026-11-22' });
  records = await app.waitForAudit((r) => notices(r).length === 3, 'the third reminder tried');
  assert.deepEqual(notices(records).map((n) => n.result), ['grant.denied', 'grant.denied', 'grant.denied']);
  assert.equal(page.reviews().length, 0);
});

test('the bank cannot be reached: the savings card says so and the planner works', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true, sample: withoutAnswers(fixedSample(), 'bank.listTransactions') });
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 500 });
  await app.page.waitForText('Could not reach the bank; figures are from the last successful check.');
  assert.equal(await agent.read('savingsLeft'), 500);
  await call(agent, 'saveCash', { amount: 500 });
  await app.page.waitForText('The trip is paid for');
  assert.equal(operations(await app.audit(), 'bank.listTransactions')[0]?.outcome, 'error');
});

test('the person narrows the part’s bank permission further: the six-hourly read is put off, the card keeps its figures with no error, and the read is made once the rate allows', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true, approve: { 'savings.readSavingsDeposits': { rate: { count: 1, per: 'P1D' } } } });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Hotel', category: 'lodging', amount: 3000 });
  assert.deepEqual(grantFor(await app.audit(), 'readSavingsDeposits')['rate'], { count: 1, per: 'P1D' });
  const reads = (records: AuditRecord[]): string[] => operations(records, 'bank.listTransactions').map((r) => `${r.at} ${r.error?.code ?? r.outcome}`);

  app.advance('PT6H');
  await app.waitForAudit((r) => r.some((x) => x.kind === 'grant.deny' && x.error?.code === 'grant.rateLimited'), 'the read to be put off');
  assert.deepEqual(reads(await app.audit()), [`${START} ok`], 'no read was made');
  near(await agent.read('savingsLeft'), 3000 - BANK_SAVED, 'the last figures stay');
  assert.equal(app.page.shows('Could not reach the bank; figures are from the last successful check.'), false, 'a read put off is not an error');

  // A day after the first read the rate allows it, and the read that waited is made once.
  app.advance('PT18H');
  const records = await app.waitForAudit((r) => operations(r, 'bank.listTransactions').length === 2, 'the read the rate put off');
  assert.deepEqual(reads(records), [`${START} ok`, '2026-11-14T12:00:00Z ok']);
  assert.equal(app.page.shows('Could not reach the bank; figures are from the last successful check.'), false);
  near(await agent.read('savingsLeft'), 3000 - BANK_SAVED, 'the same figures, read again');
});

test('the planner’s limit of eight bank reads a day holds across restarts', async (t) => {
  let app = await start(t, { example: 'trip-planner', clock: START });
  for (let run = 1; run <= 8; run++) {
    await app.waitForAudit((r) => operations(r, 'bank.listTransactions').length === run, `the read of start ${run}`);
    app = await app.restart();
  }
  await app.waitForAudit((r) => r.some((x) => x.kind === 'grant.deny' && x.error?.code === 'grant.rateLimited'), 'the ninth read refused');
  const all = await app.auditAll();
  const reads = operations(all, 'bank.listTransactions');
  assert.deepEqual(reads.map((r) => r.outcome), Array(8).fill('ok'));
  assert.equal(new Set(reads.map((r) => r.data?.['grant'])).size, 1, 'one grant, kept between starts');
});

test('trip notices declined: the planner still works and agents still hear about it', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  const turning = app.page.setPermission('tripNotices', true);
  await (await app.page.review()).answer('none');
  assert.deepEqual(await turning, { ok: false });
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await call(agent, 'saveCash', { amount: 2000 });
  await agent.waitForEvent('tripFunded');
  assert.ok((await agent.events()).includes('savingsMilestone'));
  await app.page.waitForText('The trip is paid for');
  const records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification attempt');
  assert.ok(notices(records).every((n) => n.result === 'grant.denied'));
  // The page says so, once: the planner's line, not the part's.
  await app.page.waitForText(/^Notifications are not reaching you: /);
  assert.equal(app.page.findAll({ text: /^Notifications are not reaching you/ }).length, 1);
});

test('the part’s bank permission declined: the planner does not open, the page names it, and turning it on opens it', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, approve: { 'savings.readSavingsDeposits': false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  const status = await app.page.waitForStatus(['declined']);
  assert.deepEqual((status['declined'] as { requests: { key: string }[] }).requests.map((r) => r.key), ['savings.readSavingsDeposits']);
  assert.equal(await app.page.reopen(['savings.readSavingsDeposits']), 200);
  await app.page.waitForStatus(['ready']);
  await app.page.headless.ready();
  await bankApplied(app);
});

test('a planner that reaches past the part’s exports does not load', async (t) => {
  const dir = tempFolder(t);
  const examples = resolve(exampleDefinition('trip-planner'), '../..');
  mkdirSync(join(dir, 'trip-planner'));
  mkdirSync(join(dir, 'trip-savings'));
  cpSync(join(examples, 'catalogs'), join(dir, 'catalogs'), { recursive: true });
  cpSync(exampleDefinition('trip-savings'), join(dir, 'trip-savings', 'trip-savings.oad.json'));
  const planner = JSON.parse(readFileSync(exampleDefinition('trip-planner'), 'utf8')) as Record<string, any>;
  /** The node that embeds the part's view. */
  const embed = (n: any): any => (n === null || typeof n !== 'object' ? undefined : n.part === 'savings' && typeof n.view === 'string' ? n : Object.values(n).map(embed).find((x) => x !== undefined));
  const reaches: Record<string, [(d: Record<string, any>) => void, RegExp]> = {
    state: [(d) => (d['state'].peek = { type: 'any', derive: 'parts.savings.state.cashDeposits' }), /part savings does not export state cashDeposits/],
    action: [(d) => (d['actions'].saveCash.steps[0].run = 'savings.removeCashDeposit'), /part savings does not export action removeCashDeposit/],
    event: [(d) => (d['rules'].passOnMilestone.when.event = 'savings.goalChanged'), /part savings does not export event goalChanged/],
    view: [(d) => (embed(d['surfaces'].visual.views.home).view = 'editGoal'), /part savings does not export view editGoal/],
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

test('what persists across a restart, and nothing is asked twice', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  await allowNotices(app.page);
  const agent = await app.agent();
  await call(agent, 'planTrip', { destination: 'Lisbon', departs: '2027-03-01', travelers: 3 });
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await call(agent, 'setTaskDone', { id: 'packing', done: true });
  await call(agent, 'saveCash', { amount: 2000 });
  await agent.waitForEvent('tripFunded');
  await app.page.press({ control: 'button', text: 'Add a cost' });
  await app.page.waitForView('addCost');
  await type(app.page, { control: 'textInput', text: 'What is it?' }, 'Half typed');
  await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification');

  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'permissions given before are not asked again, notifications included');
  assert.equal((await again.page.permissions()).find((p) => p.key === 'tripNotices')?.status, 'held');
  const reread = await again.waitForAudit((r) => operations(r, 'bank.listTransactions').filter((x) => x.outcome === 'ok').length === 2, 'the bank read on this start');
  const since = reread.map((r) => r.kind === 'lifecycle' && r.data?.['event'] === 'load').lastIndexOf(true);
  const derivedAgain = reread.slice(since).filter((x) => x.kind === 'state' && ((x.data?.['changes'] as Record<string, string[]> | undefined)?.['savings'] ?? []).includes('state.deposits'));
  assert.deepEqual(derivedAgain, [], 'the deposits read before were restored, so the read changes nothing the part derives');
  const agent2 = await again.agent();
  assert.deepEqual([await agent2.read('destination'), await agent2.read('travelers'), await agent2.read('tripCost'), await agent2.read('savingsLeft'), await agent2.read('funded')], ['Lisbon', 3, 4000, 0, true]);
  assert.equal(((await agent2.read('tasks')) as { id: string; done: boolean }[]).find((x) => x.id === 'packing')?.done, true);
  const page = again.page;
  assert.deepEqual(page.views, ['home']);
  await page.waitForText('The trip is paid for');
  await page.press({ control: 'button', text: 'Add a cost' });
  await page.waitForView('addCost');
  assert.equal(page.get({ control: 'textInput', text: 'What is it?' }).props['value'], null, 'the draft is gone with its session');
  const records = await again.audit();
  assert.equal(notices(records).filter((n) => n.rule === 'announceFunded').length, 1, 'the goal is not announced again');
  assert.equal(ruleFirings(records, 'celebrateGoal').length, 1);
});

test('every outside effect is in the log, and the planner’s notice traces back through the part to the agent', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await bankApplied(app);
  await allowNotices(app.page);
  const agent = await app.agent();
  await call(agent, 'addCost', { label: 'Flights', category: 'flights', amount: 4000 });
  await call(agent, 'saveCash', { amount: 2000 });
  const records = await app.waitForAudit((r) => notices(r).some((n) => n.rule === 'announceFunded'), 'the planner’s notification');
  assert.deepEqual(
    operations(records).map((r) => `${((r.data?.['part'] as string[]) ?? []).join('.') || 'planner'} ${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${r.error?.code ?? r.outcome}`),
    ['savings bank.listTransactions ok', 'savings notify.send grant.denied', 'savings notify.send grant.denied', 'planner notify.send ok'],
  );
  const chain = causes(records, operations(records).at(-1)!);
  assert.equal(chain[0], 'operation:send');
  assert.ok(chain.includes('rule:announceFunded') && chain.includes('rule:celebrateGoal'), chain.join(' < '));
  assert.equal(chain.at(-1), 'action:saveCash', chain.join(' < '));
});

test('the embedded savings card keeps the id the planner gave it', async (t) => {
  const app = await start(t, { example: 'trip-planner', clock: START, agent: true });
  await call(await app.agent(), 'addCost', { label: 'Hotel', category: 'lodging', amount: 3000 });
  await app.page.waitForText('Saved toward the trip');
  assert.ok(app.page.find('savingsSummary') !== undefined);
});

// The example's own sample: its demonstration bank answers each read of the savings part by what it asks.

/** Waits until what is left to save reads `amount`, checking every 20 ms. */
async function savingsLeftReaches(agent: Agent, amount: number, what: string): Promise<void> {
  for (let i = 0; i < 250; i++) {
    const left = await agent.read('savingsLeft');
    if (typeof left === 'number' && Math.abs(left - amount) < 0.005) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  near(await agent.read('savingsLeft'), amount, what);
}

test("the example's own sample: the savings part starts today, so the bank's earlier deposits do not count, and the two it books three and thirty seconds later do", async (t) => {
  const app = await startApp(t, { example: EXAMPLE, clock: START, agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  await call(agent, 'planTrip', { destination: 'Lisbon', departs: '2027-03-01' });
  assert.equal(code(await agent.call('addCost', { label: 'Hotel', category: 'lodging', amount: 3000 })), 'ok');
  assert.equal(await agent.read('savingsLeft'), 3000, 'nothing saved since the part started');
  const reads = operations(await app.audit(), 'bank.listTransactions');
  assert.deepEqual(reads.map((r) => (r.data?.['input'] as { since: string }).since), ['2026-11-13']);
  app.advance('PT3S');
  await savingsLeftReaches(agent, 2825, 'the first deposit to count');
  app.advance('PT27S');
  await savingsLeftReaches(agent, 2785, 'the second to count');
  await app.page.waitFor((p) => p.find({ control: 'progress', text: 'Saved toward the trip' })?.props['value'] === 215, 'the savings card to show both');
});

test("the example's own sample a year and a few days later: the savings part counts only what the bank books from then on", async (t) => {
  const app = await startApp(t, { example: EXAMPLE, clock: '2027-11-17T12:00:00Z', agent: true });
  await bankApplied(app);
  const agent = await app.agent();
  assert.equal(code(await agent.call('addCost', { label: 'Flights', category: 'flights', amount: 800 })), 'ok');
  assert.equal(await agent.read('savingsLeft'), 800);
  app.advance('PT30S');
  await savingsLeftReaches(agent, 585, 'the deposits booked within the saving period to count');
});
