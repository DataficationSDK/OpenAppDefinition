/**
 * Expense filing, driven end to end through the reference host. The agent
 * does most of the work over MCP, acting for its person; the person's page
 * shows the same expenses, answers the questions about the agent's calls and
 * files a receipt or a claim by hand; a manual clock runs the unattended
 * checks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exampleSample, operations, start as startApp, withoutAnswers } from './drive.ts';
import type { Agent, AuditRecord, CallResult, Driven, Page, StartOptions, TestLike } from './drive.ts';

const EXAMPLE = 'expense-agent';
const START = '2026-11-03T12:00:00Z';

/**
 * The example's expense system as fixed answers: the policy and the claims of
 * its starting data, and one claim that every filing answers with, so these
 * tests can choose what a later read reports. The tests at the end of this
 * file drive the example's own sample, whose demonstration expense system
 * keeps each claim filed and reviews it on the clock.
 */
function fixedSample(): Record<string, Record<string, unknown>> {
  const claims = exampleSample(EXAMPLE)['claims']!['$demo'] as { policy: unknown; claims: unknown[] };
  return {
    claims: {
      getPolicy: claims.policy,
      listClaims: claims.claims,
      submitClaim: { id: 'CLM-20612', status: 'submitted', submittedAt: '2026-11-12T15:41:07Z', total: 347.18, currency: 'USD', references: ['R-1105-taxi', 'R-1105-dinner', 'R-1106-hotel'] },
    },
  };
}

/** Starts the app on the fixed answers above unless a test gives a sample of its own. */
function start(t: TestLike, options: StartOptions): Promise<Driven> {
  return startApp(t, { sample: fixedSample(), ...options });
}

interface Expense {
  reference: string;
  status: string;
  problems: string[];
  justification: string;
  claimId: string | null;
  receipt: unknown;
  [key: string]: unknown;
}

function receipt(reference: string, more: Record<string, unknown> = {}): Record<string, unknown> {
  return { reference, merchant: `Merchant ${reference}`, date: '2026-11-01', amount: 20, currency: 'USD', category: 'groundTransport', ...more };
}

function code(r: CallResult): string {
  return r.ok ? 'ok' : r.error.code;
}

async function file(agent: Agent, receipts: Record<string, unknown>[]): Promise<Map<string, Expense>> {
  const r = await agent.call('fileExpenses', { receipts });
  assert.equal(code(r), 'ok', JSON.stringify(r.ok ? '' : r.error));
  return new Map((r.ok ? (r.value as Expense[]) : []).map((e) => [e.reference, e]));
}

async function expenses(agent: Agent): Promise<Map<string, Expense>> {
  return new Map(((await agent.read('expenses')) as Expense[]).map((e) => [e.reference, e]));
}

async function statuses(agent: Agent): Promise<Record<string, string>> {
  return Object.fromEntries([...(await expenses(agent)).values()].map((e) => [e.reference, e.status]));
}

/** Calls submitClaim and answers, at the person's page, the question about the agent's call. */
async function submit(app: Driven, agent: Agent, yes: boolean, purpose = 'Customer visit'): Promise<CallResult> {
  const call = agent.call('submitClaim', { purpose });
  const ask = await app.page.nextQuestion();
  assert.equal(ask.action, 'submitClaim');
  assert.deepEqual(await ask.answer(yes), { ok: true });
  return call;
}

/** The person turns an optional permission on in App info and allows it on the sheet that opens (or declines it there). */
async function turnOn(page: Page, key: string, approval: 'all' | 'none' = 'all'): Promise<void> {
  const turning = page.setPermission(key, true);
  const review = await page.review();
  assert.deepEqual(review.requests.map((r) => r.key), [key]);
  assert.equal(await review.answer(approval), 204);
  assert.deepEqual(await turning, { ok: approval === 'all' });
}

async function typeIn(page: Page, label: string, value: unknown): Promise<void> {
  assert.deepEqual(await page.input({ text: label, where: (n) => 'value' in n.props }, value), { ok: true }, label);
  await page.waitFor((p) => p.get({ text: label, where: (n) => 'value' in n.props }).props['value'] === value, `${label} to read ${String(value)}`);
}

/** A sample whose submitClaim answers with the given claim id, so a later listClaims reports it. */
function sampleWithClaim(id: string): Record<string, Record<string, unknown>> {
  const s = fixedSample();
  (s['claims']!['submitClaim'] as { id: string }).id = id;
  return s;
}

function ruleFirings(records: AuditRecord[], rule: string): AuditRecord[] {
  return records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === rule && r.data?.['phase'] === 'fire');
}

test('opens with three permissions asked, and the agent sees exactly what the agent surface lists', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  assert.deepEqual(app.reviewed.map((r) => [r.key, r.required, r.raw['rate'] ?? null]), [['readPolicy', true, null], ['followClaims', true, { count: 12, per: 'P1D' }], ['fileClaims', true, { count: 5, per: 'P1D' }]]);
  assert.equal(app.reviewed[2]!.raw['duration'], 'P90D');
  assert.deepEqual((await app.page.permissions()).filter((p) => !p.required).map((p) => [p.key, p.status]), [['reminders', 'unanswered'], ['unattended', 'unanswered']], 'reminders and running unattended are not asked as the app opens');
  const agent = await app.agent();
  assert.match(agent.client.getInstructions() ?? '', /Only call submitClaim when the user asks to file the claim/);
  // The host adds host_add_file, by which the agent hands over a receipt file, because fileExpenses takes one.
  assert.deepEqual(await agent.tools(), ['fileExpenses', 'host_add_file', 'host_changes', 'justifyExpense', 'recheckPolicy', 'refreshClaims', 'submitClaim', 'withdrawExpense']);
  const listed = ['policy', 'openExpenses', 'findings', 'flagged', 'ready', 'readyTotal', 'nextDeadline', 'knownClaims', 'expenses'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  assert.equal(((await agent.read('policy')) as { version: string }).version, '2026.10');
  assert.equal(await agent.read('nextDeadline'), '2026-11-05');
  assert.equal(await agent.read('readyTotal'), 0);
  assert.deepEqual(await agent.read('knownClaims'), []);
  for (const hidden of ['limits', 'lastDeadlineReminder']) {
    await assert.rejects(agent.read((await agent.uri('policy')).replace(/policy$/, hidden)), Error, hidden);
  }
  // An internal action is refused exactly as an unknown name is.
  const internal = await agent.call('settleClaim', { claim: {} });
  const unknown = await agent.call('nope');
  assert.equal(code(internal), 'action.forbidden');
  assert.deepEqual(!internal.ok && internal.error, !unknown.ok && unknown.error);
  const manifest = (await agent.read('manifest')) as { events: { name: string }[] };
  assert.deepEqual(manifest.events.map((e) => e.name).sort(), ['claimSettled', 'claimSubmitted', 'deadlineApproaching', 'expenseFiled', 'flow:review']);
  // The policy is read once on open, by the app.
  const reads = operations(await app.audit(), 'claims.getPolicy');
  assert.equal(reads.length, 1);
  assert.equal(reads[0]!.principal?.kind, 'app');
  assert.equal(reads[0]!.outcome, 'ok');
});

