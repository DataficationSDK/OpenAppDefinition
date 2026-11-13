/**
 * Trip Savings, driven end to end through the reference host: the page as a
 * person uses it, the agent over MCP, a manual clock for refreshes and the
 * weekly reminder, and the data folder across restarts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exampleSample, operations, start, withoutAnswers } from './drive.ts';
import type { AuditRecord, Driven, Page } from './drive.ts';

const START = '2026-11-13T12:00:00Z';
/** Everything the sample bank reports as booked (the pending deposit is left out). */
const BANK_SAVED = 2039.52;

function stat(page: Page, label: string): unknown {
  return page.get({ control: 'stat', text: label }).props['value'];
}

function loaded(app: Driven): Promise<void> {
  return app.page.waitFor((p) => p.find({ control: 'stat', text: 'Saved so far' })?.props['value'] !== 0 && !p.shows('Checking your bank'), 'the bank deposits to load');
}

/**
 * The notifications the app sent (or tried to), oldest first, named by the
 * rule that sent them. Their input is recorded as redacted, since each rule
 * is triggered by figures computed from the sensitive deposits.
 */
function notices(records: AuditRecord[]): string[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  return operations(records, 'notify.send').map((r) => String(byId.get(r.cause ?? '')?.data?.['rule'] ?? '(unknown)'));
}

function count(list: string[], item: string): number {
  return list.filter((x) => x === item).length;
}

async function addCash(page: Page, amount: number, note?: string): Promise<void> {
  await page.press({ control: 'button', text: 'Add cash' });
  await page.waitForView('addCash');
  await page.input({ control: 'numberInput' }, amount);
  if (note !== undefined) await page.input({ control: 'textInput' }, note);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === amount, 'the amount to be typed');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('home');
}

test('opens with every permission given: the bank is read on open and the figures follow from it', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  assert.deepEqual(
    app.reviewed.map((r) => [r.key, r.required]),
    [
      ['readSavingsDeposits', true],
      ['progressNotices', false],
    ],
  );
  const bank = app.reviewed[0]!.raw;
  assert.equal(bank['where'], "input.accountKind == 'savings' && input.direction == 'in'");
  assert.deepEqual(bank['rate'], { count: 24, per: 'P1D' });
  assert.equal(bank['duration'], 'P1Y');

  await loaded(app);
  const page = app.page;
  assert.equal(page.view, 'home');
  assert.equal(stat(page, 'Saved so far'), BANK_SAVED, 'the pending deposit is not counted');
  assert.equal(stat(page, 'Still to save'), 2960.48);
  assert.equal(stat(page, 'Days to go'), 220, 'the target date is the coming 21 June');
  assert.equal(stat(page, 'Put aside each week'), 94.2);
  assert.deepEqual((page.get({ control: 'stat', text: 'Put aside each week' }).props['trend'] as { label: string }).label, 'On track');
  for (const alert of ['Could not reach your bank', 'You reached your goal', 'A little behind']) assert.equal(page.shows(alert), false, alert);
  const table = page.get({ control: 'table' });
  const rows = (table.display as { rows: { cells: { field: string; value: unknown }[] }[] }).rows;
  assert.equal(rows.length, 10, 'one page of ten');
  assert.deepEqual(
    rows[0]!.cells.slice(0, 4).map((c) => c.value),
    ['2026-11-10', 'Payday transfer', 'Bank', 250],
    'newest first',
  );
  assert.equal(page.findAll({ control: 'button', text: 'Remove' }).length, 0, 'bank rows cannot be removed');

  const records = await app.audit();
  const reads = operations(records, 'bank.listTransactions');
  assert.equal(reads.length, 1);
  assert.equal(reads[0]!.outcome, 'ok');
  assert.equal(reads[0]!.principal?.kind, 'app');
  assert.equal(reads[0]!.data?.['source'], 'deposits');
  assert.deepEqual(reads[0]!.data?.['input'], { accountKind: 'savings', direction: 'in', since: '2026-11-13', limit: 200 });
  // The loading status was set before the read: a state change of sources.deposits comes first.
  const loading = records.findIndex((r) => r.kind === 'state' && JSON.stringify(r.data).includes('sources.deposits'));
  assert.ok(loading >= 0 && loading < records.indexOf(reads[0]!), 'the source went to loading before it was read');
});

