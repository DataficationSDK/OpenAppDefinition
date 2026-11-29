/**
 * Trip savings, driven end to end through the reference host: the page as a
 * person uses it, the agent over MCP acting for them, a manual clock for
 * refreshes and the weekly reminder, and the data folder across restarts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { causes, exampleSample, operations, start as startApp, withoutAnswers } from './drive.ts';
import type { AuditRecord, Driven, Page, Review, StartOptions, TestLike } from './drive.ts';

const EXAMPLE = 'trip-savings';
const START = '2026-11-13T12:00:00Z';
/** Everything the sample bank reports as booked (the pending deposit is left out). */
const BANK_SAVED = 2039.52;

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

function stat(page: Page, label: string): unknown {
  return page.get({ control: 'stat', text: label }).props['value'];
}

function near(actual: unknown, expected: number, what: string): void {
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 0.005, `${what}: ${String(actual)} is not ${expected}`);
}

function loaded(app: Driven, page = app.page): Promise<void> {
  return page.waitFor((p) => p.shows('Bank deposits checked now.') && !p.shows('Checking your bank'), 'the bank deposits to load');
}

/** The notifications the app sent (or tried to), oldest first, named by the rule that sent them. */
function notices(records: AuditRecord[]): string[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  return operations(records, 'notify.send').map((r) => String(byId.get(r.cause ?? '')?.data?.['rule'] ?? '(unknown)'));
}

function count(list: string[], item: string): number {
  return list.filter((x) => x === item).length;
}

async function addCash(page: Page, amount: number, note?: string): Promise<void> {
  assert.deepEqual(await page.press({ control: 'button', text: 'Add cash' }), { ok: true });
  await page.waitForView('addCash');
  await page.input({ control: 'numberInput', text: 'Amount' }, amount);
  if (note !== undefined) await page.input({ control: 'textInput', text: 'Note' }, note);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === amount, 'the amount to be typed');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => !p.views.includes('addCash'), 'the form to close');
}

/** Opens the goal form and submits a date that is not in the future, which the guard refuses. */
async function refuseGoal(page: Page): Promise<void> {
  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  await page.input({ control: 'dateInput', text: 'By when?' }, '2026-11-13');
  await page.waitFor((p) => p.get({ control: 'dateInput' }).props['value'] === '2026-11-13', 'the date to be chosen');
  assert.deepEqual(await page.submit(), { ok: true }, 'the handler ran and caught the refusal');
  await page.waitForText('That goal could not be saved');
}

test('opens with one permission asked: the bank is read on open, the figures lead and the deposits are listed', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  assert.deepEqual(app.reviewed.map((r) => [r.key, r.required]), [['readSavingsDeposits', true]], 'notifications are not asked as the app opens');
  const bank = app.reviewed[0]!.raw;
  assert.equal(bank['where'], "input.accountKind == 'savings' && input.direction == 'in'");
  assert.deepEqual(bank['rate'], { count: 24, per: 'P1D' });
  assert.equal(bank['duration'], 'P1Y');
  assert.match(String(bank['reason']), /deposits into your savings accounts/);

  await loaded(app);
  const page = app.page;
  assert.deepEqual(page.titles(), ['Your savings']);
  assert.equal(page.sections().length, 0, 'one screen, no sections');
  assert.equal(stat(page, 'Saved so far'), BANK_SAVED, 'the pending deposit is not counted');
  near(stat(page, 'Still to save'), 2960.48, 'still to save');
  assert.equal(stat(page, 'Days to go'), 220, 'the target date is the coming 21 June');
  assert.equal(stat(page, 'Put aside each week'), 94.2);
  assert.ok(page.shows('$2,960.48 to go by June 21, 2027. Putting aside $94.20 a week gets you there.'));
  for (const alert of ['Could not reach your bank', 'You reached your goal', 'A little behind']) assert.equal(page.shows(alert), false, alert);
  const rows = page.get({ control: 'table', text: 'Deposits' }).display as { rows: unknown[] };
  assert.equal(rows.rows.length, 10, 'one page of ten');
  assert.ok(page.shows('2026-11-10 | 250 | Payday transfer | Bank'), 'newest first: date, amount, description, from');
  assert.ok(page.shows('Bank, pending'), 'the deposit the bank is still processing is marked');

  const records = await app.audit();
  const reads = operations(records, 'bank.listTransactions');
  assert.equal(reads.length, 1);
  assert.equal(reads[0]!.outcome, 'ok');
  assert.equal(reads[0]!.principal?.kind, 'app');
  assert.equal(reads[0]!.data?.['source'], 'deposits');
  assert.deepEqual(reads[0]!.data?.['input'], { accountKind: 'savings', direction: 'in', since: '2026-11-13', limit: 200 });
  const loading = records.findIndex((r) => r.kind === 'state' && JSON.stringify(r.data).includes('sources.deposits'));
  assert.ok(loading >= 0 && loading < records.indexOf(reads[0]!), 'the source went to loading before it was read');
  // App info: the owner allowed the bank; notifications are still unanswered.
  const perms = await page.permissions();
  assert.deepEqual(perms.map((p) => [p.key, p.status, p.allowedBy?.you ?? null]), [['readSavingsDeposits', 'held', true], ['progressNotices', 'unanswered', null]]);
});

