/**
 * Site Inspection, driven end to end through the reference host: the page as
 * an inspector uses it, a manual clock for the 15-minute retry, sample
 * documents in which filing fails or succeeds (the host is always online, so
 * a failing records service stands in for a lost connection), the data folder
 * across restarts, and the audit log. The app has no agent surface.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exampleDefinition, exampleSample, operations, start, tempFolder, withoutAnswers } from './drive.ts';
import type { AuditRecord, Driven, Page } from './drive.ts';

const EXAMPLE = 'site-inspection';
const START = '2026-11-13T09:00:00Z';
const SITE = 'Riverside block C';
const REPORT_ID = 'INSP-2026-00418';

interface CheckItem {
  id: string;
  section: string;
  prompt: string;
  photoOnFail: boolean;
}

/** The checklist every new inspection starts from, as the definition seeds it. */
const CHECKLIST = (JSON.parse(readFileSync(exampleDefinition(EXAMPLE), 'utf8')) as { state: { checklist: { initial: CheckItem[] } } }).state.checklist.initial;

function prompt(id: string): string {
  return CHECKLIST.find((c) => c.id === id)!.prompt;
}

/** The sample document with no answer for filing, so every attempt to send fails. */
function failingSample(): Record<string, Record<string, unknown>> {
  return withoutAnswers(exampleSample(EXAMPLE), 'reports.create');
}

// The page

/** Types into a text input found by its label and waits until the page shows the value. */
async function type(page: Page, label: string | RegExp, value: string): Promise<void> {
  await page.input({ control: 'textInput', text: label }, value);
  await page.waitFor((p) => p.get({ control: 'textInput', text: label }).props['value'] === value, `${String(label)} to read ${value}`);
}

/** Opens the details form from home, fills it in and saves it. */
async function addDetails(page: Page, name = 'Dana Reyes', company = 'Acme Safety', license?: string): Promise<void> {
  await page.press({ control: 'button', text: /^(Add your details|Inspector: )/ });
  await page.waitForView('profile');
  await type(page, 'Your name', name);
  await type(page, 'Company', company);
  if (license !== undefined) await type(page, 'License or card number', license);
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('home');
}

/** Starts an inspection from the home form and waits for the checklist. */
async function begin(page: Page, site = SITE, address?: string): Promise<void> {
  await type(page, 'Site name', site);
  if (address !== undefined) await type(page, 'Site address', address);
  assert.deepEqual(await page.submit(), { ok: true });
  await page.waitForView('inspect');
  await page.waitFor((p) => p.findAll({ control: 'choice' }).length === CHECKLIST.length, 'the checklist');
}

/** Picks an answer for one checklist item, as a person does on the choice control. */
async function answer(page: Page, id: string, result: string): Promise<void> {
  assert.deepEqual(await page.event({ control: 'choice', text: prompt(id) }, 'change', { value: result }), { ok: true });
  await page.waitFor((p) => p.get({ control: 'choice', text: prompt(id) }).props['value'] === result, `${id} to read ${result}`);
}

/** Answers every item: the ones named as given, the rest `pass`. */
async function answerAll(page: Page, results: Record<string, string> = {}): Promise<void> {
  for (const c of CHECKLIST) await answer(page, c.id, results[c.id] ?? 'pass');
  await page.waitFor((p) => !p.shows(/items still need an answer/), 'every item to be answered');
}

function finishButton(page: Page): ReturnType<Page['get']> {
  return page.get({ control: 'button', text: /^Finish and send/ });
}

async function finish(page: Page): Promise<void> {
  assert.deepEqual(await page.press({ control: 'button', text: /^Finish and send/ }), { ok: true });
  await page.waitForView('home');
}

/** A whole inspection, every item passed, from a fresh app to finishing. */
async function inspectAndFinish(app: Driven, site = SITE): Promise<void> {
  await addDetails(app.page);
  await begin(app.page, site);
  await answerAll(app.page);
  await finish(app.page);
}

/** Uploads a file as the person choosing it in the page, and returns the reference the host issued. */
async function upload(page: Page, name: string, mediaType: string, text: string): Promise<Record<string, unknown>> {
  const r = await page.headless.post('upload', JSON.stringify({ name, mediaType, data: Buffer.from(text).toString('base64') }));
  assert.equal(r.status, 200, r.body);
  return JSON.parse(r.body) as Record<string, unknown>;
}

function waiting(tries: number, site = SITE): RegExp {
  return new RegExp(`^${site}: not sent after ${tries} tries \\(`);
}

function sentRow(site = SITE): RegExp {
  return new RegExp(`^${site} \\| `);
}

// The audit log

function creates(records: AuditRecord[]): AuditRecord[] {
  return operations(records, 'reports.create');
}

function fieldsOf(record: AuditRecord): Record<string, unknown> {
  return (record.data?.['input'] as { fields: Record<string, unknown> }).fields;
}

function results(records: AuditRecord[], action: string): AuditRecord[] {
  return records.filter((r) => r.kind === 'action' && r.data?.['action'] === action && r.data?.['phase'] === 'result');
}

function firings(records: AuditRecord[], rule: string): AuditRecord[] {
  return records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === rule && r.data?.['phase'] === 'fire');
}

function outcome(r: AuditRecord): string {
  return r.error?.code ?? r.outcome;
}

