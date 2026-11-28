/**
 * What a change does is worked out in a thread of its own, ended at a time
 * limit: the server answers other calls meanwhile, and a change whose effect
 * could not be worked out in time is still made, with the person told to
 * look the app over.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { counter, readDefinition, readHistoryFile, slow, until } from './drafts-fixtures.ts';
import { REPORTS_SAMPLE, STALLS_TAKEN_BACK, STALLS_TIMED, STALLS_WORKED_OUT } from './drafts-thread-entry.ts';
import { DRAWS_SCREENS, addressIn, connected, connectedWith, statusAt } from './server-helpers.ts';

/** A stand-in for the thread a draft's work runs in, which stalls as a test asks. */
const STAND_IN = new URL('./drafts-thread-entry.ts', import.meta.url);
/** A page that stands in for the screen's own, built at once. */
const STAND_IN_PAGE = (() => {
  const html = '<!doctype html><title>stand-in</title><p>the screen</p>';
  return { html, hash: `sha256-${createHash('sha256').update(html).digest('base64url')}` };
})();
/** Why a version whose checks were never timed is not started, at the default bound. */
const UNTIMED = 'it could not be checked in time; open_app checks it again and starts it when that is quick enough, or make the definition or its sample data smaller or simpler with change_app';

test('while a change of a definition built to be slow is worked out, the server answers other calls', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'slow', definition: slow(2000), intent: 'many reminders' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  let done = false;
  const changing = c.call('change_app', { name: 'slow', patch: [{ op: 'replace', path: '/meta/description', value: 'Changed.' }], intent: 'say what it does' }).finally(() => (done = true));
  await until(() => c.served.drafts.explaining === 1, 'the change to be worked out in its thread');
  const listed = await c.call('list_apps');
  // The comparison of 2000 actions takes about a second on a quiet machine; the list takes a few milliseconds.
  assert.equal(done, false, 'list_apps was answered while the change was still worked out');
  assert.equal(c.served.drafts.explaining, 1);
  assert.match(listed.text, /^slow: "Counter", version 1\.0\.0, running/);
  const changed = await changing;
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.match(changed.text, /The change in plain words:/);
  assert.match(changed.text, /Nothing in this change widens what the app may do\./);
  assert.equal(c.served.drafts.explaining, 0);
});

test('a change whose effect is not worked out within its time limit is still made, the person is told to look the app over, and the version is not started in place of the running one', async (t) => {
  // The stand-in thread says the version before has loaded and then never says more, whatever the machine's speed:
  // the limit is reached by the stall. The same limit holds for timing the checks of the version created first, which
  // a thread does in well under a second on a quiet machine and in several on a busy one: the limit is far above both.
  const LIMIT = 10_000;
  const c = await connected(t, { explainTimeoutMs: LIMIT, threadEntry: STAND_IN });
  const made = await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' });
  const url = addressIn(made.text);
  const changed = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: STALLS_WORKED_OUT }], intent: 'say what it does' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.match(changed.text, /^Changed "counter" to version 1\.0\.1/);
  assert.ok(changed.text.includes(`\nTell the person:\n- What this change widens could not be worked out (working out what the change does reached its time limit of ${LIMIT} ms and was stopped). Tell the person to look over the app before they use it.`), changed.text);
  assert.doesNotMatch(changed.text, /The change in plain words:/);
  assert.ok(changed.text.includes('\nIf this change removed or renamed an action, an input of an action, an export or a value agents can read, raise the major number of the version yourself, since the tools could not work that out: change_app with { "op": "replace", "path": "/version", "value": "2.0.0" }.\n'), changed.text);
  // How long the checks of the new version take was never said: it is held as too slow to start on this thread.
  assert.ok(changed.text.includes(`The open page: the new version was not started, since ${UNTIMED}.\nThe version before keeps running at the same address, and the app's files keep the change.`), changed.text);
  assert.equal(await statusAt(url), 200);
  assert.equal((readDefinition(c.folder, 'counter')['meta'] as { description: string }).description, STALLS_WORKED_OUT);
  assert.deepEqual(readHistoryFile(c.folder, 'counter').entries.map((e) => e.intent), ['count', 'say what it does']);

  // Taking a change back replays the history in a thread held to the same limit; the stand-in's replay never ends.
  assert.equal((await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: STALLS_TAKEN_BACK }], intent: 'stall' })).isError, false);
  const undone = await c.call('undo_change', { name: 'counter' });
  assert.equal(undone.isError, true);
  assert.equal(undone.text, `Taking back the last change of "counter" replays its history, which did not finish within the time limit of ${LIMIT} ms, so nothing was taken back. Make the change you want with change_app instead.`);
  assert.equal(readHistoryFile(c.folder, 'counter').entries.length, 3);
  assert.equal(c.served.drafts.explaining, 0);
});

test('a version whose checks could not be timed is started by open_app once they are timed, and not while they cannot be', async (t) => {
  // Timed in time: the stand-in stalls only on working out the change, and open_app times the checks with the tools' own thread.
  // The limit is far above what that takes on a quiet machine (well under a second).
  const c = await connected(t, { explainTimeoutMs: 15_000, threadEntry: STAND_IN });
  const url = addressIn((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' })).text);
  const changed = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: STALLS_WORKED_OUT }], intent: 'stall' });
  assert.ok(changed.text.includes(`The open page: the new version was not started, since ${UNTIMED}.`), changed.text);
  const opened = await c.call('open_app', { name: 'counter' });
  assert.equal(opened.isError, false, opened.text);
  assert.match(opened.text, /The app was started again as its files are now; the open page follows by itself\./);
  assert.equal(addressIn(opened.text), url);

  // Never timed: open_app tries, and the version before keeps running.
  const d = await connected(t, { explainTimeoutMs: 3000, threadEntry: STAND_IN });
  assert.equal((await d.call('create_app', { name: 'counter', definition: counter(), intent: 'count' })).isError, false);
  assert.equal((await d.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: STALLS_TIMED }], intent: 'stall' })).isError, false);
  const tried = await d.call('open_app', { name: 'counter' });
  assert.ok(tried.text.includes(`This address serves the version that ran before, with the definition and sample data it started with: the app as its files are now was not started, since ${UNTIMED}.`), tried.text);
  assert.equal((readDefinition(d.folder, 'counter')['meta'] as { description: string }).description, STALLS_TIMED);
});