test('a deposit opens beside the list: a bank deposit cannot be removed, a cash one can', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  const page = app.page;
  assert.deepEqual(await page.select('2026-11-10 | 250 | Payday transfer | Bank'), { ok: true });
  await page.waitForView('deposit');
  assert.deepEqual(page.views, ['home', 'deposit'], 'beside the list, not in place of it');
  assert.deepEqual(page.titles(), ['Your savings', 'Payday transfer']);
  for (const text of ['Pending at the bank', '$250.00', 'November 10, 2026', 'Your savings account', 'Once the bank has processed it', 'Bank deposits come from your bank, so they cannot be removed here.']) assert.ok(page.shows(text), text);
  assert.equal(page.find({ control: 'button', text: 'Remove' }), undefined);

  await addCash(page, 40, 'Jar');
  await page.waitForText(/^2026-11-13 \| 40 \| Jar \| Cash$/);
  await page.select(/\| Jar \|/);
  await page.waitFor((p) => p.titles().includes('Jar'), 'the cash deposit beside the list');
  assert.ok(page.shows('Cash you added'));
  assert.deepEqual(await page.press({ control: 'button', text: 'Remove' }), { ok: true });
  await page.waitFor((p) => !p.shows(/\| Jar \|/) && !p.views.includes('deposit'), 'the row to go and the deposit to close');
  assert.equal(stat(page, 'Saved so far'), BANK_SAVED);
});

test('the bank is read again every six hours and when the bank posts a deposit', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  const readAt = (at: string) => (r: AuditRecord[]) => operations(r, 'bank.listTransactions').some((x) => x.at === at && x.outcome === 'ok');
  app.advance('PT6H');
  await app.waitForAudit(readAt('2026-11-13T18:00:00Z'), 'a read six hours later');
  app.advance('PT6H');
  await app.waitForAudit(readAt('2026-11-14T00:00:00Z'), 'a read twelve hours later');
  assert.equal(stat(app.page, 'Saved so far'), BANK_SAVED);
  assert.equal(app.page.shows('Could not reach your bank'), false);
  const before = operations(await app.audit(), 'bank.listTransactions').length;
  const transaction = { id: 'txn-9000', accountId: 'acct-sav-01', accountKind: 'savings', date: '2026-11-14', amount: 10, currency: 'USD', description: 'Round-up savings', category: 'transfer', pending: false };
  assert.equal(app.deliver('bank', 'transactionPosted', { transaction, accountKind: 'savings', direction: 'in' }), 1);
  await app.waitForAudit((r) => operations(r, 'bank.listTransactions').length === before + 1, 'a read after the posted deposit');
});

test('changing the goal through the form: prefilled, checked, cancelled, saved, and the goal is celebrated', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  const page = app.page;

  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  assert.ok(page.titles().includes('Change your goal'));
  assert.equal(page.get({ control: 'numberInput', text: 'How much do you want to save?' }).props['value'], 5000, 'prefilled with the goal');
  assert.equal(page.get({ control: 'dateInput', text: 'By when?' }).props['value'], '2027-06-21', 'prefilled with the date');
  assert.equal(page.get({ control: 'dateInput' }).props['min'], '2026-11-13');

  const typed = await page.input({ control: 'numberInput' }, 0);
  assert.deepEqual(typed, { ok: false, error: { code: 'action.invalidInput', message: 'the value is below 1' } }, 'an amount below the minimum is refused as it is typed');
  assert.equal(page.get({ control: 'numberInput' }).props['value'], 5000);
  assert.deepEqual(await page.cancel(), { ok: true });
  await page.waitFor((p) => !p.views.includes('editGoal'), 'the form to close');
  near(stat(page, 'Still to save'), 2960.48, 'nothing changed');

  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  await page.input({ control: 'numberInput' }, 2000);
  await page.input({ control: 'dateInput' }, '2027-03-01');
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === 2000 && p.get({ control: 'dateInput' }).props['value'] === '2027-03-01', 'the new goal to be typed');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForText('You reached your goal');
  assert.equal(stat(page, 'Still to save'), 0);
  assert.equal(stat(page, 'Days to go'), 108);
  assert.equal(await agent.read('goal'), 2000);
  assert.equal(await agent.read('targetDate'), '2027-03-01');
  const records = await app.waitForAudit((r) => notices(r).includes('celebrateGoal'), 'the goal notification');
  assert.deepEqual(notices(records), ['celebrateGoal'], 'the halfway mark is not announced when the goal itself is reached');
  await agent.waitForEvent('goalReached');
  assert.ok((await agent.events()).includes('goalChanged'));
});

test('the goal guard refuses a date that is not in the future, and the form says why', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  await refuseGoal(app.page);
  assert.ok(app.page.views.includes('editGoal'), 'the form stays open');
  assert.match(String(app.page.get({ control: 'alert', text: 'That goal could not be saved' }).props['message']), /not allowed/);
  const refused = (await app.audit()).filter((r) => r.kind === 'action' && r.data?.['action'] === 'setGoal' && r.outcome === 'error');
  assert.equal(refused[0]?.error?.code, 'action.forbidden');
});

