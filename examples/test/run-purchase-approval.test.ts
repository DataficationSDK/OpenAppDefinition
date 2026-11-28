/**
 * Purchase approvals, driven end to end through the reference host, with the
 * people of one team sharing one instance, each at their own address: Dmitri
 * (in finance, who installs the app and answers its permission sheet), Sam,
 * who asks to buy things, Marisol, at the top of the sample directory and
 * the manager of Sam and Dmitri, and Aisha, a second member of finance,
 * whom Dmitri manages. A request moves from one page to the next; what each
 * person sees and may do follows their role and their place on the request.
 * A manual clock runs the three-day escalation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { causes, operations, start } from './drive.ts';
import type { Agent, AuditRecord, CallResult, Driven, Page, PersonOption, StartOptions } from './drive.ts';

const EXAMPLE = 'purchase-approval';
const START = '2026-11-13T12:00:00Z';

const DMITRI = { id: 'u-0177', name: 'Dmitri Holt' };
const MARISOL = { id: 'u-0412', name: 'Marisol Vega' };
const SAM = { id: 'u-0388', name: 'Sam Ortiz' };
const AISHA = { id: 'u-0219', name: 'Aisha Bello', roles: ['finance'] };
/** The owner first; the owner holds every declared role, finance among them. */
const TEAM: PersonOption[] = [DMITRI, MARISOL, SAM, AISHA];

interface Request {
  id: string;
  title: string;
  amount: number;
  status: string;
  requesterId: string;
  managerId: string | null;
  escalatedTo: string | null;
  history: { at: string; by: string; action: string; note: string }[];
  [key: string]: unknown;
}

function code(r: CallResult | { ok: boolean; error?: { code: string } }): string {
  return r.ok ? 'ok' : (r as { error: { code: string } }).error.code;
}

async function team(t: Parameters<typeof start>[0], more: Partial<StartOptions> = {}): Promise<Driven> {
  return start(t, { example: EXAMPLE, clock: START, people: TEAM, ...more });
}

/** Fills the new request form on a person's page and submits it. */
async function ask(page: Page, title: string, amount: number, more: { vendor?: string; description?: string } = {}): Promise<void> {
  await page.press({ control: 'button', text: 'New request' });
  await page.waitForView('newRequest');
  await page.input({ control: 'textInput', text: 'What do you want to buy?' }, title);
  await page.input({ control: 'numberInput' }, amount);
  await page.input({ control: 'textInput', text: 'Vendor' }, more.vendor ?? 'Acme');
  await page.input({ control: 'choice', text: 'Category' }, 'equipment');
  if (more.description !== undefined) await page.input({ control: 'textInput', text: 'Why is it needed?' }, more.description);
  await page.waitFor((p) => p.get({ control: 'numberInput' }).props['value'] === amount, 'the amount to be typed');
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitFor((p) => !p.views.includes('newRequest') && p.shows(new RegExp(`^${title} \\|`)), `${title} in the list`);
}

/** Opens a request beside the list, from the table with this label. */
async function open(page: Page, table: string, title: string): Promise<void> {
  await page.waitFor((p) => p.findAll({ control: 'table', text: table }).length > 0 && p.shows(new RegExp(`^${title} \\|`)), `${title} in ${table}`);
  assert.deepEqual(await page.select(new RegExp(`^${title} \\|`), { control: 'table', text: table }), { ok: true });
  await page.waitFor((p) => p.views.includes('request') && p.titles().at(-1) === title, `${title} beside the list`);
}

/** Types a note and presses a decision button; `answer` answers the question asked at the button. */
async function decide(page: Page, button: 'Approve' | 'Send back for changes' | 'Decline', note: string, answer?: boolean): Promise<CallResult | { ok: boolean }> {
  await page.input({ control: 'textInput', text: 'Note' }, note);
  await page.waitFor((p) => p.get({ control: 'textInput', text: 'Note' }).props['value'] === note, 'the note to be typed');
  const pressed = page.press({ control: 'button', text: button }, 8000);
  if (answer !== undefined) {
    const q = await page.nextQuestion();
    assert.deepEqual([q.kind, q.key], ['event', page.get({ control: 'button', text: button }).key], 'asked at the button');
    await q.answer(answer);
  }
  return pressed;
}

/** The requests as an agent reads them. */
async function requests(agent: Agent): Promise<Request[]> {
  return (await agent.read('requests')) as Request[];
}

async function byTitle(agent: Agent, title: string): Promise<Request> {
  const r = (await requests(agent)).find((x) => x.title === title);
  if (r === undefined) throw new Error(`no request titled ${title}`);
  return r;
}