test('the bank is read again every six hours, and figures stay as they were', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  // The page's audit view holds the newest 500 records, and each minute adds one, so look for each read by its time.
  const readAt = (at: string) => (r: AuditRecord[]) => operations(r, 'bank.listTransactions').some((x) => x.at === at && x.outcome === 'ok');
  app.advance('PT6H');
  await app.waitForAudit(readAt('2026-11-13T18:00:00Z'), 'a read six hours later');
  app.advance('PT6H');
  await app.waitForAudit(readAt('2026-11-14T00:00:00Z'), 'a read twelve hours later');
  assert.equal(stat(app.page, 'Saved so far'), BANK_SAVED);
  assert.equal(app.page.shows('Could not reach your bank'), false);
});

test('changing the goal through the form: prefilled, checked, cancelled, saved, and the goal is celebrated', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  const page = app.page;

  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  assert.equal(page.get({ control: 'numberInput' }).props['value'], 5000, 'prefilled with the goal');
  assert.equal(page.get({ control: 'dateInput' }).props['value'], '2027-06-21', 'prefilled with the date');
  assert.equal(page.get({ control: 'dateInput' }).props['min'], '2026-11-13');

  // An amount below the input's minimum: the form does not submit.
  await page.input({ control: 'numberInput' }, 0);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).problems.some((x) => x.code === 'min'), 'the amount to be flagged');
  const refused = await page.submit();
  assert.equal(refused.ok, false);
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  assert.equal(page.view, 'editGoal');

  assert.deepEqual(await page.cancel(), { ok: true });
  await page.waitForView('home');
  assert.equal(stat(page, 'Still to save'), 2960.48, 'nothing changed');

  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  await page.input({ control: 'numberInput' }, 2000);
  await page.input({ control: 'dateInput' }, '2027-03-01');
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === 2000 && p.get({ control: 'dateInput' }).props['value'] === '2027-03-01', 'the new goal to be typed');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('home');
  await page.waitForText('You reached your goal');
  assert.equal(stat(page, 'Still to save'), 0);
  assert.equal(stat(page, 'Days to go'), 108);
  assert.equal(await agent.read('goal'), 2000);
  assert.equal(await agent.read('targetDate'), '2027-03-01');

  const records = await app.waitForAudit((r) => notices(r).includes('celebrateGoal'), 'the goal notification');
  assert.deepEqual(notices(records), ['celebrateGoal'], 'the halfway mark is not announced when the goal itself is reached');
  const sent = operations(records, 'notify.send')[0]!;
  assert.equal(sent.outcome, 'ok');
  assert.equal(sent.principal?.kind, 'app', 'rules act as the app');
  assert.equal(sent.data?.['input'], '[redacted]', 'figures computed from the sensitive deposits triggered it');
  await agent.waitForEvent('goalReached');
  assert.ok((await agent.events()).includes('goalChanged'));
});

test('the goal guard refuses a date that is not in the future, and the form says why', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  const page = app.page;
  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  await page.input({ control: 'dateInput' }, '2026-11-13');
  await page.waitFor((p) => p.get({ control: 'dateInput' }).props['value'] === '2026-11-13', 'the date to be chosen');
  assert.deepEqual(page.get({ control: 'dateInput' }).problems, [], 'today is within the input’s own limit');
  assert.deepEqual(await page.submit(), { ok: true }, 'the handler ran and caught the refusal');
  await page.waitForText('That goal could not be saved');
  assert.equal(page.view, 'editGoal', 'the form stays open');
  assert.match(String(page.get({ control: 'alert', text: 'That goal could not be saved' }).props['message']), /not allowed/);
  const refused = (await app.audit()).filter((r) => r.kind === 'action' && r.data?.['action'] === 'setGoal' && r.outcome === 'error');
  assert.equal(refused[0]?.error?.code, 'action.forbidden');
});