test('a refusal belongs to its form: the other form does not show it, and cancelling clears it', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  const page = app.page;
  await refuseGoal(page);
  await page.cancel();
  await page.waitFor((p) => !p.views.includes('editGoal'), 'the form to close');
  await page.press({ control: 'button', text: 'Add cash' });
  await page.waitForView('addCash');
  assert.equal(page.shows('That deposit could not be added'), false, 'a fresh cash form shows no error');
  assert.equal(page.shows('That goal could not be saved'), false);
  await page.cancel();
  await page.waitFor((p) => !p.views.includes('addCash'), 'the cash form to close');
  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  assert.equal(page.shows('That goal could not be saved'), false, 'the goal form opened again starts clean');
});

test('the goal without a date: the weekly figures go, the card offers Set a date, and a date set there brings them back', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  const page = app.page;
  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  await page.input({ control: 'dateInput', text: 'By when?' }, null);
  await page.waitFor((p) => p.get({ control: 'dateInput' }).props['value'] == null, 'the date to be cleared');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => !p.views.includes('editGoal'), 'the form to close');
  await page.waitForText(/with no date yet\. Set a date to see how much to put aside each week\./);
  assert.equal(page.shows('Days to go'), false);
  assert.equal(page.shows('Put aside each week'), false);
  assert.equal(await agent.read('targetDate'), null);

  await page.press({ control: 'button', text: 'Set a date' });
  await page.waitForView('editGoal');
  await page.input({ control: 'dateInput', text: 'By when?' }, '2027-03-01');
  await page.waitFor((p) => p.get({ control: 'dateInput' }).props['value'] === '2027-03-01', 'the date to be chosen');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => stat(p, 'Days to go') === 108, 'the days to come back');
  assert.equal(page.shows('Set a date'), false);
  // The agent keeps the date by leaving it out.
  assert.equal((await agent.call('setGoal', { amount: 4000 })).ok, true);
  assert.equal(await agent.read('targetDate'), '2027-03-01');
});

test('cash through the page: refused input, added, shown, removed, and the halfway mark is counted once', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  const page = app.page;

  await page.press({ control: 'button', text: 'Add cash' });
  await page.waitForView('addCash');
  await page.input({ control: 'numberInput' }, 0);
  await page.input({ control: 'textInput' }, 'x'.repeat(81));
  await page.waitFor((p) => p.get({ control: 'numberInput' }).problems.length > 0 && p.get({ control: 'textInput' }).problems.length > 0, 'both inputs to be flagged');
  assert.deepEqual(page.get({ control: 'textInput' }).problems.map((x) => x.code), ['maxLength']);
  const refused = await page.submit();
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  await page.cancel();
  await page.waitFor((p) => !p.views.includes('addCash'), 'the form to close');

  await addCash(page, 500, 'Birthday money');
  await page.waitForText('2026-11-13 | 500 | Birthday money | Cash');
  assert.equal(stat(page, 'Saved so far'), BANK_SAVED + 500);
  await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notice');
  await agent.waitForEvent('milestoneReached');
  assert.deepEqual(((await agent.read('cashDeposits')) as { note: string; date: string }[]).map((x) => [x.note, x.date]), [['Birthday money', '2026-11-13']]);

  await page.select(/Birthday money/);
  await page.waitFor((p) => p.titles().includes('Birthday money'), 'the deposit beside the list');
  assert.deepEqual(await page.press({ control: 'button', text: 'Remove' }), { ok: true });
  await page.waitFor((p) => !p.shows(/\| Birthday money \|/), 'the row to go');
  assert.equal(stat(page, 'Saved so far'), BANK_SAVED);

  await addCash(page, 500);
  await page.waitForText('2026-11-13 | 500 | Cash | Cash');
  const records = await app.waitForAudit((r) => r.filter((x) => x.kind === 'action' && x.data?.['action'] === 'addCashDeposit' && x.data?.['phase'] === 'result').length === 2, 'the second deposit');
  assert.equal(count(notices(records), 'celebrateHalfway'), 1, 'the milestone was counted already');
});

const NOTICES_REASON = 'Tell you when you pass the halfway mark, when you reach the goal, and at most once a week when you fall behind.';

/**
 * Submits a cash deposit whose milestone needs a notice, and waits for the
 * prompt that holds it: the deposit does not settle before the answer.
 */
async function depositAsked(page: Page, amount: number): Promise<{ submitted: Promise<unknown>; asked: Review }> {
  await page.press({ control: 'button', text: 'Add cash' });
  await page.waitForView('addCash');
  await page.input({ control: 'numberInput' }, amount);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === amount, 'the amount to be typed');
  let settled = false;
  const submitted = page.submit().finally(() => (settled = true));
  const asked = await page.review();
  assert.equal(asked.moment, 'call', 'the small prompt at the act, not the sheet');
  assert.deepEqual(asked.requests.map((r) => [r.key, r.raw['reason']]), [['progressNotices', NOTICES_REASON]]);
  assert.equal(settled, false, 'the deposit waits for the answer');
  return { submitted, asked };
}