/** The notices sent to someone, in order: to whom, what, by whom and how it went. */
function sendTo(records: AuditRecord[]): { to: string; title: string; by: string; outcome: string; urgency?: string }[] {
  return operations(records, 'notify.sendTo').map((r) => {
    const input = r.data?.['input'] as { to: string; title: string; urgency?: string };
    return { to: input.to, title: input.title, by: String(r.principal?.id), outcome: r.error?.code ?? r.outcome, ...(input.urgency === undefined || input.urgency === 'normal' ? {} : { urgency: input.urgency }) };
  });
}

function status(page: Page, title: string): string | undefined {
  const line = page.text().split('\n').find((l) => l.startsWith(`${title} | `));
  return line?.split(' | ')[1];
}

// Opening

test('opens for the owner: three required permissions in one sheet, sections by role, and the agent’s tools', async (t) => {
  const app = await team(t, { agent: { for: SAM.id } });
  assert.deepEqual(app.reviewed.map((r) => [r.key, r.required, r.raw['where'] ?? null, r.raw['rate'] ?? null]), [
    ['lookUpPeople', true, '!has(input.text)', { count: 500, per: 'P1D' }],
    ['notifyApprovers', true, null, { count: 200, per: 'P1D' }],
    ['escalateUnattended', true, null, null],
  ], 'asked together, as the app opens, of the owner alone');
  assert.deepEqual(app.page.sections(), ['Your requests', 'Finance'], 'the owner holds finance');
  const sam = await app.pageOf(SAM.id);
  assert.deepEqual(sam.sections(), ['Your requests'], 'Finance is offered only to members of finance');
  assert.equal(sam.reviews().length, 0, 'a member is asked nothing');
  assert.equal((await sam.headless.session!.chooseSection('finance')).ok, false, 'and cannot be chosen by a member');
  const aisha = await app.pageOf(AISHA.id);
  assert.deepEqual(aisha.sections(), ['Your requests', 'Finance']);
  assert.ok(sam.shows("Requests over $500 need your manager's approval, then finance's. Anything at or under it is approved at once."));
  assert.ok(sam.shows(/^You have not asked to buy anything yet\./));
  assert.equal(sam.shows('Waiting for your decision'), false);

  const agent = await app.agent();
  assert.deepEqual(await agent.tools(), ['approveRequest', 'editDraft', 'host_changes', 'myQueue', 'rejectRequest', 'requestPurchase', 'sendBackRequest', 'setApprovalLimit', 'submitRequest', 'withdrawRequest']);
  assert.deepEqual((await app.page.people()).map((p) => p.id).sort(), TEAM.map((p) => p.id).sort(), 'the owner reads everyone');
});

test('a member’s page opened before the owner answered the sheet waits, cannot answer it, and opens by itself', async (t) => {
  const app = await team(t, { approve: 'later' });
  const sam = await app.pageOf(SAM.id, undefined, { wait: 'connected' });
  const waiting = await sam.waitForStatus(['waiting']);
  assert.equal(waiting['owner'], DMITRI.name, 'the page says who sets it up');
  const sheet = await app.page.review();
  assert.equal(sam.reviews().length, 0, 'the member is never shown the owner’s sheet');
  assert.equal(await sam.headless.answer(sheet.id, Object.fromEntries(sheet.requests.map((r) => [r.key, {}]))), 409, 'and cannot answer it');
  assert.equal(await sheet.answer('all'), 204);
  assert.equal((await app.opened()).ok, true);
  await sam.waitForStatus(['ready']);
  await sam.headless.ready();
  assert.ok(sam.shows('New request'));
});

// Asking and deciding

test('at or under the limit a request is approved at once, and the form checks what is typed', async (t) => {
  const app = await team(t);
  const sam = await app.pageOf(SAM.id);
  await sam.press({ control: 'button', text: 'New request' });
  await sam.waitForView('newRequest');
  assert.equal(code(await sam.submit()), 'action.invalidInput', 'nothing typed');
  assert.equal(code(await sam.input({ control: 'numberInput' }, 0)), 'action.invalidInput', 'nothing to pay');
  await sam.input({ control: 'numberInput' }, 900);
  await sam.waitForText(/^This is over the approval limit, so it will go to your manag/);
  await sam.cancel();
  await sam.waitFor((p) => !p.views.includes('newRequest'), 'the form to close');
  await ask(sam, 'Keyboard', 120);
  assert.equal(status(sam, 'Keyboard'), 'approved');
  assert.ok(sam.shows('Approved'));
  await open(sam, 'Your purchase requests', 'Keyboard');
  assert.ok(sam.shows(/At or under the limit of 500 USD, so it is approved without review\./));
  assert.deepEqual(sendTo(await app.audit()), [], 'nobody needs telling');
});

