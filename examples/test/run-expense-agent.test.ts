/**
 * Expense filing, driven end to end through the reference host. The app has
 * no screen: the agent does the work over MCP, the page only answers the
 * permission review and the confirmations, and a manual clock runs the
 * unattended checks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exampleSample, operations, start, withoutAnswers } from './drive.ts';
import type { Agent, AuditRecord, CallResult, Driven } from './drive.ts';

const START = '2026-11-03T12:00:00Z';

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

/** Calls submitClaim and answers the confirmation the page is asked. */
async function submit(app: Driven, agent: Agent, yes: boolean, purpose = 'Customer visit'): Promise<CallResult> {
  const call = agent.call('submitClaim', { purpose });
  const ask = await app.page.nextConfirmation();
  assert.equal(ask.action, 'submitClaim');
  await ask.answer(yes);
  return call;
}

/** A sample whose submitClaim answers with the given claim id, so a later listClaims reports it. */
function sampleWithClaim(id: string): Record<string, Record<string, unknown>> {
  const s = exampleSample('expense-agent');
  (s['claims']!['submitClaim'] as { id: string }).id = id;
  return s;
}

function ruleFirings(records: AuditRecord[], rule: string): AuditRecord[] {
  return records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === rule && r.data?.['phase'] === 'fire');
}

test('there is no screen, and the agent sees exactly what the agent surface lists', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  assert.equal(app.page.view, null, 'no visual surface');
  assert.deepEqual(
    app.reviewed.map((r) => [r.key, r.required]),
    [
      ['readPolicy', true],
      ['followClaims', true],
      ['fileClaims', true],
      ['reminders', false],
      ['unattended', false],
    ],
  );
  const agent = await app.agent();
  assert.match(agent.client.getInstructions() ?? '', /Only call submitClaim when the user asks to file the claim/);
  // The host adds host_add_file, by which the agent hands over a receipt file, because fileExpenses takes one.
  assert.deepEqual(await agent.tools(), ['fileExpenses', 'host_add_file', 'justifyExpense', 'recheckPolicy', 'refreshClaims', 'submitClaim', 'withdrawExpense']);
  const listed = ['policy', 'openExpenses', 'findings', 'flagged', 'ready', 'readyTotal', 'nextDeadline', 'knownClaims', 'expenses'];
  assert.deepEqual(await agent.resources(), [...listed, 'audit', 'events', 'manifest', 'report'].sort());
  assert.equal(((await agent.read('policy')) as { version: string }).version, '2026.10');
  assert.equal(await agent.read('nextDeadline'), '2026-11-05');
  assert.equal(await agent.read('readyTotal'), 0);
  assert.deepEqual(await agent.read('knownClaims'), []);
  for (const hidden of ['limits', 'claimsCheckedAt', 'lastDeadlineReminder']) {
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
  for (const ref of ['dinner', 'lunch', 'supper', 'euros', 'pens-again']) assert.equal(filed.get(ref)!.status, 'flagged', ref);
  // Each receipt is checked as soon as it is added, so the first of a pair is checked alone (see the next test).
  assert.deepEqual(problems('lunch'), ['A receipt is required at this amount.']);
  assert.equal(filed.get('pens')!.status, 'ready');

  // Each expense records who filed it, for whom, through which surface and against which policy.
  const e = filed.get('within')!;
  assert.deepEqual(
    { filedBy: e['filedBy'], onBehalfOf: e['onBehalfOf'], filedVia: e['filedVia'], policyVersion: e['policyVersion'], filedAt: e['filedAt'], checkedAt: e['checkedAt'], receipt: e.receipt },
    { filedBy: 'local-agent', onBehalfOf: 'local-user', filedVia: 'agent', policyVersion: '2026.10', filedAt: START, checkedAt: START, receipt: null },
  );
  assert.deepEqual(((await agent.read('ready')) as Expense[]).map((x) => x.reference), ['within', 'pens']);
  assert.equal(((await agent.read('flagged')) as Expense[]).length, 5);
  assert.equal(await agent.read('readyTotal'), 60);
  assert.equal(((await agent.read('findings')) as unknown[]).length, 7);

  await agent.waitFor(async () => (await agent.events()).filter((x) => x === 'expenseFiled').length === 7, 'seven expenseFiled events');
  assert.equal((await agent.events()).filter((x) => x === 'flow:review').length, 7);
  const records = await app.audit();
  const moves = records.filter((r) => r.kind === 'flow').map((r) => `${String(r.data?.['key'])}:${String(r.data?.['from'])}>${String(r.data?.['to'])}`);
  assert.ok(moves.includes('within:filed>ready'));
  assert.ok(moves.includes('dinner:filed>flagged'));
});

