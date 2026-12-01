/**
 * Site inspection, driven end to end through the reference host: the page as
 * an inspector uses it (its two sections, an inspection opened beside the
 * list, the location asked at Start, a photo as the person's own step,
 * documents chosen through the upload path), a manual clock for the
 * 15-minute retry, filing that fails or succeeds, the host going offline and
 * back, a device without a camera, the data folder across restarts, one
 * person on two devices and a second person, and the log. The app has no
 * agent surface.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { causes as chainOf, exampleDefinition, exampleSample, operations, shownRows, start, tempFolder, withoutAnswers } from './drive.ts';
import type { Approval, AuditRecord, Driven, Page, Review, Selector, StartOptions, ViewNode } from './drive.ts';

const EXAMPLE = 'site-inspection';
const START = '2026-11-13T09:00:00Z';
const SITE = 'Riverside block C';
const PHOTO = { name: 'exit.jpg', mediaType: 'image/jpeg', content: 'a photo of the east exit' };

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

/** What the reports service says while it refuses to file. */
const NOT_FILED = 'The reports service is not taking reports at the moment.';

/**
 * Starts the app with a reports service that fails every filing, as a
 * service that is down does, for this run only: a restart files again.
 */
async function startFailing(t: Parameters<typeof start>[0], more: Partial<StartOptions> = {}): Promise<Driven> {
  const app = await start(t, { example: EXAMPLE, clock: START, ...more });
  app.answer('reports.create', { error: NOT_FILED });
  return app;
}

const code = (r: { ok: boolean; error?: { code: string } }): string => (r.ok ? 'ok' : r.error!.code);

// The page

async function type(page: Page, label: string | RegExp, value: string, selector: Selector = { control: 'textInput', text: label }): Promise<void> {
  assert.deepEqual(await page.input(selector, value), { ok: true });
  await page.waitFor((p) => p.get(selector).props['value'] === value, `${String(label)} to read ${value}`);
}

/** Opens the details from home, fills them in and saves them. */
async function addDetails(page: Page, name = 'Dana Reyes', company = 'Acme Safety', license?: string): Promise<void> {
  await page.press({ control: 'button', text: 'Add your details' });
  await page.waitForView('profile');
  await type(page, 'Your name', name);
  await type(page, 'Company', company);
  if (license !== undefined) await type(page, 'License or card number', license);
  assert.deepEqual(await page.submit({ control: 'form', text: 'Inspector details' }), { ok: true });
  await page.waitFor((p) => !p.views.includes('profile'), 'the details to close');
}

/**
 * Starts an inspection from the home form. The first start asks for the
 * location in a small prompt beside Start, answered with `location`.
 */
async function begin(page: Page, site = SITE, address?: string, location: Approval = 'all'): Promise<void> {
  await type(page, 'Site name', site);
  if (address !== undefined) await type(page, 'Site address', address);
  const started = page.submit({ control: 'form', text: 'New inspection' }, 10_000);
  await page.waitFor((p) => p.reviews().length > 0 || p.views.includes('inspect'), 'the location prompt or the inspection');
  const asked = page.reviews()[0];
  if (asked !== undefined) assert.equal(await asked.answer(location), 204);
  assert.deepEqual(await started, { ok: true });
  await page.waitFor((p) => p.views.includes('inspect') && p.titles().includes(site) && p.findAll({ control: 'choice' }).length === CHECKLIST.length, 'the checklist');
}

/** The part of the inspection that holds one checklist item: its answer, note, photos and photo button. */
function item(page: Page, id: string): ViewNode {
  return page.get({ where: (n) => n.children.some((c) => c.props['label'] === prompt(id) && (c.control ?? '').endsWith(':choice')) });
}

/** A selector for a control inside one checklist item, by its label. */
function inItem(page: Page, id: string, label: string): Selector {
  const walk = (n: ViewNode): ViewNode[] => [n, ...n.children.flatMap(walk)];
  const found = walk(item(page, id)).find((n) => n.props['label'] === label && !n.hidden);
  if (found === undefined) throw new Error(`no ${label} for ${id}. The screen shows:\n${page.text()}`);
  return { where: (n) => n.key === found.key };
}

async function answer(page: Page, id: string, result: string): Promise<void> {
  assert.deepEqual(await page.event({ control: 'choice', text: prompt(id) }, 'change', { value: result }), { ok: true });
  await page.waitFor((p) => p.get({ control: 'choice', text: prompt(id) }).props['value'] === result, `${id} to read ${result}`);
}

/** Answers every item: the ones named as given, the rest `pass`. */
async function answerAll(page: Page, results: Record<string, string> = {}): Promise<void> {
  for (const c of CHECKLIST) await answer(page, c.id, results[c.id] ?? 'pass');
  await page.waitFor((p) => !p.shows(/items? still needs? an answer/), 'every item to be answered');
}

/** Takes a photo for an item: the person's own step on their page, answered with a capture. */
async function photo(page: Page, id: string): Promise<void> {
  const pressed = page.press(inItem(page, id, 'Take a photo'), 10_000);
  const step = await page.step();
  assert.equal(step.kind, 'capturePhoto');
  assert.equal(await step.capture(PHOTO), 204);
  assert.deepEqual(await pressed, { ok: true });
  await page.waitFor(() => item(page, id).children.some((c) => (c.control ?? '').endsWith(':image')), 'the photo to be shown');
}

async function finish(page: Page): Promise<void> {
  assert.deepEqual(await page.press({ control: 'button', text: /^Finish and send( later)?$/ }), { ok: true });
  await page.waitFor((p) => !p.views.includes('inspect'), 'the inspection to close');
}

/** A whole inspection, every item passed, from a fresh app to finishing. */
async function inspectAndFinish(page: Page, site = SITE): Promise<void> {
  if (page.shows('Add your details')) await addDetails(page);
  await begin(page, site);
  await answerAll(page);
  await finish(page);
}

const WAITING = { control: 'table', text: 'Inspections waiting to send' };
const SENT = { control: 'table', text: 'Reports you have sent from any device' };

/** Whether the Sent reports table lists a report for the site. */
function isSent(page: Page, site = SITE): boolean {
  return page.findAll(SENT).some((n) => (shownRows(n) ?? []).some((r) => r.cells?.[0]?.value === site));
}

function waitSent(page: Page, site = SITE): Promise<void> {
  return page.waitFor((p) => isSent(p, site), `${site} to be listed as sent`);
}

