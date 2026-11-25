/**
 * A new thread is many times slower at its first job than a warm one. A
 * time over the start bound that a thread took as its first job is taken
 * once more in the same thread, and only the second time is kept and
 * judged: once, and only for a thread's first job.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDrafts, threads } from '../src/drafts.ts';
import { DraftRuns } from '../src/server-runs.ts';
import { AGENT, counter, tempRoot } from './drafts-fixtures.ts';
import { SLOW_EVERY_TIME, SLOW_WHEN_COLD } from './drafts-thread-entry.ts';

const STAND_IN = new URL('./drafts-thread-entry.ts', import.meta.url);
const BOUND = 5000;

/** Ends every thread of the pool, so that the next job runs in a new one. */
async function noThreads(): Promise<void> {
  threads.endIdle();
  while (threads.alive > 0) await new Promise((r) => setTimeout(r, 5));
}

async function setUp(t: { after(fn: () => unknown): void }) {
  const { drafts: folder } = tempRoot(t);
  const d = await openDrafts({ folder, threadEntry: STAND_IN, maxStartCheckMs: BOUND });
  const runs = new DraftRuns({ drafts: d, maxRunning: 1, maxStartCheckMs: BOUND, host: { timeouts: { approvalMs: 20_000, closeMs: 2000 } } });
  t.after(() => runs.closeAll());
  return { d, runs };
}

test('a version slow only in the first job of a new thread is timed once more in that thread and started', async (t) => {
  const { d, runs } = await setUp(t);
  assert.ok((await d.createDraft({ name: 'x', definition: counter({ meta: { name: 'X', description: SLOW_WHEN_COLD } }), intent: 'make x', by: AGENT })).ok);
  await noThreads();
  const startedBefore = threads.started;
  const opened = await d.exclusive('x', () => runs.open('x'));
  assert.ok(opened.ok, JSON.stringify(opened).slice(0, 400));
  assert.equal(opened.started, true);
  const at = runs.startedWith('x')!;
  const ms = d.checkTime('x', at.digest, at.key);
  assert.equal(typeof ms, 'number');
  assert.notEqual(ms, 7777, 'the time of the first job is not kept');
  assert.equal(threads.started - startedBefore, 1, 'the second timing ran in the same thread');
});

test('a version slow in every job is timed twice in its new thread, refused once by the second time, and that time is kept', async (t) => {
  const { d, runs } = await setUp(t);
  assert.ok((await d.createDraft({ name: 'y', definition: counter({ meta: { name: 'Y', description: SLOW_EVERY_TIME } }), intent: 'make y', by: AGENT })).ok);
  await noThreads();
  const first = await d.exclusive('y', () => runs.open('y'));
  assert.equal(first.ok, false);
  assert.equal((first as { measured?: true }).measured, true);
  // The thread's second job said 7002 ms: that is the time judged and kept.
  assert.match((first as { message: string }).message, /7002 ms/);
  const again = await d.exclusive('y', () => runs.open('y'));
  assert.equal(again.ok, false);
  assert.match((again as { message: string }).message, /7002 ms/, 'the kept time is not taken again');
  // A time over the bound in a later job of a warm thread is kept as it is: the sample-only change is timed once, as its third job.
  assert.ok((await d.changeDraft({ name: 'y', patch: [], sample: {}, intent: 'a sample', by: AGENT })).ok);
  const made = await d.copyForStart('y');
  assert.ok(made.ok);
  try {
    assert.equal(d.checkTime('y', made.copy.digest, made.copy.key), 7003);
  } finally {
    await made.copy.dispose();
  }
});

test('the version after a change, timed slow in the first job of a new thread, is timed once more there and kept by the second time', async (t) => {
  const { d } = await setUp(t);
  assert.ok((await d.createDraft({ name: 'z', definition: counter(), intent: 'make z', by: AGENT })).ok);
  await noThreads();
  const startedBefore = threads.started;
  const changed = await d.changeDraft({ name: 'z', patch: [{ op: 'replace', path: '/meta/description', value: SLOW_WHEN_COLD }], intent: 'describe z', by: AGENT });
  assert.ok(changed.ok);
  const read = await d.readDraft('z');
  assert.ok(read.ok);
  const ms = d.checkTime('z', read.digest);
  assert.equal(typeof ms, 'number');
  assert.notEqual(ms, 7777);
  assert.equal(threads.started - startedBefore, 1);
});
