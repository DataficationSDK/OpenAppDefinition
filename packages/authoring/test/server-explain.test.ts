/**
 * What a change does is worked out in a thread of its own, ended at a time
 * limit: the server answers other calls meanwhile, and a change whose effect
 * could not be worked out in time is still made, with the person told to
 * look the app over.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counter, readDefinition, readHistoryFile, slow, until } from './drafts-fixtures.ts';
import { addressIn, connected, statusAt } from './server-helpers.ts';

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

test('a change whose effect is not worked out within its time limit is still made, and the person is told to look the app over', async (t) => {
  const c = await connected(t, { explainTimeoutMs: 300 });
  assert.equal((await c.call('create_app', { name: 'slow', definition: slow(2000), intent: 'many reminders' })).isError, false);
  const changed = await c.call('change_app', { name: 'slow', patch: [{ op: 'replace', path: '/meta/description', value: 'Changed.' }], intent: 'say what it does' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.match(changed.text, /^Changed "slow" to version 1\.0\.1/);
  assert.match(changed.text, /\nTell the person:\n- What this change widens could not be worked out \(working out what the change does reached its time limit of 300 ms and was stopped\)\. Tell the person to look over the app before they use it\./);
  assert.doesNotMatch(changed.text, /The change in plain words:/);
  assert.equal((readDefinition(c.folder, 'slow')['meta'] as { description: string }).description, 'Changed.');
  assert.deepEqual(readHistoryFile(c.folder, 'slow').entries.map((e) => e.intent), ['many reminders', 'say what it does']);
  assert.match(changed.text, /The open page: the app now runs version 1\.0\.1/);

  // Taking it back replays the history in a thread held to the same limit, which a replay of this size does not meet: nothing is taken back.
  const undone = await c.call('undo_change', { name: 'slow' });
  assert.equal(undone.isError, true);
  assert.equal(undone.text, 'Taking back the last change of "slow" replays its history, which did not finish within the time limit of 300 ms, so nothing was taken back. Make the change you want with change_app instead.');
  assert.equal(readHistoryFile(c.folder, 'slow').entries.length, 2);
  assert.equal(c.served.drafts.explaining, 0);
});

test('a changed version whose checks took longer in their thread than a start allows is not started on the server\'s thread', async (t) => {
  // A bound of 0 ms: any check takes longer, so every changed version is held back.
  const c = await connected(t, { maxStartCheckMs: 0 });
  const made = await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' });
  const url = addressIn(made.text);
  const changed = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], intent: 'start at five' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.match(changed.text, /The open page: the new version was not started, since checking it took \d+ ms in a thread of its own, and the host checks it again on this server's own thread as it starts it, which the server does only when that takes at most 0 ms; make the definition smaller or simpler with change_app\.\nThe version before keeps running at the same address, and the app's files keep the change\./);
  assert.equal(await statusAt(url), 200);
  const opened = await c.call('open_app', { name: 'counter' });
  assert.match(opened.text, /This address serves the version that ran before: the definition as it is now was not started, since checking it took \d+ ms/);
  assert.equal((readDefinition(c.folder, 'counter')['state'] as { count: { initial: number } }).count.initial, 5);
});