test('a refusal on one form is not shown on the other form', { todo: 'definition: both forms share state.formError, and cancelling a form does not clear it' }, async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  const page = app.page;
  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  await page.input({ control: 'dateInput' }, '2026-11-13');
  await page.waitFor((p) => p.get({ control: 'dateInput' }).props['value'] === '2026-11-13');
  await page.submit();
  await page.waitForText('That goal could not be saved');
  await page.cancel();
  await page.waitForView('home');
  await page.press({ control: 'button', text: 'Add cash' });
  await page.waitForView('addCash');
  assert.equal(page.shows('That deposit could not be added'), false, 'a fresh cash form shows no error');
});

test('cash through the page: added, shown, removed, and the halfway mark is celebrated once', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  const page = app.page;

  // Inputs the form refuses.
  await page.press({ control: 'button', text: 'Add cash' });
  await page.waitForView('addCash');
  await page.input({ control: 'numberInput' }, 0);
  await page.input({ control: 'textInput' }, 'x'.repeat(81));
  await page.waitFor((p) => p.get({ control: 'numberInput' }).problems.length > 0 && p.get({ control: 'textInput' }).problems.length > 0, 'both inputs to be flagged');
  assert.deepEqual(page.get({ control: 'textInput' }).problems.map((x) => x.code), ['maxLength']);
  const refused = await page.submit();
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  await page.cancel();
  await page.waitForView('home');

  await addCash(page, 500, 'Birthday money');
  await page.waitFor((p) => p.shows(/Birthday money \| Cash \| 500/), 'the cash row');
  assert.equal(stat(page, 'Saved so far'), BANK_SAVED + 500);
  await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notification');
  await agent.waitForEvent('milestoneReached');
  assert.deepEqual(await agent.read('cashDeposits').then((c) => (c as { note: string; date: string }[]).map((x) => [x.note, x.date])), [['Birthday money', '2026-11-13']]);

  // The slot button removes the cash row; bank rows have none.
  assert.equal(page.findAll({ control: 'button', text: 'Remove' }).length, 1);
  assert.deepEqual(await page.press({ control: 'button', text: 'Remove' }), { ok: true });
  await page.waitFor((p) => !p.shows(/Birthday money/), 'the row to go');
  assert.equal(stat(page, 'Saved so far'), BANK_SAVED);

  // Over the halfway mark again: the milestone was announced already.
  await addCash(page, 500);
  await page.waitFor((p) => p.shows(/^\d{4}-\d\d-\d\d \| Cash \| Cash \| 500/), 'the second cash row, noted as Cash');
  const records = await app.waitForAudit((r) => r.filter((x) => x.kind === 'action' && x.data?.['action'] === 'addCashDeposit' && x.data?.['phase'] === 'result').length === 2, 'the second deposit');
  assert.equal(count(notices(records), 'celebrateHalfway'), 1);
});