test('filing receipts: each one is checked against the policy and becomes ready or flagged with its problems', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const agent = await app.agent();
  const filed = await file(agent, [
    receipt('within'),
    receipt('dinner', { category: 'meals', amount: 75, merchant: 'Bistro' }),
    receipt('lunch', { category: 'meals', amount: 45, date: '2026-11-02', merchant: 'Cafe' }),
    receipt('supper', { category: 'meals', amount: 50, date: '2026-11-02', merchant: 'Diner' }),
    receipt('euros', { category: 'travel', amount: 300, currency: 'EUR', merchant: 'Rail' }),
    receipt('pens', { category: 'supplies', amount: 40, merchant: 'Stationer' }),
    receipt('pens-again', { category: 'supplies', amount: 40, merchant: 'Stationer' }),
  ]);
  const problems = (ref: string): string[] => filed.get(ref)!.problems;
  assert.equal(filed.get('within')!.status, 'ready');
  assert.deepEqual(problems('within'), []);
  assert.deepEqual(problems('dinner'), ['Over the per-item limit of 60 USD for meals.', 'A receipt is required at this amount.']);
  assert.deepEqual(problems('supper'), ['Together with other meals on 2026-11-02, over the daily limit of 90 USD.', 'A receipt is required at this amount.']);
  assert.deepEqual(problems('euros'), ['Paid in EUR but the policy is in USD; finance will convert it and check the limits.', 'A receipt is required at this amount.']);
  assert.deepEqual(problems('pens-again'), ['Looks like the same receipt as another expense: same merchant, date and amount.']);
  for (const ref of ['dinner', 'lunch', 'supper', 'euros', 'pens', 'pens-again']) assert.equal(filed.get(ref)!.status, 'flagged', ref);
  // Every receipt is checked once all of them are on file, so each meal of the day and each of the pair is found.
  assert.deepEqual(problems('lunch'), ['Together with other meals on 2026-11-02, over the daily limit of 90 USD.', 'A receipt is required at this amount.']);
  assert.deepEqual(problems('pens'), ['Looks like the same receipt as another expense: same merchant, date and amount.']);

  // Each expense records who filed it, for whom, through which surface and against which policy.
  const e = filed.get('within')!;
  assert.deepEqual(
    { filedBy: e['filedBy'], onBehalfOf: e['onBehalfOf'], filedVia: e['filedVia'], policyVersion: e['policyVersion'], filedAt: e['filedAt'], checkedAt: e['checkedAt'], receipt: e.receipt },
    { filedBy: 'local-agent', onBehalfOf: 'local-user', filedVia: 'agent', policyVersion: '2026.10', filedAt: START, checkedAt: START, receipt: null },
  );
  assert.deepEqual(((await agent.read('ready')) as Expense[]).map((x) => x.reference), ['within']);
  assert.equal(((await agent.read('flagged')) as Expense[]).length, 6);
  assert.equal(await agent.read('readyTotal'), 20);
  assert.equal(((await agent.read('findings')) as unknown[]).length, 7);

  await agent.waitFor(async () => (await agent.events()).filter((x) => x === 'expenseFiled').length === 7, 'seven expenseFiled events');
  assert.equal((await agent.events()).filter((x) => x === 'flow:review').length, 7);
  const records = await app.audit();
  const moves = records.filter((r) => r.kind === 'flow').map((r) => `${String(r.data?.['key'])}:${String(r.data?.['from'])}>${String(r.data?.['to'])}`);
  assert.ok(moves.includes('within:filed>ready'));
  assert.ok(moves.includes('dinner:filed>flagged'));
});

test('two receipts that look alike are both flagged when filed together', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const agent = await app.agent();
  const filed = await file(agent, [
    receipt('pens', { category: 'supplies', amount: 40, merchant: 'Stationer' }),
    receipt('pens-again', { category: 'supplies', amount: 40, merchant: 'Stationer' }),
  ]);
  // The findings the agent can read already name the problem for the first of each pair.
  const findings = new Map(((await agent.read('findings')) as { reference: string; problems: string[] }[]).map((f) => [f.reference, f.problems]));
  assert.ok((findings.get('pens') ?? []).length > 0);
  assert.equal(filed.get('pens')!.status, 'flagged', 'README: likely duplicates are flagged');
  assert.equal(filed.get('pens-again')!.status, 'flagged');
});