test('notifications are asked the first time the app has one to send: allowed at the prompt, the deposit goes on and the notice is sent', async (t) => {
  // The halfway notice the person's own deposit causes is sent by a rule, as the app, and the person is asked then.
  const app = await start(t, { example: 'trip-savings', clock: START, prompts: 'test' });
  await loaded(app);
  const page = app.page;
  assert.equal((await page.permissions()).find((p) => p.key === 'progressNotices')?.status, 'unanswered', 'not asked as the app opened');
  const { submitted, asked } = await depositAsked(page, 500);
  assert.equal(await asked.answer('all'), 204);
  assert.deepEqual(await submitted, { ok: true });
  await page.waitForView('home');
  await page.waitFor((p) => stat(p, 'Saved so far') === BANK_SAVED + 500, 'the deposit to count');
  const records = await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notice');
  assert.equal(operations(records, 'notify.send').at(-1)?.outcome, 'ok');
  assert.deepEqual((await page.notifications()).map((n) => [n.title, n.body]), [['Halfway there', 'You have saved half of what you need for the trip.']], 'the host keeps it in the person’s list of notifications');
  assert.equal((await page.permissions()).find((p) => p.key === 'progressNotices')?.status, 'held');
  assert.equal(page.shows(/^Notifications are not reaching you/), false);
});

test('notifications declined at the prompt: the deposit goes on, nothing is sent, the page says so, and the next notice does not ask', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, prompts: 'test' });
  await loaded(app);
  const page = app.page;
  const { submitted, asked } = await depositAsked(page, 500);
  assert.equal(await asked.answer('none'), 204);
  assert.deepEqual(await submitted, { ok: true });
  await page.waitFor((p) => stat(p, 'Saved so far') === BANK_SAVED + 500, 'the deposit to count');
  await page.waitForText(/^Notifications are not reaching you: /);
  assert.equal((await page.permissions()).find((p) => p.key === 'progressNotices')?.status, 'declined');
  // Reaching the goal needs another notice; the decline stands, so the deposit settles without a prompt.
  await addCash(page, 2500);
  await page.waitFor((p) => stat(p, 'Saved so far') === BANK_SAVED + 3000, 'the goal to be reached');
  assert.equal(page.reviews().length, 0);
  const records = await app.waitForAudit((r) => notices(r).includes('celebrateGoal'), 'the goal notice tried');
  assert.deepEqual(operations(records, 'notify.send').map((r) => r.error?.code ?? r.outcome), ['grant.denied', 'grant.denied']);
});

test('a prompt closed without an answer: the deposit goes on, nothing is sent, and the next notice asks again, also for the agent', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, prompts: 'test', agent: true });
  await loaded(app);
  const page = app.page;
  const { submitted, asked } = await depositAsked(page, 500);
  assert.equal(await asked.dismiss(), 204);
  assert.deepEqual(await submitted, { ok: true });
  await page.waitFor((p) => stat(p, 'Saved so far') === BANK_SAVED + 500, 'the deposit to count');
  assert.equal((await page.permissions()).find((p) => p.key === 'progressNotices')?.status, 'unanswered', 'closing decides nothing');
  const tried = await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notice tried');
  assert.equal(operations(tried, 'notify.send').some((r) => r.outcome === 'ok'), false, 'nothing was sent');
  // The agent's deposit reaches the goal while the person's page is open: the person is asked there.
  const agent = await app.agent();
  let settled = false;
  const call = agent.call('addCashDeposit', { amount: 2500 }).finally(() => (settled = true));
  const again = await page.review();
  assert.equal(again.moment, 'call');
  assert.deepEqual(again.requests.map((r) => r.key), ['progressNotices']);
  assert.equal(settled, false, "the agent's call waits for the person's answer");
  assert.equal(await again.answer('all'), 204);
  assert.equal((await call).ok, true);
  const records = await app.waitForAudit((r) => notices(r).includes('celebrateGoal'), 'the goal notice');
  assert.equal(operations(records, 'notify.send').at(-1)?.outcome, 'ok');
});

test('notifications turned on in App info: asked then, and the next notice is sent', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const page = app.page;
  const turning = page.setPermission('progressNotices', true);
  const review = await page.review();
  assert.equal(review.moment, 'ask');
  assert.deepEqual(review.requests.map((r) => [r.key, r.required]), [['progressNotices', false]]);
  assert.deepEqual(review.requests[0]!.raw['rate'], { count: 3, per: 'P1D' });
  assert.equal(await review.answer('all'), 204);
  assert.deepEqual(await turning, { ok: true });
  assert.equal((await page.permissions()).find((p) => p.key === 'progressNotices')?.status, 'held');
  const agent = await app.agent();
  assert.equal((await agent.call('addCashDeposit', { amount: 500 })).ok, true);
  const records = await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notice');
  assert.equal(operations(records, 'notify.send').at(-1)?.outcome, 'ok');
  assert.equal(page.shows(/^Notifications are not reaching you/), false);
});

test('notifications declined: the app still works, milestones still count, and the page says notices are not reaching you', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const page = app.page;
  const turning = page.setPermission('progressNotices', true);
  await (await page.review()).answer('none');
  assert.deepEqual(await turning, { ok: false });
  assert.equal((await page.permissions()).find((p) => p.key === 'progressNotices')?.status, 'declined');
  const agent = await app.agent();
  await addCash(page, 500);
  await page.waitForText(/^Notifications are not reaching you: /);
  await agent.waitForEvent('milestoneReached');
  const sent = operations(await app.audit(), 'notify.send');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.error?.code, 'grant.denied');
  // Turned on again from App info, without another sheet.
  assert.deepEqual(await page.setPermission('progressNotices', true), { ok: true });
  assert.equal((await page.permissions()).find((p) => p.key === 'progressNotices')?.status, 'held');
});

