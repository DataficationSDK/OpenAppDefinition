/**
 * Work on the server's thread whose length a draft decides is bounded: a
 * history entry of a document both large and deep records the whole
 * document instead of a diff, and taking a change back replays the history
 * in a thread of its own, within its time limit.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { deepEqualJson, diff, replayHistory } from '@openappdefinition/core';
import { MAX_DIFF_POINTERS, MAX_HISTORY_BYTES, openDrafts } from '../src/drafts.ts';
import { diffPointerWork } from '../src/drafts-history.ts';
import { AGENT, counter, listing, readDefinition, readHistoryFile, tempDrafts, tempRoot } from './drafts-fixtures.ts';
import { REPORTS_SAMPLE, STALLS_TAKEN_BACK } from './drafts-thread-entry.ts';

/** A value of `levels` nested objects, each with one key of `keyLength` characters ending in `~`-escaped ones, above `leaves` numbers set to `leaf`. */
function chain(keyLength: number, levels: number, leaves: number, leaf: number): Record<string, unknown> {
  let v: Record<string, unknown> = Object.fromEntries(Array.from({ length: leaves }, (_, i) => [`a${i}`, leaf]));
  for (let j = 0; j < levels; j++) v = { ['~'.repeat(keyLength - 1) + String.fromCharCode(97 + (j % 26))]: v };
  return v;
}

/** The characters of the pointers a patch holds. */
function pointerChars(patch: readonly { path: string; from?: string }[]): number {
  return patch.reduce((n, op) => n + op.path.length + (op.from?.length ?? 0), 0);
}

test('a change whose diff would write pointers past the bound is recorded as the whole document; the next one too; and both are still worked out and taken back', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  const def = (leaf: number): Record<string, unknown> => counter({ extensions: { 'com.example.blob': chain(500, 20, 2000, leaf) } });
  assert.ok((await drafts.createDraft({ name: 'blob', definition: def(0), intent: 'make', by: AGENT })).ok);
  // Each changed leaf's pointer is 20000 characters: 2000 of them would be 40 MB of pointers, and of history.
  assert.equal(diffPointerWork(def(0), def(1), MAX_DIFF_POINTERS), Infinity);
  assert.ok(diffPointerWork(def(0), def(1), Infinity) > MAX_DIFF_POINTERS);
  for (const leaf of [1, 2]) {
    const r = await drafts.changeDraft({ name: 'blob', patch: [{ op: 'replace', path: '/extensions/com.example.blob', value: chain(500, 20, 2000, leaf) }], intent: `every leaf to ${leaf}`, by: AGENT });
    assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
    assert.match(r.explanation ?? '', /1\.0\.0.*1\.0\.1|1\.0\.1.*1\.0\.2/s);
    assert.equal(r.historyStarted, undefined);
    const history = readHistoryFile(folder, 'blob');
    assert.equal(history.entries.length, 1 + leaf);
    assert.deepEqual(history.entries[leaf]!.patch.map((op) => [op.op, op.path]), [['replace', '']]);
    const size = statSync(join(folder, 'blob', 'app.oad.history.json')).size;
    // Three versions of a definition of about 130 KB, indented: far under the bound, and under 3 times the file of one version.
    assert.ok(size <= MAX_HISTORY_BYTES && size < (1 + leaf) * 3 * statSync(join(folder, 'blob', 'app.oad.json')).size, String(size));
  }
  assert.deepEqual(listing(join(folder, 'blob')).filter((f) => f.startsWith('app.oad.history.')), ['app.oad.history.json']);
  const replayed = await replayHistory(readHistoryFile(folder, 'blob'));
  assert.ok(replayed.ok && deepEqualJson(replayed.document, readDefinition(folder, 'blob')));
  const undone = await drafts.undoDraft({ name: 'blob', by: AGENT });
  assert.ok(undone.ok && !undone.recorded && undone.version === '1.0.1', JSON.stringify(undone).slice(0, 300));
  assert.ok(deepEqualJson(readDefinition(folder, 'blob')['extensions'], { 'com.example.blob': chain(500, 20, 2000, 1) }));
});

test('an entry is never larger than the entry that records the whole document', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  // 400 leaves under keys of 2000 characters: under the pointer bound, but each changed leaf's pointer is far longer than its value.
  const def = (leaf: number): Record<string, unknown> => counter({ extensions: { 'com.example.blob': chain(200, 10, 400, leaf) } });
  assert.ok(diffPointerWork(def(0), def(1), MAX_DIFF_POINTERS) <= MAX_DIFF_POINTERS);
  assert.ok(JSON.stringify(diff(def(0), def(1))).length > JSON.stringify(def(1)).length);
  assert.ok((await drafts.createDraft({ name: 'blob', definition: def(0), intent: 'make', by: AGENT })).ok);
  const r = await drafts.changeDraft({ name: 'blob', patch: [{ op: 'replace', path: '/extensions/com.example.blob', value: chain(200, 10, 400, 1) }], intent: 'every leaf', by: AGENT });
  assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
  assert.deepEqual(readHistoryFile(folder, 'blob').entries[1]!.patch.map((op) => [op.op, op.path]), [['replace', '']]);
});