test('filing is refused when the receipts break the guard, and malformed receipts fail validation', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const agent = await app.agent();
  await file(agent, [receipt('first')]);
  const call = async (receipts: unknown): Promise<string> => code(await agent.call('fileExpenses', { receipts }));
  assert.equal(await call([]), 'action.forbidden', 'nothing to file');
  assert.equal(await call([receipt('a'), receipt('a', { amount: 5 })]), 'action.forbidden', 'one reference twice');
  assert.equal(await call([receipt('first')]), 'action.forbidden', 'a reference already filed');
  assert.equal(await call(Array.from({ length: 51 }, (_, i) => receipt(`bulk-${i}`))), 'action.forbidden', 'more than fifty');
  const { merchant: _m, ...noMerchant } = receipt('m');
  for (const [what, bad] of [
    ['no merchant', noMerchant],
    ['a lower-case currency', receipt('c', { currency: 'usd' })],
    ['an unknown category', receipt('k', { category: 'food' })],
    ['a date that is not a date', receipt('d', { date: 'yesterday' })],
    ['a negative amount', receipt('n', { amount: -1 })],
    ['an empty reference', receipt('')],
    ['a field the type does not have', receipt('x', { tip: 3 })],
  ] as const) {
    assert.equal(await call([bad]), 'action.invalidInput', what);
  }
  assert.equal(code(await agent.call('fileExpenses', {})), 'action.invalidInput', 'no receipts at all');
  assert.deepEqual([...(await expenses(agent)).keys()], ['first'], 'nothing else was filed');
});

test('justifying and withdrawing: each guard both ways, and a re-check once a duplicate is withdrawn', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const agent = await app.agent();
  await file(agent, [
    receipt('within'),
    receipt('dinner', { category: 'meals', amount: 75 }),
    receipt('personal', { category: 'other', amount: 140 }),
    receipt('cab', { merchant: 'Cab Co' }),
    receipt('cab-copy', { merchant: 'Cab Co' }),
  ]);
  assert.deepEqual(await statuses(agent), { within: 'ready', dinner: 'flagged', personal: 'flagged', cab: 'flagged', 'cab-copy': 'flagged' });

  const short = await agent.call('justifyExpense', { reference: 'dinner', justification: '  too short ' });
  assert.equal(code(short), 'flow.forbidden', 'a reason of fewer than ten characters');
  const justified = await agent.call('justifyExpense', { reference: 'dinner', justification: '   Dinner with the Acme team   ' });
  assert.equal(code(justified), 'ok');
  const justifiedExpense = (justified.ok ? justified.value : {}) as Expense;
  assert.equal(justifiedExpense.status, 'ready');
  assert.equal(justifiedExpense.justification, 'Dinner with the Acme team');
  assert.equal(code(await agent.call('justifyExpense', { reference: 'within', justification: 'Already within the policy.' })), 'action.forbidden', 'only a flagged expense');
  assert.equal(code(await agent.call('justifyExpense', { reference: 'nope', justification: 'No such expense at all.' })), 'action.forbidden');
  assert.equal(code(await agent.call('justifyExpense', { reference: 'dinner' })), 'action.invalidInput');

  assert.equal(code(await agent.call('withdrawExpense', { reference: 'personal' })), 'ok', 'a flagged expense');
  assert.equal(code(await agent.call('withdrawExpense', { reference: 'within' })), 'ok', 'a ready expense');
  assert.equal(code(await agent.call('withdrawExpense', { reference: 'personal' })), 'action.forbidden', 'already withdrawn');
  assert.equal(code(await agent.call('withdrawExpense', { reference: 'nope' })), 'action.forbidden');

  // Withdrawing one of two look-alikes clears the other's problem once the policy check runs again.
  assert.equal(code(await agent.call('recheckPolicy')), 'ok');
  assert.equal((await statuses(agent))['cab-copy'], 'flagged', 'still a look-alike');
  assert.equal(code(await agent.call('withdrawExpense', { reference: 'cab' })), 'ok');
  assert.equal(code(await agent.call('recheckPolicy')), 'ok');
  assert.deepEqual(await statuses(agent), { within: 'withdrawn', dinner: 'ready', personal: 'withdrawn', cab: 'withdrawn', 'cab-copy': 'ready' });
  assert.equal((await expenses(agent)).get('dinner')!.justification, 'Dinner with the Acme team', 'a justified expense stays ready');
  assert.deepEqual(((await agent.read('openExpenses')) as Expense[]).map((e) => e.reference), ['dinner', 'cab-copy']);
});