test('falling behind an even pace: warned once, then not again within a week', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  app.advance('P1D');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 219, 'the next day');

  assert.equal((await agent.call('setGoal', { amount: 100000, by: '2026-11-24' })).ok, true);
  await app.page.waitForText('A little behind');
  assert.equal((app.page.get({ control: 'stat', text: 'Put aside each week' }).props['trend'] as { label: string }).label, 'Behind an even pace');
  assert.equal(await agent.read('onTrack'), false);
  let records = await app.waitForAudit((r) => notices(r).includes('warnWhenBehind'), 'the reminder');
  assert.equal(operations(records, 'notify.send').at(-1)?.outcome, 'ok');
  await agent.waitForEvent('fellBehind');

  // Back on track, then behind again the same week: no second reminder.
  assert.equal((await agent.call('setGoal', { amount: 2100 })).ok, true);
  await app.page.waitFor((p) => !p.shows('A little behind'), 'back on track');
  assert.equal((await agent.call('setGoal', { amount: 100000 })).ok, true);
  await app.page.waitForText('A little behind');
  records = await app.audit();
  assert.equal(count(notices(records), 'warnWhenBehind'), 1);
  const fellBehind = async (): Promise<number> => (await agent.events()).filter((e) => e === 'fellBehind').length;
  assert.equal(await fellBehind(), 1);

  // Every six-hourly read brings fresh bank data; only the one a week after the first reminder brings another.
  app.advance('P6DT18H');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 3, 'a week later', 15_000);
  await agent.waitFor(async () => (await fellBehind()) >= 2, 'the second weekly reminder');
  assert.equal(await fellBehind(), 2, 'one reminder a week, not one per read');
  assert.equal(app.page.headless.status?.['state'], 'ready');
});

test('the start date is set once, when the app is installed, and kept across restarts', { todo: 'runtime: an initial value is evaluated again at every load and never stored, so startDate moves to the day of each start' }, async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  assert.equal((await (await app.agent()).call('setGoal', { amount: 100000, by: '2026-11-24' })).ok, true);
  // Ten days into eleven, with a fiftieth of the goal saved: behind an even pace.
  const later = await app.restart({ clock: '2026-11-23T12:00:00Z' });
  await loaded(later);
  assert.equal(await (await later.agent()).read('onTrack'), false);
  await later.page.waitForText('A little behind');
});

test('the bank cannot be reached: the page says so, the rest works, and a later start recovers', async (t) => {
  const failing = withoutAnswers(exampleSample('trip-savings'), 'bank.listTransactions');
  const app = await start(t, { example: 'trip-savings', clock: START, sample: failing });
  const page = app.page;
  await page.waitForText('Could not reach your bank');
  assert.match(String(page.get({ control: 'alert', text: 'Could not reach your bank' }).props['message']), /no sample output for bank\.listTransactions/);
  assert.equal(page.shows('Checking your bank'), false, 'no longer loading');
  assert.equal(page.get({ control: 'progress', text: 'Saved toward your trip' }).props['value'], 0);
  assert.equal(page.shows('A little behind'), false, 'no reminder without fresh bank data');
  const read = operations(await app.audit(), 'bank.listTransactions');
  assert.equal(read[0]?.outcome, 'error');

  await addCash(page, 50);
  await page.waitFor((p) => stat(p, 'Saved so far') === 50, 'the cash to count');

  // The bank answers again on the next start.
  const again = await app.restart({ sample: exampleSample('trip-savings') });
  await loaded(again);
  assert.equal(again.page.shows('Could not reach your bank'), false);
  assert.equal(stat(again.page, 'Saved so far'), BANK_SAVED + 50);
});

test('after a restart, a failed bank read still shows the figures of the last successful check', { todo: 'runtime: sourced values are not stored, so after a restart the alert promises figures the page no longer has' }, async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  const failing = await app.restart({ sample: withoutAnswers(exampleSample('trip-savings'), 'bank.listTransactions') });
  await failing.page.waitForText('Could not reach your bank');
  assert.equal(stat(failing.page, 'Saved so far'), BANK_SAVED);
});

test('a narrowed permission: a lower rate turns the six-hourly read into an error and the last figures stay', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, approve: { readSavingsDeposits: { rate: { count: 1, per: 'P1D' } } } });
  await loaded(app);
  const grant = (await app.audit()).find((r) => r.kind === 'grant.issue' && (r.data?.['grant'] as { request?: string }).request === 'readSavingsDeposits');
  assert.deepEqual((grant?.data?.['grant'] as { rate?: unknown }).rate, { count: 1, per: 'P1D' });
  app.advance('PT6H');
  await app.page.waitForText('Could not reach your bank');
  assert.equal(stat(app.page, 'Saved so far'), BANK_SAVED, 'the previous value is kept');
  const reads = operations(await app.audit(), 'bank.listTransactions');
  assert.deepEqual(
    reads.map((r) => r.error?.code ?? r.outcome),
    ['ok', 'grant.rateLimited'],
  );
});