/** The badge of a waiting inspection that was tried `tries` times. */
function waiting(tries: number): RegExp {
  return new RegExp(`^Not sent after ${tries} tr`);
}

// The log

function creates(records: AuditRecord[]): AuditRecord[] {
  return operations(records, 'reports.create');
}

function fieldsOf(record: AuditRecord): Record<string, unknown> {
  return (record.data?.['input'] as { fields: Record<string, unknown> }).fields;
}

function results(records: AuditRecord[], action: string): AuditRecord[] {
  return records.filter((r) => r.kind === 'action' && r.data?.['action'] === action && r.data?.['phase'] === 'result');
}

function firings(records: AuditRecord[], rule: string): number {
  return records.filter((r) => r.kind === 'rule' && r.data?.['rule'] === rule && r.data?.['phase'] === 'fire').reduce((n, r) => n + (r.count ?? 1), 0);
}

function outcome(r: AuditRecord): string {
  return r.error?.code ?? r.outcome;
}

/** Filings that reached the reports service: a filing repeated under its once key does not. */
function filedOnce(records: AuditRecord[]): AuditRecord[] {
  return creates(records).filter((r) => r.outcome === 'ok' && r.data?.['repeated'] !== true);
}

/**
 * Puts the records of effects done once from one data folder into another,
 * as a host keeps them apart from the writes of the work that made them.
 */
function keepEffectRecords(from: string, to: string): void {
  const file = (data: string): string => {
    const apps = join(data, 'apps');
    const [app] = readdirSync(apps).filter((name) => name.includes('site-inspection'));
    return join(apps, app!, 'state.json');
  };
  type Entry = { key: string[]; value: unknown; version: string };
  const source = JSON.parse(readFileSync(file(from), 'utf8')) as { counter: number; entries: Entry[] };
  const target = JSON.parse(readFileSync(file(to), 'utf8')) as { counter: number; entries: Entry[] };
  const isOnce = (e: Entry): boolean => String(e.key[5]).startsWith('$once.');
  target.entries = [...target.entries.filter((e) => !isOnce(e)), ...source.entries.filter(isOnce)];
  target.counter = Math.max(target.counter, source.counter);
  writeFileSync(file(to), `${JSON.stringify(target)}\n`);
}

/** The chain of causes, each as `kind:name:principal`. */
function causes(records: AuditRecord[], from: AuditRecord): string[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  return chainOf(records, from).map((c, i) => {
    let r: AuditRecord | undefined = from;
    for (let k = 0; k < i && r !== undefined; k++) r = r.cause === undefined ? undefined : byId.get(r.cause);
    return `${c}:${String(r?.principal?.kind)}`;
  });
}

// Opening

test('opens with one permission asked; the sections are Inspections and Your details; no agent is served', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, agent: true });
  assert.deepEqual(app.reviewed.map((r) => [r.key, r.required, r.raw['rate'] ?? null]), [['fileReports', true, { count: 60, per: 'P1D' }]]);
  assert.match(String(app.reviewed[0]!.raw['reason']), /./);
  assert.deepEqual((await app.page.permissions()).map((p) => [p.key, p.status, p.byUse]), [
    ['fileReports', 'held', false],
    ['siteLocation', 'unanswered', false],
    ['problemPhotos', 'held', true],
    ['sendInBackground', 'unanswered', false],
  ], 'location is asked at Start, a photo is the person’s own act, and the background later');
  assert.equal(app.running.agent, undefined);
  assert.ok(app.log.includes('the app has no agent surface, so no agent is served'), app.log.join('\n'));

  const page = app.page;
  assert.deepEqual(page.sections(), ['Inspections', 'Your details']);
  assert.deepEqual(page.titles(), ['Inspections']);
  assert.deepEqual(['In progress', 'Waiting to send', 'Sent'].map((l) => page.get({ control: 'stat', text: l }).props['value']), [0, 0, 0]);
  assert.ok(page.shows('Online: finished inspections are sent at once.'));
  assert.ok(page.shows('Add your details first'));
  assert.equal(page.shows('Start an inspection'), false, 'no inspection can start before the details are given');
  assert.ok(page.shows('Nothing in progress.') && page.shows('No reports sent yet.'));
  assert.deepEqual(operations(await app.audit()), [], 'opening calls nothing outside');
});

test("the inspector's details: empty fields do not submit, cancelling keeps nothing, saved details are trimmed, printed and prefilled", async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await page.press({ control: 'button', text: 'Add your details' });
  await page.waitForView('profile');
  assert.deepEqual(page.views, ['profile'], 'the details are a section of the app: the button chooses it, as the navigation does');
  const empty = await page.submit({ control: 'form', text: 'Inspector details' });
  assert.equal(code(empty), 'action.invalidInput');
  await type(page, 'Your name', '   ');
  await type(page, 'Company', 'Acme Safety');
  assert.equal(code(await page.submit({ control: 'form', text: 'Inspector details' })), 'action.invalidInput', 'a name of spaces counts as empty');
  assert.deepEqual(await page.cancel({ control: 'form', text: 'Inspector details' }), { ok: true });
  await page.waitFor((p) => !p.views.includes('profile'), 'the details to close');
  await page.press({ control: 'button', text: 'Add your details' });
  await page.waitForView('profile');
  assert.deepEqual(page.findAll({ control: 'textInput', where: (n) => ['Your name', 'Company'].includes(String(n.props['label'])) }).map((n) => n.props['value'] ?? null), [null, null], 'what was typed before cancelling is gone');
  await page.cancel({ control: 'form', text: 'Inspector details' });
  await page.waitFor((p) => !p.views.includes('profile'), 'the details to close');

  await addDetails(page, '  Dana Reyes ', ' Acme Safety', ' CSCS-1234 ');
  assert.ok(page.shows('You inspect as Dana Reyes, Acme Safety.'));
  assert.equal(page.shows('Add your details first'), false);
  assert.ok(page.shows('Start an inspection'));
  assert.deepEqual(await page.chooseSection('Your details'), { ok: true });
  await page.waitForView('profile');
  assert.deepEqual(page.views, ['profile']);
  assert.deepEqual(['Your name', 'Company', 'License or card number'].map((l) => page.get({ control: 'textInput', text: l }).props['value']), ['Dana Reyes', 'Acme Safety', 'CSCS-1234']);
});

// A whole inspection