test('a changed version whose checks took longer in their thread than a start allows is not started on the server\'s thread', async (t) => {
  // The stand-in says the checks took 1111 ms without a sample document and 7777 ms with one: the first starts, the second is held back.
  const c = await connected(t, { threadEntry: STAND_IN, maxStartCheckMs: 5000 });
  const made = await c.call('create_app', { name: 'counter', definition: counter({ meta: { name: 'Counter', description: REPORTS_SAMPLE } }), intent: 'count' });
  const url = addressIn(made.text);
  const changed = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], sample: {}, intent: 'start at five' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.match(changed.text, /The open page: the new version was not started, since checking it took 7777 ms, and an app is started only when that takes at most 5000 ms; make the definition or its sample data smaller or simpler with change_app\.\nThe version before keeps running at the same address, and the app's files keep the change\./);
  assert.equal(await statusAt(url), 200);
  const opened = await c.call('open_app', { name: 'counter' });
  assert.match(opened.text, /This address serves the version that ran before, with the definition and sample data it started with: the app as its files are now was not started, since checking it took 7777 ms/);
  assert.equal((readDefinition(c.folder, 'counter')['state'] as { count: { initial: number } }).count.initial, 5);
});

test('what runs is named by the definition and sample it started with: a running app whose sample alone changed and was held back is said to serve the version before, by open_app, list_apps and the result a client shown apps gets', async (t) => {
  // The stand-in says the checks took 1111 ms without a sample document and 7777 ms with one.
  const c = await connected(t, { threadEntry: STAND_IN, maxStartCheckMs: 5000 });
  await c.call('create_app', { name: 'counter', definition: counter({ meta: { name: 'Counter', description: REPORTS_SAMPLE } }), intent: 'count' });
  const changed = await c.call('change_app', { name: 'counter', patch: [], sample: { marker: 'a sample' }, intent: 'add a sample' });
  assert.match(changed.text, /The open page: the new version was not started, since checking it took 7777 ms/);
  const opened = await c.call('open_app', { name: 'counter' });
  assert.match(opened.text, /This address serves the version that ran before, with the definition and sample data it started with: the app as its files are now was not started, since checking it took 7777 ms/);
  assert.match((await c.call('list_apps')).text, /^counter: "Counter", version 1\.0\.0, running version 1\.0\.0, but not the app as its files are now: the newest change of its definition or sample data was not started$/);
  // With the sample gone again, the files are what runs.
  rmSync(join(c.folder, 'counter', 'sample-data.json'));
  const again = await c.call('open_app', { name: 'counter' });
  assert.equal(again.text.includes('ran before'), false, again.text);
  assert.match((await c.call('list_apps')).text, /^counter: "Counter", version 1\.0\.0, running$/);
  // A client shown apps is given no data of a pair that was held back: a marker says the newest was not started.
  const shown = await connectedWith(t, DRAWS_SCREENS, { threadEntry: STAND_IN, maxStartCheckMs: 5000, screenBuilder: async () => STAND_IN_PAGE });
  await shown.call('create_app', { name: 'counter', definition: counter({ meta: { name: 'Counter', description: REPORTS_SAMPLE } }), intent: 'count' });
  assert.equal((await shown.call('open_app', { name: 'counter' })).isError, false);
  writeFileSync(join(shown.folder, 'counter', 'sample-data.json'), JSON.stringify({ marker: 'written by hand' }));
  const carried = (await shown.client.callTool({ name: 'open_app', arguments: { name: 'counter' } })) as { content: { text: string }[]; structuredContent?: Record<string, unknown> };
  assert.match(carried.content[0]!.text, /This address serves the version that ran before/);
  assert.equal(carried.structuredContent?.['omitted'], 'not-started');
  assert.equal('sample' in (carried.structuredContent ?? {}), false);
});

test('a change taken back whose comparison could not be worked out is recorded for that reason, and never said to widen', async (t) => {
  // The stand-in stalls on comparing with the version that had STALLS_WORKED_OUT as its description, which is what
  // taking the change back gives; the replay runs as the tools' own does, far within the limit.
  const c = await connected(t, { explainTimeoutMs: 15_000, threadEntry: STAND_IN });
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter({ meta: { name: 'Counter', description: STALLS_WORKED_OUT } }), intent: 'count' })).isError, false);
  assert.equal((await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: 'Counts.' }], intent: 'describe' })).isError, false);
  const undone = await c.call('undo_change', { name: 'counter' });
  assert.equal(undone.isError, false, undone.text);
  assert.ok(undone.text.includes('\nWhether taking it back widens what the app may do could not be worked out, so it is recorded in the history as a change of its own; taking back again would bring back what was just taken back. Tell the person to look over the app before they use it.\n'), undone.text);
  assert.doesNotMatch(undone.text, /Taking it back widens what the app may do/);
  assert.match(undone.text, /- What this change widens could not be worked out \(working out what the change does reached its time limit of 15000 ms and was stopped\)/);
  assert.deepEqual(readHistoryFile(c.folder, 'counter').entries.map((e) => e.intent), ['count', 'describe', 'Took back: describe']);
});