/** The chain of causes from a record back to what started it, as `kind:name:principal`. */
function causes(records: AuditRecord[], from: AuditRecord): string[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const chain: string[] = [];
  for (let r: AuditRecord | undefined = from; r !== undefined; r = r.cause === undefined ? undefined : byId.get(r.cause)) {
    const d = r.data ?? {};
    chain.push(`${r.kind}:${String(d['rule'] ?? d['action'] ?? d['operation'] ?? (d['handler'] === undefined ? '' : 'handler'))}:${String(r.principal?.kind)}`);
  }
  return chain;
}

// Opening

test('opens with every permission given; there is no agent surface, so no agent is served', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, agent: true });
  assert.deepEqual(
    app.reviewed.map((r) => [r.key, r.required, r.raw['rate'] ?? null]),
    [
      ['fileReports', true, { count: 60, per: 'P1D' }],
      ['siteLocation', false, { count: 40, per: 'P1D' }],
      ['problemPhotos', false, null],
      ['sendInBackground', false, null],
    ],
  );
  assert.equal(app.running.agent, undefined);
  assert.ok(app.log.includes('the app has no agent surface, so no agent is served'), app.log.join('\n'));
  await assert.rejects(app.agent(), /no agent surface/);

  const page = app.page;
  assert.equal(page.view, 'home');
  assert.equal(page.get({ control: 'badge' }).props['label'], 'Online');
  assert.ok(page.shows('Add your details first'));
  assert.equal(page.shows('Start an inspection'), false, 'no inspection can start before the details are given');
  assert.ok(page.shows('Nothing in progress.'));
  assert.ok(page.shows('No reports sent yet.'));
  assert.equal(page.shows('Waiting to send'), false);
  assert.deepEqual(operations(await app.audit()), [], 'opening calls nothing outside');
});

test("the inspector's details: empty fields do not submit, cancelling keeps nothing, saved details are trimmed, printed and prefilled", async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await page.press({ control: 'button', text: 'Add your details' });
  await page.waitForView('profile');
  const empty = await page.submit();
  assert.equal(!empty.ok && empty.error.code, 'action.invalidInput');
  // A name of spaces counts as empty.
  await type(page, 'Your name', '   ');
  await type(page, 'Company', 'Acme Safety');
  const blank = await page.submit();
  assert.equal(!blank.ok && blank.error.code, 'action.invalidInput');
  assert.deepEqual(page.get({ control: 'textInput', text: 'Your name' }).problems.map((p) => p.code), ['required']);
  assert.deepEqual(await page.cancel(), { ok: true });
  await page.waitForView('home');
  assert.ok(page.shows('Add your details'));
  await page.press({ control: 'button', text: 'Add your details' });
  await page.waitForView('profile');
  assert.deepEqual(
    page.findAll({ control: 'textInput' }).map((n) => n.props['value'] ?? null),
    [null, null, null],
    'what was typed before cancelling is gone',
  );
  await page.cancel();
  await page.waitForView('home');

  await addDetails(page, '  Dana Reyes ', ' Acme Safety', ' CSCS-1234 ');
  assert.ok(page.shows('Inspector: Dana Reyes, Acme Safety'));
  assert.equal(page.shows('Add your details first'), false);
  assert.ok(page.shows('Start an inspection'));
  await page.press({ control: 'button', text: /^Inspector: / });
  await page.waitForView('profile');
  assert.deepEqual(
    page.findAll({ control: 'textInput' }).map((n) => n.props['value']),
    ['Dana Reyes', 'Acme Safety', 'CSCS-1234'],
  );
  const saved = (await app.audit()).find((r) => r.kind === 'action' && r.data?.['action'] === 'saveProfile' && r.data?.['phase'] === 'invoke');
  assert.deepEqual(saved?.data?.['input'], { name: '  Dana Reyes ', company: ' Acme Safety', license: ' CSCS-1234 ' });
});

// A whole inspection