test('Sam asks, Marisol sends it back, Sam corrects it, Marisol approves, and finance decides', async (t) => {
  const app = await team(t, { agent: { for: SAM.id } });
  const sam = await app.pageOf(SAM.id);
  const marisol = await app.pageOf(MARISOL.id);
  const dmitri = app.page;
  await ask(sam, 'Laptop', 1200, { description: 'The old one is failing.' });
  assert.equal(status(sam, 'Laptop'), 'managerReview');
  assert.ok(sam.shows('With your manager'));
  await marisol.waitForText(/^Laptop \| 1200 \| Sam Ortiz \|/);
  assert.equal(dmitri.shows(/^Laptop \|/), false, 'not waiting for Dmitri yet');
  assert.deepEqual(sendTo(await app.audit()).map((n) => [n.to, n.title, n.by, n.outcome]), [[MARISOL.id, 'Purchase request from Sam Ortiz', SAM.id, 'ok']], 'the manager is told');
  // The host's own notifications keep it for her, from Sam, and nobody else is sent it.
  const told = await marisol.notifications();
  assert.deepEqual(told.map((n) => [n.title, n.from]), [['Purchase request from Sam Ortiz', SAM.name]], 'kept in her list of notifications');
  assert.deepEqual(await dmitri.notifications(), []);

  // Sam sees his request but is not offered the decision.
  await open(sam, 'Your purchase requests', 'Laptop');
  assert.equal(sam.find({ control: 'button', text: 'Approve' }), undefined);
  await sam.back();

  await open(marisol, 'Requests waiting for your decision', 'Laptop');
  for (const text of ['Sam Ortiz', 'Marisol Vega', '$1,200', 'The old one is failing.']) assert.ok(marisol.shows(text), text);
  await decide(marisol, 'Send back for changes', '');
  await marisol.waitForText('That did not work');
  assert.equal(status(sam, 'Laptop'), 'managerReview', 'sending back needs a note');
  assert.deepEqual(await decide(marisol, 'Send back for changes', 'Please add the model and a second quote.'), { ok: true });
  await sam.waitFor((p) => status(p, 'Laptop') === 'draft', 'the request back with Sam');

  await open(sam, 'Your purchase requests', 'Laptop');
  assert.ok(sam.shows(/Please add the model and a second quote\./));
  await sam.press({ control: 'button', text: /^Change/ });
  await sam.waitForView('editRequest');
  await sam.input({ control: 'textInput', text: 'What do you want to buy?' }, 'Laptop, 14 inch');
  await sam.waitFor((p) => p.get({ control: 'textInput', text: 'What do you want to buy?' }).props['value'] === 'Laptop, 14 inch', 'the new title');
  assert.deepEqual(await sam.submit(), { ok: true });
  await sam.waitFor((p) => !p.views.includes('editRequest'), 'the form to close');
  await open(sam, 'Your purchase requests', 'Laptop, 14 inch');
  assert.deepEqual(await sam.press({ control: 'button', text: /^Submit/ }), { ok: true });
  await sam.waitFor((p) => status(p, 'Laptop, 14 inch') === 'managerReview', 'the request with the manager again');

  await marisol.waitForText(/^Laptop, 14 inch \|/);
  await open(marisol, 'Requests waiting for your decision', 'Laptop, 14 inch');
  await decide(marisol, 'Approve', 'Fine.', false);
  assert.equal(status(sam, 'Laptop, 14 inch'), 'managerReview', 'she said no to her own question, and nothing moved');
  assert.deepEqual(await decide(marisol, 'Approve', 'Fine.', true), { ok: true });
  await sam.waitFor((p) => status(p, 'Laptop, 14 inch') === 'financeReview', 'the request with finance');

  assert.deepEqual(await dmitri.chooseSection('Finance'), { ok: true });
  await dmitri.waitForView('finance');
  await dmitri.waitForText(/^Laptop, 14 inch \|/);
  assert.equal(dmitri.get({ control: 'stat', text: 'Waiting for a decision' }).props['value'], 1);
  await open(dmitri, 'All requests waiting for a decision', 'Laptop, 14 inch');
  assert.deepEqual(await decide(dmitri, 'Approve', 'Ordered.', true), { ok: true });
  await sam.waitFor((p) => status(p, 'Laptop, 14 inch') === 'approved', 'the request approved');
  await dmitri.waitFor((p) => p.get({ control: 'stat', text: 'Approved this month' }).props['value'] === 1200, 'the month’s figure');

  const records = await app.audit();
  const moves = records.filter((r) => r.kind === 'flow').map((r) => `${String(r.data?.['from'])}>${String(r.data?.['to'])} by ${String(r.principal?.id)}`);
  assert.deepEqual(moves, [`draft>managerReview by ${SAM.id}`, `managerReview>draft by ${MARISOL.id}`, `draft>managerReview by ${SAM.id}`, `managerReview>financeReview by ${MARISOL.id}`, `financeReview>approved by ${DMITRI.id}`]);
  assert.ok(sendTo(records).some((n) => n.to === SAM.id && n.outcome === 'ok'), 'the requester is told');
  const agent = await app.agent();
  assert.deepEqual((await byTitle(agent, 'Laptop, 14 inch')).history.map((h) => [h.by, h.action]), [[SAM.id, 'submitted'], [MARISOL.id, 'sentBack'], [SAM.id, 'submitted'], [MARISOL.id, 'approved'], [DMITRI.id, 'approved']]);
});