test('a narrowed permission: a shorter duration ends on time and is asked for again', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, approve: { readSavingsDeposits: { duration: 'P7D' } } });
  await loaded(app);
  const grant = (await app.audit()).find((r) => r.kind === 'grant.issue' && (r.data?.['grant'] as { request?: string }).request === 'readSavingsDeposits');
  assert.equal((grant?.data?.['grant'] as { expiresAt?: string }).expiresAt, '2026-11-20T12:00:00Z');
  const later = await app.restart({ clock: '2026-11-21T12:00:00Z' });
  assert.deepEqual(
    later.reviewed.map((r) => r.key),
    ['readSavingsDeposits'],
    'only the expired permission is asked for again',
  );
  await loaded(later);
});

test('notifications declined: the app still works, milestones still count and the page says notices are not reaching you', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true, approve: { progressNotices: false } });
  await loaded(app);
  const agent = await app.agent();
  const added = await agent.call('addCashDeposit', { amount: 500 });
  assert.equal(added.ok, true);
  await app.page.waitForText(/^Notifications are not reaching you: /);
  await agent.waitForEvent('milestoneReached');
  const sent = operations(await app.audit(), 'notify.send');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.error?.code, 'grant.denied');
});

test('the bank permission declined: the app does not open and the page says why', async (t) => {
  const app = await start(t, { example: 'trip-savings', approve: { readSavingsDeposits: false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  assert.equal(!app.ready.ok && app.ready.error.code, 'host.load');
  await app.page.headless.waitFor(() => app.page.headless.status?.['state'] === 'failed');
  assert.match(String(app.page.headless.status?.['message']), /readSavingsDeposits was declined/);
});

test('the agent sees exactly what the agent surface lists, and nothing sensitive', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  assert.deepEqual(await agent.tools(), ['addCashDeposit', 'removeCashDeposit', 'setGoal', 'startOver']);
  const listed = ['goal', 'targetDate', 'saved', 'remaining', 'progress', 'perWeek', 'daysLeft', 'onTrack', 'cashDeposits'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  assert.deepEqual(
    Object.fromEntries(await Promise.all(listed.map(async (n) => [n, await agent.read(n)] as const))),
    { goal: 5000, targetDate: '2027-06-21', saved: BANK_SAVED, remaining: 2960.48, progress: 0.407904, perWeek: 94.2, daysLeft: 220, onTrack: true, cashDeposits: [] },
  );
  // The deposits themselves are sensitive and not listed; a guessed address reads as unknown.
  const guessed = (await agent.uri('goal')).replace(/goal$/, 'deposits');
  await assert.rejects(agent.read(guessed));
  await assert.rejects(agent.read((await agent.uri('goal')).replace(/goal$/, 'recentDeposits')));
  const unknown = await agent.call('bogus');
  assert.equal(!unknown.ok && unknown.error.code, 'action.forbidden');
  const manifest = (await agent.read('manifest')) as { tools: { name: string }[]; events: { name: string }[] };
  assert.deepEqual(manifest.events.map((e) => e.name).sort(), ['fellBehind', 'goalChanged', 'goalReached', 'milestoneReached']);

  // Events the surface does not list never reach the agent.
  assert.equal((await agent.call('addCashDeposit', { amount: 10 })).ok, true);
  assert.equal((await agent.call('setGoal', { amount: 5000 })).ok, true);
  await agent.waitForEvent('goalChanged');
  assert.deepEqual(await agent.events(), ['goalChanged'], 'cashDepositAdded is not listed for agents');
});

test("the agent's tools: results, guards both ways and input that fails validation", async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  const code = (r: { ok: boolean; error?: { code: string } }): string => (r.ok ? 'ok' : r.error!.code);

  const first = await agent.call('addCashDeposit', { amount: 25 });
  assert.equal(first.ok, true);
  const id = first.ok ? (first.value as string) : '';
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal((await agent.call('addCashDeposit', { amount: 30, note: 'Jar', on: '2026-11-01' })).ok, true);
  assert.deepEqual(
    ((await agent.read('cashDeposits')) as { amount: number; note: string; date: string }[]).map((c) => [c.amount, c.note, c.date]),
    [
      [25, 'Cash', '2026-11-13'],
      [30, 'Jar', '2026-11-01'],
    ],
  );
  await app.page.waitFor((p) => stat(p, 'Saved so far') === BANK_SAVED + 55, 'the page to show the cash');

  assert.equal(code(await agent.call('addCashDeposit', { amount: 0 })), 'action.forbidden');
  assert.equal(code(await agent.call('addCashDeposit', { amount: -5 })), 'action.forbidden');
  assert.equal(code(await agent.call('addCashDeposit', { amount: 'ten' })), 'action.invalidInput');
  assert.equal(code(await agent.call('addCashDeposit', {})), 'action.invalidInput');
  assert.equal(code(await agent.call('addCashDeposit', { amount: 5, extra: true })), 'action.invalidInput');
  assert.equal(code(await agent.call('addCashDeposit', { amount: 5, on: 'yesterday' })), 'action.invalidInput');

  assert.equal(code(await agent.call('removeCashDeposit', { id })), 'ok');
  assert.equal(code(await agent.call('removeCashDeposit', { id })), 'action.forbidden', 'already removed');
  assert.equal(code(await agent.call('removeCashDeposit', { id: 'nope' })), 'action.forbidden');
  assert.equal(code(await agent.call('removeCashDeposit', {})), 'action.invalidInput');

  const set = await agent.call('setGoal', { amount: 6000 });
  assert.deepEqual(set.ok && set.value, 6000);
  assert.equal(await agent.read('targetDate'), '2027-06-21', 'the date stays when none is given');
  assert.equal(code(await agent.call('setGoal', { amount: 6000, by: '2027-01-01' })), 'ok');
  assert.equal(await agent.read('targetDate'), '2027-01-01');
  assert.equal(code(await agent.call('setGoal', { amount: 6000, by: '2026-11-13' })), 'action.forbidden', 'today is not in the future');
  assert.equal(code(await agent.call('setGoal', { amount: 0 })), 'action.forbidden');
  assert.equal(code(await agent.call('setGoal', { amount: 7000, by: 'soon' })), 'action.invalidInput');
  assert.equal(await agent.read('goal'), 6000);
  await app.page.waitFor((p) => stat(p, 'Still to save') === 6000 - BANK_SAVED - 30, 'the page to show the new goal');
});

test('starting over needs the person: declined changes nothing, accepted resets and reads the bank from the new start', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  assert.equal((await agent.call('addCashDeposit', { amount: 500 })).ok, true);
  app.advance('P1D');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 219, 'the next day');

  const declined = agent.call('startOver');
  const ask = await app.page.nextConfirmation();
  assert.equal(ask.action, 'startOver');
  assert.equal(ask.principal.kind, 'agent', 'the person is told the agent asks');
  assert.equal(ask.principal.onBehalfOf?.id, 'local-user');
  assert.equal(await ask.answer(false), 204);
  const no = await declined;
  assert.equal(!no.ok && no.error.code, 'action.forbidden');
  assert.equal(((await agent.read('cashDeposits')) as unknown[]).length, 1, 'nothing changed');

  const accepted = agent.call('startOver');
  const ask2 = await app.page.nextConfirmation();
  assert.equal(await ask2.answer(true), 204);
  assert.equal((await accepted).ok, true);
  assert.deepEqual(await agent.read('cashDeposits'), []);
  const records = await app.waitForAudit((r) => operations(r, 'bank.listTransactions').some((x) => (x.data?.['input'] as { since: string }).since === '2026-11-14'), 'a read from the new start date');
  const confirmed = records.filter((r) => r.kind === 'action' && r.data?.['action'] === 'startOver' && r.data?.['phase'] === 'result');
  assert.deepEqual(
    confirmed.map((r) => r.error?.code ?? r.outcome),
    ['action.forbidden', 'ok'],
  );
});