test('a whole inspection through the page: location, pass, fail and not applicable, notes, a required photo, documents, then filed at once', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await addDetails(page, 'Dana Reyes', 'Acme Safety', 'CSCS-1234');

  // A blank site name does not submit.
  const empty = await page.submit();
  assert.equal(!empty.ok && empty.error.code, 'action.invalidInput');
  await type(page, 'Site name', '  ');
  const blank = await page.submit();
  assert.equal(!blank.ok && blank.error.code, 'action.invalidInput');
  assert.equal(page.get({ control: 'textInput', text: 'Site address' }).props['hint'], 'Optional: the location is recorded when you start.');
  assert.equal(page.get({ control: 'textInput', text: 'Site address' }).props['required'], false);

  assert.equal(page.tree().title, 'Site inspections');
  assert.deepEqual(page.tree().diagnostics, []);
  await begin(page);
  assert.equal(page.tree().title, SITE);
  assert.deepEqual(page.tree().diagnostics, []);
  assert.ok(page.shows('Recorded at 51.50721, -0.12759, within 7 m.'));
  assert.equal(page.find({ control: 'button', text: 'Record location' }), undefined);
  assert.deepEqual([page.get({ control: 'progress' }).props['value'], page.get({ control: 'progress' }).props['max']], [0, 10]);
  assert.ok(page.shows('10 items still need an answer.'));
  assert.deepEqual(
    page.findAll({ control: 'group' }).map((g) => g.props['title']).filter((x) => CHECKLIST.some((c) => c.section === x)),
    ['Access and exits', 'Fire safety', 'People', 'Work at height', 'Equipment'],
  );
  assert.deepEqual(page.findAll({ control: 'choice' }).map((c) => c.props['label']), CHECKLIST.map((c) => c.prompt));
  assert.equal(finishButton(page).disabled, true);
  assert.equal(page.find({ control: 'textInput', text: /^Note on: / }), undefined, 'a note can be written once an item is answered');

  await answer(page, 'exits', 'fail');
  await answer(page, 'access', 'fail');
  await answer(page, 'hotWork', 'na');
  await answer(page, 'hotWork', 'pass');
  await answer(page, 'hotWork', 'na');
  await type(page, `Note on: ${prompt('exits')}`, 'Pallets block the east exit.');
  await type(page, `Note on: ${prompt('access')}`, 'No sign-in sheet at the gate.');
  await answerAll(page, { exits: 'fail', access: 'fail', hotWork: 'na' });
  assert.equal(page.get({ control: 'progress' }).props['value'], 10);

  // Only the failure on an item that asks for a photo needs one.
  assert.equal(page.findAll({ text: 'A photo is needed for this problem.' }).length, 1);
  assert.ok(page.shows(`Add a photo for: ${prompt('exits')}`));
  assert.equal(finishButton(page).disabled, true);
  const refused = await page.press({ control: 'button', text: /^Finish and send/ });
  assert.equal(!refused.ok && refused.error.code, 'action.forbidden');
  assert.equal(page.view, 'inspect');
  assert.equal(page.findAll({ control: 'button', text: /^Take a photo for: / }).length, 2, 'one for each failure');
  assert.equal(page.find({ control: 'fileInput', text: /^Attach photos for: / }), undefined, 'the camera is there, so no file picker');

  assert.deepEqual(await page.press({ control: 'button', text: `Take a photo for: ${prompt('exits')}` }), { ok: true });
  await page.waitFor((p) => !p.shows('A photo is needed for this problem.'), 'the photo to be attached');
  const image = page.get({ control: 'image' });
  assert.match(String(image.props['source']), /^oad-file:/);
  assert.equal(image.props['alt'], `Photo for: ${prompt('exits')}`);
  assert.equal(finishButton(page).disabled, false);
  assert.equal(page.shows(/items still need an answer|Add a photo for/), false);

  const permit = await upload(page, 'permit.pdf', 'application/pdf', '%PDF-1.4 hot work permit');
  assert.deepEqual(await page.event({ control: 'fileInput', text: 'Attach documents' }, 'change', { value: [permit] }), { ok: true });
  await page.waitFor((p) => (p.get({ control: 'fileInput', text: 'Attach documents' }).props['value'] as unknown[]).length === 1, 'the document to be attached');

  await finish(page);
  assert.ok(page.shows(`${SITE} | 2026-11-13T09:00:00Z | 2 | ${REPORT_ID}`), page.text());
  assert.ok(page.shows('Nothing in progress.'));
  assert.equal(page.shows('Waiting to send'), false);

  const records = await app.audit();
  const filed = creates(records);
  assert.equal(filed.length, 1);
  assert.equal(filed[0]!.outcome, 'ok');
  assert.equal(filed[0]!.principal?.kind, 'person');
  const fields = fieldsOf(filed[0]!);
  assert.equal(fields['siteName'], SITE);
  assert.equal(fields['siteAddress'], '');
  assert.deepEqual(fields['location'], { latitude: 51.50721, longitude: -0.12759, accuracy: 6.5 });
  assert.deepEqual(fields['inspector'], { name: 'Dana Reyes', company: 'Acme Safety', license: 'CSCS-1234' });
  assert.deepEqual([fields['startedAt'], fields['finishedAt']], [START, START]);
  assert.deepEqual(fields['documents'], [permit]);
  assert.equal(fields['failures'], 2);
  const answers = fields['answers'] as { item: string; prompt: string; result: string; note: string; photos: { uri?: string }[] }[];
  assert.deepEqual(answers.map((a) => a.item), CHECKLIST.map((c) => c.id));
  const byItem = new Map(answers.map((a) => [a.item, a]));
  assert.deepEqual([byItem.get('exits')!.result, byItem.get('exits')!.note, byItem.get('exits')!.photos.map((p) => p.uri)], ['fail', 'Pallets block the east exit.', [image.props['source']]]);
  assert.deepEqual([byItem.get('access')!.result, byItem.get('access')!.note, byItem.get('access')!.photos], ['fail', 'No sign-in sheet at the gate.', []]);
  assert.equal(byItem.get('hotWork')!.result, 'na');
  assert.equal(byItem.get('ppe')!.result, 'pass');
  assert.deepEqual(results(records, 'finishInspection').map((r) => r.data?.['output']), ['Sent.']);
  const committed = records.filter((r) => r.kind === 'state' && Array.isArray(r.data?.['events'])).flatMap((r) => r.data?.['events'] as string[]);
  assert.ok(committed.includes('inspectionFinished') && committed.includes('reportFiled'), committed.join(', '));

  // Going back to the finished inspection shows that none is open.
  assert.deepEqual(await page.back(), { ok: true });
  await page.waitForText('No inspection is open');
  assert.equal(page.tree().title, 'Inspection');
  assert.equal(page.findAll({ control: 'choice' }).length, 0);
});