test('what a member is refused: Sam cannot decide his own request, nor anyone set the limit without finance', async (t) => {
  const app = await team(t, { agent: { for: SAM.id } });
  const sam = await app.pageOf(SAM.id);
  await ask(sam, 'Monitor', 900);
  const agent = await app.agent();
  const monitor = await byTitle(agent, 'Monitor');
  const asked: string[] = [];
  for (const tool of ['approveRequest', 'sendBackRequest', 'rejectRequest']) {
    const call = agent.call(tool, { id: monitor.id, note: 'Looks fine to me.' });
    const q = await sam.nextQuestion(1500).catch(() => undefined);
    if (q !== undefined) {
      asked.push(tool);
      await q.answer(true);
    }
    const refused = await call;
    assert.equal(code(refused), 'action.refused', `${tool} for the requester`);
    assert.equal(!refused.ok && refused.error.message, 'This request is not waiting for a decision from you.');
  }
  assert.equal(code(await agent.call('setApprovalLimit', { threshold: 5000 })), 'action.forbidden', 'Sam is not in finance');
  assert.equal(((await agent.read('settings')) as { threshold: number }).threshold, 500);
  assert.deepEqual(asked, [], 'Sam is not asked to confirm a decision that is then refused');
});

test('finance cannot approve their own request: the decision is not offered to them, and another member of finance decides', async (t) => {
  const app = await team(t, { agent: { for: DMITRI.id } });
  const dmitri = app.page;
  await ask(dmitri, 'Projector', 700);
  const marisol = await app.pageOf(MARISOL.id);
  await open(marisol, 'Requests waiting for your decision', 'Projector');
  assert.deepEqual(await decide(marisol, 'Approve', '', true), { ok: true });
  await dmitri.chooseSection('Finance');
  await dmitri.waitForText(/^Projector \|/);
  await open(dmitri, 'All requests waiting for a decision', 'Projector');
  assert.equal(dmitri.find({ control: 'button', text: 'Approve' }), undefined, 'not offered to the requester');
  const agent = await app.agent();
  const call = agent.call('approveRequest', { id: (await byTitle(agent, 'Projector')).id });
  const q = await dmitri.nextQuestion(1500).catch(() => undefined);
  if (q !== undefined) await q.answer(true);
  assert.equal(code(await call), 'action.refused', 'nor to their agent');
  assert.equal(q, undefined, 'and Dmitri is not asked to confirm it first');
  const limit = await agent.call('setApprovalLimit', { threshold: 5000 });
  assert.equal(code(limit), 'action.forbidden', 'the limit is set by a person of finance, not by their agent');
  const aisha = await app.pageOf(AISHA.id);
  await aisha.chooseSection('Finance');
  await aisha.waitForText(/^Projector \|/);
  await open(aisha, 'All requests waiting for a decision', 'Projector');
  assert.deepEqual(await decide(aisha, 'Approve', 'Approved for the meeting room.', true), { ok: true });
  await dmitri.waitFor((p) => p.shows('Approved'), 'the decision');
  assert.equal((await byTitle(agent, 'Projector')).status, 'approved');
});

test('declining: a note is required, the person confirms at the button, and the requester is told why', async (t) => {
  const app = await team(t, { agent: { for: SAM.id } });
  const sam = await app.pageOf(SAM.id);
  const marisol = await app.pageOf(MARISOL.id);
  await ask(sam, 'Massage chair', 2500);
  await open(marisol, 'Requests waiting for your decision', 'Massage chair');
  // Declining needs a note. Whether she is asked first is checked at the end, so the rest is proved either way.
  await marisol.input({ control: 'textInput', text: 'Note' }, '');
  const pressed = marisol.press({ control: 'button', text: 'Decline' }, 8000);
  const askedFirst = await marisol.nextQuestion(1500).catch(() => undefined);
  if (askedFirst !== undefined) await askedFirst.answer(true);
  await pressed;
  await marisol.waitForText('That did not work');
  assert.equal(status(sam, 'Massage chair'), 'managerReview', 'a note is required');
  assert.deepEqual(await decide(marisol, 'Decline', 'Not a work expense.', true), { ok: true });
  await sam.waitFor((p) => status(p, 'Massage chair') === 'rejected', 'the request declined');
  assert.ok(sam.shows('Declined'));
  const told = sendTo(await app.audit()).filter((n) => n.to === SAM.id);
  assert.equal(told.length, 1);
  assert.equal((await byTitle(await app.agent(), 'Massage chair')).history.at(-1)?.note, 'Not a work expense.');
  assert.equal(askedFirst, undefined, 'a decline without a note is refused before she is asked to confirm it');
});