test('two receipts that look alike are both flagged when filed together', { todo: 'definition: fileExpenses checks each receipt right after appending it, so the first of a pair is checked before the second exists' }, async (t) => {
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
  assert.deepEqual(await statuses(agent), { within: 'ready', dinner: 'flagged', personal: 'flagged', cab: 'ready', 'cab-copy': 'flagged' });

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
  await file(agent, [receipt('cab'), receipt('dinner', { category: 'meals', amount: 40, receipt: image }), receipt('lavish', { category: 'meals', amount: 300 })]);
  assert.deepEqual((await expenses(agent)).get('dinner')!.receipt, image, 'the expense holds the reference the host issued');
  assert.deepEqual(await statuses(agent), { cab: 'ready', dinner: 'ready', lavish: 'flagged' });

  // A refused guard never asks the person.
  const asked = (): number => app.log.filter((l) => l.startsWith('asking the person to confirm')).length;
  assert.equal(code(await agent.call('submitClaim', { purpose: '   ' })), 'action.forbidden');
  assert.equal(asked(), 0);

  const call = agent.call('submitClaim', { purpose: 'Customer visit' });
  const ask = await app.page.nextConfirmation();
  assert.equal(ask.action, 'submitClaim');
  assert.deepEqual(ask.input, { purpose: 'Customer visit' });
  assert.equal(ask.principal.kind, 'agent', 'put to the person, naming the agent');
  assert.equal(ask.principal.onBehalfOf?.id, 'local-user');
  await ask.answer(false);
  const declined = await call;
  assert.equal(code(declined), 'action.forbidden');
  assert.match(!declined.ok ? declined.error.message : '', /not confirmed/);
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
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: sampleWithClaim('CLM-20431'), approve: { unattended: false } });
  const agent = await app.agent();
  await file(agent, [receipt('cab')]);
  assert.equal(code(await submit(app, agent, true)), 'ok');

  // No agent and no screen: nothing is open. Declined again, the six-hourly check does not run.
  const idle = await app.restart({ agent: false });
  assert.deepEqual(idle.reviewed.map((r) => r.key), ['unattended'], 'a declined request is asked again');
  idle.advance('PT6H');
  const quiet = await idle.auditAll();
  assert.equal(operations(quiet, 'claims.listClaims').length, 0);
  assert.equal(ruleFirings(quiet, 'pollClaims').length, 0);

  // With it, the check runs as the app and settles the claim.
  const unattended = await idle.restart({ agent: false, approve: 'all' });
  assert.deepEqual(unattended.reviewed.map((r) => r.key), ['unattended']);
  unattended.advance('PT6H');
  const records = await unattended.waitForAudit((r) => r.some((x) => x.kind === 'flow' && x.data?.['key'] === 'cab' && x.data?.['to'] === 'paid'), 'the claim to be settled');
  assert.equal(ruleFirings(records, 'pollClaims').length, 1);
  const list = operations(records, 'claims.listClaims');
  assert.equal(list.length, 1);
  assert.equal(list[0]!.principal?.kind, 'app');
});

test('the deadline reminder: once, a few days before the monthly deadline, and again the next month', async (t) => {
  const app = await start(t, { example: 'expense-agent', clock: START, agent: true });
  const agent = await app.agent();
  // The permissions given at the start, which the audit log keeps for the life of the instance.
  const granted = (await app.audit()).filter((r) => r.kind.startsWith('grant.') && r.at === START).map((r) => r.id);
  assert.ok(granted.length >= 5, 'every permission given at the start is recorded');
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
  const noPolicy = withoutAnswers(exampleSample('expense-agent'), 'claims.getPolicy');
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
  const second = await app.restart({ sample: exampleSample('expense-agent') });
  agent = await second.agent();
  await agent.waitFor(async () => (await statuses(agent))['cab'] === 'ready', 'the re-check');
  assert.equal((await expenses(agent)).get('cab')!['policyVersion'], '2026.10');
  let records = await second.audit();
  assert.equal(ruleFirings(records, 'recheckWhenPolicyChanges').length, 1);
  await file(agent, [receipt('dinner', { category: 'meals', amount: 75 })]);
  assert.equal(code(await agent.call('justifyExpense', { reference: 'dinner', justification: 'Dinner with the Acme team' })), 'ok');

  // A stricter revision: an unjustified ready expense is flagged again, a justified one stays ready.
  const stricter = exampleSample('expense-agent');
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
  const quiet = await start(t, { example: 'expense-agent', clock: START, agent: true, sample: sampleWithClaim('CLM-20431'), approve: { reminders: false } });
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
  assert.match(String(refused.page.headless.status?.['message']), /fileClaims was declined/);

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