test('answers that are not offered, and values of the wrong kind, are refused and change nothing', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await addDetails(page);
  await begin(page);
  const exits = { control: 'choice', text: prompt('exits') };
  const code = (r: { ok: boolean; error?: { code: string } }): string => (r.ok ? 'ok' : r.error!.code);
  assert.equal(code(await page.event(exits, 'change', { value: 'maybe' })), 'action.invalidInput');
  assert.equal(code(await page.input(exits, 'maybe')), 'action.invalidInput');
  // Clearing a choice reaches answerItem, whose result must be one of the three answers.
  assert.equal(code(await page.event(exits, 'change', { value: null })), 'action.invalidInput');
  assert.equal(page.get(exits).props['value'], null);

  await answer(page, 'exits', 'fail');
  const note = { control: 'textInput', text: `Note on: ${prompt('exits')}` };
  assert.equal(code(await page.input(note, 42)), 'action.invalidInput');
  assert.equal(code(await page.event(note, 'change', { value: { text: 'x' } })), 'action.invalidInput');
  const docs = { control: 'fileInput', text: 'Attach documents' };
  assert.equal(code(await page.event(docs, 'change', { value: 'permit.pdf' })), 'action.invalidInput');
  const forged = { id: 'not-issued', name: 'permit.pdf', mediaType: 'application/pdf', uri: 'oad-file:not-issued' };
  const refused = await page.event(docs, 'change', { value: [forged] });
  assert.equal(code(refused), 'action.invalidInput');
  assert.match(!refused.ok ? refused.error.message : '', /did not issue/);

  assert.equal(page.get({ control: 'progress' }).props['value'], 1);
  assert.equal(page.get(note).props['value'], '');
  assert.deepEqual(page.get(docs).props['value'], []);
  const changed = (await app.audit()).filter((r) => r.kind === 'action' && ['noteItem', 'setDocuments'].includes(String(r.data?.['action'])) && r.data?.['phase'] === 'result' && r.outcome === 'ok');
  assert.deepEqual(changed, [], 'no refused value reached an action');
});

test('a document input refuses a file of a kind it does not accept', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await addDetails(page);
  await begin(page);
  const memo = await upload(page, 'memo.wav', 'audio/wav', 'RIFF');
  const r = await page.event({ control: 'fileInput', text: 'Attach documents' }, 'change', { value: [memo] });
  assert.equal(!r.ok && r.error.code, 'action.invalidInput', 'accept is document, image and spreadsheet');
});

test('continuing a draft opens it where it was left; discarding asks the person first', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await addDetails(page);
  await begin(page, 'Site A');
  await answer(page, 'exits', 'pass');
  await page.press({ control: 'button', text: 'Back to inspections' });
  await page.waitForView('home');
  await begin(page, 'Site B');
  await page.press({ control: 'button', text: 'Back to inspections' });
  await page.waitForView('home');
  assert.ok(page.shows('Site A, started 2026-11-13') && page.shows('Site B, started 2026-11-13'));

  assert.deepEqual(await page.press({ control: 'button', text: 'Continue Site A' }), { ok: true });
  await page.waitForView('inspect');
  assert.equal(page.get({ control: 'choice', text: prompt('exits') }).props['value'], 'pass');
  assert.equal(page.get({ control: 'progress' }).props['value'], 1);
  await page.press({ control: 'button', text: 'Back to inspections' });
  await page.waitForView('home');

  const declined = page.press({ control: 'button', text: 'Discard Site B' });
  const ask = await page.nextConfirmation();
  assert.equal(ask.action, 'discardInspection');
  assert.equal(ask.principal.kind, 'person');
  assert.equal(await ask.answer(false), 204);
  const no = await declined;
  assert.equal(!no.ok && no.error.code, 'action.forbidden');
  assert.ok(page.shows('Site B, started 2026-11-13'), 'nothing was removed');

  const accepted = page.press({ control: 'button', text: 'Discard Site A' });
  const ask2 = await page.nextConfirmation();
  assert.equal(await ask2.answer(true), 204);
  assert.deepEqual(await accepted, { ok: true });
  await page.waitFor((p) => !p.shows('Site A, started 2026-11-13'), 'Site A to go');
  // Site A was the open inspection, so none is open now.
  await page.back();
  await page.waitForText('No inspection is open');
  assert.deepEqual(
    results(await app.audit(), 'discardInspection').map(outcome),
    ['action.forbidden', 'ok'],
  );
});

// Filing and the outbox

test('filing fails: the inspection waits with its error and attempt count, is tried every 15 minutes and on Send now, and is filed once the service answers', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: failingSample() });
  const page = app.page;
  await inspectAndFinish(app);
  await page.waitForText(waiting(1));
  assert.match(page.text(), /not sent after 1 tries \(reports\.create failed: no sample output for reports\.create\)/);
  assert.equal(page.get({ control: 'group', text: 'Waiting to send' }).props['description'], 'These will be sent shortly.');
  assert.equal(page.get({ control: 'button', text: 'Send now' }).disabled, false);
  assert.ok(page.shows('No reports sent yet.'));

  app.advance('PT15M');
  await page.waitForText(waiting(2));
  assert.deepEqual(await page.press({ control: 'button', text: 'Send now' }), { ok: true });
  await page.waitForText(waiting(3));
  app.advance('PT15M');
  await page.waitForText(waiting(4));
  const records = await app.audit();
  assert.deepEqual(
    creates(records).map((r) => [r.at, r.principal?.kind, outcome(r)]),
    [
      [START, 'person', 'capability.failed'],
      ['2026-11-13T09:15:00Z', 'app', 'capability.failed'],
      ['2026-11-13T09:15:00Z', 'person', 'capability.failed'],
      ['2026-11-13T09:30:00Z', 'app', 'capability.failed'],
    ],
  );
  assert.equal(firings(records, 'retryWaiting').length, 2);
  assert.deepEqual(results(records, 'sendWaiting').map((r) => r.data?.['output']), [1, 1, 1, 1], 'one still waiting after each try');

  // The service answers on the next start; the retry files the report.
  const again = await app.restart({ sample: exampleSample(EXAMPLE) });
  assert.deepEqual(again.reviewed, []);
  await again.page.waitForText(waiting(4));
  again.advance('PT15M');
  await again.page.waitForText(sentRow());
  assert.equal(again.page.shows('Waiting to send'), false);
  assert.ok(again.page.shows(`${SITE} | 2026-11-13T09:00:00Z | 0 | ${REPORT_ID}`), 'the time it was finished, not sent');
  const filed = creates(await again.audit()).filter((r) => r.outcome === 'ok');
  assert.equal(filed.length, 1);
  assert.equal(filed[0]!.at, '2026-11-13T09:45:00Z');
});