test('submitting a claim: the person is asked, a declined claim changes nothing, and a confirmed one reaches the expense system', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const agent = await app.agent();
  // A receipt image the person gave the page is the app's, but the agent was never given it, so it may not pass it on.
  const upload = await app.page.headless.post('upload', JSON.stringify({ name: 'scan.png', mediaType: 'image/png', data: Buffer.from('a scan').toString('base64') }));
  assert.equal(upload.status, 200);
  const notGiven = JSON.parse(upload.body) as Record<string, unknown>;
  assert.equal(code(await agent.call('fileExpenses', { receipts: [receipt('dinner', { category: 'meals', amount: 40, receipt: notGiven })] })), 'action.invalidInput');
  assert.deepEqual(await statuses(agent), {}, 'nothing was filed');
  // The agent hands the receipt image to the host and passes on the reference it gets back.
  const handed = await agent.call('host_add_file', { name: 'dinner.png', mediaType: 'image/png', data: Buffer.from('a receipt').toString('base64') });
  assert.equal(code(handed), 'ok');
  const image = (handed.ok ? handed.value : {}) as Record<string, unknown>;
  assert.deepEqual({ name: image['name'], mediaType: image['mediaType'], size: image['size'] }, { name: 'dinner.png', mediaType: 'image/png', size: 9 });
  assert.notEqual(image['id'], notGiven['id']);
  await file(agent, [receipt('cab'), receipt('dinner', { category: 'meals', amount: 40, receipt: image }), receipt('lavish', { category: 'meals', amount: 300, date: '2026-11-03' })]);
  assert.deepEqual((await expenses(agent)).get('dinner')!.receipt, image, 'the expense holds the reference the host issued');
  assert.deepEqual(await statuses(agent), { cab: 'ready', dinner: 'ready', lavish: 'flagged' });

  // A refused guard never asks the person.
  assert.equal(code(await agent.call('submitClaim', { purpose: '   ' })), 'action.forbidden');
  assert.equal(app.page.questions().length, 0);

  const call = agent.call('submitClaim', { purpose: 'Customer visit' });
  const ask = await app.page.nextQuestion();
  assert.equal(ask.action, 'submitClaim');
  assert.equal(ask.kind, 'agent', 'put to the person, naming their agent');
  assert.deepEqual(ask.input, { purpose: 'Customer visit' });
  assert.match(ask.description, /cannot be undone|cannot be taken back|sent/i);
  await ask.answer(false);
  const declined = await call;
  assert.equal(code(declined), 'action.declined');
  assert.equal(operations(await app.audit(), 'claims.submitClaim').length, 0, 'nothing was sent');
  assert.deepEqual(await statuses(agent), { cab: 'ready', dinner: 'ready', lavish: 'flagged' });

  const accepted = await submit(app, agent, true);
  assert.equal(code(accepted), 'ok');
  assert.equal(accepted.ok && (accepted.value as { id: string }).id, 'CLM-20612');
  const after = await expenses(agent);
  assert.deepEqual([...after.values()].map((e) => [e.reference, e.status, e.claimId]), [
    ['cab', 'submitted', 'CLM-20612'],
    ['dinner', 'submitted', 'CLM-20612'],
    ['lavish', 'flagged', null],
  ]);
  assert.equal(after.get('cab')!['submittedAt'], START);
  assert.deepEqual(((await agent.read('knownClaims')) as { id: string }[]).map((c) => c.id), ['CLM-20612']);
  await agent.waitForEvent('claimSubmitted');

  const sent = operations(await app.audit(), 'claims.submitClaim');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.outcome, 'ok');
  assert.equal(sent[0]!.principal?.kind, 'agent');
  const input = sent[0]!.data?.['input'] as { purpose: string; policyVersion: string; lines: { reference: string; receipt?: { id: string } }[] };
  assert.equal(input.policyVersion, '2026.10');
  assert.deepEqual(input.lines.map((l) => l.reference), ['cab', 'dinner']);
  assert.equal(input.lines[1]!.receipt?.id, image['id'], 'the receipt file is passed through');

  assert.equal(code(await agent.call('submitClaim', { purpose: 'Again' })), 'action.forbidden', 'nothing ready any more');
});

test('a file reference the host never issued is refused', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const agent = await app.agent();
  const forged = { id: 'someone-elses-file', name: 'receipt.png', mediaType: 'image/png', uri: 'oad-file:someone-elses-file' };
  const r = await agent.call('fileExpenses', { receipts: [receipt('forged', { category: 'meals', amount: 40, receipt: forged })] });
  assert.equal(code(r), 'action.invalidInput');
});

test('claims settle when the expense system says so: paid, refused, or still under review', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: sampleWithClaim('CLM-20431') });
  await turnOn(app.page, 'reminders');
  let agent = await app.agent();
  await file(agent, [receipt('cab')]);
  assert.equal(code(await submit(app, agent, true)), 'ok');
  assert.equal(code(await agent.call('refreshClaims')), 'ok');
  assert.equal((await statuses(agent))['cab'], 'paid');
  assert.deepEqual(((await agent.read('knownClaims')) as { id: string }[]).map((c) => c.id), ['CLM-20431', 'CLM-20577', 'CLM-20498'], 'as the expense system last reported them');
  await agent.waitForEvent('claimSettled');
  let records = await app.audit();
  const list = operations(records, 'claims.listClaims');
  assert.deepEqual(list[0]?.data?.['input'], { since: '2026-05-07' }, 'the last 180 days');
  assert.deepEqual(
    operations(records, 'notify.send').map((r) => (r.data?.['input'] as { title: string }).title),
    ['Expense claim paid'],
  );

  // The next claim is refused, with the reviewer's note as its problem.
  const second = await app.restart({ sample: sampleWithClaim('CLM-20498') });
  agent = await second.agent();
  await file(agent, [receipt('headphones', { category: 'supplies', amount: 45 })]);
  assert.equal(code(await submit(second, agent, true)), 'ok');
  assert.equal(code(await agent.call('refreshClaims')), 'ok');
  const now = await expenses(agent);
  assert.equal(now.get('headphones')!.status, 'rejected');
  assert.deepEqual(now.get('headphones')!.problems, ['Personal equipment is not reimbursable. Order through IT instead.']);
  assert.equal(now.get('cab')!.status, 'paid', 'a settled expense is not settled again');
  records = await second.audit();
  assert.deepEqual(
    operations(records, 'notify.send').map((r) => (r.data?.['input'] as { title: string }).title),
    ['Expense claim paid', 'Expense claim refused'],
  );

  // A claim still being reviewed leaves its expenses submitted.
  const third = await second.restart({ sample: sampleWithClaim('CLM-20577') });
  agent = await third.agent();
  await file(agent, [receipt('train', { category: 'travel', amount: 15 })]);
  assert.equal(code(await submit(third, agent, true)), 'ok');
  assert.equal(code(await agent.call('refreshClaims')), 'ok');
  assert.equal((await statuses(agent))['train'], 'submitted');
});

test('claims are checked every six hours without anyone present, but only with the background permission', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: sampleWithClaim('CLM-20431') });
  const agent = await app.agent();
  await file(agent, [receipt('cab')]);
  assert.equal(code(await submit(app, agent, true)), 'ok');
  await turnOn(app.page, 'unattended', 'none');

  // No agent and no page: nothing is open. Declined, the six-hourly check does not run.
  const idle = await app.restart({ agent: false, page: false });
  idle.advance('PT6H');
  const quiet = await idle.auditAll();
  assert.equal(operations(quiet, 'claims.listClaims').length, 0);
  assert.equal(ruleFirings(quiet, 'pollClaims').length, 0);

  // Turned on, the check runs as the app with nobody present and settles the claim.
  const owner = await idle.restart({ agent: false, page: true });
  assert.deepEqual(owner.reviewed, [], 'a declined optional request is not put on the sheet again');
  assert.deepEqual(await owner.page.setPermission('unattended', true), { ok: true }, 'turned on in App info');
  const unattended = await owner.restart({ agent: false, page: false });
  assert.ok(unattended.log.some((l) => /nobody|no page/.test(l) && /running|runs|keeps/.test(l)), unattended.log.join('\n'));
  unattended.advance('PT6H');
  const records = await unattended.auditAll();
  assert.ok(records.some((x) => x.kind === 'flow' && x.data?.['key'] === 'cab' && x.data?.['to'] === 'paid'), 'the claim was settled');
  assert.equal(ruleFirings(records, 'pollClaims').length, 1);
  const list = operations(records, 'claims.listClaims');
  assert.equal(list.length, 1);
  assert.equal(list[0]!.principal?.kind, 'app');
});