test('falling behind an even pace: warned once, then not again within a week', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  app.advance('P1D');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 219, 'the next day');

  assert.equal((await agent.call('setGoal', { amount: 100000, by: '2026-11-24' })).ok, true);
  await app.page.waitForText('A little behind');
  assert.equal(await agent.read('onTrack'), false);
  await app.waitForAudit((r) => notices(r).includes('warnWhenBehind'), 'the reminder');
  await agent.waitForEvent('fellBehind');

  assert.equal((await agent.call('setGoal', { amount: 2100 })).ok, true);
  await app.page.waitFor((p) => !p.shows('A little behind'), 'back on track');
  assert.equal((await agent.call('setGoal', { amount: 100000 })).ok, true);
  await app.page.waitForText('A little behind');
  assert.equal(count(notices(await app.audit()), 'warnWhenBehind'), 1);
  const fellBehind = async (): Promise<number> => (await agent.events()).filter((e) => e === 'fellBehind').length;
  assert.equal(await fellBehind(), 1);

  // Every six-hourly read brings fresh bank data; only the one a week after the first reminder brings another.
  app.advance('P6DT18H');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 3, 'a week later', 15_000);
  await agent.waitFor(async () => (await fellBehind()) >= 2, 'the second weekly reminder');
  assert.equal(await fellBehind(), 2, 'one reminder a week, not one per read');
});

test('a notice that fails after the agent added cash is shown to the person it acts for', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true, people: [{ id: 'avery', name: 'Avery', devices: ['laptop', 'phone'] }] });
  await loaded(app);
  // Declined first, so the notice fails whether or not the person would be asked.
  const turning = app.page.setPermission('progressNotices', true);
  await (await app.page.review()).answer('none');
  assert.deepEqual(await turning, { ok: false });
  const agent = await app.agent();
  assert.equal((await agent.call('addCashDeposit', { amount: 500 })).ok, true);
  await agent.waitForEvent('milestoneReached');
  assert.equal(operations(await app.audit(), 'notify.send')[0]?.error?.code, 'grant.denied');
  await app.page.waitForText(/^Notifications are not reaching you: /);
  // The same person's other device shows it too.
  const phone = await app.pageOf('avery', 'phone');
  await phone.waitForText(/^Notifications are not reaching you: /);
});

test('the start date is set once, when the app is installed, and kept across restarts', async (t) => {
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
  const app = await start(t, { example: 'trip-savings', clock: START, sample: withoutAnswers(fixedSample(), 'bank.listTransactions') });
  const page = app.page;
  await page.waitForText('Could not reach your bank');
  assert.equal(page.shows('Checking your bank'), false, 'no longer loading');
  assert.equal(page.get({ control: 'progress', text: 'Saved toward your trip' }).props['value'], 0);
  assert.equal(page.shows('A little behind'), false, 'no reminder without fresh bank data');
  assert.equal(operations(await app.audit(), 'bank.listTransactions')[0]?.outcome, 'error');
  await addCash(page, 50);
  await page.waitFor((p) => stat(p, 'Saved so far') === 50, 'the cash to count');

  const again = await app.restart({ sample: fixedSample() });
  await loaded(again);
  assert.equal(again.page.shows('Could not reach your bank'), false);
  assert.equal(stat(again.page, 'Saved so far'), BANK_SAVED + 50);
});

test('after a restart, a failed bank read still shows the figures of the last successful check', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  const failing = await app.restart({ sample: withoutAnswers(fixedSample(), 'bank.listTransactions') });
  await failing.page.waitForText('Could not reach your bank');
  assert.equal(stat(failing.page, 'Saved so far'), BANK_SAVED);
});

test('a narrowed permission: with a lower rate the six-hourly read is put off, the last figures stay with no error, and it is made once the rate allows', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, approve: { readSavingsDeposits: { rate: { count: 1, per: 'P1D' } } } });
  await loaded(app);
  const grant = (await app.audit()).find((r) => r.kind === 'grant.issue' && r.data?.['request'] === 'readSavingsDeposits');
  assert.deepEqual((grant?.data?.['grant'] as { rate?: unknown }).rate, { count: 1, per: 'P1D' });
  const reads = (records: AuditRecord[]): string[] => operations(records, 'bank.listTransactions').map((r) => `${r.at} ${r.error?.code ?? r.outcome}`);
  assert.deepEqual(reads(await app.audit()), [`${START} ok`]);

  // Six hours on the read falls due, and the rate of one a day puts it off.
  app.advance('PT6H');
  await app.waitForAudit((r) => r.some((x) => x.kind === 'grant.deny' && x.error?.code === 'grant.rateLimited' && x.data?.['operation'] === 'listTransactions'), 'the read to be put off');
  assert.deepEqual(reads(await app.audit()), [`${START} ok`], 'no read was made');
  assert.equal(stat(app.page, 'Saved so far'), BANK_SAVED, 'the last figures stay');
  assert.equal(app.page.shows('Could not reach your bank'), false, 'a read put off is not an error');

  // A day after the first read the rate allows it, and the read that waited is made once.
  app.advance('PT18H');
  const records = await app.waitForAudit((r) => operations(r, 'bank.listTransactions').length === 2, 'the read the rate put off');
  assert.deepEqual(reads(records), [`${START} ok`, '2026-11-14T12:00:00Z ok']);
  await loaded(app);
  assert.equal(app.page.shows('Could not reach your bank'), false);
  assert.equal(stat(app.page, 'Saved so far'), BANK_SAVED);
});