test('finishing says the report is waiting when it could not be sent', { todo: "definition: finishInspection returns 'Sent.' whenever env.online is true, even when filing failed and the inspection is still waiting" }, async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: failingSample() });
  await inspectAndFinish(app);
  await app.page.waitForText(waiting(1));
  assert.notEqual(results(await app.audit(), 'finishInspection')[0]?.data?.['output'], 'Sent.');
});

test('a report left waiting is sent as soon as the app opens with a connection', { todo: 'definition: sendWhenOnline is a becomes rule without initial, so it never fires when the app opens already online, and the report waits for the 15-minute retry' }, async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: failingSample() });
  await inspectAndFinish(app);
  await app.page.waitForText(waiting(1));
  const again = await app.restart({ sample: exampleSample(EXAMPLE) });
  await again.waitForAudit((r) => creates(r).some((x) => x.outcome === 'ok'), 'the report to be filed on open', 500);
});

test('with the background permission, a waiting report is sent while the app is closed', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: failingSample() });
  await inspectAndFinish(app);
  await app.page.waitForText(waiting(1));

  // No page and no agent: nothing is open.
  const closed = await app.restart({ page: false, sample: exampleSample(EXAMPLE) });
  assert.deepEqual(closed.reviewed, []);
  closed.advance('PT15M');
  const records = await closed.waitForAudit((r) => creates(r).some((x) => x.outcome === 'ok'), 'the report to be filed while closed');
  const filed = creates(records).find((x) => x.outcome === 'ok')!;
  assert.equal(filed.at, '2026-11-13T09:15:00Z');
  assert.equal(filed.principal?.kind, 'app');
  assert.equal(causes(records, filed).at(-1), 'rule:retryWaiting:app');

  const open = await closed.restart({ page: true });
  await open.page.waitForText(sentRow());
  assert.equal(open.page.shows('Waiting to send'), false);
});

test('without the background permission the retry still runs while the app is open, and is asked for again at each start', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: failingSample(), approve: { sendInBackground: false } });
  await inspectAndFinish(app);
  await app.page.waitForText(waiting(1));
  app.advance('PT15M');
  await app.page.waitForText(waiting(2));
  const grants = (await app.audit()).filter((r) => r.kind === 'grant.issue').map((r) => (r.data?.['grant'] as { request?: string }).request);
  assert.equal(grants.includes('sendInBackground'), false);

  const open = await app.restart({ sample: exampleSample(EXAMPLE) });
  assert.deepEqual(open.reviewed.map((r) => r.key), ['sendInBackground'], 'a declined request is asked again');
  await open.page.waitForText(waiting(2));
  open.advance('PT15M');
  await open.page.waitForText(sentRow());
  const filed = creates(await open.audit()).filter((r) => r.outcome === 'ok');
  assert.deepEqual(filed.map((r) => [r.at, r.principal?.kind]), [['2026-11-13T09:30:00Z', 'app']]);
});

test('without the background permission nothing is sent while no page is open', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: failingSample(), approve: { sendInBackground: false } });
  await inspectAndFinish(app);
  await app.page.waitForText(waiting(1));

  // No page and no agent. The declined request is asked again and, with nobody to answer, declined.
  const closed = await app.restart({ page: false, sample: exampleSample(EXAMPLE) });
  assert.ok(closed.log.includes('permissions reviewed: 0 given, 1 declined'), closed.log.join('\n'));
  closed.advance('PT1H');
  // A try would show within a moment; give it one, then read the whole log.
  await closed.waitForAudit((r) => creates(r).length > 1, 'another try', 500).catch(() => undefined);
  const quiet = await closed.auditAll();
  assert.deepEqual(creates(quiet).map(outcome), ['capability.failed'], 'nothing more was tried');
  assert.equal(firings(quiet, 'retryWaiting').length, 0);
});

