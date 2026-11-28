/**
 * The checks of a version are timed by the processor time of the thread
 * that runs them, so a computer busy with other work does not make an app
 * look slow to start. Here the thread is held still, again and again, while
 * the checks run, as a busy computer holds it while other work has its turn:
 * the wall clock runs on, the time of the checks does not.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFiles, threadMs } from '../src/drafts-explain.ts';
import { MAX_START_CHECK_MS } from '../src/server-runs.ts';
import { counter, tempRoot } from './drafts-fixtures.ts';

/** Holds this thread for `ms` without using the processor. */
const holdStill = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test('a thread held still uses no processor time', () => {
  const before = threadMs();
  holdStill(500);
  assert.ok(threadMs() - before < 250, `${threadMs() - before} ms`);
});

test('checks that wait while a busy computer runs other work are timed by the work they do, not by the wall clock', async (t) => {
  const { root } = tempRoot(t);
  const folder = join(root, 'app');
  mkdirSync(join(folder, 'data'), { recursive: true });
  const definition = join(folder, 'app.oad.json');
  writeFileSync(definition, JSON.stringify(counter()));
  const input = { definition, sample: false as const, within: folder, data: join(folder, 'data') };
  // The first check in a process also loads what every later one uses.
  await checkFiles(input);
  const quiet = await checkFiles(input);
  // Every turn of the event loop while the checks run, the thread is held still for a while.
  const HOLD_MS = 100;
  let holds = 0;
  let running = true;
  const hold = (): void => {
    if (!running) return;
    holds++;
    holdStill(HOLD_MS);
    setImmediate(hold);
  };
  setImmediate(hold);
  const from = performance.now();
  const busy = await checkFiles(input);
  running = false;
  const wall = performance.now() - from;
  t.diagnostic(`quiet: ${quiet.checkMs} ms; held still ${holds} times: ${busy.checkMs} ms in ${Math.round(wall)} ms on the wall clock`);
  assert.ok(wall > MAX_START_CHECK_MS, `the checks were held for ${Math.round(wall)} ms only`);
  assert.ok(busy.checkMs < MAX_START_CHECK_MS / 2, `checks held still for ${Math.round(wall)} ms were timed at ${busy.checkMs} ms`);
  assert.equal(busy.clean, true);
});