test('what persists across a restart, and what does not', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  await addCash(app.page, 500, 'Jar');
  await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notification');
  const agent = await app.agent();
  assert.equal((await agent.call('setGoal', { amount: 5500, by: '2027-05-01' })).ok, true);
  // A refusal on the goal form, kept only for the session.
  await app.page.press({ control: 'button', text: 'Change goal' });
  await app.page.waitForView('editGoal');
  await app.page.input({ control: 'dateInput' }, '2026-11-13');
  await app.page.waitFor((p) => p.get({ control: 'dateInput' }).props['value'] === '2026-11-13');
  await app.page.submit();
  await app.page.waitForText('That goal could not be saved');

  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'permissions given before are not asked again');
  await loaded(again);
  const page = again.page;
  assert.equal(page.view, 'home', 'a new session starts on the start view');
  assert.ok(page.shows(/Jar \| Cash \| 500/));
  assert.equal(stat(page, 'Still to save'), 5500 - BANK_SAVED - 500);
  const agent2 = await again.agent();
  assert.equal(await agent2.read('targetDate'), '2027-05-01');
  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  assert.equal(page.shows('That goal could not be saved'), false, 'the session-scoped error is gone');
  // The milestone is remembered: reading the bank again does not announce it a second time.
  const records = await again.waitForAudit((r) => operations(r, 'bank.listTransactions').length === 2, 'the read on the second start');
  assert.equal(count(notices(records), 'celebrateHalfway'), 1);
});

