/**
 * The threads the work on drafts runs in are kept warm between jobs: a job
 * runs in a thread that ran the one before and loads no module again. A
 * thread whose job was ended at its limit is not used again, one without a
 * job is ended after a while, closing ends every one at once, jobs wait in
 * the order they asked and for a bounded time, and a job never takes an
 * answer that was not its own.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXPLAIN_HEAP_MB } from '../src/drafts.ts';
import { ThreadPool, WaitBudget } from '../src/drafts-threads.ts';
import type { Ended, FollowUp, ThreadClock, ThreadJob } from '../src/drafts-threads.ts';
import { counter, tempRoot } from './drafts-fixtures.ts';

const STAND_IN = new URL('./drafts-thread-entry.ts', import.meta.url);

/** A clock the test moves by hand: nothing it times happens until the test moves it past. */
function manualClock(): { clock: ThreadClock; advance(ms: number): void } {
  let now = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    clock: {
      setTimeout: (fn, ms) => {
        const timer = { at: now + ms, fn };
        timers.add(timer);
        return timer;
      },
      clearTimeout: (handle) => void timers.delete(handle as { at: number; fn: () => void }),
      now: () => now,
    },
    advance: (ms) => {
      now += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at > now) break;
        timers.delete(timer);
        timer.fn();
      }
    },
  };
}

type Answer = Record<string, unknown> | Ended;

/** A job of the stand-in thread, its answer the message it ends with, or why it gave none. */
function job(name: string, input: unknown = {}, more: Partial<ThreadJob<Answer>> = {}): ThreadJob<Answer> {
  return {
    entry: STAND_IN,
    job: name,
    input,
    timeoutMs: 1000,
    waitMs: 60_000,
    handle: (m) => (m['kind'] === 'counted' || m['kind'] === 'described' ? { result: m, clean: true } : undefined),
    ended: (why) => why,
    ...more,
  };
}

/** A pool of the test's own, every thread of it ended when the test ends. */
function pool(t: { after(fn: () => unknown): void }, options: { max?: number; idleMs?: number } = {}): { pool: ThreadPool; advance(ms: number): void } {
  const { clock, advance } = manualClock();
  const p = new ThreadPool({ heapMb: EXPLAIN_HEAP_MB, clock, ...options });
  t.after(async () => {
    p.endIdle();
    while (p.alive > 0) await new Promise((r) => setTimeout(r, 5));
  });
  return { pool: p, advance };
}

/** Resolves once `begun` holds, checking between turns of the event loop. */
async function until(begun: () => boolean): Promise<void> {
  while (!begun()) await new Promise((r) => setTimeout(r, 5));
}

/** A job that begins and never answers, and a way to know it has begun. */
function held(more: Partial<ThreadJob<Answer>> = {}): { job: ThreadJob<Answer>; begun: () => boolean } {
  let begun = false;
  return { job: job('hold', {}, { started: () => (begun = true), ...more }), begun: () => begun };
}

test('two jobs one after another run in the same thread, and the second loads no module again', async (t) => {
  const { pool: p } = pool(t);
  const first = (await p.run(job('count'))) as Record<string, unknown>;
  const second = (await p.run(job('count'))) as Record<string, unknown>;
  assert.equal(p.started, 1, 'one thread was started');
  assert.equal(first['loads'], 1);
  assert.equal(second['loads'], 1, 'the second job found the modules of the first loaded');
  assert.deepEqual([first['ran'], second['ran']], [1, 2]);
  assert.equal(p.alive, 1, 'the thread is kept for the next job');
});

test('a job ended at its time limit is followed by a job in a fresh thread', async (t) => {
  const { pool: p, advance } = pool(t);
  assert.equal(((await p.run(job('count'))) as Record<string, unknown>)['ran'], 1);
  const stall = held({ timeoutMs: 1000 });
  const ended = p.run(stall.job);
  await until(stall.begun);
  advance(999);
  advance(1);
  assert.equal(await ended, 'limit');
  const next = (await p.run(job('count'))) as Record<string, unknown>;
  assert.equal(p.started, 2, 'the thread that reached its limit was not used again');
  assert.deepEqual([next['loads'], next['ran']], [1, 1]);
});

test('a thread without a job is ended once it has had none for the idle time', async (t) => {
  const { pool: p, advance } = pool(t, { idleMs: 60_000 });
  await p.run(job('count'));
  assert.equal(p.alive, 1);
  advance(59_999);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(p.alive, 1, 'not before the idle time');
  advance(1);
  await until(() => p.alive === 0);
  await p.run(job('count'));
  assert.equal(p.started, 2);
});