test('with no connection, finishing keeps the inspection on the device and the page says so', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, online: false });
  assert.equal(app.page.get({ control: 'badge' }).props['label'], 'No connection: finished inspections will be sent later');
  await inspectAndFinish(app);
  assert.deepEqual(creates(await app.audit()), [], 'nothing was tried without a connection');
  await app.page.waitForText(`${SITE}, finished 2026-11-13`);
  assert.ok(app.page.shows(/^These will be sent when the device is back online\.$/));
  assert.ok(app.page.shows('No reports sent yet.'));

  // Back online, the waiting report is sent at once, by the app.
  app.setOnline(true);
  await app.page.waitForText(sentRow());
  assert.equal(app.page.get({ control: 'badge' }).props['label'], 'Online');
  assert.equal(app.page.shows(`${SITE}, finished 2026-11-13`), false, 'nothing waits any more');
  const records = await app.audit();
  const filed = creates(records);
  assert.deepEqual(filed.map((r) => [r.at, outcome(r), r.principal?.kind]), [[START, 'ok', 'app']]);
  assert.ok(causes(records, filed[0]!).includes('rule:sendWhenOnline:app'), causes(records, filed[0]!).join(' < '));
});

test('a report filed just before the device loses its last write is not filed a second time', { todo: 'definition and contract: records.create takes no idempotency key and the report is recorded as sent only when the whole unit commits, so a device that loses that write files the same inspection again' }, async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: failingSample() });
  await inspectAndFinish(app);
  await app.page.waitForText(waiting(1));
  await app.auditAll();
  // The data folder as it is on disk with the inspection waiting: what a device holds when
  // it stops after the report was filed but before the state was written.
  const lostWrite = join(tempFolder(t), 'device');
  cpSync(app.data, lostWrite, { recursive: true });

  const online = await app.restart({ sample: exampleSample(EXAMPLE) });
  assert.deepEqual(await online.page.press({ control: 'button', text: 'Send now' }), { ok: true });
  await online.page.waitForText(sentRow());
  const first = creates(await online.auditAll()).filter((r) => r.outcome === 'ok');
  assert.equal(first.length, 1);
  const inspectionId = fieldsOf(first[0]!)['inspectionId'];

  const restarted = await start(t, { example: EXAMPLE, clock: '2026-11-13T09:01:00Z', data: lostWrite, sample: exampleSample(EXAMPLE) });
  await restarted.page.waitForText(waiting(1));
  await restarted.page.press({ control: 'button', text: 'Send now' });
  await restarted.page.waitForText(sentRow());
  const second = creates(await restarted.auditAll()).filter((r) => r.outcome === 'ok' && fieldsOf(r)['inspectionId'] === inspectionId);
  assert.equal(first.length + second.length, 1, `inspection ${String(inspectionId)} was filed ${first.length + second.length} times`);
});

// Permissions

test('location declined: the start says why, an inspection with no address cannot be finished, one with an address can', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { siteLocation: false } });
  const page = app.page;
  await addDetails(page);
  // The capability is there; only the permission was declined, so the form still calls the address optional.
  assert.equal(page.get({ control: 'textInput', text: 'Site address' }).props['required'], false);

  await begin(page, 'No address');
  assert.ok(page.find({ control: 'button', text: 'Record location' }) !== undefined);
  assert.equal(page.shows(/^Recorded at /), false);
  assert.equal(page.shows('This device cannot record a location, so the report uses the address.'), false);
  await answerAll(page);
  assert.equal(finishButton(page).disabled, false, 'the button does not know about the missing place');
  assert.deepEqual(await page.press({ control: 'button', text: /^Finish and send/ }), { ok: true }, 'the handler catches the refusal');
  assert.equal(page.view, 'inspect');
  assert.deepEqual(await page.press({ control: 'button', text: 'Record location' }), { ok: true });
  assert.ok(page.find({ control: 'button', text: 'Record location' }) !== undefined, 'still no location');
  await page.press({ control: 'button', text: 'Back to inspections' });
  await page.waitForView('home');
  assert.match(String(page.get({ control: 'alert', text: 'Something went wrong' }).props['message']), /^The location could not be recorded: /);
  assert.ok(page.shows('No address, started 2026-11-13'), 'still a draft; there is no way to add an address to it');
  let records = await app.audit();
  assert.deepEqual(results(records, 'finishInspection').map(outcome), ['action.forbidden']);
  assert.deepEqual(operations(records, 'location.current').map(outcome), ['grant.denied', 'grant.denied']);

  // With an address typed at the start, the inspection is finished and filed without a location.
  await begin(page, 'With address', '12 Quay Street');
  assert.ok(page.shows('12 Quay Street'));
  await answerAll(page);
  await finish(page);
  await page.waitForText(sentRow('With address'));
  records = await app.audit();
  const filed = creates(records);
  assert.equal(filed.length, 1);
  assert.deepEqual([fieldsOf(filed[0]!)['location'], fieldsOf(filed[0]!)['siteAddress']], [null, '12 Quay Street']);
});

test('the position cannot be found at the start: the page says so later, and Record location tries again', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: withoutAnswers(exampleSample(EXAMPLE), 'location.current') });
  await addDetails(app.page);
  await begin(app.page);
  assert.equal(app.page.shows(/^Recorded at /), false);
  assert.ok(app.page.find({ control: 'button', text: 'Record location' }) !== undefined);
  await app.page.press({ control: 'button', text: 'Back to inspections' });
  await app.page.waitForView('home');
  assert.match(String(app.page.get({ control: 'alert', text: 'Something went wrong' }).props['message']), /^The location could not be recorded: /);
  assert.deepEqual(await app.page.event({ control: 'alert', text: 'Something went wrong' }, 'dismiss'), { ok: true });
  await app.page.waitFor((p) => !p.shows('Something went wrong'), 'the alert to be dismissed');

  const again = await app.restart({ sample: exampleSample(EXAMPLE) });
  await again.page.press({ control: 'button', text: `Continue ${SITE}` });
  await again.page.waitForView('inspect');
  assert.deepEqual(await again.page.press({ control: 'button', text: 'Record location' }), { ok: true });
  await again.page.waitForText('Recorded at 51.50721, -0.12759, within 7 m.');
  assert.equal(again.page.find({ control: 'button', text: 'Record location' }), undefined);
  const located = operations(await again.audit(), 'location.current');
  assert.deepEqual(located.map((r) => [outcome(r), r.principal?.kind]), [['capability.failed', 'person'], ['ok', 'person']]);
});