test('the deadline reminder: once, a few days before the monthly deadline, and again the next month', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  await turnOn(app.page, 'reminders');
  const agent = await app.agent();
  // The permissions given at the start, which the log keeps for the life of the instance.
  const granted = (await app.audit()).filter((r) => r.kind.startsWith('grant.') && r.at === START).map((r) => r.id);
  assert.ok(granted.length >= 4, 'every permission given at the start is recorded');
  await file(agent, [receipt('cab'), receipt('dinner', { category: 'meals', amount: 75 })]);
  app.advance('P1D');
  await agent.waitForEvent('deadlineApproaching');
  let records = await app.audit();
  assert.equal(ruleFirings(records, 'deadlineReminder').length, 1);
  const reminder = operations(records, 'notify.send');
  assert.equal(reminder.length, 1);
  assert.deepEqual(reminder[0]!.data?.['input'], { title: 'Expenses due soon', body: '1 ready and 1 flagged expenses must be filed by 2026-11-05.', urgency: 'normal' });

  // The next day is the deadline itself, but the reminder was given. The daily check runs and does nothing.
  app.advance('P1D');
  // Work runs one unit at a time, so once a call returns, the daily check queued before it has run.
  assert.equal(code(await agent.call('recheckPolicy')), 'ok');
  assert.equal(await agent.read('nextDeadline'), '2026-11-05');
  assert.equal((await agent.events()).filter((e) => e === 'deadlineApproaching').length, 1);

  // A month on, the next deadline gets its own reminder.
  const later = await app.restart({ clock: '2026-12-02T12:00:00Z' });
  later.advance('P1D');
  records = await later.waitForAudit((r) => ruleFirings(r, 'deadlineReminder').some((x) => x.at.startsWith('2026-12')), 'the December reminder');
  assert.equal((operations(records, 'notify.send').at(-1)!.data?.['input'] as { body: string }).body, '1 ready and 1 flagged expenses must be filed by 2026-12-05.');
  // Nothing was ever submitted, so the six-hourly claim check never asked the expense system.
  const all = await later.auditAll();
  // Routine refreshes of the environment, such as the minute tick of env.now, are not recorded, so a month of the clock leaves none.
  assert.deepEqual(all.filter((r) => r.kind === 'lifecycle' && r.data?.['event'] === 'env'), []);
  assert.ok(granted.every((id) => all.some((r) => r.id === id)), 'the grant records from the start are still there');
  assert.equal(ruleFirings(all, 'pollClaims').length, 0);
  assert.equal(operations(all, 'claims.listClaims').length, 0);
});

test('the policy: a missing policy flags everything, a new revision re-checks open expenses both ways, and it is read daily', async (t) => {
  const noPolicy = withoutAnswers(fixedSample(), 'claims.getPolicy');
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: noPolicy });
  let agent = await app.agent();
  assert.equal(await agent.read('policy'), null);
  assert.equal(await agent.read('nextDeadline'), null);
  const filed = await file(agent, [receipt('cab')]);
  assert.equal(filed.get('cab')!.status, 'flagged');
  assert.deepEqual(filed.get('cab')!.problems, ['The expense policy could not be loaded, so this has not been checked yet.']);
  assert.equal(code(await agent.call('submitClaim', { purpose: 'Visit' })), 'action.forbidden');
  assert.equal(operations(await app.audit(), 'claims.getPolicy')[0]?.outcome, 'error');

  // The policy loads on the next start: the open expense is checked again and is now within it.
  const second = await app.restart({ sample: fixedSample() });
  agent = await second.agent();
  await agent.waitFor(async () => (await statuses(agent))['cab'] === 'ready', 'the re-check');
  assert.equal((await expenses(agent)).get('cab')!['policyVersion'], '2026.10');
  let records = await second.audit();
  assert.equal(ruleFirings(records, 'recheckWhenPolicyChanges').length, 1);
  await file(agent, [receipt('dinner', { category: 'meals', amount: 75 })]);
  assert.equal(code(await agent.call('justifyExpense', { reference: 'dinner', justification: 'Dinner with the Acme team' })), 'ok');

  // A stricter revision: an unjustified ready expense is flagged again, a justified one stays ready.
  const stricter = fixedSample();
  const policy = stricter['claims']!['getPolicy'] as { version: string; limits: { category: string; receiptOver?: number }[] };
  policy.version = '2026.11';
  policy.limits.find((l) => l.category === 'groundTransport')!.receiptOver = 10;
  const third = await second.restart({ sample: stricter });
  agent = await third.agent();
  await agent.waitFor(async () => (await expenses(agent)).get('cab')!['policyVersion'] === '2026.11', 'the re-check against 2026.11');
  const now = await expenses(agent);
  assert.equal(now.get('cab')!.status, 'flagged');
  assert.deepEqual(now.get('cab')!.problems, ['A receipt is required at this amount.']);
  assert.equal(now.get('dinner')!.status, 'ready');
  records = await third.audit();
  assert.equal(ruleFirings(records, 'recheckWhenPolicyChanges').length, 2, 'once per new revision');

  // Read again each day; the same revision re-checks nothing.
  third.advance('P1D');
  await third.waitForAudit((r) => operations(r, 'claims.getPolicy').some((x) => x.at === '2026-11-04T12:00:00Z'), 'the daily read');
  const all = await third.auditAll();
  assert.equal(ruleFirings(all, 'recheckWhenPolicyChanges').length, 2);
});