test('a narrowed permission: a shorter duration ends on time and is asked for again, as a request that replaces one', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, approve: { readSavingsDeposits: { duration: 'P7D' } } });
  await loaded(app);
  const grant = (await app.audit()).find((r) => r.kind === 'grant.issue' && r.data?.['request'] === 'readSavingsDeposits');
  assert.equal((grant?.data?.['grant'] as { expiresAt?: string }).expiresAt, '2026-11-20T12:00:00Z');
  const later = await app.restart({ clock: '2026-11-21T12:00:00Z' });
  assert.deepEqual(later.reviewed.map((r) => [r.key, r.changed]), [['readSavingsDeposits', true]], 'only the expired permission is asked for again');
  await loaded(later);
});

test('the bank permission declined: the app does not open, the page names it, and turning it on opens the app', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, approve: { readSavingsDeposits: false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  const status = await app.page.waitForStatus(['declined']);
  assert.deepEqual((status['declined'] as { requests: { key: string }[] }).requests.map((r) => r.key), ['readSavingsDeposits']);
  assert.ok((await app.page.reopen(['progressNotices'])) >= 400, 'only what the failed load named can be turned on');
  assert.equal(await app.page.reopen(['readSavingsDeposits']), 200);
  await app.page.waitForStatus(['ready']);
  await app.page.headless.ready();
  await loaded(app);
});

test('the agent sees exactly what the agent surface lists, and nothing sensitive', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  assert.deepEqual(await agent.tools(), ['addCashDeposit', 'host_changes', 'removeCashDeposit', 'setGoal', 'startOver']);
  const listed = ['goal', 'targetDate', 'saved', 'remaining', 'progress', 'perWeek', 'daysLeft', 'onTrack', 'cashDeposits'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  const read = Object.fromEntries(await Promise.all(listed.map(async (n) => [n, await agent.read(n)] as const)));
  near(read['remaining'], 2960.48, 'remaining');
  assert.deepEqual({ ...read, remaining: 0 }, { goal: 5000, targetDate: '2027-06-21', saved: BANK_SAVED, remaining: 0, progress: 0.407904, perWeek: 94.2, daysLeft: 220, onTrack: true, cashDeposits: [] });
  await assert.rejects(agent.read((await agent.uri('goal')).replace(/goal$/, 'deposits')), 'the deposits are sensitive and not listed');
  await assert.rejects(agent.read((await agent.uri('goal')).replace(/goal$/, 'recentDeposits')));
  const unknown = await agent.call('bogus');
  assert.equal(!unknown.ok && unknown.error.code, 'action.forbidden');
  const manifest = (await agent.read('manifest')) as { events: { name: string }[] };
  assert.deepEqual(manifest.events.map((e) => e.name).sort(), ['fellBehind', 'goalChanged', 'goalReached', 'milestoneReached']);
  assert.equal((await agent.call('addCashDeposit', { amount: 10 })).ok, true);
  assert.equal((await agent.call('setGoal', { amount: 5000 })).ok, true);
  await agent.waitForEvent('goalChanged');
  assert.deepEqual(await agent.events(), ['goalChanged'], 'events the surface does not list never reach the agent');
});

test("the agent's tools: results, guards both ways and input that fails validation", async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  const code = (r: { ok: boolean; error?: { code: string } }): string => (r.ok ? 'ok' : r.error!.code);
  const first = await agent.call('addCashDeposit', { amount: 25 });
  const id = first.ok ? (first.value as string) : '';
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal((await agent.call('addCashDeposit', { amount: 30, note: 'Jar', on: '2026-11-01' })).ok, true);
  assert.deepEqual(((await agent.read('cashDeposits')) as { amount: number; note: string; date: string }[]).map((c) => [c.amount, c.note, c.date]), [[25, 'Cash', '2026-11-13'], [30, 'Jar', '2026-11-01']]);
  await app.page.waitFor((p) => stat(p, 'Saved so far') === BANK_SAVED + 55, 'the page to show the cash');

  for (const input of [{ amount: 0 }, { amount: -5 }]) assert.equal(code(await agent.call('addCashDeposit', input)), 'action.forbidden');
  for (const input of [{ amount: 'ten' }, {}, { amount: 5, extra: true }, { amount: 5, on: 'yesterday' }]) assert.equal(code(await agent.call('addCashDeposit', input)), 'action.invalidInput', JSON.stringify(input));
  assert.equal(code(await agent.call('removeCashDeposit', { id })), 'ok');
  assert.equal(code(await agent.call('removeCashDeposit', { id })), 'action.forbidden', 'already removed');
  assert.equal(code(await agent.call('removeCashDeposit', { id: 'nope' })), 'action.forbidden');
  assert.equal(code(await agent.call('removeCashDeposit', {})), 'action.invalidInput');
  const set = await agent.call('setGoal', { amount: 6000 });
  assert.deepEqual(set.ok && set.value, 6000);
  assert.equal(await agent.read('targetDate'), '2027-06-21', 'the date stays when none is given');
  assert.equal(code(await agent.call('setGoal', { amount: 6000, by: '2027-01-01' })), 'ok');
  assert.equal(code(await agent.call('setGoal', { amount: 6000, by: '2026-11-13' })), 'action.forbidden', 'today is not in the future');
  assert.equal(code(await agent.call('setGoal', { amount: 0 })), 'action.forbidden');
  assert.equal(code(await agent.call('setGoal', { amount: 7000, by: 'soon' })), 'action.invalidInput');
  assert.equal(await agent.read('goal'), 6000);
  await app.page.waitFor((p) => Math.abs(Number(stat(p, 'Still to save')) - (6000 - BANK_SAVED - 30)) < 0.005, 'the page to show the new goal');
});