test('with location declined, the start form asks for the address', { todo: 'definition: the address becomes required only when capabilities.location.available is false, which a declined permission does not make it; an expression cannot see a declined grant' }, async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { siteLocation: false } });
  await addDetails(app.page);
  assert.equal(app.page.get({ control: 'textInput', text: 'Site address' }).props['required'], true);
});

test('camera declined: the photo button fails and no file picker is offered, so a failure that needs a photo blocks finishing', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { problemPhotos: false } });
  const page = app.page;
  await addDetails(page);
  await begin(page);
  await answerAll(page, { exits: 'fail', access: 'fail' });
  assert.deepEqual(await page.press({ control: 'button', text: `Take a photo for: ${prompt('exits')}` }), { ok: true });
  assert.ok(page.shows('A photo is needed for this problem.'));
  assert.equal(page.find({ control: 'fileInput', text: /^Attach photos for: / }), undefined);
  assert.equal(finishButton(page).disabled, true);
  assert.deepEqual(operations(await app.audit(), 'camera.capturePhoto').map(outcome), ['grant.denied']);

  // A failure on an item that needs no photo can still be finished.
  await answer(page, 'exits', 'pass');
  await page.waitFor((p) => finishButton(p).disabled === false, 'finishing to be allowed');
  await finish(page);
  await page.waitForText(`${SITE} | 2026-11-13T09:00:00Z | 1 | ${REPORT_ID}`);
});

test('with the camera declined, photos can be attached from the device', { todo: 'definition: the file picker for photos shows only when capabilities.camera.available is false, which a declined permission does not make it' }, async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { problemPhotos: false } });
  await addDetails(app.page);
  await begin(app.page);
  await answer(app.page, 'exits', 'fail');
  assert.ok(app.page.find({ control: 'fileInput', text: `Attach photos for: ${prompt('exits')}` }) !== undefined);
});

test('a problem met on the inspection screen is shown there', { todo: 'definition: state.problem is shown only on the home view, so a failed photo, location or finish on the inspection view shows nothing' }, async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { problemPhotos: false } });
  await addDetails(app.page);
  await begin(app.page);
  await answer(app.page, 'exits', 'fail');
  await app.page.press({ control: 'button', text: `Take a photo for: ${prompt('exits')}` });
  await app.page.waitForText('Something went wrong', 300);
});

test('narrowed permissions: approximate positions only record no location, and a lower filing rate sends the next report to the outbox', async (t) => {
  const app = await start(t, {
    example: EXAMPLE,
    clock: START,
    approve: { siteLocation: { where: "input.precision == 'approximate'" }, fileReports: { rate: { count: 1, per: 'P1D' } } },
  });
  const page = app.page;
  const issued = (await app.audit()).filter((r) => r.kind === 'grant.issue').map((r) => r.data?.['grant'] as { request?: string; where?: string[]; rate?: unknown });
  assert.deepEqual(issued.find((g) => g.request === 'siteLocation')?.where, ["input.precision == 'approximate'"]);
  assert.deepEqual(issued.find((g) => g.request === 'fileReports')?.rate, { count: 1, per: 'P1D' });

  await addDetails(page);
  await begin(page, 'First', '1 Dock Road');
  assert.ok(page.find({ control: 'button', text: 'Record location' }) !== undefined, 'the app asks only for a precise position');
  await answerAll(page);
  await finish(page);
  await page.waitForText(sentRow('First'));
  await begin(page, 'Second', '2 Dock Road');
  await answerAll(page);
  await finish(page);
  await page.waitForText(waiting(1, 'Second'));
  const records = await app.audit();
  assert.deepEqual(operations(records, 'location.current').map(outcome), ['grant.denied', 'grant.denied']);
  assert.deepEqual((operations(records, 'location.current')[0]!.data?.['input'] as { precision: string }).precision, 'precise');
  assert.deepEqual(creates(records).map(outcome), ['ok', 'grant.rateLimited']);
});