test('permissions: reminders declined, the claims permission declined, and a narrowed rate', async (t) => {
  // Without reminders the claim still settles; the notification fails quietly.
  const quiet = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: sampleWithClaim('CLM-20431') });
  await turnOn(quiet.page, 'reminders', 'none');
  let agent = await quiet.agent();
  await file(agent, [receipt('cab')]);
  assert.equal(code(await submit(quiet, agent, true)), 'ok');
  assert.equal(code(await agent.call('refreshClaims')), 'ok');
  assert.equal((await statuses(agent))['cab'], 'paid');
  const notice = operations(await quiet.audit(), 'notify.send');
  assert.equal(notice.length, 1);
  assert.equal(notice[0]!.error?.code, 'grant.denied');

  const refused = await start(t, { example: 'expense-agent', approve: { fileClaims: false }, allowFailure: true });
  assert.equal(refused.ready.ok, false);
  const status = await refused.page.waitForStatus(['declined']);
  assert.deepEqual((status['declined'] as { requests: { key: string }[] }).requests.map((r) => r.key), ['fileClaims']);

  const narrowed = await start(t, { example: 'expense-agent', clock: START, agent: true, approve: { followClaims: { rate: { count: 1, per: 'P1D' } } } });
  agent = await narrowed.agent();
  assert.equal(code(await agent.call('refreshClaims')), 'ok');
  assert.equal(code(await agent.call('refreshClaims')), 'grant.rateLimited');
  assert.deepEqual(
    operations(await narrowed.audit(), 'claims.listClaims').map((r) => r.error?.code ?? r.outcome),
    ['ok', 'grant.rateLimited'],
  );
});

test('what persists across a restart', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  let agent = await app.agent();
  await file(agent, [receipt('cab'), receipt('dinner', { category: 'meals', amount: 75 })]);
  assert.equal(code(await agent.call('justifyExpense', { reference: 'dinner', justification: 'Dinner with the Acme team' })), 'ok');
  assert.equal(code(await submit(app, agent, true)), 'ok');
  const before = await agent.read('expenses');
  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'nothing is asked again');
  agent = await again.agent();
  assert.deepEqual(await agent.read('expenses'), before);
  assert.deepEqual(((await agent.read('knownClaims')) as { id: string }[]).map((c) => c.id), ['CLM-20612']);
  const grants = (await again.audit()).filter((r) => r.kind === 'grant.delegate');
  assert.equal(grants.length, 1, "the agent's access from the first run is reused");
  // The review flow carried on where it was: a submitted expense can no longer be withdrawn.
  assert.equal(code(await agent.call('withdrawExpense', { reference: 'cab' })), 'action.forbidden');
});