test('finance sends a request back, and the requester withdraws it from the draft', async (t) => {
  const app = await team(t, { agent: { for: SAM.id } });
  const sam = await app.pageOf(SAM.id);
  const marisol = await app.pageOf(MARISOL.id);
  await ask(sam, 'Desk lamp', 600);
  await open(marisol, 'Requests waiting for your decision', 'Desk lamp');
  await decide(marisol, 'Approve', '', true);
  const aisha = await app.pageOf(AISHA.id);
  await aisha.chooseSection('Finance');
  await aisha.waitForText(/^Desk lamp \|/);
  await open(aisha, 'All requests waiting for a decision', 'Desk lamp');
  assert.deepEqual(await decide(aisha, 'Send back for changes', 'Use the approved vendor list.'), { ok: true });
  await sam.waitFor((p) => status(p, 'Desk lamp') === 'draft', 'the request back with Sam');
  await open(sam, 'Your purchase requests', 'Desk lamp');
  assert.deepEqual(await sam.press({ control: 'button', text: 'Withdraw request' }), { ok: true });
  await sam.waitFor((p) => status(p, 'Desk lamp') === 'withdrawn', 'the request withdrawn');
  assert.equal(code(await (await app.agent()).call('submitRequest', { id: (await byTitle(await app.agent(), 'Desk lamp')).id })), 'action.forbidden', 'a withdrawn request is not submitted again');
});

// An agent for a person

test('an agent acts for one person: Sam’s agent asks for him, and Marisol’s agent sees her queue but cannot decide for her', async (t) => {
  // Asking is an act an agent may do for its person: the request is Sam's, and Sam sees it.
  const app = await team(t, { agent: { for: SAM.id } });
  const sam = await app.pageOf(SAM.id);
  const samsAgent = await app.agent();
  const filed = await samsAgent.call('requestPurchase', { title: 'Chair', amount: 650, vendor: 'Acme', category: 'equipment', submitNow: true });
  assert.equal(code(filed), 'ok', JSON.stringify(filed.ok ? '' : filed.error));
  const chair = await byTitle(samsAgent, 'Chair');
  assert.deepEqual([chair['requesterId'], chair['requesterName'], chair.managerId, chair.status], [SAM.id, SAM.name, MARISOL.id, 'managerReview']);
  await sam.waitFor((p) => status(p, 'Chair') === 'managerReview', 'Sam’s request on his page');
  const filing = (await app.audit()).find((r) => r.kind === 'action' && r.data?.['action'] === 'requestPurchase' && r.data?.['phase'] === 'invoke')!;
  assert.deepEqual([filing.principal?.kind, filing.principal?.onBehalfOf?.id], ['agent', SAM.id]);

  // Deciding is the person's own: Marisol's agent reads her queue, is refused before anything is asked, and is told why.
  const later = await app.restart({ agent: { for: MARISOL.id }, page: false });
  const marisol = await later.pageOf(MARISOL.id);
  const agent = await later.agent();
  assert.deepEqual(((await agent.call('myQueue')) as { ok: true; value: Request[] }).value.map((r) => r.title), ['Chair']);
  for (const [tool, note] of [['approveRequest', 'Fine by me.'], ['sendBackRequest', 'Pick a cheaper one.'], ['rejectRequest', 'One chair is enough.']] as const) {
    const refused = await agent.call(tool, { id: chair.id, note });
    assert.equal(code(refused), 'action.refused', tool);
    assert.equal(!refused.ok && refused.error.message, 'Only Marisol Vega can decide this request, at their own page. An agent cannot decide it for them.');
  }
  assert.equal(marisol.questions().length, 0, 'she was not asked to confirm a decision her agent may not make');
  assert.equal((await byTitle(agent, 'Chair')).status, 'managerReview', 'nothing moved');

  // She decides at her page.
  await open(marisol, 'Requests waiting for your decision', 'Chair');
  assert.deepEqual(await decide(marisol, 'Approve', 'Fine by me.', true), { ok: true });
  const approved = await byTitle(agent, 'Chair');
  assert.equal(approved.status, 'financeReview');
  assert.deepEqual([approved.history.at(-1)?.by, approved.history.at(-1)?.action], [MARISOL.id, 'approved']);
  const move = (await later.audit(marisol)).find((r) => r.kind === 'flow' && r.data?.['to'] === 'financeReview')!;
  assert.deepEqual([move.principal?.kind, move.principal?.id], ['person', MARISOL.id]);
});