test('a whole inspection: location asked at Start, pass, fail and not applicable, notes, a required photo, documents, then filed at once', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, prompts: 'test' });
  const page = app.page;
  await addDetails(page, 'Dana Reyes', 'Acme Safety', 'CSCS-1234');
  assert.equal(code(await page.submit({ control: 'form', text: 'New inspection' })), 'action.invalidInput', 'no site name');
  assert.equal(page.get({ control: 'textInput', text: 'Site address' }).props['hint'], 'Optional: the location is recorded when you start.');

  await type(page, 'Site name', SITE);
  const started = page.submit({ control: 'form', text: 'New inspection' }, 10_000);
  const asked = await page.review();
  assert.equal(asked.moment, 'call', 'asked when the person’s own act first needs it');
  assert.deepEqual(asked.requests.map((r) => [r.key, r.required, r.raw['rate']]), [['siteLocation', false, { count: 40, per: 'P1D' }]]);
  assert.equal(await asked.answer('all'), 204);
  assert.deepEqual(await started, { ok: true });
  await page.waitForView('inspect');
  assert.deepEqual(page.titles(), ['Inspections', SITE], 'opened beside the list, titled by the site');
  assert.ok(page.shows('51.50721, -0.12759, within 7 m'));
  assert.equal(page.find({ control: 'button', text: 'Record location' }), undefined);
  assert.ok(page.shows(`${SITE} | 0 of 10 | ${START}`), 'listed in progress');
  assert.ok(page.shows('10 items still need an answer.'));
  assert.deepEqual(page.findAll({ control: 'choice' }).map((c) => c.props['label']), CHECKLIST.map((c) => c.prompt));
  assert.equal(page.get({ control: 'button', text: 'Finish and send' }).disabled, true);

  await answer(page, 'exits', 'fail');
  await answer(page, 'access', 'fail');
  await answer(page, 'hotWork', 'na');
  await type(page, 'Note', 'Pallets block the east exit.', inItem(page, 'exits', 'Note'));
  await type(page, 'Note', 'No sign-in sheet at the gate.', inItem(page, 'access', 'Note'));
  await answerAll(page, { exits: 'fail', access: 'fail', hotWork: 'na' });
  assert.equal(page.findAll({ text: 'A photo is needed for this problem.' }).length, 1, 'only the failure of an item that asks for a photo needs one');
  assert.equal(page.get({ control: 'button', text: 'Finish and send' }).disabled, true);
  assert.equal(code(await page.press({ control: 'button', text: 'Finish and send' })), 'action.forbidden');
  assert.equal(page.find({ control: 'fileInput', text: 'Attach photos' }), undefined, 'the camera is there, so no file picker');

  await photo(page, 'exits');
  const image = page.get({ control: 'image' });
  assert.match(String(image.props['source']), /^oad-file:/);
  assert.equal(image.props['alt'], `Photo for: ${prompt('exits')}`);
  await page.waitFor((p) => p.get({ control: 'button', text: 'Finish and send' }).disabled === false, 'finishing to be allowed');

  const permit = await page.upload({ name: 'permit.pdf', mediaType: 'application/pdf', content: '%PDF-1.4 hot work permit' });
  assert.deepEqual(await page.event({ control: 'fileInput', text: 'Attach documents' }, 'change', { value: [permit] }), { ok: true });
  await page.waitFor((p) => (p.get({ control: 'fileInput', text: 'Attach documents' }).props['value'] as unknown[]).length === 1, 'the document to be attached');

  await finish(page);
  await waitSent(page);
  assert.ok(page.shows('Nothing in progress.'));
  assert.deepEqual(['In progress', 'Waiting to send', 'Sent'].map((l) => page.get({ control: 'stat', text: l }).props['value']), [0, 0, 1]);

  const records = await app.audit();
  const filed = creates(records);
  assert.deepEqual(filed.map((r) => [outcome(r), r.principal?.kind]), [['ok', 'person']]);
  const fields = fieldsOf(filed[0]!);
  assert.equal(fields['siteName'], SITE);
  assert.deepEqual(fields['location'], { latitude: 51.50721, longitude: -0.12759, accuracy: 6.5 });
  assert.deepEqual(fields['inspector'], { name: 'Dana Reyes', company: 'Acme Safety', license: 'CSCS-1234' });
  assert.deepEqual(fields['documents'], [permit]);
  assert.equal(fields['failures'], 2);
  const answers = new Map((fields['answers'] as { item: string; result: string; note: string; photos: { uri?: string }[] }[]).map((a) => [a.item, a]));
  assert.deepEqual([answers.get('exits')!.result, answers.get('exits')!.note, answers.get('exits')!.photos.map((p) => p.uri)], ['fail', 'Pallets block the east exit.', [image.props['source']]]);
  assert.deepEqual([answers.get('access')!.note, answers.get('access')!.photos], ['No sign-in sheet at the gate.', []]);
  assert.equal(answers.get('hotWork')!.result, 'na');
  assert.deepEqual(results(records, 'finishInspection').map((r) => r.data?.['output']), ['Sent.']);
});

test('two reports filed: each is kept by the reports service, and the Sent list shows each with a short number of its own, in the order they were filed', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await inspectAndFinish(page, 'North gate');
  await waitSent(page, 'North gate');
  app.advance('PT1H');
  await inspectAndFinish(page, 'South yard');
  await waitSent(page, 'South yard');
  const sentRows = (p: Page) => p.findAll(SENT).flatMap((n) => shownRows(n) ?? []).map((r) => r.cells?.map((c) => c.value) ?? []);
  const numbers = new Map(sentRows(page).map((cells) => [String(cells[0]), cells[3]]));
  assert.deepEqual(Object.fromEntries(numbers), { 'North gate': 1, 'South yard': 2 }, 'a number a person can read aloud');
  // Each is a report of its own in the reports service, as the host writes them to its data folder.
  const again = await app.restart();
  await again.page.waitFor((p) => sentRows(p).length === 2, 'the Sent list after a restart');
  assert.deepEqual(Object.fromEntries(sentRows(again.page).map((cells) => [String(cells[0]), cells[3]])), { 'North gate': 1, 'South yard': 2 }, 'the same numbers after a restart');
  // The count is the instance's: the next report filed takes the next number.
  await inspectAndFinish(again.page, 'East shed');
  await waitSent(again.page, 'East shed');
  assert.equal(new Map(sentRows(again.page).map((cells) => [String(cells[0]), cells[3]])).get('East shed'), 3);
  await again.auditAll();
  const [folder] = readdirSync(join(again.data, 'apps')).filter((name) => name.includes('site-inspection'));
  const kept = JSON.parse(readFileSync(join(again.data, 'apps', folder!, 'records.json'), 'utf8')) as { collections: { name: string; records: { id: string; siteName: string }[] }[] };
  const reports = kept.collections.find((c) => c.name === 'site-inspections')?.records ?? [];
  assert.deepEqual(reports.map((r) => r.siteName), ['North gate', 'South yard', 'East shed']);
  assert.equal(new Set(reports.map((r) => r.id)).size, 3, 'each kept under an id of its own');
});

