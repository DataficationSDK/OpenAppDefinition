/**
 * The time limit holds where it once failed: a definition whose checks take
 * tens of seconds is ended at the shortest limit, three seconds, the caller's
 * thread stays responsive while it runs, and nothing of the look runs after
 * it returned.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { look } from '../src/look.ts';
import { CORE, NOW, leftovers, resources, writeApp } from './look-fixtures.ts';

/**
 * A definition that fails its checks thousands of times over. The time the
 * checks take grows with the square of the faults: about 8 seconds at 4000
 * entries and over 30 at 8000 on a quiet machine, all of it without a pause.
 */
function slowToCheck(): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (let i = 0; i < 8000; i++) state[`s${i}`] = { type: 'nosuchtype', description: 'd' };
  return { oad: '0.2', id: 'com.example.look-slow', version: '1.0.0', meta: { name: 'Slow', description: 'Slow to check.' }, uses: { catalogs: { core: CORE } }, state };
}

/** Milliseconds of processor time this process uses over the next `ms` of real time. */
async function cpuOver(ms: number): Promise<number> {
  const start = process.cpuUsage();
  await new Promise((r) => setTimeout(r, ms));
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
}

test('a definition whose checks take tens of seconds is ended at the shortest limit, and the failure says how long starting took', async (t) => {
  const path = writeApp(t, slowToCheck());
  const started = Date.now();
  const r = await look({ definition: path }, { now: NOW, timeoutMs: 3000 });
  const took = Date.now() - started;
  assert.equal(r.ok, false);
  // The look's thread was ready before the limit, so the part of it that starting took is known and told.
  const words = /^The app did not open within the time limit of 3000 ms; starting the look took (\d+) ms of it\.$/.exec(r.failure ?? '');
  assert.ok(words !== null, r.failure);
  const start = Number(words[1]);
  assert.ok(start < 3000, r.failure);
  assert.ok(r.notes.includes(`the look reached its time limit of 3000 ms and stopped before the app had opened; starting the look took ${start} ms of it`), r.notes.join('\n'));
  // Unbounded, the checks take over thirty seconds; the look returns at its limit, within a wide band.
  assert.ok(took < 20_000, `the look took ${took} ms`);
});

test("the caller's thread stays responsive while such a look runs", async (t) => {
  const path = writeApp(t, slowToCheck());
  const ticks: number[] = [];
  const timer = setInterval(() => ticks.push(performance.now()), 10);
  const from = performance.now();
  let to = from;
  try {
    const r = await look({ definition: path }, { now: NOW, timeoutMs: 3000 });
    to = performance.now();
    assert.equal(r.ok, false);
  } finally {
    clearInterval(timer);
  }
  // The longest time the caller's thread went without its timer firing, the start and the end of the look included.
  const moments = [from, ...ticks, to];
  let longest = 0;
  for (let i = 1; i < moments.length; i++) longest = Math.max(longest, moments[i]! - moments[i - 1]!);
  // A free thread pauses for a few milliseconds at most; one held by the checks for a second would show that second.
  assert.ok(longest < 250, `the caller's thread went ${Math.round(longest)} ms without its timer firing`);
});

/** The threads of this process, as the system lists them. */
function threads(): number {
  return execFileSync('ps', ['-M', String(process.pid)]).toString().trim().split('\n').length - 1;
}

test('nothing of a look runs after it returned at its limit: no handle, no thread, no processor time', async (t) => {
  const path = writeApp(t, slowToCheck());
  // A first look starts the threads a process keeps once it used them (the file system's pool among them).
  await look({ definition: path }, { now: NOW, timeoutMs: 3000 });
  const before = resources();
  const threadsBefore = threads();
  const r = await look({ definition: path }, { now: NOW, timeoutMs: 3000 });
  assert.equal(r.ok, false);
  assert.deepEqual(await leftovers(before), [], 'no handle is left');
  assert.ok(threads() <= threadsBefore, 'the look thread is gone');
  // Checks still running would use about a thousand milliseconds of processor time each second.
  const cpu = await cpuOver(1000);
  assert.ok(cpu < 500, `the process used ${cpu} ms of processor time in the second after the look returned`);
});
