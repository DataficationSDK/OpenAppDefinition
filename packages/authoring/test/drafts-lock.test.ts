/**
 * Two stores on one drafts folder, as two server processes would hold it:
 * a draft's lock file holds across them, a stale lock is taken over, a live
 * one is respected, and a file changed while an operation ran is never
 * written over.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deepEqualJson, replayHistory } from '@openappdefinition/core';
import { openDrafts } from '../src/drafts.ts';
import type { DraftRefusal } from '../src/drafts.ts';
import { AGENT, counter, readDefinition, readHistoryFile, slow, tempRoot, until } from './drafts-fixtures.ts';

function refused(r: { ok: boolean }): DraftRefusal {
  assert.equal(r.ok, false, JSON.stringify(r).slice(0, 500));
  return r as DraftRefusal;
}

const describe = (value: string) => [{ op: 'replace', path: '/meta/description', value }];

test('two stores on one folder changing one draft at once: one changes it, the other is refused and can then change it, and the history is true', async (t) => {
  const { drafts: folder } = tempRoot(t);
  const a = await openDrafts({ folder, lockWaitMs: 0 });
  const b = await openDrafts({ folder, lockWaitMs: 0 });
  assert.ok((await a.createDraft({ name: 'counter', definition: counter(), intent: 'make', by: AGENT })).ok);
  const [ra, rb] = await Promise.all([
    a.changeDraft({ name: 'counter', patch: describe('Changed by A'), intent: 'A', by: AGENT }),
    b.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], intent: 'B', by: AGENT }),
  ]);
  assert.equal([ra, rb].filter((r) => r.ok).length, 1, JSON.stringify([ra, rb]).slice(0, 600));
  const loser = ra.ok ? rb : ra;
  // The holder is named by its number when its record was already written as the other store looked; a store that
  // looks between the lock being made and its record being written cannot name it.
  assert.match(refused(loser).message, /^"counter" is being changed right now by another process (\(\d+\) )?on the same drafts folder, such as a second chat app with these tools\. Nothing was done; try again in a moment\.$/);
  // Tried again, it changes the app as it is now.
  const again = ra.ok ? await b.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], intent: 'B', by: AGENT }) : await a.changeDraft({ name: 'counter', patch: describe('Changed by A'), intent: 'A', by: AGENT });
  assert.ok(again.ok, JSON.stringify(again).slice(0, 400));
  assert.equal(again.recordedOutside, false);
  assert.equal(again.version, '1.0.2');

  const def = readDefinition(folder, 'counter');
  assert.equal((def['meta'] as { description: string }).description, 'Changed by A');
  assert.equal((def['state'] as { count: { initial: number } }).count.initial, 5);
  const history = readHistoryFile(folder, 'counter');
  assert.deepEqual(history.entries.map((e) => e.by.kind), ['agent', 'agent', 'agent']);
  const replayed = await replayHistory(history);
  assert.ok(replayed.ok && deepEqualJson(replayed.document, def));
  assert.equal(existsSync(join(folder, '.counter.lock')), false, 'the lock is released');
});

test('a lock left by a process that no longer exists is taken over, and so is one older than any operation', async (t) => {
  const { drafts: folder } = tempRoot(t);
  const d = await openDrafts({ folder, lockWaitMs: 0 });
  assert.ok((await d.createDraft({ name: 'counter', definition: counter(), intent: 'make', by: AGENT })).ok);
  // A process that has ended: its id is free.
  const gone = spawnSync(process.execPath, ['-e', '']).pid!;
  writeFileSync(join(folder, '.counter.lock'), JSON.stringify({ pid: gone, at: new Date().toISOString(), nonce: 'gone' }));
  const r = await d.changeDraft({ name: 'counter', patch: describe('After a dead lock'), intent: 'one', by: AGENT });
  assert.ok(r.ok, JSON.stringify(r).slice(0, 400));
  assert.equal(existsSync(join(folder, '.counter.lock')), false);
  // This process is alive, but the lock is an hour old.
  writeFileSync(join(folder, '.counter.lock'), JSON.stringify({ pid: process.pid, at: new Date(Date.now() - 3_600_000).toISOString(), nonce: 'old' }));
  assert.ok((await d.changeDraft({ name: 'counter', patch: describe('After an old lock'), intent: 'two', by: AGENT })).ok);
  assert.equal(existsSync(join(folder, '.counter.lock')), false);
  assert.deepEqual(readHistoryFile(folder, 'counter').entries.map((e) => e.intent), ['make', 'one', 'two']);
});

test('a lock held by a live process is respected: the operation waits a short while, then is refused, and the lock is left as it was', async (t) => {
  const { drafts: folder } = tempRoot(t);
  const d = await openDrafts({ folder, lockWaitMs: 100 });
  assert.ok((await d.createDraft({ name: 'counter', definition: counter(), intent: 'make', by: AGENT })).ok);
  const held = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), nonce: 'another-store' });
  writeFileSync(join(folder, '.counter.lock'), held);
  for (const r of [
    await d.changeDraft({ name: 'counter', patch: describe('x'), intent: 'x', by: AGENT }),
    await d.undoDraft({ name: 'counter', by: AGENT }),
    await d.createDraft({ name: 'counter', definition: counter(), intent: 'again', by: AGENT }),
  ]) {
    assert.match(refused(r).message, new RegExp(`^"counter" is being changed right now by another process \\(${process.pid}\\)`));
  }
  assert.equal(readFileSync(join(folder, '.counter.lock'), 'utf8'), held);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
  // The lock files are not drafts.
  assert.deepEqual((await d.listDrafts()).map((s) => s.name), ['counter']);
});

test('a definition or a history changed while a change is worked out is not written over', async (t) => {
  const { drafts: folder } = tempRoot(t);
  const d = await openDrafts({ folder });
  assert.ok((await d.createDraft({ name: 'slow', definition: slow(2000), intent: 'make', by: AGENT })).ok);
  const file = join(folder, 'slow', 'app.oad.json');
  const historyFile = join(folder, 'slow', 'app.oad.history.json');
  for (const [what, edit] of [
    ['definition', () => writeFileSync(file, JSON.stringify({ ...readDefinition(folder, 'slow'), meta: { name: 'Counter', description: 'Edited meanwhile.' } }))],
    ['history', () => writeFileSync(historyFile, `${readFileSync(historyFile, 'utf8')}\n`)],
  ] as const) {
    const before = readFileSync(historyFile, 'utf8');
    const changing = d.changeDraft({ name: 'slow', patch: describe(`Changed, then ${what}`), intent: 'change', by: AGENT });
    // Comparing 2000 actions takes about a second; the edit takes a moment.
    await until(() => d.explaining === 1, 'the change to be worked out');
    const edited = readFileSync(historyFile, 'utf8');
    edit();
    const r = refused(await changing);
    assert.match(r.message, /^"slow" changed while this change was made, by another process on the same drafts folder or in its files, so nothing was written\. Read it with read_app and try again\.$/);
    assert.equal(edited, before);
    if (what === 'definition') assert.equal((readDefinition(folder, 'slow')['meta'] as { description: string }).description, 'Edited meanwhile.');
    assert.equal(readHistoryFile(folder, 'slow').entries.length, 1);
  }
});