test('answers that are not offered, and values of the wrong kind, are refused and change nothing', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await addDetails(page);
  await begin(page);
  const exits = { control: 'choice', text: prompt('exits') };
  assert.equal(code(await page.event(exits, 'change', { value: 'maybe' })), 'action.invalidInput');
  assert.equal(code(await page.input(exits, 'maybe')), 'action.invalidInput');
  assert.equal(code(await page.event(exits, 'change', { value: null })), 'action.invalidInput', 'the result must be one of the three answers');
  await answer(page, 'exits', 'fail');
  const note = inItem(page, 'exits', 'Note');
  assert.equal(code(await page.input(note, 42)), 'action.invalidInput');
  const docs = { control: 'fileInput', text: 'Attach documents' };
  assert.equal(code(await page.event(docs, 'change', { value: 'permit.pdf' })), 'action.invalidInput');
  const forged = await page.event(docs, 'change', { value: [{ id: 'not-issued', name: 'permit.pdf', mediaType: 'application/pdf', uri: 'oad-file:not-issued' }] });
  assert.equal(code(forged), 'action.invalidInput');
  const memo = await page.upload({ name: 'memo.wav', mediaType: 'audio/wav', content: 'RIFF' });
  assert.equal(code(await page.event(docs, 'change', { value: [memo] })), 'action.invalidInput', 'documents accept documents, images and spreadsheets');
  assert.equal(page.get(note).props['value'], '');
  assert.deepEqual(page.get(docs).props['value'], []);
  const changed = (await app.audit()).filter((r) => r.kind === 'action' && ['noteItem', 'setDocuments'].includes(String(r.data?.['action'])) && r.data?.['phase'] === 'result' && r.outcome === 'ok');
  assert.deepEqual(changed, [], 'no refused value reached an action');
});

test('an inspection in progress opens from the list where it was left; discarding asks in place first', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  await addDetails(page);
  await begin(page, 'Site A');
  await answer(page, 'exits', 'pass');
  await page.back();
  await page.waitFor((p) => p.views.length === 1, 'the inspection to close');
  await begin(page, 'Site B');
  await page.back();
  await page.waitFor((p) => p.views.length === 1, 'the inspection to close');
  assert.ok(page.shows(`Site A | 1 of 10 | ${START}`) && page.shows(`Site B | 0 of 10 | ${START}`));

  assert.deepEqual(await page.select(/^Site A \|/, { control: 'table', text: 'Inspections in progress' }), { ok: true });
  await page.waitFor((p) => p.titles()[1] === 'Site A', 'Site A beside the list');
  assert.equal(page.get({ control: 'choice', text: prompt('exits') }).props['value'], 'pass');

  await page.select(/^Site B \|/, { control: 'table', text: 'Inspections in progress' });
  await page.waitFor((p) => p.titles()[1] === 'Site B', 'Site B beside the list');
  const declined = page.press({ control: 'button', text: 'Discard' });
  const ask = await page.nextQuestion();
  assert.deepEqual([ask.kind, ask.action], ['event', 'discardInspection'], 'asked at the button that was pressed');
  assert.ok(ask.key !== null && ask.key === page.get({ control: 'button', text: 'Discard' }).key);
  assert.deepEqual(await ask.answer(false), { ok: true });
  assert.equal(code(await declined), 'action.declined');
  assert.ok(page.shows(`Site B | 0 of 10 | ${START}`), 'nothing was removed');

  const accepted = page.press({ control: 'button', text: 'Discard' });
  assert.deepEqual(await (await page.nextQuestion()).answer(true), { ok: true });
  assert.deepEqual(await accepted, { ok: true });
  await page.waitFor((p) => !p.shows(/^Site B \|/), 'Site B to go');
  assert.deepEqual(results(await app.audit(), 'discardInspection').map(outcome), ['action.declined', 'ok']);
});

// Filing and the outbox

test('filing fails: the inspection waits with its attempt count, is tried every 15 minutes and on Send now, and is filed once the service answers', async (t) => {
  const app = await startFailing(t);
  const page = app.page;
  await inspectAndFinish(page);
  await page.waitForText(waiting(1));
  assert.ok(page.shows('No reports sent yet.'));
  assert.equal(page.get({ control: 'stat', text: 'Waiting to send' }).props['value'], 1);
  app.advance('PT15M');
  await page.waitForText(waiting(2));
  assert.deepEqual(await page.press({ control: 'button', text: 'Send now' }), { ok: true });
  await page.waitForText(waiting(3));
  const records = await app.audit();
  assert.deepEqual(creates(records).map((r) => [r.at, r.principal?.kind, outcome(r)]), [
    [START, 'person', 'capability.failed'],
    ['2026-11-13T09:15:00Z', 'app', 'capability.failed'],
    ['2026-11-13T09:15:00Z', 'person', 'capability.failed'],
  ]);
  assert.equal(firings(records, 'retryWaiting'), 1);

  // The service answers again: the app, opened with a connection, sends it at once.
  const again = await app.restart();
  assert.deepEqual(again.reviewed, []);
  await waitSent(again.page);
  assert.equal(again.page.get({ control: 'stat', text: 'Waiting to send' }).props['value'], 0);
  assert.deepEqual(filedOnce(await again.audit()).map((r) => r.at), ['2026-11-13T09:15:00Z']);
});

test('finishing says what happened: Sent. only when the report was filed, otherwise that it waits', async (t) => {
  const app = await startFailing(t);
  await inspectAndFinish(app.page);
  await app.page.waitForText(waiting(1));
  app.setOnline(false);
  await inspectAndFinish(app.page, 'Offline site');
  assert.deepEqual(results(await app.audit(), 'finishInspection').map((r) => r.data?.['output']), [
    'Not sent yet. It is waiting and will be sent as soon as filing works again.',
    'Not sent yet. It is waiting and will be sent when there is a connection.',
  ]);
});

