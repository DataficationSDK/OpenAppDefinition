/**
 * The time limit holds on an app that takes far longer than any limit to
 * open: the look is ended at its limit and says so, the caller's thread stays
 * responsive while it runs, and nothing of the look runs after it returned.
 * The limit is the shortest a look takes, three seconds, on a computer that
 * starts a look in a third of it; on a busier one, where starting takes
 * longer, it is three times what starting takes, in whole seconds, so that
 * the look's thread is at work on the app when the limit comes.
 *
 * The app works out hundreds of derived values as it opens, each within its
 * cost budget and each taking tenths of a second. The budget bounds
 * each value alone, so only the look's own limit bounds the whole. How long
 * the app would take with no limit is measured here first, on a few of its
 * entries in this thread, and the tests are skipped, saying what was
 * measured, when it is less than ten times the limit: they test the limit
 * only while the look cannot end without it.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { look } from '../src/look.ts';
import { runLook } from '../src/look-run.ts';
import { NOW, SHORTEST_LIMIT_MS, leftovers, limitFor, resources, slowToOpenApp, startingMs, writeApp } from './look-fixtures.ts';

/** The time limit of every look here: the shortest a look takes, or longer on a computer slow to start a look (see above). */
let LIMIT = SHORTEST_LIMIT_MS;
/** Derived entries of the app looked at. */
const ENTRIES = 400;
/** Entries of the app measured with no limit, to know how long one takes. */
const SAMPLE = 4;

const cleanups: (() => void)[] = [];
const scratch = { after: (fn: () => void) => cleanups.push(fn) };
after(() => {
  for (const fn of cleanups) fn();
});

/** Milliseconds one entry adds to opening the app, measured in this thread with no thread to end the work. */
let perEntry = 0;

/** Opens `slowToOpenApp(entries)` in this thread, where nothing ends it early, and gives the milliseconds it took. */
async function unbounded(entries: number): Promise<number> {
  const path = writeApp(scratch, slowToOpenApp(entries));
  const started = performance.now();
  const r = await runLook({ definition: path }, { now: NOW, timeoutMs: 60_000 });
  const took = performance.now() - started;
  assert.equal(r.ok, true, r.failure ?? r.notes.join('\n'));
  // Each value was worked out to its end: a value whose evaluation ran past its budget would show as nothing, and quickly.
  const shown = r.screens[0]?.text.match(/^ {2}- paragraph \(text\) "false"$/gm) ?? [];
  assert.equal(shown.length, entries, r.screens[0]?.text);
  return took;
}

before(async () => {
  // The first opening in a process also loads and compiles what every later one uses.
  await unbounded(0);
  const base = await unbounded(0);
  const sample = await unbounded(SAMPLE);
  perEntry = Math.max(0, (sample - base) / SAMPLE);
  LIMIT = limitFor(await startingMs(scratch), SHORTEST_LIMIT_MS);
});

/** Why the app is not slow enough to test the limit, or undefined when it is. */
function tooFast(): string | undefined {
  const whole = perEntry * ENTRIES;
  if (whole >= 10 * LIMIT) return undefined;
  return `one entry took ${Math.round(perEntry)} ms to work out, so the app of ${ENTRIES} entries would open in about ${Math.round(whole)} ms with no limit, less than ten times the limit of ${LIMIT} ms; give it more entries`;
}

/** Milliseconds of processor time this process uses over the next `ms` of real time. */
async function cpuOver(ms: number): Promise<number> {
  const start = process.cpuUsage();
  await new Promise((r) => setTimeout(r, ms));
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
}

/** The failure of a look ended at the limit while its thread was at work on the app. */
const ended = (): RegExp => new RegExp(`^The app did not open within the time limit of ${LIMIT} ms; starting the look took (\\d+) ms of it\\.$`);