test("starting over needs the person's yes at their page: declined changes nothing, accepted resets and reads the bank from the new start", async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  assert.equal((await agent.call('addCashDeposit', { amount: 500 })).ok, true);
  app.advance('P1D');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 219, 'the next day');

  const declined = agent.call('startOver');
  const ask = await app.page.nextQuestion();
  assert.equal(ask.kind, 'agent', 'the person is told their agent asks');
  assert.equal(ask.action, 'startOver');
  assert.notEqual(ask.agent, null);
  assert.deepEqual(await ask.answer(false), { ok: true });
  const no = await declined;
  assert.equal(!no.ok && no.error.code, 'action.declined');
  assert.equal(((await agent.read('cashDeposits')) as unknown[]).length, 1, 'nothing changed');
  await app.page.waitFor((p) => p.questions().length === 0, 'the question to leave the page');

  const accepted = agent.call('startOver');
  assert.deepEqual(await (await app.page.nextQuestion()).answer(true), { ok: true });
  assert.equal((await accepted).ok, true);
  assert.deepEqual(await agent.read('cashDeposits'), []);
  const records = await app.waitForAudit((r) => operations(r, 'bank.listTransactions').some((x) => (x.data?.['input'] as { since: string }).since === '2026-11-14'), 'a read from the new start date');
  const results = records.filter((r) => r.kind === 'action' && r.data?.['action'] === 'startOver' && r.data?.['phase'] === 'result');
  assert.deepEqual(results.map((r) => r.error?.code ?? r.outcome), ['action.declined', 'ok']);
});

test("a refusal on the goal form is one session's alone: the same person's other device does not see it", async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, people: [{ id: 'avery', name: 'Avery', devices: ['laptop', 'phone'] }] });
  await loaded(app);
  const phone = await app.pageOf('avery', 'phone', { shown: 1 });
  await loaded(app, phone);
  await refuseGoal(app.page);
  await phone.press({ control: 'button', text: 'Change goal' });
  await phone.waitForView('editGoal');
  assert.deepEqual(phone.views, ['editGoal'], 'a narrow screen shows one view');
  assert.equal(phone.shows('That goal could not be saved'), false);
  // What is saved is shared: cash added on the phone shows on the laptop.
  await phone.cancel();
  await addCash(phone, 20, 'Coins');
  await app.page.waitForText(/\| Coins \| Cash$/);
});

test('what persists across a restart, and nothing is asked twice', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  await addCash(app.page, 500, 'Jar');
  await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notice');
  assert.equal((await (await app.agent()).call('setGoal', { amount: 5500, by: '2027-05-01' })).ok, true);
  await refuseGoal(app.page);

  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'permissions given before are not asked again');
  await loaded(again);
  const page = again.page;
  assert.deepEqual(page.views, ['home'], 'a new session starts on the start view');
  assert.ok(page.shows(/\| 500 \| Jar \| Cash$/));
  near(stat(page, 'Still to save'), 5500 - BANK_SAVED - 500, 'still to save');
  assert.equal(await (await again.agent()).read('targetDate'), '2027-05-01');
  await page.press({ control: 'button', text: 'Change goal' });
  await page.waitForView('editGoal');
  assert.equal(page.shows('That goal could not be saved'), false, 'the session-scoped error is gone');
  // The milestone is remembered: reading the bank again does not announce it a second time.
  const records = await again.waitForAudit((r) => operations(r, 'bank.listTransactions').length === 2, 'the read on the second start');
  assert.equal(count(notices(records), 'celebrateHalfway'), 1);
});