// Time

test('three days without an answer escalates with nobody at a page, and the manager can still decide', async (t) => {
  const app = await team(t);
  await ask(await app.pageOf(SAM.id), 'Laptop', 1200);
  const idle = await app.restart({ page: false });
  assert.ok(idle.log.some((l) => /no page open/.test(l)), idle.log.join('\n'));
  idle.advance('PT71H59M');
  idle.advance('PT1M');
  const owner = await idle.pageOf(DMITRI.id);
  const records = await idle.waitForAudit((r) => r.some((x) => x.kind === 'flow' && x.data?.['to'] === 'escalated'), 'the escalation', 5000, owner);
  const escalation = records.find((r) => r.kind === 'flow' && r.data?.['to'] === 'escalated')!;
  assert.equal(escalation.at, '2026-11-16T12:00:00Z', 'exactly three days after submission');
  assert.equal(escalation.principal?.kind, 'app');
  assert.deepEqual(sendTo(records).filter((n) => n.title.startsWith('Reminder')).map((n) => [n.to, n.outcome]), [[MARISOL.id, 'ok']], 'the directory names nobody above her, so she is reminded');
  const marisol = await idle.pageOf(MARISOL.id);
  await open(marisol, 'Requests waiting for your decision', 'Laptop');
  assert.deepEqual(await decide(marisol, 'Approve', '', true), { ok: true });
  await owner.waitFor((p) => p.shows(/^Laptop \|/), 'the request with finance', 5000);
});

test('each person’s request goes to their own manager, the escalation to that manager’s manager, and the top of the directory goes straight to finance', async (t) => {
  const app = await team(t, { agent: { for: SAM.id } });
  const aisha = await app.pageOf(AISHA.id);
  await ask(aisha, 'Standing desk', 800);
  const marisol = await app.pageOf(MARISOL.id);
  await ask(marisol, 'Conference phone', 900);
  const agent = await app.agent();
  const desk = await byTitle(agent, 'Standing desk');
  assert.deepEqual([desk.managerId, desk['managerName'], desk.status], [DMITRI.id, DMITRI.name, 'managerReview'], 'Aisha’s manager is Dmitri');
  const phone = await byTitle(agent, 'Conference phone');
  assert.deepEqual([phone.managerId, phone.status], [null, 'financeReview'], 'nobody manages Marisol');
  assert.equal(phone.history.at(-1)?.note, 'No manager is on file for the requester, so it goes straight to finance.');
  await app.page.waitForText(/^Standing desk \| 800 \| Aisha Bello \|/);
  assert.equal(marisol.shows(/^Standing desk \|/), false, 'not waiting for Marisol');
  const marisolsNotices = await marisol.notifications();
  assert.deepEqual(marisolsNotices.map((n) => n.title), [], 'nothing reached Marisol yet');

  // Dmitri does not answer for three days: Marisol, his manager, may decide too.
  app.advance('P3D');
  const records = await app.waitForAudit((r) => r.some((x) => x.kind === 'flow' && x.data?.['to'] === 'escalated'), 'the escalation');
  assert.deepEqual(sendTo(records).filter((n) => n.title.startsWith('Escalated')).map((n) => [n.to, n.outcome, n.urgency]), [[MARISOL.id, 'ok', 'high']]);
  const escalated = await byTitle(agent, 'Standing desk');
  assert.deepEqual([escalated.status, escalated.escalatedTo], ['escalated', MARISOL.id]);
  assert.equal(escalated.history.at(-1)?.note, 'No answer from Dmitri Holt for three days, so Marisol Vega can decide too.');
  assert.ok((await marisol.notifications()).some((n) => n.title === 'Escalated purchase request from Aisha Bello'), 'kept in her list of notifications');
  await open(marisol, 'Requests waiting for your decision', 'Standing desk');
  assert.deepEqual(await decide(marisol, 'Approve', 'Fine.', true), { ok: true });
  assert.equal((await byTitle(agent, 'Standing desk')).status, 'financeReview');
});

test('an escalation that fell due while the host was closed happens when it starts again', async (t) => {
  const app = await team(t);
  await ask(await app.pageOf(SAM.id), 'Laptop', 1200);
  const later = await app.restart({ page: false, clock: '2026-11-20T12:00:00Z' });
  const owner = await later.pageOf(DMITRI.id);
  const records = await later.waitForAudit((r) => r.some((x) => x.kind === 'flow' && x.data?.['to'] === 'escalated'), 'the escalation', 5000, owner);
  assert.equal(records.filter((x) => x.kind === 'flow' && x.data?.['to'] === 'escalated').length, 1, 'once');
});

