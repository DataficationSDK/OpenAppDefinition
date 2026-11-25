/**
 * One operation on a draft waits for the threads once: the jobs that run
 * inside one `exclusive` share one budget of waiting, so a second job of an
 * operation whose first waited it all out is answered as busy at once. A
 * change of the sample alone that got no thread is still written, and the
 * next start times it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDrafts, threads } from '../src/drafts.ts';
import type { Drafts } from '../src/drafts.ts';
import { AGENT, counter, tempRoot, until } from './drafts-fixtures.ts';
import { RELEASED_FILE, STALLS_HELD } from './drafts-thread-entry.ts';

const STAND_IN = new URL('./drafts-thread-entry.ts', import.meta.url);

/** Holds every thread with a timing that waits to be released, and gives what releases them. */
async function holdThreads(d: Drafts): Promise<() => Promise<void>> {
  const held: Promise<unknown>[] = [];
  for (const h of ['h0', 'h1']) {
    mkdirSync(join(d.folder, h));
    writeFileSync(join(d.folder, h, 'app.oad.json'), JSON.stringify(counter({ id: `com.example.${h}`, meta: { name: h, description: STALLS_HELD } })));
    const made = await d.copyForStart(h);
    assert.ok(made.ok);
    held.push(d.timeStart(h, made.copy, true).finally(() => made.copy.dispose()));
  }
  await until(() => threads.working === 2, 'both threads hold a timing');
  return async () => {
    for (const h of ['h0', 'h1']) writeFileSync(join(d.folder, h, RELEASED_FILE), '');
    await Promise.all(held);
  };
}

/** The most jobs that waited for a thread at once while `fn` ran. */
async function mostWaiting<T>(fn: () => Promise<T>): Promise<{ result: T; most: number }> {
  let most = threads.waiting;
  const watch = setInterval(() => (most = Math.max(most, threads.waiting)), 2);
  try {
    const result = await fn();
    return { result, most: Math.max(most, threads.waiting) };
  } finally {
    clearInterval(watch);
  }
}

test('the jobs of one operation wait for the threads once, and a change of the sample alone that got no thread is written and timed at the next start', async (t) => {
  const { drafts: folder } = tempRoot(t);
  const d = await openDrafts({ folder, threadEntry: STAND_IN, threadWaitMs: 1500 });
  assert.ok((await d.createDraft({ name: 'o', definition: counter(), intent: 'make o', by: AGENT })).ok);
  const release = await holdThreads(d);
  try {
    await d.exclusive('o', async () => {
      // The first job of the operation waits out the whole budget.
      const changed = await mostWaiting(() => d.changeDraft({ name: 'o', patch: [], sample: {}, intent: 'a sample', by: AGENT }));
      assert.equal(changed.most, 1, 'the timing of the new sample waited for a thread');
      assert.ok(changed.result.ok, 'a change of the sample alone is written even when no thread was free');
      assert.ok(existsSync(join(d.folder, 'o', 'sample-data.json')));
      const made = await d.copyForStart('o');
      assert.ok(made.ok);
      try {
        assert.equal(d.checkTime('o', made.copy.digest, made.copy.key), undefined, 'nothing is kept for the sample: it was not timed');
        // The second job has nothing left to wait: it is busy at once, and never joins the queue.
        const second = await mostWaiting(() => d.timeStart('o', made.copy, true));
        assert.equal(second.result, 'busy');
        assert.equal(second.most, 0);
      } finally {
        await made.copy.dispose();
      }
    });
    // Another operation has a budget of its own.
    const other = await d.exclusive('o', async () => {
      const made = await d.copyForStart('o');
      assert.ok(made.ok);
      try {
        return await mostWaiting(() => d.timeStart('o', made.copy, true));
      } finally {
        await made.copy.dispose();
      }
    });
    assert.equal(other.result, 'busy');
    assert.equal(other.most, 1);
    // An operation given no budget of its own is busy at once.
    const none = await d.exclusive(
      'o',
      async () => {
        const made = await d.copyForStart('o');
        assert.ok(made.ok);
        try {
          return await mostWaiting(() => d.timeStart('o', made.copy, true));
        } finally {
          await made.copy.dispose();
        }
      },
      0,
    );
    assert.equal(none.result, 'busy');
    assert.equal(none.most, 0);
  } finally {
    await release();
  }
  // With the threads free, the next start times the files with the new sample.
  await d.exclusive('o', async () => {
    const made = await d.copyForStart('o');
    assert.ok(made.ok);
    try {
      const ms = await d.timeStart('o', made.copy, true);
      assert.equal(typeof ms, 'number');
      assert.equal(d.checkTime('o', made.copy.digest, made.copy.key), ms);
    } finally {
      await made.copy.dispose();
    }
  });
});
