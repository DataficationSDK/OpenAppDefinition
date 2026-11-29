// Opens every example app of the guide on the reference host, for an owner
// who approves every request, with its sample document, and goes to every
// section. A node drawn as a placeholder, a refused address, a handler
// failure or a diagnostic of the view fails the test, as does an app that
// does not open.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { operations, start } from '../../../examples/test/drive.ts';
import type { Page, ResolvedSurface, ViewNode } from '../../../examples/test/drive.ts';
import { guideExamplePath, guideExamples } from '../src/guide.ts';

/** Every problem the screen shows, one line each. */
function problems(tree: ResolvedSurface): string[] {
  const found: string[] = [];
  for (const d of tree.diagnostics) found.push(`diagnostic ${d.code}${d.pointer === undefined ? '' : ` at ${d.pointer}`}: ${d.message}`);
  const visit = (n: ViewNode): void => {
    if (n.control === null) found.push(`placeholder at ${n.pointer}`);
    if (n.replaced !== null) found.push(`${n.replaced.requested} replaced by ${n.replaced.by} at ${n.pointer}: ${n.replaced.note}`);
    if (n.blocked.length > 0) found.push(`refused address in ${n.blocked.map((b) => b.prop).join(', ')} at ${n.pointer}`);
    if (n.error !== null) found.push(`handler failed at ${n.pointer}: ${n.error.code} ${n.error.message}`);
    for (const c of n.children) visit(c);
    for (const instances of Object.values(n.slots)) for (const i of instances) for (const c of i.nodes) visit(c);
  };
  for (const v of tree.views) if (v.root !== null) visit(v.root);
  return found;
}

function check(page: Page, where: string): void {
  const tree = page.tree();
  assert.ok(tree.views.length > 0, `${where}: no view is shown`);
  for (const v of tree.views) assert.ok(v.root !== null, `${where}: the view ${v.view} draws nothing`);
  assert.deepEqual(problems(tree), [], `${where} shows problems. The screen shows:\n${page.text()}`);
}

// Each app is opened twice: online, where its sample document answers for the
// service it uses (nothing reaches a real network), and with the host offline,
// where every service is unreachable and the app must still draw.
for (const example of guideExamples()) for (const online of [true, false]) {
  test(`the guide example ${example.name} opens ${online ? 'online' : 'offline'} and every section draws`, async (t) => {
    const app = await start(t, {
      definition: guideExamplePath(example.name),
      sample: example.sample === undefined ? false : guideExamplePath(example.name, 'sample'),
      clock: '2026-11-13T12:00:00Z',
      approve: 'all',
      online,
    });
    assert.equal(app.ready.ok, true);
    check(app.page, `${example.name} at its start view`);
    for (const section of app.page.sections()) {
      const result = await app.page.chooseSection(section);
      assert.equal(result.ok, true, `${example.name}: the section ${section} could not be chosen`);
      check(app.page, `${example.name} in the section ${section}`);
    }
  });
}

// When a permission is asked, as the capabilities and mistakes topics say:
// for one person, an optional request is asked when the person's own act
// first needs it; with several people, the app's optional requests are put
// to the owner as it opens. The reference host shows notifications only
// inside the app, so it gives the plants' reminders without asking, and
// the reminder the clock causes is sent.

test('for one person, an optional permission is asked at first use, and notifications kept inside the app are given without asking', async (t) => {
  const app = await start(t, { definition: guideExamplePath('plants'), sample: false, clock: '2026-11-13T12:00:00Z', approve: 'all', keptInside: true });
  assert.deepEqual(app.reviewed.map((r) => r.key), [], 'nothing optional is asked as the app opens');
  const reminders = (await app.page.permissions()).find((p) => p.key === 'reminders');
  assert.equal(reminders?.status, 'held', 'notifications were given as the app opened');
  await app.page.input({ control: 'textInput' }, 'Fern');
  assert.equal((await app.page.submit()).ok, true);
  assert.deepEqual(app.page.prompted.map((r) => r.key), ['wakeUp'], 'adding a plant asks for the schedule, and only for it');
  app.advance('P7D');
  app.advance('PT1M');
  const records = await app.waitForAudit((rs) => rs.some((r) => r.kind === 'rule' && (r.data as { phase?: string }).phase === 'result'), 'the reminder rule to run');
  const sends = operations(records, 'notify.send');
  assert.ok(sends.length > 0 && sends.every((r) => r.error === undefined), 'the reminder is sent');
});

test('with several people, the optional permissions of the app are asked of the owner as it opens', async (t) => {
  const app = await start(t, { definition: guideExamplePath('plants'), sample: false, clock: '2026-11-13T12:00:00Z', approve: 'all', keptInside: true, people: [{ id: 'olga', name: 'Olga' }, { id: 'sam', name: 'Sam' }] });
  assert.deepEqual(app.reviewed.map((r) => r.key).sort(), ['wakeUp'], 'the schedule is asked; the notifications are not');
});

// The form in steps of the views topic: each step's inputs are checked before
// Next goes on, Back keeps what was typed, and the last step books.

test('the booking example goes through its form step by step, as the views topic says', async (t) => {
  const app = await start(t, { definition: guideExamplePath('booking'), sample: false, clock: '2026-11-13T12:00:00Z', approve: 'all' });
  const page = app.page;
  assert.equal((await page.press({ control: 'button', text: 'Book a room' })).ok, true);
  assert.ok(page.shows('Step 1 of 3'));
  assert.equal((await page.submit()).ok, false, 'Next does not go on while the day is empty');
  assert.ok(page.shows('Step 1 of 3'));
  await page.input({ control: 'dateInput' }, '2026-11-20');
  assert.equal((await page.submit()).ok, true);
  assert.ok(page.shows('Step 2 of 3'));
  assert.equal((await page.submit()).ok, false, 'Next does not go on while no room is chosen');
  await page.input({ control: 'choice' }, 'Garden');
  assert.equal((await page.submit()).ok, true);
  assert.ok(page.shows('Garden on November 20, 2026, for 2 people'));
  assert.equal((await page.cancel()).ok, true, 'Back');
  assert.ok(page.shows('Step 2 of 3'));
  assert.equal(page.get({ control: 'choice' }).props['value'], 'Garden', 'what was chosen is kept');
  assert.equal((await page.submit()).ok, true);
  assert.equal((await page.submit()).ok, true, 'Book');
  await page.waitForView('home');
  assert.deepEqual(page.tree().views.map((v) => v.view), ['home']);
  assert.match(page.text(), /Garden/);
});