test('every outside effect is in the audit log, with the grant used and the call that caused it', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: sampleWithClaim('CLM-20431') });
  await turnOn(app.page, 'reminders');
  const agent = await app.agent();
  await file(agent, [receipt('cab')]);
  assert.equal(code(await submit(app, agent, true)), 'ok');
  assert.equal(code(await agent.call('refreshClaims')), 'ok');
  const records = await app.audit();
  const effects = operations(records);
  assert.deepEqual(
    effects.map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${r.principal?.kind} ${r.outcome}`),
    ['claims.getPolicy app ok', 'claims.submitClaim agent ok', 'claims.listClaims agent ok', 'notify.send agent ok'],
  );
  const byId = new Map(records.map((r) => [r.id, r]));
  for (const e of effects) {
    assert.equal(typeof e.data?.['grant'], 'string');
    if (e.principal?.kind !== 'agent') continue;
    let r: AuditRecord | undefined = e;
    while (r?.cause !== undefined && byId.has(r.cause)) r = byId.get(r.cause);
    assert.equal(r?.kind, 'action', 'traced back to the agent call');
    assert.equal(r?.surface, 'agent');
  }
});

test("the person's screen: the figures, the expenses, one opened beside the list with its problems, a reason given and one withdrawn", async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const page = app.page;
  assert.deepEqual(page.titles(), ['Expenses']);
  assert.ok(page.shows(/^Nothing filed yet\./));
  await file(await app.agent(), [receipt('cab', { merchant: 'Cab Co' }), receipt('dinner', { category: 'meals', amount: 75, merchant: 'Bistro' }), receipt('lunch', { category: 'meals', amount: 20, merchant: 'Cafe', date: '2026-11-02' })]);
  await page.waitForText('Bistro | flagged | 75 | 2026-11-01');
  assert.deepEqual(['Ready to claim', 'Need a reason', 'On a claim', 'File by'].map((l) => page.get({ control: 'stat', text: l }).props['value']), [40, 1, 0, 'Nov 5, 2026']);
  assert.ok(page.shows('Needs a reason') && page.shows('Ready to claim'), 'status as a badge in words');

  await page.select(/^Bistro \|/);
  await page.waitForView('expense');
  assert.equal(page.titles()[1], 'Bistro');
  for (const text of ['Meals', '$75.00', 'November 1, 2026', 'now, by your agent', 'Not claimed yet']) assert.ok(page.shows(text), text);
  assert.ok(page.shows('Over the per-item limit of 60 USD for meals. A receipt is required at this amount.'));
  await typeIn(page, 'Why should it still be paid?', 'too short');
  await page.submit({ control: 'form', text: 'Reason for paying it' });
  assert.equal(await statuses(await app.agent()).then((s) => s['dinner']), 'flagged', 'a reason of fewer than ten characters is refused');
  await typeIn(page, 'Why should it still be paid?', 'Dinner with the Acme team');
  assert.deepEqual(await page.submit({ control: 'form', text: 'Reason for paying it' }), { ok: true });
  await page.waitForText('Bistro | ready | 75 | 2026-11-01');
  await page.waitFor((p) => p.get({ control: 'stat', text: 'Ready to claim' }).props['value'] === 115, 'the dinner to count');

  await page.select(/^Cafe \|/);
  await page.waitFor((p) => p.titles()[1] === 'Cafe', 'the lunch beside the list');
  assert.deepEqual(await page.press({ control: 'button', text: 'Withdraw' }), { ok: true });
  await page.waitForText(/^Cafe \| withdrawn \|/);
  const records = await app.audit();
  const justified = records.find((r) => r.kind === 'action' && r.data?.['action'] === 'justifyExpense' && r.outcome === 'ok' && r.data?.['phase'] === 'result');
  assert.equal(justified?.principal?.kind, 'person', 'the person gave the reason themselves');
});

test('a receipt filed by hand, and a claim filed from the page, which asks in place before anything is sent', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const page = app.page;
  assert.equal(page.find({ control: 'button', text: 'File a claim' }), undefined, 'nothing to claim yet');
  await page.press({ control: 'button', text: 'File a receipt' });
  await page.waitForView('fileReceipt');
  await typeIn(page, 'Merchant', 'Rail Co');
  await typeIn(page, 'Amount', 18);
  await typeIn(page, 'Date on the receipt', '2026-11-02');
  await typeIn(page, 'Category', 'groundTransport');
  await typeIn(page, 'What it was for', 'Train to the Acme office');
  // The person is told what filing did, as the agent is.
  assert.deepEqual(await page.submit(), { ok: true, done: { message: 'Receipt filed and ready for the next claim.', by: 'app' } });
  await page.waitForText(/^Rail Co \| ready \| 18 \| 2026-11-02$/);
  const agent = await app.agent();
  const filed = [...(await expenses(agent)).values()][0]!;
  assert.deepEqual([filed['filedVia'], filed['filedBy'], filed['purpose']], ['visual', app.running.people[0]!.id, 'Train to the Acme office']);

  await page.press({ control: 'button', text: 'File a claim' });
  await page.waitForView('claim');
  await typeIn(page, 'What was it all for?', 'Acme visit');
  const pressed = page.submit({ control: 'form', text: 'Claim' });
  const ask = await page.nextQuestion();
  assert.equal(ask.kind, 'event', 'asked at the control that was pressed');
  assert.equal(ask.action, 'submitClaim');
  assert.equal(operations(await app.audit(), 'claims.submitClaim').length, 0, 'nothing is sent before the answer');
  assert.deepEqual(await ask.answer(true), { ok: true });
  assert.deepEqual(await pressed, { ok: true });
  await page.waitForText(/^Rail Co \| submitted \|/);
  const sent = operations(await app.audit(), 'claims.submitClaim');
  assert.deepEqual(sent.map((r) => [r.principal?.kind, r.outcome]), [['person', 'ok']]);
});

test('App info: the owner reads what their agent did, in full', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  await file(await app.agent(), [receipt('cab')]);
  const records = await app.page.activity();
  const call = records.find((r) => r.kind === 'action' && r.data?.['action'] === 'fileExpenses' && r.data?.['phase'] === 'invoke');
  assert.equal(call?.outline, undefined, 'in full');
  assert.equal(call?.principal?.kind, 'agent');
  assert.equal(call?.principal?.onBehalfOf?.id, app.running.people[0]!.id);
  assert.ok(Array.isArray((call?.data?.['input'] as { receipts?: unknown[] }).receipts));
  const perms = await app.page.permissions();
  assert.ok(perms.filter((p) => p.required).every((p) => p.status === 'held' && p.allowedBy?.you === true));
});

test('reminders are asked of the person the first time one is needed: here, when the claim the agent follows is paid', async (t) => {
  // The agent acts while the person's page is open, so the person is asked there and the agent's call waits.
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: sampleWithClaim('CLM-20431'), prompts: 'test' });
  assert.equal((await app.page.permissions()).find((p) => p.key === 'reminders')?.status, 'unanswered', 'not asked as the app opened');
  const agent = await app.agent();
  await file(agent, [receipt('cab')]);
  assert.equal(code(await submit(app, agent, true)), 'ok');
  let settled = false;
  const refreshed = agent.call('refreshClaims').finally(() => (settled = true));
  const asked = await app.page.review();
  assert.equal(asked.moment, 'call', 'the small prompt at the act, not the sheet');
  assert.deepEqual(asked.requests.map((r) => [r.key, r.raw['reason']]), [['reminders', 'Remind you before the filing deadline and tell you when a claim is paid or refused.']]);
  assert.equal(settled, false, "the agent's call waits for the person's answer");
  assert.equal(operations(await app.audit(), 'notify.send').length, 0, 'nothing is sent before the answer');
  assert.equal(await asked.answer('all'), 204);
  assert.equal(code(await refreshed), 'ok');
  assert.equal((await statuses(agent))['cab'], 'paid');
  assert.deepEqual(operations(await app.audit(), 'notify.send').map((r) => r.error?.code ?? r.outcome), ['ok']);
  assert.equal((await app.page.permissions()).find((p) => p.key === 'reminders')?.status, 'held');
});

test('reminders declined at the prompt: the claim still settles, nothing is sent, and the next reminder is not asked about', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: sampleWithClaim('CLM-20431'), prompts: 'test' });
  const agent = await app.agent();
  await file(agent, [receipt('cab'), receipt('dinner', { category: 'meals', amount: 75, date: '2026-11-02' })]);
  assert.equal(code(await submit(app, agent, true)), 'ok');
  const refreshed = agent.call('refreshClaims');
  const asked = await app.page.review();
  assert.deepEqual(asked.requests.map((r) => r.key), ['reminders']);
  assert.equal(await asked.answer('none'), 204);
  assert.equal(code(await refreshed), 'ok');
  assert.equal((await statuses(agent))['cab'], 'paid');
  assert.equal((await app.page.permissions()).find((p) => p.key === 'reminders')?.status, 'declined');
  // The deadline reminder the next day needs the same permission: it is not asked again and is not sent.
  app.advance('P1D');
  await agent.waitForEvent('deadlineApproaching');
  const records = await app.waitForAudit((r) => operations(r, 'notify.send').length === 2, 'the deadline reminder tried');
  assert.deepEqual(operations(records, 'notify.send').map((r) => r.error?.code ?? r.outcome), ['grant.denied', 'grant.denied']);
  assert.equal(app.page.reviews().length, 0);
});

test('the agent hears what filing did, after the output: ready for the next claim, or outside the policy', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const agent = await app.agent();
  const ready = await agent.call('fileExpenses', { receipts: [receipt('taxi')] });
  assert.equal(ready.ok && ready.said, 'Receipt filed and ready for the next claim.');
  const flagged = await agent.call('fileExpenses', { receipts: [receipt('dinner', { category: 'meals', amount: 75, merchant: 'Bistro' })] });
  assert.equal(flagged.ok && flagged.said, 'Receipt filed. It is outside the policy and needs your reason.');
  const two = await agent.call('fileExpenses', { receipts: [receipt('bus'), receipt('lunch', { category: 'meals', amount: 75, merchant: 'Cafe', date: '2026-11-02' })] });
  assert.equal(two.ok && two.said, '2 receipts filed, 1 of them outside the policy.');
});

// The example's own sample: its demonstration expense system keeps each claim filed and reviews it on the clock.

/** The day the sample's dates were written for. */
const SAMPLE_DAY = '2026-11-13T12:00:00Z';

interface Claim {
  id: string;
  status: string;
  submittedAt: string;
  total: number;
  references: string[];
}

test("the example's own sample: two claims filed with different lines are each a claim of their own, with their own totals, listed with the earlier ones", async (t) => {
  const app = await startApp(t, { example: EXAMPLE, clock: SAMPLE_DAY, agent: true });
  const agent = await app.agent();
  await file(agent, [receipt('cab', { amount: 23.4 })]);
  const first = await submit(app, agent, true, 'Airport run');
  assert.equal(code(first), 'ok');
  await file(agent, [receipt('dinner', { category: 'meals', amount: 21.25 }), receipt('lunch', { category: 'meals', amount: 15.5, date: '2026-11-02' })]);
  const second = await submit(app, agent, true, 'Customer visit');
  assert.equal(code(second), 'ok');
  const claims = [first, second].map((r) => (r.ok ? r.value : null) as Claim);
  assert.deepEqual(claims.map((c) => [c.id, c.status, c.total, c.references]), [
    ['CLM-20578', 'submitted', 23.4, ['cab']],
    ['CLM-20579', 'submitted', 36.75, ['dinner', 'lunch']],
  ], 'each its own id, in the form of the earlier ones, and the total of its own lines');
  assert.deepEqual([...(await expenses(agent)).values()].map((e) => [e.reference, e.status, e.claimId]), [
    ['cab', 'submitted', 'CLM-20578'],
    ['dinner', 'submitted', 'CLM-20579'],
    ['lunch', 'submitted', 'CLM-20579'],
  ]);
  // Asked again, the expense system lists both with the claims filed before them, newest first.
  assert.equal(code(await agent.call('refreshClaims')), 'ok');
  const known = (await agent.read('knownClaims')) as Claim[];
  assert.deepEqual(known.map((c) => [c.id, c.total]), [
    ['CLM-20579', 36.75],
    ['CLM-20578', 23.4],
    ['CLM-20577', 186.45],
    ['CLM-20498', 129],
    ['CLM-20431', 412.8],
  ]);
  // Kept across a restart of the host.
  const again = await app.restart();
  const later = await again.agent();
  assert.equal(code(await later.call('refreshClaims')), 'ok');
  assert.deepEqual(((await later.read('knownClaims')) as Claim[]).slice(0, 2).map((c) => c.id), ['CLM-20579', 'CLM-20578']);
});

test("the example's own sample: a claim is approved a minute after filing and paid a minute later, and the person's list of notifications holds the app's notice", async (t) => {
  const app = await startApp(t, { example: EXAMPLE, clock: SAMPLE_DAY, agent: true });
  await turnOn(app.page, 'reminders');
  const agent = await app.agent();
  await file(agent, [receipt('cab', { amount: 23.4 })]);
  assert.equal(code(await submit(app, agent, true)), 'ok');
  app.advance('PT1M');
  await app.waitForAudit((r) => r.some((x) => x.kind === 'event' && x.data?.['event'] === 'claimUpdated'), 'the claim approved');
  assert.equal((await statuses(agent))['cab'], 'submitted', 'approved is not settled yet');
  app.advance('PT1M');
  await agent.waitForEvent('claimSettled');
  assert.equal((await statuses(agent))['cab'], 'paid');
  let notices = await app.page.notifications();
  for (let i = 0; i < 100 && notices.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 20));
    notices = await app.page.notifications();
  }
  assert.deepEqual(notices.map((n) => [n.title, n.body]), [['Expense claim paid', 'Your claim for 23.4 USD was paid.']]);
  const records = await app.audit();
  assert.deepEqual(operations(records, 'notify.send').map((r) => r.outcome), ['ok']);
  assert.equal(operations(records, 'claims.listClaims').length, 0, 'the event told the app; nothing had to ask');
});

test("the example's own sample a year and a few days later: the claims filed before are still inside the period the app lists", async (t) => {
  const app = await startApp(t, { example: EXAMPLE, clock: '2027-11-17T12:00:00Z', agent: true });
  const agent = await app.agent();
  assert.equal(code(await agent.call('refreshClaims')), 'ok');
  const records = await app.audit();
  assert.deepEqual(operations(records, 'claims.listClaims')[0]?.data?.['input'], { since: '2027-05-21' }, 'the last 180 days');
  // 52 whole weeks later: each claim keeps its weekday and its distance from the others.
  assert.deepEqual(((await agent.read('knownClaims')) as Claim[]).map((c) => [c.id, c.status, c.submittedAt]), [
    ['CLM-20577', 'submitted', '2027-11-03T09:30:11Z'],
    ['CLM-20498', 'rejected', '2027-10-19T13:02:55Z'],
    ['CLM-20431', 'paid', '2027-10-02T16:12:40Z'],
  ]);
});