test('every outside effect is in the log, and each can be traced to what caused it', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START, agent: true });
  await loaded(app);
  const agent = await app.agent();
  assert.equal((await agent.call('addCashDeposit', { amount: 500 })).ok, true);
  const records = await app.waitForAudit((r) => notices(r).includes('celebrateHalfway'), 'the halfway notice');
  const effects = operations(records);
  assert.deepEqual(effects.map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])}`), ['bank.listTransactions', 'notify.send']);
  assert.equal(typeof effects[0]!.data?.['grant'], 'string', 'the read names the grant used');
  const chain = causes(records, effects[1]!);
  assert.equal(chain[0], 'operation:send');
  assert.ok(chain.includes('rule:celebrateHalfway'), chain.join(' < '));
  assert.equal(chain.at(-1), 'action:addCashDeposit', chain.join(' < '));
  assert.equal(records.find((r) => r.kind === 'action' && r.data?.['action'] === 'addCashDeposit')?.principal?.kind, 'agent');
});

test('a week of the app being open keeps the record of its outside effects in the log', async (t) => {
  const app = await start(t, { example: 'trip-savings', clock: START });
  await loaded(app);
  app.advance('P7D');
  await app.page.waitFor((p) => stat(p, 'Days to go') === 213, 'a week later', 20_000);
  const reads = operations(await app.auditAll(), 'bank.listTransactions');
  assert.ok(reads.some((r) => (r.data?.['input'] as { since?: string }).since === '2026-11-13' && r.at === START), 'the first read is still recorded');
});

// The example's own sample: its demonstration bank answers each read by what it asks.

/** The deposits the sample's bank books three and thirty seconds after the app first reads it, as rows of the deposits table on that day. */
const FIRST_ROW = (day: string) => `${day} | 175 | Transfer from checking | Bank`;
const SECOND_ROW = (day: string) => `${day} | 40 | Round-up savings | Bank`;

test("the example's own sample: saving starts today, so the bank's earlier deposits do not count, and the two it books three and thirty seconds later do", async (t) => {
  const app = await startApp(t, { example: EXAMPLE, clock: START });
  await loaded(app);
  const page = app.page;
  assert.equal(stat(page, 'Saved so far'), 0, 'every deposit of the sample was booked before today');
  assert.equal(page.shows('2026-11-10 | 250 | Payday transfer | Bank'), false);
  assert.equal(page.shows('Bank, pending'), false);
  const first = operations(await app.audit(), 'bank.listTransactions');
  assert.deepEqual(first.map((r) => r.data?.['input']), [{ accountKind: 'savings', direction: 'in', since: '2026-11-13', limit: 200 }]);
  app.advance('PT3S');
  await page.waitFor((p) => stat(p, 'Saved so far') === 175, 'the first deposit to count');
  assert.ok(page.shows(FIRST_ROW('2026-11-13')));
  assert.equal(page.shows(SECOND_ROW('2026-11-13')), false, 'the second is not booked yet');
  app.advance('PT27S');
  await page.waitFor((p) => stat(p, 'Saved so far') === 215, 'the second deposit to count');
  assert.ok(page.shows(SECOND_ROW('2026-11-13')));
  const records = await app.audit();
  assert.equal(records.filter((r) => r.kind === 'event' && r.data?.['event'] === 'transactionPosted').length, 2, 'the bank said it booked each');
  assert.equal(operations(records, 'bank.listTransactions').length, 3, 'and the app read the bank again after each');
});

test("the example's own sample: starting over on a later day leaves out the deposits and the cash from before it", async (t) => {
  const app = await startApp(t, { example: EXAMPLE, clock: START, agent: true });
  await loaded(app);
  const page = app.page;
  app.advance('PT30S');
  await page.waitFor((p) => stat(p, 'Saved so far') === 215, 'both deposits to count');
  const agent = await app.agent();
  assert.equal((await agent.call('addCashDeposit', { amount: 25 })).ok, true);
  await page.waitFor((p) => stat(p, 'Saved so far') === 240, 'the cash to count');
  app.advance('P1D');
  await page.waitFor((p) => stat(p, 'Days to go') === 219, 'the next day');
  const over = agent.call('startOver');
  assert.deepEqual(await (await page.nextQuestion()).answer(true), { ok: true });
  assert.equal((await over).ok, true);
  await app.waitForAudit((r) => operations(r, 'bank.listTransactions').some((x) => (x.data?.['input'] as { since: string }).since === '2026-11-14'), 'a read from the new start date');
  await page.waitFor((p) => stat(p, 'Saved so far') === 0, 'nothing from before the new start to count');
  assert.equal(page.shows(FIRST_ROW('2026-11-13')) || page.shows(SECOND_ROW('2026-11-13')), false);
  assert.deepEqual(await agent.read('cashDeposits'), []);
});

test("the example's own sample a year and a few days later: nothing old is counted, the target is the coming summer, and the deposits booked that day count", async (t) => {
  const app = await startApp(t, { example: EXAMPLE, clock: '2027-11-17T12:00:00Z' });
  await loaded(app);
  const page = app.page;
  assert.equal(stat(page, 'Saved so far'), 0);
  assert.equal(stat(page, 'Days to go'), 217, 'to 21 June 2028');
  assert.ok(page.shows(/by June 21, 2028\./));
  app.advance('PT30S');
  await page.waitFor((p) => stat(p, 'Saved so far') === 215, 'the deposits within the saving period to count');
  assert.ok(page.shows(FIRST_ROW('2027-11-17')) && page.shows(SECOND_ROW('2027-11-17')));
});

test('as the reference host runs it, the app opens with nothing asked: the bank is a demonstration service and the notices stay in the app', async (t) => {
  const app = await startApp(t, { example: 'trip-savings', clock: START, keptInside: true });
  assert.deepEqual(app.reviewed, [], 'no sheet');
  assert.deepEqual(
    (await app.page.permissions()).map((p) => [p.key, p.status, p.contained, p.notAsked]),
    [
      ['readSavingsDeposits', 'held', true, 'sample data, not a real service'],
      ['progressNotices', 'held', true, 'notices are shown inside this app'],
    ],
  );
});