test('a report left waiting is sent as soon as the app opens with a connection', async (t) => {
  const app = await startFailing(t);
  await inspectAndFinish(app.page);
  await app.page.waitForText(waiting(1));
  const again = await app.restart();
  const records = await again.waitForAudit((r) => filedOnce(r).length > 0, 'the report to be filed on open');
  const filed = filedOnce(records)[0]!;
  assert.equal(filed.at, START, 'at once, not at the next retry');
  assert.ok(causes(records, filed).includes('rule:sendWhenOnline:app'), causes(records, filed).join(' < '));
  await waitSent(again.page);
});

const BACKGROUND_REASON = 'When a finished inspection could not be sent, wake the app every 15 minutes to send it, even when the app is closed.';

/** Answers every item and presses Finish; resolves once the prompt for sending in the background holds it. */
async function finishAsked(page: Page): Promise<{ finished: Promise<unknown>; asked: Review }> {
  await answerAll(page);
  let settled = false;
  const finished = page.press({ control: 'button', text: 'Finish and send' }, 10_000).finally(() => (settled = true));
  const asked = await page.review();
  assert.equal(asked.moment, 'call', 'asked at the person’s own act');
  assert.deepEqual(asked.requests.map((r) => [r.key, r.raw['reason']]), [['sendInBackground', BACKGROUND_REASON]]);
  assert.equal(settled, false, 'Finish waits for the answer');
  return { finished, asked };
}

function wakes(records: AuditRecord[]): string[] {
  return operations(records, 'scheduler.wakeAt').map((r) => `${String((r.data?.['input'] as { at?: string } | undefined)?.at)} ${String(r.principal?.kind)} ${outcome(r)}`);
}

test('sending in the background is asked the first time it is needed: when Finish leaves a report waiting, and allowed, the app sets a wake for it', async (t) => {
  const app = await startFailing(t, { prompts: 'test' });
  const page = app.page;
  await addDetails(page);
  await begin(page);
  assert.equal((await page.permissions()).find((p) => p.key === 'sendInBackground')?.status, 'unanswered');
  const { finished, asked } = await finishAsked(page);
  assert.equal(await asked.answer('all'), 204);
  assert.deepEqual(await finished, { ok: true });
  await page.waitForText(waiting(1));
  assert.equal((await page.permissions()).find((p) => p.key === 'sendInBackground')?.status, 'held');
  assert.deepEqual(wakes(await app.audit()), ['2026-11-13T09:15:00Z person ok'], 'one wake, 15 minutes on');
});

test('sending in the background closed without an answer at Finish: no wake, and the next Finish asks again; declined there, no wake and nobody is asked again', async (t) => {
  const app = await startFailing(t, { prompts: 'test' });
  const page = app.page;
  await addDetails(page);
  await begin(page, 'First');
  const first = await finishAsked(page);
  assert.equal(await first.asked.dismiss(), 204);
  assert.deepEqual(await first.finished, { ok: true });
  await page.waitForText(waiting(1));
  assert.equal((await page.permissions()).find((p) => p.key === 'sendInBackground')?.status, 'unanswered', 'closing decides nothing');
  assert.deepEqual(wakes(await app.audit()), ['2026-11-13T09:15:00Z person grant.denied'], 'the wake was not set');

  // The retry while the page is open needs no permission and asks nobody.
  app.advance('PT15M');
  await page.waitForText(waiting(2));
  assert.equal(page.reviews().length, 0);

  await begin(page, 'Second');
  const second = await finishAsked(page);
  assert.equal(await second.asked.answer('none'), 204);
  assert.deepEqual(await second.finished, { ok: true });
  assert.equal((await page.permissions()).find((p) => p.key === 'sendInBackground')?.status, 'declined');

  await begin(page, 'Third');
  await answerAll(page);
  await finish(page);
  assert.equal(page.reviews().length, 0, 'not asked again');
  assert.deepEqual(wakes(await app.audit()), ['2026-11-13T09:15:00Z person grant.denied', '2026-11-13T09:30:00Z person grant.denied'], 'no wake is asked for once it is declined');
  assert.equal(page.get({ control: 'stat', text: 'Waiting to send' }).props['value'], 3);

  // Turned on in App info, the next retry sets the wake.
  assert.deepEqual(await page.setPermission('sendInBackground', true), { ok: true });
  app.advance('PT15M');
  await page.waitForText(waiting(3));
  const records = await app.waitForAudit((r) => wakes(r).length === 3, 'the wake set by the retry');
  assert.equal(wakes(records)[2], '2026-11-13T09:45:00Z app ok');
});

test('with the background permission allowed at Finish, the wake sends a waiting report while no page is open', async (t) => {
  const app = await startFailing(t);
  await inspectAndFinish(app.page);
  await app.page.waitForText(waiting(1));
  assert.equal((await app.page.permissions()).find((p) => p.key === 'sendInBackground')?.status, 'held', 'allowed when Finish asked');

  const closed = await app.restart({ page: false });
  assert.ok(closed.log.some((l) => /nobody|no page/.test(l)), closed.log.join('\n'));
  closed.advance('PT15M');
  // A page opened afterwards reads, in App info, what happened while none was open; the clock has not moved since.
  const owner = await closed.pageOf(closed.running.people[0]!.id);
  const records = await closed.waitForAudit((r) => creates(r).some((x) => x.outcome === 'ok'), 'the report filed while no page was open', 5000, owner);
  const filed = creates(records).find((x) => x.outcome === 'ok')!;
  assert.deepEqual([filed.at, filed.principal?.kind], ['2026-11-13T09:15:00Z', 'app']);
  assert.ok(causes(records, filed).includes('rule:sendOnWake:app'), causes(records, filed).join(' < '));
  assert.equal(firings(records, 'retryWaiting'), 0, 'the retry runs only while the app is open');
  await waitSent(owner);
});

test('without the background permission the retry runs while a page is open, and nothing is sent while none is', async (t) => {
  // Declined when Finish first needs it.
  const app = await startFailing(t, { approve: { sendInBackground: false } });
  await inspectAndFinish(app.page);
  await app.page.waitForText(waiting(1));
  app.advance('PT15M');
  await app.page.waitForText(waiting(2));
  const closed = await app.restart({ page: false });
  closed.advance('PT1H');
  // Nothing was tried in the hour with no page open; the page opened afterwards sends it.
  const owner = await closed.pageOf(closed.running.people[0]!.id);
  await waitSent(owner);
  const records = await closed.audit(owner);
  assert.deepEqual(creates(records).map((r) => [r.at, outcome(r)]), [
    [START, 'capability.failed'],
    ['2026-11-13T09:15:00Z', 'capability.failed'],
    ['2026-11-13T10:15:00Z', 'ok'],
  ]);
  assert.ok(causes(records, filedOnce(records)[0]!).includes('rule:sendWhenOnline:app'), 'sent because a page opened');
});