test('every outside effect is in the audit log, and each can be traced to what caused it', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  assert.equal((await agent.call('addCashDeposit', { amount: 500 })).ok, true);
  const records = await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notification');
  const effects = operations(records);
  assert.deepEqual(
    effects.map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${r.outcome}`),
    ['bank.listTransactions ok', 'notify.send ok'],
  );
  for (const e of effects) assert.equal(typeof e.data?.['grant'], 'string', 'each names the grant used');
  // From the notification back to the agent's call.
  const byId = new Map(records.map((r) => [r.id, r]));
  const chain: string[] = [];
  for (let r: AuditRecord | undefined = effects[1]; r !== undefined; r = r.cause === undefined ? undefined : byId.get(r.cause)) {
    chain.push(`${r.kind}:${String(r.data?.['rule'] ?? r.data?.['action'] ?? r.data?.['operation'] ?? '')}`);
  }
  assert.equal(chain[0], 'operation:send');
  assert.ok(chain.includes('rule:celebrateHalfway'), chain.join(' < '));
  assert.equal(chain.at(-1), 'action:addCashDeposit', chain.join(' < '));
  assert.equal(byId.get(records.find((r) => r.kind === 'action' && r.data?.['action'] === 'addCashDeposit')!.id)?.principal?.kind, 'agent');
});

test('a week of the app being open does not push the record of its outside effects out of the audit log', { todo: 'host: every minute of open time adds an env audit record, so after about a week the log has evicted what the app did' }, async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  app.advance('P7D');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 213, 'a week later', 20_000);
  const records = await app.auditAll();
  const reads = operations(records, 'bank.listTransactions');
  assert.ok(reads.some((r) => (r.data?.['input'] as { since?: string }).since === '2026-11-13' && r.at === START), 'the first read is still recorded');
});