test('approved this month starts again with the month', async (t) => {
  const app = await team(t, { clock: '2026-11-30T12:00:00Z' });
  await ask(await app.pageOf(SAM.id), 'Mouse', 40);
  await app.page.chooseSection('Finance');
  await app.page.waitFor((p) => p.get({ control: 'stat', text: 'Approved this month' }).props['value'] === 40, 'November’s figure');
  app.advance('P1D');
  await app.page.waitFor((p) => p.get({ control: 'stat', text: 'Approved this month' }).props['value'] === 0, 'December’s figure');
});

// The limit

test('the approval limit, set in Finance by one person and then another; a member who is not in finance only sees it', async (t) => {
  const app = await team(t, { agent: { for: SAM.id } });
  const dmitri = app.page;
  await dmitri.chooseSection('Finance');
  await dmitri.waitForView('finance');
  assert.ok(dmitri.shows('Approval limit'));
  const limit = { control: 'numberInput' };
  assert.equal(code(await dmitri.input(limit, -1)), 'action.invalidInput');
  await dmitri.input(limit, 1000);
  await dmitri.waitFor((p) => p.get(limit).props['value'] === 1000, 'the new limit typed');
  assert.deepEqual(await dmitri.submit({ control: 'form' }), { ok: true });
  const sam = await app.pageOf(SAM.id);
  await sam.waitForText(/^Requests over \$1,000 need your manager's approval/);
  const aisha = await app.pageOf(AISHA.id);
  await aisha.chooseSection('Finance');
  await aisha.waitForView('finance');
  await aisha.input(limit, 750);
  await aisha.waitFor((p) => p.get(limit).props['value'] === 750, 'the limit typed');
  assert.deepEqual(await aisha.submit({ control: 'form' }), { ok: true });
  await sam.waitForText(/^Requests over \$750 need your manager's approval/);
  await ask(sam, 'Monitor', 700);
  assert.equal(status(sam, 'Monitor'), 'approved', 'under the new limit');
  const records = await app.audit();
  assert.deepEqual(records.filter((r) => r.kind === 'action' && r.data?.['action'] === 'setApprovalLimit' && r.data?.['phase'] === 'result' && r.outcome === 'ok').map((r) => r.principal?.id), [DMITRI.id, AISHA.id]);
});

// Notices and the directory failing

test('a failed notice or directory look-up never blocks a decision, and the request says so in words', async (t) => {
  const app = await team(t);
  app.answer('notify.sendTo', { error: 'The notification service is not answering.' });
  app.answer('people.members', { error: 'The directory is not answering.' });
  const sam = await app.pageOf(SAM.id);
  await ask(sam, 'Laptop', 1200);
  const marisol = await app.pageOf(MARISOL.id);
  await open(marisol, 'Requests waiting for your decision', 'Laptop');
  assert.ok(marisol.shows(/^Sam Ortiz could not send a notification: Could not notify Marisol Vega: notify\.sendTo failed: The notification service is not answering\./), marisol.text());
  assert.deepEqual(await decide(marisol, 'Approve', '', true), { ok: true });
  await app.page.chooseSection('Finance');
  await app.page.waitForText(/^Laptop \|/);
  await open(app.page, 'All requests waiting for a decision', 'Laptop');
  assert.deepEqual(await decide(app.page, 'Approve', '', true), { ok: true });
  await sam.waitFor((p) => status(p, 'Laptop') === 'approved', 'the request approved');
});

test('a directory narrowed to role look-ups sends every request straight to finance, and finance is told', async (t) => {
  // The host's own notify provider sends, and it reaches only the people of the instance.
  const app = await team(t, { approve: { lookUpPeople: { where: 'has(input.role)' } } });
  const sam = await app.pageOf(SAM.id);
  await ask(sam, 'Laptop', 1200);
  assert.equal(status(sam, 'Laptop'), 'financeReview');
  const records = await app.audit();
  assert.equal(operations(records, 'people.manager')[0]?.error?.code, 'grant.denied');
  assert.deepEqual(sendTo(records).map((n) => `${n.to} ${n.outcome}`).sort(), [`${DMITRI.id} ok`, `${AISHA.id} ok`].sort(), 'the members of finance are told');
});

test('a notice rate narrowed to one a day is shared by everyone who uses the app', async (t) => {
  const app = await team(t, { approve: { notifyApprovers: { rate: { count: 1, per: 'P1D' } } } });
  const sam = await app.pageOf(SAM.id);
  const aisha = await app.pageOf(AISHA.id);
  await ask(sam, 'Laptop', 1200);
  await ask(aisha, 'Standing desk', 800);
  const records = await app.waitForAudit((r) => sendTo(r).length === 2, 'both notices');
  assert.deepEqual(sendTo(records).map((n) => [n.to, n.by, n.outcome]), [[MARISOL.id, SAM.id, 'ok'], [DMITRI.id, AISHA.id, 'grant.rateLimited']], 'Sam used the one notice of the day, so Aisha’s, to her manager Dmitri, is refused');
  // The request still waits for Dmitri, and says in words that he was not told.
  await open(app.page, 'Requests waiting for your decision', 'Standing desk');
  assert.ok(app.page.shows(/^Aisha Bello could not send a notification: Could not notify Dmitri Holt: /), app.page.text());
  // A day later there is one notice again.
  app.advance('P1D');
  await ask(sam, 'Monitor', 900);
  const later = await app.waitForAudit((r) => sendTo(r).length === 3, 'the next day’s notice');
  assert.deepEqual(sendTo(later).map((n) => n.outcome), ['ok', 'grant.rateLimited', 'ok']);
});

// Permissions

test('permissions: every request is required, so declining any one keeps the app closed until it is turned on', async (t) => {
  const app = await team(t, { approve: { escalateUnattended: false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  const status = await app.page.waitForStatus(['declined']);
  assert.deepEqual((status['declined'] as { requests: { key: string }[] }).requests.map((r) => r.key), ['escalateUnattended']);
  const sam = await app.pageOf(SAM.id, undefined, { wait: 'connected' });
  const seen = await sam.waitForStatus(['waiting', 'failed', 'declined']);
  assert.equal(seen['declined'], undefined, 'a member is not told what was turned off');
  assert.ok((await sam.reopen(['escalateUnattended'])) >= 400, 'nor can turn it on');
  assert.equal(await app.page.reopen(['escalateUnattended']), 200);
  await app.page.waitForStatus(['ready']);
});

// App info and what is kept

test('App info: the owner reads everything in full; a member reads their own in full and the rest in outline', async (t) => {
  const app = await team(t);
  const sam = await app.pageOf(SAM.id);
  await ask(sam, 'Laptop', 1200);
  const marisol = await app.pageOf(MARISOL.id);
  await open(marisol, 'Requests waiting for your decision', 'Laptop');
  await decide(marisol, 'Send back for changes', 'Two quotes, please.');
  const own = (await sam.activity()).filter((r) => r.kind === 'flow');
  assert.ok(own.some((r) => r.outline === undefined && r.principal?.id === SAM.id), 'his own submission in full');
  const hers = own.find((r) => r.data?.['to'] === 'draft');
  assert.equal(hers?.outline, true, 'Marisol’s decision in outline');
  assert.equal(hers?.principal, undefined, 'naming nobody');
  const full = (await app.page.activity()).find((r) => r.kind === 'flow' && r.data?.['to'] === 'draft');
  assert.equal(full?.principal?.id, MARISOL.id, 'the owner reads who decided');
  const perms = await sam.permissions();
  assert.ok(perms.every((p) => p.answerable === false && p.status === 'held'), 'a member reads the permissions and cannot answer them');
  assert.equal((await sam.setPermission('notifyApprovers', false)).ok, false);
  assert.deepEqual((await sam.people()).map((p) => p.id).sort(), [DMITRI.id, SAM.id].sort(), 'a member reads the owner and themselves');
});

test('what persists across a restart, and nothing is asked twice', async (t) => {
  const app = await team(t);
  const sam = await app.pageOf(SAM.id);
  await ask(sam, 'Laptop', 1200);
  await sam.press({ control: 'button', text: 'New request' });
  await sam.waitForView('newRequest');
  await sam.input({ control: 'textInput', text: 'What do you want to buy?' }, 'Half typed');
  const again = await app.restart();
  assert.deepEqual(again.reviewed, []);
  const sam2 = await again.pageOf(SAM.id);
  assert.equal(status(sam2, 'Laptop'), 'managerReview', 'shared state is kept');
  await sam2.press({ control: 'button', text: 'New request' });
  await sam2.waitForView('newRequest');
  assert.equal(sam2.get({ control: 'textInput', text: 'What do you want to buy?' }).props['value'], null, 'what was being typed went with the session');
  const marisol = await again.pageOf(MARISOL.id);
  assert.ok(marisol.shows(/^Laptop \| 1200 \| Sam Ortiz/), 'still waiting for her');
});

test('every outside effect is in the log with its grant, and traces back to the press that started it', async (t) => {
  const app = await team(t);
  const sam = await app.pageOf(SAM.id);
  await ask(sam, 'Laptop', 1200);
  const records = await app.audit();
  const effects = operations(records);
  assert.deepEqual(effects.map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${String(r.principal?.id)} ${r.error?.code ?? r.outcome}`), [`people.manager ${SAM.id} ok`, `notify.sendTo ${SAM.id} ok`]);
  for (const e of effects) assert.equal(typeof e.data?.['grant'], 'string');
  assert.match(causes(records, effects[1]!).at(-1)!, /^handler:/, causes(records, effects[1]!).join(' < '));
});