test('an app that would take over ten times the limit to open is ended at the limit, and the failure says how long starting took', async (t) => {
  const why = tooFast();
  if (why !== undefined) return t.skip(why);
  const path = writeApp(t, slowToOpenApp(ENTRIES));
  const started = performance.now();
  const r = await look({ definition: path }, { now: NOW, timeoutMs: LIMIT });
  const took = performance.now() - started;
  t.diagnostic(`one entry took ${Math.round(perEntry)} ms with no limit, so the app would open in about ${Math.round(perEntry * ENTRIES)} ms; the look returned after ${Math.round(took)} ms`);
  // The look ran until its limit and returned soon after it, long before the app would have opened. The look's own
  // thread stops working a fifth of the limit (at most a second) before it, to take the host down within the limit,
  // and when it notices that moment between two of its steps, the look returns before the limit.
  const reserve = Math.min(1000, Math.floor(LIMIT / 5));
  assert.ok(took >= LIMIT - reserve - 50, `the look returned after ${Math.round(took)} ms, before its limit of ${LIMIT} ms less the ${reserve} ms kept to take the host down`);
  assert.ok(took < LIMIT + 5000, `the look returned after ${Math.round(took)} ms; with no limit the app would open in about ${Math.round(perEntry * ENTRIES)} ms`);
  assert.equal(r.ok, false);
  // The look's thread was ready before the limit, so the part of it that starting took is known and told.
  const words = ended().exec(r.failure ?? '');
  assert.ok(words !== null, r.failure);
  const start = Number(words[1]);
  assert.ok(start < LIMIT, r.failure);
  assert.ok(r.notes.includes(`the look reached its time limit of ${LIMIT} ms and stopped before the app had opened; starting the look took ${start} ms of it`), r.notes.join('\n'));
});

test("the caller's thread stays responsive while such a look runs to its limit", async (t) => {
  const why = tooFast();
  if (why !== undefined) return t.skip(why);
  const path = writeApp(t, slowToOpenApp(ENTRIES));
  const ticks: number[] = [];
  const timer = setInterval(() => ticks.push(performance.now()), 10);
  const from = performance.now();
  let to = from;
  let r: Awaited<ReturnType<typeof look>>;
  try {
    r = await look({ definition: path }, { now: NOW, timeoutMs: LIMIT });
    to = performance.now();
  } finally {
    clearInterval(timer);
  }
  // The longest time the caller's thread went without its timer firing, the start and the end of the look included.
  const moments = [from, ...ticks, to];
  let longest = 0;
  for (let i = 1; i < moments.length; i++) longest = Math.max(longest, moments[i]! - moments[i - 1]!);
  // A free thread pauses for a few milliseconds at most; one held by the app's values would show the seconds they took.
  assert.ok(longest < 250, `the caller's thread went ${Math.round(longest)} ms without its timer firing`);
  assert.equal(r.ok, false);
  assert.match(r.failure ?? '', ended(), 'the look ran until its limit');
});

/** The threads of this process, as the system lists them. */
function threads(): number {
  return execFileSync('ps', ['-M', String(process.pid)]).toString().trim().split('\n').length - 1;
}

test('nothing of a look runs after it returned at its limit: no handle, no thread, no processor time', async (t) => {
  const why = tooFast();
  if (why !== undefined) return t.skip(why);
  const path = writeApp(t, slowToOpenApp(ENTRIES));
  // A first look starts the threads a process keeps once it used them (the file system's pool among them).
  await look({ definition: path }, { now: NOW, timeoutMs: LIMIT });
  const held = resources();
  const threadsBefore = threads();
  const r = await look({ definition: path }, { now: NOW, timeoutMs: LIMIT });
  assert.equal(r.ok, false);
  assert.match(r.failure ?? '', ended(), 'the look ran until its limit');
  assert.deepEqual(await leftovers(held), [], 'no handle is left');
  assert.ok(threads() <= threadsBefore, 'the look thread is gone');
  // The app's values still being worked out would use about a thousand milliseconds of processor time each second.
  const cpu = await cpuOver(1000);
  assert.ok(cpu < 500, `the process used ${cpu} ms of processor time in the second after the look returned`);
});