test('offline: finishing keeps the inspection on the device and the page says so; back online it is sent at once', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, online: false });
  const page = app.page;
  assert.ok(page.shows('No connection'));
  await inspectAndFinish(page);
  assert.deepEqual(creates(await app.audit()), [], 'nothing was tried without a connection');
  await page.waitFor((p) => p.get({ control: 'stat', text: 'Waiting to send' }).props['value'] === 1, 'the report to wait');
  assert.ok(page.shows('No reports sent yet.'));
  app.setOnline(true);
  await waitSent(page);
  assert.ok(page.shows('Online: finished inspections are sent at once.'));
  const records = await app.audit();
  const filed = creates(records);
  assert.deepEqual(filed.map((r) => [outcome(r), r.principal?.kind]), [['ok', 'app']]);
  assert.ok(causes(records, filed[0]!).includes('rule:sendWhenOnline:app'), causes(records, filed[0]!).join(' < '));
});

test('a report filed just before the process loses its last write is not filed a second time', async (t) => {
  const app = await startFailing(t);
  await inspectAndFinish(app.page);
  await app.page.waitForText(waiting(1));
  await app.auditAll();
  const lostWrite = join(tempFolder(t), 'device');
  cpSync(app.data, lostWrite, { recursive: true });
  const online = await app.restart();
  await waitSent(online.page);
  const first = filedOnce(await online.auditAll());
  assert.equal(first.length, 1);
  // The write that recorded the report as sent is lost; the record that it was filed is kept apart from it.
  keepEffectRecords(online.data, lostWrite);
  const restarted = await start(t, { example: EXAMPLE, clock: '2026-11-13T09:01:00Z', data: lostWrite });
  await waitSent(restarted.page);
  const again = creates(await restarted.auditAll()).filter((r) => fieldsOf(r)['inspectionId'] === fieldsOf(first[0]!)['inspectionId'] && r.at === '2026-11-13T09:01:00Z');
  assert.deepEqual(again.map((r) => [outcome(r), r.data?.['repeated']]), [['ok', true]], 'the filing is repeated from its record, and the service is not called again');
});

// Permissions

test('location declined at the prompt: an inspection with no address cannot be finished, one with an address can, and turned on later it records', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, prompts: 'test' });
  const page = app.page;
  await addDetails(page);
  await begin(page, 'No address', undefined, 'none');
  assert.ok(page.find({ control: 'button', text: 'Record location' }) !== undefined);
  await answerAll(page);
  assert.deepEqual(await page.press({ control: 'button', text: 'Finish and send' }), { ok: true }, 'the handler catches the refusal');
  assert.ok(page.views.includes('inspect'));
  assert.deepEqual(results(await app.audit(), 'finishInspection').map(outcome), ['action.forbidden']);
  await page.back();
  await page.waitFor((p) => p.views.length === 1, 'the inspection to close');

  await begin(page, 'With address', '12 Quay Street');
  assert.ok(page.shows('12 Quay Street'));
  await answerAll(page);
  await finish(page);
  await waitSent(page, 'With address');
  assert.deepEqual(creates(await app.audit()).map((r) => [fieldsOf(r)['location'], fieldsOf(r)['siteAddress']]), [[null, '12 Quay Street']]);

  // Turned on in App info, Record location works on the inspection left without one.
  assert.equal((await page.permissions()).find((p) => p.key === 'siteLocation')?.status, 'declined');
  assert.deepEqual(await page.setPermission('siteLocation', true), { ok: true });
  await page.select(/^No address \|/, { control: 'table', text: 'Inspections in progress' });
  await page.waitFor((p) => p.titles()[1] === 'No address', 'the inspection beside the list');
  assert.deepEqual(await page.press({ control: 'button', text: 'Record location' }), { ok: true });
  await page.waitForText('51.50721, -0.12759, within 7 m');
});

test('the position cannot be found at the start: the inspection says so, and Record location tries again', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: withoutAnswers(exampleSample(EXAMPLE), 'location.current') });
  await addDetails(app.page);
  await begin(app.page);
  assert.ok(app.page.find({ control: 'button', text: 'Record location' }) !== undefined);
  const again = await app.restart({ sample: exampleSample(EXAMPLE) });
  await again.page.select(new RegExp(`^${SITE} \\|`), { control: 'table', text: 'Inspections in progress' });
  await again.page.waitFor((p) => p.titles()[1] === SITE, 'the inspection beside the list');
  assert.deepEqual(await again.page.press({ control: 'button', text: 'Record location' }), { ok: true });
  await again.page.waitForText('51.50721, -0.12759, within 7 m');
  assert.deepEqual(operations(await again.audit(), 'location.current').map((r) => [outcome(r), r.principal?.kind]), [['capability.failed', 'person'], ['ok', 'person']]);
});

test('a problem met on the inspection screen is shown there', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, sample: withoutAnswers(exampleSample(EXAMPLE), 'location.current') });
  await addDetails(app.page);
  await begin(app.page);
  await app.page.waitForText('Something went wrong');
  assert.match(String(app.page.get({ control: 'alert', text: 'Something went wrong' }).props['message']), /location/i);
});

test('with location declined, the start form asks for the address', async (t) => {
  // The person declines location when the first Start asks for it.
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { siteLocation: false } });
  const page = app.page;
  await addDetails(page);
  assert.equal(page.get({ control: 'textInput', text: 'Site address' }).props['required'], false, 'optional while the location may be recorded');
  await begin(page, 'First');
  await page.back();
  await page.waitFor((p) => p.views.length === 1, 'the inspection to close');
  const address = page.get({ control: 'textInput', text: 'Site address' });
  assert.equal(address.props['required'], true);
  assert.equal(address.props['hint'], 'Location is turned off, so please enter the address.');
  await type(page, 'Site name', 'Second');
  const refused = await page.submit({ control: 'form', text: 'New inspection' });
  assert.ok(!refused.ok, 'no inspection starts without the address');
  await begin(page, 'Second', '2 Dock Road');
  assert.deepEqual(operations(await app.audit(), 'location.current').map(outcome), ['grant.denied'], 'and no location is tried while it is declined');
});