test('closing ends every thread at once: those with a job, and those without', async (t) => {
  const { pool: p } = pool(t, { max: 3 });
  // Three threads without a job; two of them take the two jobs below, and one is left without.
  await Promise.all([p.run(job('count')), p.run(job('count')), p.run(job('count'))]);
  const closing = new AbortController();
  const stalls = [held({ signal: closing.signal, timeoutMs: 600_000 }), held({ signal: closing.signal, timeoutMs: 600_000 })];
  const ended = stalls.map((s) => p.run(s.job));
  await until(() => stalls.every((s) => s.begun()));
  assert.equal(p.alive, 3);
  closing.abort();
  p.endIdle();
  assert.deepEqual(await Promise.all(ended), ['closed', 'closed']);
  await until(() => p.alive === 0);
  assert.equal(await p.run(job('count', {}, { signal: closing.signal })), 'closed', 'no job runs once closed');
});

test('jobs wait for a thread in the order they asked, each for its own bound at most', async (t) => {
  const { pool: p, advance } = pool(t, { max: 1 });
  const stall = held({ timeoutMs: 1000 });
  const first = p.run(stall.job);
  await until(stall.begun);
  const order: number[] = [];
  const impatient = p.run(job('count', {}, { waitMs: 500 }));
  const waiting = [2, 3, 4].map((n) => p.run(job('count', {}, { waitMs: 10_000 })).then((r) => (order.push(n), r)));
  assert.equal(p.waiting, 4);
  advance(500);
  assert.equal(await impatient, 'busy', 'a job that got no thread within its bound is answered as busy');
  advance(500);
  assert.equal(await first, 'limit');
  const answers = (await Promise.all(waiting)) as Record<string, unknown>[];
  assert.deepEqual(order, [2, 3, 4]);
  assert.deepEqual(answers.map((a) => a['ran']), [1, 2, 3]);
});

test('jobs of two apps in one thread each read their own files and take only their own answer', async (t) => {
  const { drafts: folder } = tempRoot(t);
  mkdirSync(folder, { recursive: true });
  const paths = ['a', 'b'].map((n) => {
    const path = join(folder, `${n}.oad.json`);
    writeFileSync(path, JSON.stringify(counter({ meta: { name: n, description: `The app ${n}.` } })));
    return path;
  });
  const { pool: p } = pool(t);
  assert.deepEqual(await p.run(job('describe', { definition: paths[0] })), { reuse: true, kind: 'described', description: 'The app a.', id: 1 });
  // The next job of this thread is "late": it answers, then posts that answer again as the job after it begins.
  assert.equal(((await p.run(job('late'))) as Record<string, unknown>)['description'], 'late');
  const b = (await p.run(job('describe', { definition: paths[1] }))) as Record<string, unknown>;
  assert.equal(b['description'], 'The app b.', 'the answer posted again for the job before was not taken');
  assert.equal(p.started, 1);
});

test('jobs that share a budget wait for a thread for what is left of it, all of them together', async (t) => {
  const { pool: p, advance } = pool(t, { max: 1 });
  const budget = new WaitBudget(500);
  const short = held({ timeoutMs: 300 });
  const shortRun = p.run(short.job);
  await until(short.begun);
  const first = p.run(job('count', {}, { budget }));
  assert.equal(p.waiting, 1);
  // The job that held the thread reaches its limit after 300 ms, and the first job gets the next thread: it waited 300 ms of the 500.
  advance(300);
  assert.equal(await shortRun, 'limit');
  assert.equal(((await first) as Record<string, unknown>)['kind'], 'counted');
  const long = held({ timeoutMs: 10_000 });
  const longRun = p.run(long.job);
  await until(long.begun);
  const second = p.run(job('count', {}, { budget }));
  let settled = false;
  void second.then(() => (settled = true));
  advance(199);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(settled, false, 'the second job waits for what is left');
  advance(1);
  assert.equal(await second, 'busy', 'and no longer');
  // Nothing is left: a third job is busy at once, without joining the queue.
  const third = p.run(job('count', {}, { budget }));
  assert.equal(p.waiting, 0);
  assert.equal(await third, 'busy');
  advance(10_000);
  assert.equal(await longRun, 'limit');
});

test('a follow-up runs right after the first job of a new thread, in that thread, and never after a later job', async (t) => {
  const { pool: p } = pool(t, { max: 1 });
  const follow = (): FollowUp<Answer> => ({ job: 'count', input: {}, handle: (m) => (m['kind'] === 'counted' ? { result: m, clean: true } : undefined), ended: (why) => why });
  const first = (await p.run(job('count', {}, { again: follow }))) as Record<string, unknown>;
  assert.deepEqual([first['loads'], first['ran']], [1, 2], 'the follow-up is the thread\'s second job, its modules loaded once');
  const later = (await p.run(job('count', {}, { again: follow }))) as Record<string, unknown>;
  assert.deepEqual([later['loads'], later['ran']], [1, 3], 'a later job has no follow-up');
  assert.equal(p.started, 1);
});
