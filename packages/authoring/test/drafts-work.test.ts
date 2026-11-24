/**
 * Work on the server's thread whose length a draft decides is bounded: a
 * history entry of a document both large and deep records the whole
 * document instead of a diff, and taking a change back replays the history
 * in a thread of its own, within its time limit.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deepEqualJson, replayHistory } from '@openappdefinition/core';
import { openDrafts } from '../src/drafts.ts';
import { AGENT, counter, readDefinition, readHistoryFile, tempDrafts, tempRoot } from './drafts-fixtures.ts';

/** A counter that keeps an object 200 levels deep with 20000 members at the bottom: its diff would compare each member 200 times. */
function deepBlob(): Record<string, unknown> {
  let deep: Record<string, unknown> = Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`k${i}`, i]));
  for (let i = 0; i < 200; i++) deep = { a: deep };
  return counter({ state: { count: { type: 'integer', initial: 0, description: 'Presses so far.' }, blob: { type: { type: 'object' }, initial: deep, description: 'A deep value.' } } });
}

test('a change of a document both large and deep is recorded as the whole document, and the history still replays and undoes', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'deep', definition: deepBlob(), intent: 'make', by: AGENT })).ok);
  const r = await drafts.changeDraft({ name: 'deep', patch: [{ op: 'replace', path: '/meta/description', value: 'Deep.' }], intent: 'describe', by: AGENT });
  assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
  const history = readHistoryFile(folder, 'deep');
  assert.equal(history.entries.length, 2);
  assert.deepEqual(history.entries[1]!.patch.map((op) => [op.op, op.path]), [['replace', '']]);
  const replayed = await replayHistory(history);
  assert.ok(replayed.ok && deepEqualJson(replayed.document, readDefinition(folder, 'deep')));
  const undone = await drafts.undoDraft({ name: 'deep', by: AGENT });
  assert.ok(undone.ok && undone.version === '1.0.0', JSON.stringify(undone).slice(0, 300));

  // An ordinary document keeps a patch of what changed.
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'make', by: AGENT })).ok);
  assert.ok((await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: 'Small.' }], intent: 'describe', by: AGENT })).ok);
  assert.deepEqual(readHistoryFile(folder, 'counter').entries[1]!.patch.map((op) => op.path).sort(), ['/meta/description', '/version']);
});

test('taking a change back replays the history in a thread ended at its time limit, and says so when it is reached', async (t) => {
  const { drafts: folder } = tempRoot(t);
  // A limit no thread can meet: the change is still made, and the undo is refused with nothing taken back.
  const d = await openDrafts({ folder, explainTimeoutMs: 1 });
  assert.ok((await d.createDraft({ name: 'counter', definition: counter(), intent: 'make', by: AGENT })).ok);
  assert.ok((await d.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 3 }], intent: 'three', by: AGENT })).ok);
  const r = await d.undoDraft({ name: 'counter', by: AGENT });
  assert.ok(!r.ok);
  assert.equal(r.message, 'Taking back the last change of "counter" replays its history, which did not finish within the time limit of 1 ms, so nothing was taken back. Make the change you want with change_app instead.');
  assert.equal((readDefinition(folder, 'counter')['state'] as { count: { initial: number } }).count.initial, 3);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 2);
});