test('the reports permission declined: the app does not open and the page says why', async (t) => {
  const app = await start(t, { example: EXAMPLE, approve: { fileReports: false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  assert.equal(!app.ready.ok && app.ready.error.code, 'host.load');
  await app.page.headless.waitFor(() => app.page.headless.status?.['state'] === 'failed');
  assert.match(String(app.page.headless.status?.['message']), /fileReports was declined/);
});

// What persists

test('what survives a restart: device and user state stay, session state goes, and another person sees only the device', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  let page = app.page;
  await addDetails(page);
  await inspectAndFinishOn(page, 'Filed site');
  await begin(page);
  await answer(page, 'exits', 'fail');
  await type(page, `Note on: ${prompt('exits')}`, 'Pallets block the east exit.');
  await page.press({ control: 'button', text: `Take a photo for: ${prompt('exits')}` });
  await page.waitFor((p) => !p.shows('A photo is needed for this problem.'), 'the photo');
  await page.press({ control: 'button', text: 'Back to inspections' });
  await page.waitForView('home');
  await type(page, 'Site name', 'Half typed');

  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'permissions given before are not asked again');
  page = again.page;
  assert.equal(page.view, 'home');
  assert.ok(page.shows('Inspector: Dana Reyes, Acme Safety'), 'user scope: the profile');
  assert.ok(page.shows(sentRow('Filed site')), 'user scope: the sent list');
  assert.ok(page.shows(`${SITE}, started 2026-11-13`), 'device scope: the draft');
  assert.equal(page.get({ control: 'textInput', text: 'Site name' }).props['value'] ?? null, null, 'session scope: what was being typed');
  await page.press({ control: 'button', text: `Continue ${SITE}` });
  await page.waitForView('inspect');
  assert.equal(page.get({ control: 'choice', text: prompt('exits') }).props['value'], 'fail');
  assert.equal(page.get({ control: 'textInput', text: `Note on: ${prompt('exits')}` }).props['value'], 'Pallets block the east exit.');
  assert.equal(page.shows('A photo is needed for this problem.'), false, 'the photo is still attached');
  await page.press({ control: 'button', text: 'Back to inspections' });
  await page.waitForView('home');

  // Another person on the same device: the device's inspections, none of the first person's own state.
  const other = await again.restart({ person: { id: 'sam', name: 'Sam' } });
  page = other.page;
  assert.ok(page.shows('Add your details first'));
  assert.ok(page.shows('No reports sent yet.'));
  assert.ok(page.shows(`${SITE}, started 2026-11-13`));
  const denied = (await other.audit()).filter((r) => r.kind === 'grant.deny' && r.principal?.id === 'sam');
  assert.equal(denied.length, 1, 'Sam holds no access to the app');
  const press = await page.press({ control: 'button', text: 'Add your details' });
  assert.equal(press.ok, false, 'and can do nothing in it');
});

/** Starts, passes and finishes an inspection on a page whose details are already given. */
async function inspectAndFinishOn(page: Page, site: string): Promise<void> {
  await begin(page, site);
  await answerAll(page);
  await finish(page);
  await page.waitForText(sentRow(site));
}

test('a photo taken before a restart is still shown after it', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  await addDetails(app.page);
  await begin(app.page);
  await answer(app.page, 'exits', 'fail');
  await app.page.press({ control: 'button', text: `Take a photo for: ${prompt('exits')}` });
  await app.page.waitFor((p) => p.findAll({ control: 'image' }).length === 1, 'the photo');
  const again = await app.restart();
  await again.page.press({ control: 'button', text: `Continue ${SITE}` });
  await again.page.waitForView('inspect');
  const image = again.page.get({ control: 'image' });
  assert.deepEqual(image.blocked, []);
  assert.match(String(image.props['source']), /^oad-file:/);
});

test('the checklist can be extended and trimmed from a surface', { todo: 'definition: no view control and no agent tool runs addChecklistItem or removeChecklistItem, so the checklist the README calls editable cannot be changed' }, () => {
  const definition = readFileSync(exampleDefinition(EXAMPLE), 'utf8');
  const surfaces = JSON.stringify((JSON.parse(definition) as { surfaces: unknown }).surfaces);
  assert.match(surfaces, /"run":"addChecklistItem"/);
  assert.match(surfaces, /"run":"removeChecklistItem"/);
});

// The audit log

test('every outside effect is in the audit log, with the grant used and the press or rule that caused it', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: failingSample() });
  const page = app.page;
  await addDetails(page);
  await begin(page);
  await answerAll(page, { exits: 'fail' });
  await page.press({ control: 'button', text: `Take a photo for: ${prompt('exits')}` });
  await page.waitFor((p) => !p.shows('A photo is needed for this problem.'), 'the photo');
  await finish(page);
  app.advance('PT15M');
  await page.waitForText(waiting(2));
  const records = await app.audit();
  const effects = operations(records);
  assert.deepEqual(
    effects.map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${String(r.principal?.kind)} ${outcome(r)}`),
    ['location.current person ok', 'camera.capturePhoto person ok', 'reports.create person capability.failed', 'reports.create app capability.failed'],
  );
  for (const e of effects) assert.equal(typeof e.data?.['grant'], 'string', 'each names the grant used');
  assert.deepEqual(causes(records, effects[0]!), ['operation:current:person', 'action:recordLocation:person', 'action:startInspection:person', 'action:handler:person']);
  assert.deepEqual(causes(records, effects[1]!), ['operation:capturePhoto:person', 'action:takePhoto:person', 'action:handler:person']);
  assert.deepEqual(causes(records, effects[2]!), ['operation:create:person', 'action:fileReport:person', 'action:sendWaiting:person', 'action:finishInspection:person', 'action:handler:person']);
  assert.deepEqual(causes(records, effects[3]!), ['operation:create:app', 'action:fileReport:app', 'action:sendWaiting:app', 'rule:retryWaiting:app']);
  for (const e of effects.slice(0, 3)) assert.equal(e.surface, 'visual');
  // Showing the photo is loading content the host holds, recorded but not egress to anyone.
  const shown = records.filter((r) => r.kind === 'egress');
  assert.ok(shown.length > 0);
  for (const r of shown) assert.deepEqual([r.outcome, r.data?.['hostReference']], ['ok', true]);
});