test('the pointer work counted before a diff is never below the pointers the diff writes', () => {
  let seed = 7;
  const rnd = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const keys = ['a', '~', '/', '~1', 'long-key-name', '', '0', '__x'];
  const value = (depth: number): unknown => {
    const kind = depth > 5 ? rnd(3) : rnd(6);
    if (kind === 0) return rnd(4);
    if (kind === 1) return 'abc'.slice(rnd(3));
    if (kind === 2) return null;
    if (kind === 3) return Array.from({ length: rnd(5) }, () => value(depth + 1));
    return Object.fromEntries(Array.from({ length: rnd(5) }, () => [keys[rnd(keys.length)]! + (rnd(3) === 0 ? '~/' : ''), value(depth + 1)]));
  };
  const change = (v: unknown, depth: number): unknown => {
    if (rnd(4) === 0) return value(depth);
    if (Array.isArray(v)) return rnd(3) === 0 ? [...v.map((x) => change(x, depth + 1)), value(depth + 1)] : v.map((x) => change(x, depth + 1));
    if (v !== null && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) if (rnd(5) !== 0) out[k] = change(x, depth + 1);
      if (rnd(3) === 0) out[keys[rnd(keys.length)]!] = value(depth + 1);
      return out;
    }
    return rnd(2) === 0 ? v : value(depth);
  };
  let total = 0;
  for (let i = 0; i < 3000; i++) {
    const a = value(0);
    const b = change(a, 0);
    const counted = diffPointerWork(a, b, Infinity);
    const written = pointerChars(diff(a, b));
    total += written;
    assert.ok(counted >= written, `case ${i}: counted ${counted}, written ${written}: ${JSON.stringify([a, b])}`);
    // Stopping at a limit gives Infinity exactly when the sum passes it.
    assert.equal(diffPointerWork(a, b, counted), counted);
    if (counted > 0) assert.equal(diffPointerWork(a, b, counted - 1), Infinity);
  }
  assert.ok(total > 20000, `the cases wrote ${total} characters of pointers in all`);
});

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
  // The stand-in thread never finishes the replay of an app described as STALLS_TAKEN_BACK, whatever the machine's
  // speed: the limit is reached by the stall, and is far from the time a thread takes to start.
  const d = await openDrafts({ folder, explainTimeoutMs: 3000, threadEntry: new URL('./drafts-thread-entry.ts', import.meta.url) });
  assert.ok((await d.createDraft({ name: 'counter', definition: counter({ meta: { name: 'Counter', description: STALLS_TAKEN_BACK } }), intent: 'make', by: AGENT })).ok);
  assert.ok((await d.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 3 }], intent: 'three', by: AGENT })).ok);
  const r = await d.undoDraft({ name: 'counter', by: AGENT });
  assert.ok(!r.ok);
  assert.equal(r.message, 'Taking back the last change of "counter" replays its history, which did not finish within the time limit of 3000 ms, so nothing was taken back. Make the change you want with change_app instead.');
  assert.equal((readDefinition(folder, 'counter')['state'] as { count: { initial: number } }).count.initial, 3);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 2);
});

test('the checks a start runs are timed with the sample document the version starts with, and timed anew when only the sample changes', async (t) => {
  const { drafts: folder } = tempRoot(t);
  // The stand-in thread says the checks took 7777 ms when it was given a sample document and 1111 ms when not.
  const d = await openDrafts({ folder, threadEntry: new URL('./drafts-thread-entry.ts', import.meta.url) });
  const def = counter({ meta: { name: 'Counter', description: REPORTS_SAMPLE } });
  assert.ok((await d.createDraft({ name: 'counter', definition: def, sample: {}, intent: 'make', by: AGENT })).ok);
  const timed = async (): Promise<unknown> => {
    const read = await d.readDraft('counter');
    assert.ok(read.ok);
    return d.checkTime('counter', read.digest);
  };
  assert.equal(await timed(), undefined);
  assert.ok((await d.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 2 }], intent: 'two', by: AGENT })).ok);
  assert.equal(await timed(), 7777);
  assert.ok((await d.changeDraft({ name: 'counter', patch: [], sample: null, intent: 'no sample', by: AGENT })).ok);
  assert.equal(await timed(), 1111);
  assert.ok((await d.changeDraft({ name: 'counter', patch: [], sample: {}, intent: 'a sample again', by: AGENT })).ok);
  assert.equal(await timed(), 7777);
  // Taking back a change is timed with the sample the app has.
  assert.ok((await d.undoDraft({ name: 'counter', by: AGENT })).ok);
  assert.equal(await timed(), 7777);
});