test('a device without a camera: the photo button becomes a file picker, and the photo is chosen from the device', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, without: ['camera'] });
  const page = app.page;
  await addDetails(page);
  await begin(page);
  await answer(page, 'exits', 'fail');
  assert.equal(page.find({ control: 'button', text: 'Take a photo' }), undefined);
  const picker = inItem(page, 'exits', 'Attach photos');
  const chosen = await page.upload(PHOTO);
  assert.deepEqual(await page.event(picker, 'change', { value: [chosen] }), { ok: true });
  await page.waitFor(() => item(page, 'exits').children.some((c) => (c.control ?? '').endsWith(':image')) || !page.shows('A photo is needed for this problem.'), 'the photo to be attached');
  await answerAll(page, { exits: 'fail' });
  await finish(page);
  await waitSent(page);
  assert.equal(((fieldsOf(creates(await app.audit())[0]!)['answers'] as { item: string; photos: unknown[] }[]).find((a) => a.item === 'exits')!.photos).length, 1);
});

test('taking a photo turned off in App info: the photo fails and a failure that needs one blocks finishing', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  const page = app.page;
  assert.deepEqual(await page.setPermission('problemPhotos', false), { ok: true });
  await addDetails(page);
  await begin(page);
  await answerAll(page, { exits: 'fail' });
  await page.press(inItem(page, 'exits', 'Take a photo'));
  assert.equal(page.hostMessages('request').filter((m) => m['kind'] === 'interaction').length, 0, 'no step is put to the person');
  assert.ok(page.shows('A photo is needed for this problem.'));
  assert.equal(page.get({ control: 'button', text: 'Finish and send' }).disabled, true);
  assert.deepEqual(operations(await app.audit(), 'camera.capturePhoto').map(outcome), ['grant.denied']);
});

test('narrowed permissions: approximate positions only record no location, and a lower filing rate sends the next report to the outbox', async (t) => {
  // The location is narrowed at the prompt of the first Start.
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { fileReports: { rate: { count: 1, per: 'P1D' } }, siteLocation: { where: "input.precision == 'approximate'" } } });
  const page = app.page;
  await addDetails(page);
  await begin(page, 'First', '1 Dock Road');
  assert.ok(page.find({ control: 'button', text: 'Record location' }) !== undefined, 'the app asks only for a precise position');
  await answerAll(page);
  await finish(page);
  await waitSent(page, 'First');
  await begin(page, 'Second', '2 Dock Road');
  await answerAll(page);
  await finish(page);
  await page.waitForText(waiting(1));
  const records = await app.audit();
  const issued = records.filter((r) => r.kind === 'grant.issue').map((r) => r.data?.['grant'] as { request?: string; where?: string[]; rate?: unknown });
  assert.deepEqual(issued.find((g) => g.request === 'siteLocation')?.where, ["input.precision == 'approximate'"]);
  assert.deepEqual(operations(records, 'location.current').map(outcome), ['grant.denied', 'grant.denied']);
  assert.deepEqual(creates(records).map(outcome), ['ok', 'grant.rateLimited']);
});

test('the reports permission declined: the app does not open, the page names it, and turning it on opens it', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, approve: { fileReports: false }, allowFailure: true });
  assert.equal(app.ready.ok, false);
  const status = await app.page.waitForStatus(['declined']);
  assert.deepEqual((status['declined'] as { requests: { key: string }[] }).requests.map((r) => r.key), ['fileReports']);
  assert.equal(await app.page.reopen(['fileReports']), 200);
  await app.page.waitForStatus(['ready']);
});

// What is kept, and whose it is

test('what survives a restart: device and user state stay, session state goes, and nothing is asked twice', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START });
  let page = app.page;
  await inspectAndFinish(page, 'Filed site');
  await waitSent(page, 'Filed site');
  await begin(page);
  await answer(page, 'exits', 'fail');
  await type(page, 'Note', 'Pallets block the east exit.', inItem(page, 'exits', 'Note'));
  await photo(page, 'exits');
  await page.back();
  await type(page, 'Site name', 'Half typed');

  const again = await app.restart();
  assert.deepEqual(again.reviewed, [], 'nothing is asked again');
  page = again.page;
  assert.deepEqual(page.views, ['home']);
  assert.ok(page.shows('You inspect as Dana Reyes, Acme Safety.'), 'user scope: the profile');
  assert.ok(isSent(page, 'Filed site'), 'user scope: the sent list');
  assert.ok(page.shows(`${SITE} | 1 of 10 | ${START}`), 'device scope: the draft');
  assert.equal(page.get({ control: 'textInput', text: 'Site name' }).props['value'] ?? null, null, 'session scope: what was being typed');
  await page.select(new RegExp(`^${SITE} \\|`), { control: 'table', text: 'Inspections in progress' });
  await page.waitFor((p) => p.titles()[1] === SITE, 'the draft beside the list');
  assert.equal(page.get({ control: 'choice', text: prompt('exits') }).props['value'], 'fail');
  assert.equal(page.get(inItem(page, 'exits', 'Note')).props['value'], 'Pallets block the east exit.');
  const image = page.get({ control: 'image' });
  assert.deepEqual(image.blocked, [], 'the photo taken before the restart is still shown');
});

test('one inspector on two devices: drafts stay on the device; details, waiting reports and sent reports follow her; a second person has their own', async (t) => {
  const app = await start(t, { example: EXAMPLE, clock: START, people: [{ id: 'dana', name: 'Dana', devices: ['tablet', 'phone'] }, { id: 'sam', name: 'Sam' }] });
  const tablet = app.page;
  await inspectAndFinish(tablet, 'Filed site');
  await waitSent(tablet, 'Filed site');
  await begin(tablet, 'Draft on the tablet');
  await tablet.back();
  const phone = await app.pageOf('dana', 'phone', { shown: 1 });
  assert.ok(phone.shows('You inspect as Dana Reyes, Acme Safety.'), 'the details follow her');
  assert.ok(isSent(phone, 'Filed site'), 'so do the reports she sent');
  assert.equal(phone.shows(/^Draft on the tablet \|/), false, 'the draft stays on the tablet');
  assert.equal(phone.get({ control: 'stat', text: 'In progress' }).props['value'], 0);

  // A report finished on the tablet without a connection waits with her: the phone lists it, and Sam does not.
  const sam = await app.pageOf('sam');
  app.setOnline(false);
  await begin(tablet, 'Finished offline', '3 Dock Road');
  await answerAll(tablet);
  await finish(tablet);
  await phone.waitFor((p) => p.get({ control: 'stat', text: 'Waiting to send' }).props['value'] === 1 && p.shows(/^Finished offline \|/), 'the waiting report on her phone');
  assert.equal(sam.get({ control: 'stat', text: 'Waiting to send' }).props['value'], 0);
  app.setOnline(true);
  await waitSent(phone, 'Finished offline');
  const offline = creates(await app.audit()).filter((r) => fieldsOf(r)['siteName'] === 'Finished offline');
  assert.equal(offline.filter((r) => r.outcome === 'ok' && r.data?.['repeated'] !== true).length, 1, 'filed once, though both of her open pages came back online');

  assert.ok(sam.shows('Add your details first'), 'Sam has details of his own');
  assert.ok(sam.shows('No reports sent yet.'));
  assert.equal(sam.shows(/^Draft on the tablet \|/), false);
  await addDetails(sam, 'Sam Okoro', 'Acme Safety');
  await inspectAndFinish(sam, 'Sam site');
  await waitSent(sam, 'Sam site');
  assert.equal(isSent(tablet, 'Sam site'), false, "Dana's list is her own");
  // App info: Sam reads his own filing in full and Dana's in outline.
  const seen = await sam.activity();
  const filings = seen.filter((r) => r.kind === 'operation' && r.data?.['operation'] === 'create');
  assert.ok(filings.some((r) => r.outline === undefined && r.principal?.id === 'sam'), 'his own, in full');
  assert.ok(filings.some((r) => r.outline === true && r.principal === undefined), "Dana's, in outline: no input and nobody named");
  assert.deepEqual((await sam.people()).map((p) => p.id).sort(), ['dana', 'sam']);
});

test('on a host shared by two people, the wake a member’s Finish set sends that member’s waiting report while nobody is present', async (t) => {
  const app = await startFailing(t, { people: [{ id: 'dana', name: 'Dana' }, { id: 'sam', name: 'Sam' }] });
  // Shared among several people, the app's optional permissions are put to the owner as it opens.
  assert.deepEqual(app.reviewed.filter((r) => r.key === 'sendInBackground').map((r) => r.required), [false]);
  const sam = await app.pageOf('sam');
  await addDetails(sam, 'Sam Okoro', 'Acme Safety');
  await inspectAndFinish(sam, 'Sam site');
  await sam.waitForText(waiting(1));
  const wake = operations(await app.audit(), 'scheduler.wakeAt')[0];
  assert.deepEqual([wake?.data?.['input'], wake?.principal?.id, outcome(wake!)], [{ at: '2026-11-13T09:15:00Z', key: 'waiting:sam' }, 'sam', 'ok'], 'set by Sam’s Finish, under the owner’s permission');

  const closed = await app.restart({ page: false });
  closed.advance('PT15M');
  // The owner reads the whole log; pages opened afterwards, with the clock not moved since.
  const dana = await closed.pageOf('dana');
  const records = await closed.waitForAudit((r) => creates(r).some((x) => x.outcome === 'ok'), 'Sam’s report filed while nobody was present', 5000, dana);
  const filed = creates(records).find((x) => x.outcome === 'ok')!;
  assert.deepEqual([filed.at, filed.principal?.kind, filed.principal?.onBehalfOf?.id], ['2026-11-13T09:15:00Z', 'app', 'sam'], 'the app acted for Sam, not for the owner');
  assert.equal(fieldsOf(filed)['siteName'], 'Sam site');
  assert.ok(causes(records, filed).includes('rule:sendOnWake:app'), causes(records, filed).join(' < '));
  const later = await closed.pageOf('sam');
  await waitSent(later, 'Sam site');
  assert.equal(isSent(dana, 'Sam site'), false, 'it stays Sam’s');
});

test('every outside effect is in the log, with the grant used and the press or rule that caused it', async (t) => {
  const app = await startFailing(t);
  const page = app.page;
  await addDetails(page);
  await begin(page);
  await answerAll(page, { exits: 'fail' });
  await photo(page, 'exits');
  await finish(page);
  app.advance('PT15M');
  await page.waitForText(waiting(2));
  const records = await app.audit();
  const effects = operations(records);
  const said = effects.map((r) => `${String(r.data?.['capability'])}.${String(r.data?.['operation'])} ${String(r.principal?.kind)} ${outcome(r)}`);
  assert.deepEqual(said.slice(0, 4), [
    'location.current person ok',
    'camera.capturePhoto person ok',
    'reports.create person capability.failed',
    'scheduler.wakeAt person ok',
  ]);
  // A quarter of an hour on, with the page open: the retry tries again and asks for the next wake, and the wake that came asks for the next one too (one wake per person, so the second only replaces the first).
  assert.deepEqual(said.slice(4).sort(), ['reports.create app capability.failed', 'scheduler.wakeAt app ok', 'scheduler.wakeAt app ok']);
  for (const e of effects) assert.equal(typeof e.data?.['grant'], 'string', 'each names the grant used');
  assert.match(causes(records, effects[0]!).at(-1)!, /^handler:.*:person$/, 'the press of Start');
  assert.ok(causes(records, effects[1]!).includes('action:takePhoto:person'));
  assert.ok(causes(records, effects[2]!).includes('action:finishInspection:person'));
  assert.ok(causes(records, effects[3]!).includes('action:finishInspection:person'), 'the wake is asked for by Finish');
  assert.deepEqual(effects[3]!.data?.['input'], { at: '2026-11-13T09:15:00Z', key: 'waiting:local-user' });
  const later = effects.slice(4);
  const tried = later.find((r) => r.data?.['operation'] === 'create')!;
  assert.equal(causes(records, tried).at(-1), 'timer:retryWaiting:app');
  const wakes = later.filter((r) => r.data?.['operation'] === 'wakeAt');
  assert.equal(wakes.filter((r) => causes(records, r).at(-1) === 'timer:retryWaiting:app').length, 1, 'the retry sets the next wake');
  assert.equal(wakes.filter((r) => causes(records, r).includes('rule:sendOnWake:app')).length, 1, 'the wake that came with the page open only asks for the next one');
  for (const w of wakes) assert.deepEqual(w.data?.['input'], { at: '2026-11-13T09:30:00Z', key: 'waiting:local-user' });
});
